import crypto from 'node:crypto';
import type { OperationalAlertSummary } from '@hisabai/shared';
import type { DbQueryable } from '../services/auditLog.js';
import type { Logger } from './logger.js';

export interface ParsedSentryDsn {
  publicKey: string;
  ingestUrl: string;
}

export interface ErrorCaptureContext {
  requestId?: string;
  method?: string;
  path?: string;
}

export interface ErrorReporter {
  readonly enabled: boolean;
  captureException(err: unknown, context?: ErrorCaptureContext): Promise<void>;
}

export function parseSentryDsn(rawDsn: string): ParsedSentryDsn | null {
  const trimmed = rawDsn.trim();
  if (!trimmed) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  const publicKey = parsed.username;
  const projectId = parsed.pathname.replace(/^\/+|\/+$/g, '');
  if (!publicKey || !projectId || !/^\d+$/.test(projectId)) {
    return null;
  }

  return {
    publicKey,
    ingestUrl: `${parsed.protocol}//${parsed.host}/api/${projectId}/envelope/`,
  };
}

export function createErrorReporter(deps: {
  dsn: string;
  environment: string;
  release: string;
  logger?: Logger;
  fetchImpl?: typeof fetch;
}): ErrorReporter {
  const parsedDsn = parseSentryDsn(deps.dsn);
  const fetchFn = deps.fetchImpl ?? fetch;

  if (!parsedDsn) {
    return {
      enabled: false,
      async captureException() {
        // No-op when SENTRY_DSN is unset
      },
    };
  }

  return {
    enabled: true,

    async captureException(err: unknown, context: ErrorCaptureContext = {}): Promise<void> {
      try {
        const eventId = crypto.randomBytes(16).toString('hex');
        const message = err instanceof Error ? err.message : String(err);
        const type = err instanceof Error ? err.name : 'Error';

        const header = JSON.stringify({ event_id: eventId, sent_at: new Date().toISOString() });
        const itemHeader = JSON.stringify({ type: 'event' });
        const itemPayload = JSON.stringify({
          event_id: eventId,
          timestamp: Date.now() / 1000,
          platform: 'node',
          level: 'error',
          environment: deps.environment,
          release: deps.release,
          exception: {
            values: [{ type, value: message }],
          },
          tags: {
            ...(context.requestId ? { request_id: context.requestId } : {}),
            ...(context.method ? { method: context.method } : {}),
            ...(context.path ? { path: context.path } : {}),
          },
        });

        const envelope = `${header}\n${itemHeader}\n${itemPayload}`;
        await fetchFn(parsedDsn.ingestUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-sentry-envelope',
            'X-Sentry-Auth': `Sentry sentry_version=7, sentry_key=${parsedDsn.publicKey}, sentry_client=hisabai-api/1.0`,
          },
          body: envelope,
        });
      } catch (captureErr) {
        deps.logger?.warn({ err: captureErr }, 'Failed sending Sentry error envelope');
      }
    },
  };
}

export async function evaluateOperationalAlerts(
  pool: DbQueryable,
  windowHours = 24,
): Promise<OperationalAlertSummary> {
  const [webhookRes, aiRes, waRes, reminderRes] = await Promise.all([
    pool.query<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt
       FROM public.provider_webhook_events
       WHERE (processing_status IN ('flagged', 'failed') OR signature_valid = false)
         AND created_at >= now() - make_interval(hours => $1::int)`,
      [windowHours],
    ),
    pool.query<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt
       FROM public.ai_processing_logs
       WHERE status IN ('validation_failed', 'error')
         AND created_at >= now() - make_interval(hours => $1::int)`,
      [windowHours],
    ),
    pool.query<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt
       FROM public.whatsapp_messages
       WHERE processing_status = 'failed'
         AND created_at >= now() - make_interval(hours => $1::int)`,
      [windowHours],
    ),
    pool.query<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt
       FROM public.reminder_logs
       WHERE status = 'failed'
         AND created_at >= now() - make_interval(hours => $1::int)`,
      [windowHours],
    ),
  ]);

  const failed_webhooks = webhookRes.rows[0]?.cnt ?? 0;
  const failed_ai_requests = aiRes.rows[0]?.cnt ?? 0;
  const failed_whatsapp_messages = waRes.rows[0]?.cnt ?? 0;
  const failed_reminders = reminderRes.rows[0]?.cnt ?? 0;

  const alerts: OperationalAlertSummary['alerts'] = [];

  if (failed_webhooks > 0) {
    alerts.push({
      severity: failed_webhooks >= 5 ? 'critical' : 'warning',
      category: 'webhook',
      count: failed_webhooks,
      message: `${failed_webhooks} failed/flagged payment webhook(s) in the last ${windowHours}h`,
    });
  }
  if (failed_ai_requests > 0) {
    alerts.push({
      severity: failed_ai_requests >= 10 ? 'critical' : 'warning',
      category: 'ai',
      count: failed_ai_requests,
      message: `${failed_ai_requests} failed AI request(s) in the last ${windowHours}h`,
    });
  }
  if (failed_whatsapp_messages > 0) {
    alerts.push({
      severity: failed_whatsapp_messages >= 5 ? 'critical' : 'warning',
      category: 'whatsapp',
      count: failed_whatsapp_messages,
      message: `${failed_whatsapp_messages} failed WhatsApp message(s) in the last ${windowHours}h`,
    });
  }
  if (failed_reminders > 0) {
    alerts.push({
      severity: failed_reminders >= 5 ? 'critical' : 'warning',
      category: 'reminder',
      count: failed_reminders,
      message: `${failed_reminders} failed reminder delivery(s) in the last ${windowHours}h`,
    });
  }

  return {
    window_hours: windowHours,
    failed_webhooks,
    failed_ai_requests,
    failed_whatsapp_messages,
    failed_reminders,
    alerts,
  };
}
