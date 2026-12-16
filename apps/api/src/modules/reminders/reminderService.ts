import {
  formatPaiseToDecimal,
  parseDecimalToPaise,
  type ReminderStatus,
  type ReminderType,
} from '@hisabai/shared';
import type { Logger } from '../../lib/logger.js';
import { AppError } from '../../middleware/errorHandler.js';
import { writeAuditLog, type DbPoolLike } from '../../services/auditLog.js';
import type { createLedgerService } from '../khata/ledgerService.js';
import type { createPaymentService } from '../payments/paymentService.js';
import { formatInrAmount } from '../whatsapp/formatter.js';
import type { WhatsAppClient } from '../whatsapp/whatsappClient.js';
import {
  buildApprovedTemplatePayload,
  isWithin24hServiceWindow,
  TEMPLATE_BALANCE_REMINDER,
  TEMPLATE_PAYMENT_REMINDER,
} from './templateRegistry.js';

export interface ReminderServiceDeps {
  pool: DbPoolLike;
  ledgerService: ReturnType<typeof createLedgerService>;
  paymentService: ReturnType<typeof createPaymentService>;
  whatsappClient: WhatsAppClient;
  logger?: Logger;
  now?: () => Date;
}

export interface BusinessReminderSettingsRow {
  business_id: string;
  auto_reminders_enabled: boolean;
  intervals_days: number[];
  dedup_window_hours: number;
  updated_at: string;
}

export interface ReminderRow {
  id: string;
  business_id: string;
  customer_id: string;
  customer_name?: string;
  customer_phone?: string | null;
  reminder_type: ReminderType;
  scheduled_at: string;
  status: ReminderStatus;
  payment_request_id: string | null;
  payment_url?: string | null;
  approved_by: string | null;
  sent_at: string | null;
  cancelled_reason: string | null;
  created_at: string;
}

export interface ReminderEligibilityResult {
  eligible: boolean;
  reason?:
    | 'customer_not_found'
    | 'customer_archived'
    | 'missing_phone'
    | 'customer_opted_out'
    | 'zero_or_negative_balance'
    | 'duplicate_within_window'
    | 'business_suspended';
  businessName: string;
  customerName: string;
  customerPhone: string | null;
  balance: string;
  balancePaise: bigint;
  within24hWindow: boolean;
  dedupWindowHours: number;
}

export interface SendReminderResult {
  sent: boolean;
  status: 'sent' | 'cancelled' | 'skipped' | 'failed';
  reason?: string;
  reminder: ReminderRow;
  paymentUrl: string | null;
  templateName: string | null;
  amount: string;
}

function mapIntervalToReminderType(intervalDays: number): ReminderType {
  if (intervalDays <= 0) {
    return 'auto_due';
  }
  if (intervalDays <= 3) {
    return 'auto_plus_2d';
  }
  return 'auto_plus_7d';
}

export function createReminderService(deps: ReminderServiceDeps) {
  const { pool, ledgerService, paymentService, whatsappClient, logger } = deps;
  const nowFn = deps.now ?? (() => new Date());

  async function getSettings(businessId: string): Promise<BusinessReminderSettingsRow> {
    const res = await pool.query<BusinessReminderSettingsRow>(
      `SELECT
         business_id,
         auto_reminders_enabled,
         intervals_days,
         dedup_window_hours,
         updated_at::text AS updated_at
       FROM public.business_reminder_settings
       WHERE business_id = $1
       LIMIT 1`,
      [businessId],
    );

    if (res.rows[0]) {
      return res.rows[0];
    }

    return {
      business_id: businessId,
      auto_reminders_enabled: false,
      intervals_days: [0, 2, 7],
      dedup_window_hours: 24,
      updated_at: nowFn().toISOString(),
    };
  }

  async function updateSettings(params: {
    businessId: string;
    actorId: string;
    autoRemindersEnabled?: boolean;
    intervalsDays?: number[];
    dedupWindowHours?: number;
  }): Promise<BusinessReminderSettingsRow> {
    const current = await getSettings(params.businessId);
    const nextAuto = params.autoRemindersEnabled ?? current.auto_reminders_enabled;
    const nextIntervals = params.intervalsDays ?? current.intervals_days;
    const nextDedup = params.dedupWindowHours ?? current.dedup_window_hours;
    const nowIso = nowFn().toISOString();

    const res = await pool.query<BusinessReminderSettingsRow>(
      `INSERT INTO public.business_reminder_settings (
         business_id,
         auto_reminders_enabled,
         intervals_days,
         dedup_window_hours,
         updated_at
       )
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (business_id) DO UPDATE
       SET
         auto_reminders_enabled = EXCLUDED.auto_reminders_enabled,
         intervals_days = EXCLUDED.intervals_days,
         dedup_window_hours = EXCLUDED.dedup_window_hours,
         updated_at = EXCLUDED.updated_at
       RETURNING
         business_id,
         auto_reminders_enabled,
         intervals_days,
         dedup_window_hours,
         updated_at::text AS updated_at`,
      [params.businessId, nextAuto, nextIntervals, nextDedup, nowIso],
    );

    await writeAuditLog(pool, {
      actorId: params.actorId,
      businessId: params.businessId,
      action: 'reminder.settings_updated',
      resourceType: 'business_reminder_settings',
      resourceId: params.businessId,
      metadata: {
        auto_reminders_enabled: nextAuto,
        intervals_days: nextIntervals,
        dedup_window_hours: nextDedup,
      },
    });

    return res.rows[0]!;
  }

  async function checkEligibility(params: {
    businessId: string;
    customerId: string;
    now?: Date;
  }): Promise<ReminderEligibilityResult> {
    const now = params.now ?? nowFn();
    const settings = await getSettings(params.businessId);

    const custRes = await pool.query<{
      name: string;
      phone: string | null;
      archived_at: string | null;
      business_name: string;
      business_status: string;
      whatsapp_opt_in: boolean | null;
    }>(
      `SELECT
         c.name,
         c.phone,
         c.archived_at::text AS archived_at,
         b.name AS business_name,
         b.status AS business_status,
         pref.whatsapp_opt_in
       FROM public.customers c
       INNER JOIN public.businesses b
         ON b.id = c.business_id
       LEFT JOIN public.customer_reminder_preferences pref
         ON pref.business_id = c.business_id
        AND pref.customer_id = c.id
       WHERE c.business_id = $1
         AND c.id = $2
       LIMIT 1`,
      [params.businessId, params.customerId],
    );

    const row = custRes.rows[0];
    if (!row) {
      return {
        eligible: false,
        reason: 'customer_not_found',
        businessName: '',
        customerName: '',
        customerPhone: null,
        balance: '0.00',
        balancePaise: 0n,
        within24hWindow: false,
        dedupWindowHours: settings.dedup_window_hours,
      };
    }

    if (row.business_status === 'suspended') {
      return {
        eligible: false,
        reason: 'business_suspended',
        businessName: row.business_name,
        customerName: row.name,
        customerPhone: row.phone,
        balance: '0.00',
        balancePaise: 0n,
        within24hWindow: false,
        dedupWindowHours: settings.dedup_window_hours,
      };
    }

    if (row.archived_at !== null) {
      return {
        eligible: false,
        reason: 'customer_archived',
        businessName: row.business_name,
        customerName: row.name,
        customerPhone: row.phone,
        balance: '0.00',
        balancePaise: 0n,
        within24hWindow: false,
        dedupWindowHours: settings.dedup_window_hours,
      };
    }

    if (!row.phone) {
      return {
        eligible: false,
        reason: 'missing_phone',
        businessName: row.business_name,
        customerName: row.name,
        customerPhone: null,
        balance: '0.00',
        balancePaise: 0n,
        within24hWindow: false,
        dedupWindowHours: settings.dedup_window_hours,
      };
    }

    if (row.whatsapp_opt_in === false) {
      return {
        eligible: false,
        reason: 'customer_opted_out',
        businessName: row.business_name,
        customerName: row.name,
        customerPhone: row.phone,
        balance: '0.00',
        balancePaise: 0n,
        within24hWindow: false,
        dedupWindowHours: settings.dedup_window_hours,
      };
    }

    const bal = await ledgerService.getBalance(params.businessId, params.customerId);
    const balancePaise = parseDecimalToPaise(bal.balance, { allowNegative: true }) ?? 0n;
    if (balancePaise <= 0n) {
      return {
        eligible: false,
        reason: 'zero_or_negative_balance',
        businessName: row.business_name,
        customerName: row.name,
        customerPhone: row.phone,
        balance: bal.balance,
        balancePaise,
        within24hWindow: false,
        dedupWindowHours: settings.dedup_window_hours,
      };
    }

    const dupRes = await pool.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1
         FROM public.reminders
         WHERE business_id = $1
           AND customer_id = $2
           AND status = 'sent'
           AND sent_at >= ($3::timestamptz - make_interval(hours => $4::int))
       ) AS exists`,
      [params.businessId, params.customerId, now.toISOString(), settings.dedup_window_hours],
    );

    if (dupRes.rows[0]?.exists) {
      return {
        eligible: false,
        reason: 'duplicate_within_window',
        businessName: row.business_name,
        customerName: row.name,
        customerPhone: row.phone,
        balance: bal.balance,
        balancePaise,
        within24hWindow: false,
        dedupWindowHours: settings.dedup_window_hours,
      };
    }

    const within24hWindow = await isWithin24hServiceWindow(pool, row.phone, now);

    return {
      eligible: true,
      businessName: row.business_name,
      customerName: row.name,
      customerPhone: row.phone,
      balance: bal.balance,
      balancePaise,
      within24hWindow,
      dedupWindowHours: settings.dedup_window_hours,
    };
  }

  async function setCustomerOptIn(params: {
    businessId: string;
    customerId: string;
    optIn: boolean;
  }): Promise<void> {
    const nowIso = nowFn().toISOString();
    await pool.query(
      `INSERT INTO public.customer_reminder_preferences (
         business_id,
         customer_id,
         whatsapp_opt_in,
         opted_out_at,
         updated_at
       )
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (business_id, customer_id) DO UPDATE
       SET
         whatsapp_opt_in = EXCLUDED.whatsapp_opt_in,
         opted_out_at = EXCLUDED.opted_out_at,
         updated_at = EXCLUDED.updated_at`,
      [params.businessId, params.customerId, params.optIn, params.optIn ? null : nowIso, nowIso],
    );

    if (!params.optIn) {
      await pool.query(
        `UPDATE public.reminders
         SET status = 'cancelled',
             cancelled_reason = 'customer_opted_out'
         WHERE business_id = $1
           AND customer_id = $2
           AND status IN ('pending', 'approved')
           AND dispatch_started_at IS NULL`,
        [params.businessId, params.customerId],
      );
    }
  }

  async function handleCustomerOptOutByPhone(
    phoneE164: string,
  ): Promise<{ matchedCount: number; businessNames: string[] }> {
    const matches = await pool.query<{
      business_id: string;
      customer_id: string;
      business_name: string;
    }>(
      `SELECT
         c.business_id,
         c.id AS customer_id,
         b.name AS business_name
       FROM public.customers c
       INNER JOIN public.businesses b ON b.id = c.business_id
       WHERE c.phone = $1
         AND c.archived_at IS NULL`,
      [phoneE164],
    );

    for (const row of matches.rows) {
      await setCustomerOptIn({
        businessId: row.business_id,
        customerId: row.customer_id,
        optIn: false,
      });
    }

    return {
      matchedCount: matches.rows.length,
      businessNames: Array.from(new Set(matches.rows.map((r) => r.business_name))),
    };
  }

  async function logReminderAttempt(params: {
    businessId: string;
    reminderId: string;
    customerId: string;
    templateName: string | null;
    status: 'sent' | 'skipped' | 'failed' | 'cancelled';
    error?: string | null;
  }): Promise<void> {
    await pool.query(
      `INSERT INTO public.reminder_logs (
         business_id,
         reminder_id,
         customer_id,
         channel,
         template_name,
         status,
         error
       )
       VALUES ($1, $2, $3, 'whatsapp', $4, $5, $6)`,
      [
        params.businessId,
        params.reminderId,
        params.customerId,
        params.templateName,
        params.status,
        params.error ?? null,
      ],
    );
  }

  async function getReminderRow(businessId: string, reminderId: string): Promise<ReminderRow> {
    const res = await pool.query<ReminderRow>(
      `SELECT
         r.id,
         r.business_id,
         r.customer_id,
         c.name AS customer_name,
         c.phone AS customer_phone,
         r.reminder_type,
         r.scheduled_at::text AS scheduled_at,
         r.status,
         r.payment_request_id,
         pr.payment_url,
         r.approved_by,
         r.sent_at::text AS sent_at,
         r.cancelled_reason,
         r.created_at::text AS created_at
       FROM public.reminders r
       INNER JOIN public.customers c
         ON c.business_id = r.business_id
        AND c.id = r.customer_id
       LEFT JOIN public.payment_requests pr
         ON pr.business_id = r.business_id
        AND pr.id = r.payment_request_id
       WHERE r.business_id = $1
         AND r.id = $2
       LIMIT 1`,
      [businessId, reminderId],
    );

    if (!res.rows[0]) {
      throw new AppError(404, 'NOT_FOUND', 'Reminder not found');
    }
    return res.rows[0];
  }

  async function createReminder(params: {
    businessId: string;
    customerId: string;
    actorId: string | null;
    reminderType: ReminderType;
    scheduledAt?: string;
    approveImmediately?: boolean;
    now?: Date;
  }): Promise<ReminderRow> {
    const eligibility = await checkEligibility({
      businessId: params.businessId,
      customerId: params.customerId,
      now: params.now ?? (params.scheduledAt ? new Date(params.scheduledAt) : nowFn()),
    });

    if (!eligibility.eligible) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `Customer is not eligible for a reminder: ${eligibility.reason ?? 'ineligible'}`,
      );
    }

    const scheduledAtIso = params.scheduledAt ?? nowFn().toISOString();
    const initialStatus: ReminderStatus = params.approveImmediately ? 'approved' : 'pending';

    const insertRes = await pool.query<{ id: string }>(
      `INSERT INTO public.reminders (
         business_id,
         customer_id,
         reminder_type,
         scheduled_at,
         status,
         approved_by
       )
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id`,
      [
        params.businessId,
        params.customerId,
        params.reminderType,
        scheduledAtIso,
        initialStatus,
        params.approveImmediately ? params.actorId : null,
      ],
    );

    return getReminderRow(params.businessId, insertRes.rows[0]!.id);
  }

  async function sendReminderById(params: {
    businessId: string;
    reminderId: string;
    actorId?: string | null;
    includePaymentLink?: boolean;
    now?: Date;
  }): Promise<SendReminderResult> {
    const now = params.now ?? nowFn();
    const currentReminder = await getReminderRow(params.businessId, params.reminderId);
    if (currentReminder.status === 'cancelled' || currentReminder.status === 'sent') {
      return {
        sent: false,
        status: currentReminder.status === 'sent' ? 'skipped' : 'cancelled',
        reason: currentReminder.cancelled_reason ?? currentReminder.status,
        reminder: currentReminder,
        paymentUrl: currentReminder.payment_url ?? null,
        templateName: null,
        amount: '0.00',
      };
    }

    // Re-check live balance, opt-in, and dedup right before sending.
    const eligibility = await checkEligibility({
      businessId: params.businessId,
      customerId: currentReminder.customer_id,
      now,
    });

    if (!eligibility.eligible) {
      if (
        eligibility.reason === 'zero_or_negative_balance' ||
        eligibility.reason === 'customer_opted_out' ||
        eligibility.reason === 'customer_archived' ||
        eligibility.reason === 'missing_phone'
      ) {
        const cancelReason =
          eligibility.reason === 'zero_or_negative_balance'
            ? 'balance_cleared'
            : eligibility.reason;

        await pool.query(
          `UPDATE public.reminders
           SET status = 'cancelled',
               cancelled_reason = $3
           WHERE business_id = $1
             AND id = $2 AND dispatch_started_at IS NULL`,
          [params.businessId, params.reminderId, cancelReason],
        );

        await logReminderAttempt({
          businessId: params.businessId,
          reminderId: params.reminderId,
          customerId: currentReminder.customer_id,
          templateName: null,
          status: 'cancelled',
          error: cancelReason,
        });

        const updated = await getReminderRow(params.businessId, params.reminderId);
        return {
          sent: false,
          status: 'cancelled',
          reason: cancelReason,
          reminder: updated,
          paymentUrl: updated.payment_url ?? null,
          templateName: null,
          amount: eligibility.balance,
        };
      }

      await logReminderAttempt({
        businessId: params.businessId,
        reminderId: params.reminderId,
        customerId: currentReminder.customer_id,
        templateName: null,
        status: 'skipped',
        error: eligibility.reason ?? 'ineligible',
      });

      return {
        sent: false,
        status: 'skipped',
        reason: eligibility.reason,
        reminder: currentReminder,
        paymentUrl: currentReminder.payment_url ?? null,
        templateName: null,
        amount: eligibility.balance,
      };
    }

    let paymentRequestId = paymentService.checkoutEnabled
      ? currentReminder.payment_request_id
      : null;
    let paymentUrl = paymentService.checkoutEnabled ? (currentReminder.payment_url ?? null) : null;

    if (paymentService.checkoutEnabled && params.includePaymentLink !== false) {
      const merchantAccount = await paymentService.getMerchantAccount(params.businessId);
      if (
        merchantAccount &&
        merchantAccount.is_active &&
        merchantAccount.kyc_status === 'verified'
      ) {
        const req = await paymentService.createPaymentRequest({
          businessId: params.businessId,
          customerId: currentReminder.customer_id,
          actorId: params.actorId ?? currentReminder.approved_by,
          amount: eligibility.balance,
          idempotencyKey: `rem:${params.reminderId}:${eligibility.balancePaise.toString()}`,
        });
        paymentRequestId = req.id;
        paymentUrl = req.payment_url;
      }
    }

    const templateName = paymentUrl ? TEMPLATE_PAYMENT_REMINDER : TEMPLATE_BALANCE_REMINDER;
    const formattedAmount = formatInrAmount(eligibility.balance);

    // Outside the 24h WhatsApp customer service window (and for all payment reminders),
    // always dispatch strictly through the approved template registry.
    const templatePayload = buildApprovedTemplatePayload(templateName, {
      customer_name: eligibility.customerName,
      business_name: eligibility.businessName,
      amount_formatted: formattedAmount,
      ...(paymentUrl ? { payment_url: paymentUrl } : {}),
    });

    const skipped = async (): Promise<SendReminderResult> => ({
      sent: false,
      status: 'skipped',
      reason: 'duplicate_within_window',
      reminder: await getReminderRow(params.businessId, params.reminderId),
      paymentUrl: null,
      templateName: null,
      amount: eligibility.balance,
    });

    try {
      const claimed = await pool.query(
        `UPDATE public.reminders
         SET dispatch_started_at = now()
         WHERE business_id = $1 AND id = $2
           AND status IN ('pending', 'approved', 'failed')
           AND dispatch_started_at IS NULL`,
        [params.businessId, params.reminderId],
      );
      if (!claimed.rowCount) return skipped();
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'constraint' in error &&
        error.constraint === 'idx_reminders_active_dispatch'
      ) {
        return skipped();
      }
      throw error;
    }

    // Another reminder may have finished while this one was preparing its payload.
    const currentEligibility = await checkEligibility({
      businessId: params.businessId,
      customerId: currentReminder.customer_id,
      now,
    }).catch(async (error: unknown) => {
      await pool.query(
        `UPDATE public.reminders SET dispatch_started_at = NULL WHERE business_id = $1 AND id = $2`,
        [params.businessId, params.reminderId],
      );
      throw error;
    });
    if (!currentEligibility.eligible || currentEligibility.balance !== eligibility.balance) {
      await pool.query(
        `UPDATE public.reminders SET dispatch_started_at = NULL WHERE business_id = $1 AND id = $2`,
        [params.businessId, params.reminderId],
      );
      return skipped();
    }

    try {
      await whatsappClient.sendTemplate(eligibility.customerPhone!, templatePayload);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'WhatsApp send failed';
      await pool.query(
        `UPDATE public.reminders
         SET status = 'failed', dispatch_started_at = NULL,
             payment_request_id = COALESCE($3, payment_request_id)
         WHERE business_id = $1 AND id = $2`,
        [params.businessId, params.reminderId, paymentRequestId],
      );
      await logReminderAttempt({
        businessId: params.businessId,
        reminderId: params.reminderId,
        customerId: currentReminder.customer_id,
        templateName,
        status: 'failed',
        error: errorMessage,
      });
      logger?.warn({ err: error, reminderId: params.reminderId }, 'Failed to send reminder');
      return {
        sent: false,
        status: 'failed',
        reason: errorMessage,
        reminder: await getReminderRow(params.businessId, params.reminderId),
        paymentUrl,
        templateName,
        amount: eligibility.balance,
      };
    }

    // If this write fails, keep the claim for reconciliation rather than send again.
    await pool.query(
      `UPDATE public.reminders
       SET status = 'sent', sent_at = $3, dispatch_started_at = NULL,
           payment_request_id = COALESCE($4, payment_request_id)
       WHERE business_id = $1 AND id = $2`,
      [params.businessId, params.reminderId, now.toISOString(), paymentRequestId],
    );

    try {
      await logReminderAttempt({
        businessId: params.businessId,
        reminderId: params.reminderId,
        customerId: currentReminder.customer_id,
        templateName,
        status: 'sent',
      });
      if (params.actorId) {
        await writeAuditLog(pool, {
          actorId: params.actorId,
          businessId: params.businessId,
          action: 'reminder.sent',
          resourceType: 'reminder',
          resourceId: params.reminderId,
          metadata: {
            customer_id: currentReminder.customer_id,
            amount: eligibility.balance,
            template_name: templateName,
            within_24h_window: eligibility.within24hWindow,
          },
        });
      }
    } catch (error) {
      logger?.error({ err: error, reminderId: params.reminderId }, 'Failed to log sent reminder');
    }

    return {
      sent: true,
      status: 'sent',
      reminder: await getReminderRow(params.businessId, params.reminderId),
      paymentUrl,
      templateName,
      amount: eligibility.balance,
    };
  }

  async function createAndSendManualReminder(params: {
    businessId: string;
    customerId: string;
    actorId: string;
    includePaymentLink?: boolean;
  }): Promise<SendReminderResult> {
    const reminder = await createReminder({
      businessId: params.businessId,
      customerId: params.customerId,
      actorId: params.actorId,
      reminderType: 'manual',
      approveImmediately: true,
    });

    return sendReminderById({
      businessId: params.businessId,
      reminderId: reminder.id,
      actorId: params.actorId,
      includePaymentLink: params.includePaymentLink,
    });
  }

  async function listReminders(
    businessId: string,
    status?: ReminderStatus,
  ): Promise<ReminderRow[]> {
    const values: unknown[] = [businessId];
    let statusClause = '';
    if (status) {
      values.push(status);
      statusClause = 'AND r.status = $2::public.reminder_status';
    }

    const res = await pool.query<ReminderRow>(
      `SELECT
         r.id,
         r.business_id,
         r.customer_id,
         c.name AS customer_name,
         c.phone AS customer_phone,
         r.reminder_type,
         r.scheduled_at::text AS scheduled_at,
         r.status,
         r.payment_request_id,
         pr.payment_url,
         r.approved_by,
         r.sent_at::text AS sent_at,
         r.cancelled_reason,
         r.created_at::text AS created_at
       FROM public.reminders r
       INNER JOIN public.customers c
         ON c.business_id = r.business_id
        AND c.id = r.customer_id
       LEFT JOIN public.payment_requests pr
         ON pr.business_id = r.business_id
        AND pr.id = r.payment_request_id
       WHERE r.business_id = $1
         ${statusClause}
       ORDER BY r.scheduled_at DESC, r.created_at DESC
       LIMIT 100`,
      values,
    );

    return res.rows;
  }

  async function runScheduledReminders(nowInput?: Date): Promise<{
    evaluated: number;
    sent: number;
    skipped: number;
    cancelled: number;
    failed: number;
  }> {
    const now = nowInput ?? nowFn();
    const nowIso = now.toISOString();
    let evaluated = 0;
    let sent = 0;
    let skipped = 0;
    let cancelled = 0;
    let failed = 0;

    // 1. Dispatch due pending/approved reminders already scheduled.
    const dueRes = await pool.query<{ id: string; business_id: string }>(
      `SELECT id, business_id
       FROM public.reminders
       WHERE status IN ('pending', 'approved')
         AND dispatch_started_at IS NULL
         AND scheduled_at <= $1
       ORDER BY scheduled_at ASC
       LIMIT 200`,
      [nowIso],
    );

    for (const row of dueRes.rows) {
      evaluated += 1;
      const result = await sendReminderById({
        businessId: row.business_id,
        reminderId: row.id,
        includePaymentLink: true,
        now,
      });
      if (result.status === 'sent') sent += 1;
      else if (result.status === 'cancelled') cancelled += 1;
      else if (result.status === 'failed') failed += 1;
      else skipped += 1;
    }

    // 2. Auto-reminders only for businesses that explicitly opted in (OFF by default).
    const settingsRes = await pool.query<BusinessReminderSettingsRow>(
      `SELECT
         s.business_id,
         s.auto_reminders_enabled,
         s.intervals_days,
         s.dedup_window_hours,
         s.updated_at::text AS updated_at
       FROM public.business_reminder_settings s
       INNER JOIN public.businesses b ON b.id = s.business_id
       WHERE s.auto_reminders_enabled = true
         AND b.status <> 'suspended'`,
    );

    for (const settings of settingsRes.rows) {
      const candidatesRes = await pool.query<{
        customer_id: string;
        days_since_last_credit: number;
      }>(
        `SELECT
           c.id AS customer_id,
           (
             ($2::timestamptz AT TIME ZONE 'Asia/Kolkata')::date -
             (MAX(t.created_at) AT TIME ZONE 'Asia/Kolkata')::date
           )::int AS days_since_last_credit
         FROM public.customers c
         INNER JOIN public.ledger_entries le
           ON le.business_id = c.business_id
          AND le.customer_id = c.id
         INNER JOIN public.transactions t
           ON t.business_id = c.business_id
          AND t.id = le.transaction_id
         LEFT JOIN public.customer_reminder_preferences pref
           ON pref.business_id = c.business_id
          AND pref.customer_id = c.id
         WHERE c.business_id = $1
           AND c.archived_at IS NULL
           AND c.phone IS NOT NULL
           AND COALESCE(pref.whatsapp_opt_in, true) = true
           AND t.transaction_type = 'CREDIT'
         GROUP BY c.id
         HAVING SUM(le.amount) > 0`,
        [settings.business_id, nowIso],
      );

      for (const candidate of candidatesRes.rows) {
        const matchedInterval = settings.intervals_days.find(
          (days) => candidate.days_since_last_credit === days,
        );
        if (matchedInterval === undefined) {
          continue;
        }

        evaluated += 1;
        const eligibility = await checkEligibility({
          businessId: settings.business_id,
          customerId: candidate.customer_id,
          now,
        });
        if (!eligibility.eligible) {
          skipped += 1;
          continue;
        }

        const reminderType = mapIntervalToReminderType(matchedInterval);
        const created = await createReminder({
          businessId: settings.business_id,
          customerId: candidate.customer_id,
          actorId: null,
          reminderType,
          scheduledAt: nowIso,
          approveImmediately: true,
          now,
        });

        const dispatch = await sendReminderById({
          businessId: settings.business_id,
          reminderId: created.id,
          includePaymentLink: true,
          now,
        });

        if (dispatch.status === 'sent') sent += 1;
        else if (dispatch.status === 'cancelled') cancelled += 1;
        else if (dispatch.status === 'failed') failed += 1;
        else skipped += 1;
      }
    }

    return {
      evaluated,
      sent,
      skipped,
      cancelled,
      failed,
    };
  }

  return {
    getSettings,
    updateSettings,
    checkEligibility,
    setCustomerOptIn,
    handleCustomerOptOutByPhone,
    createReminder,
    sendReminderById,
    createAndSendManualReminder,
    listReminders,
    runScheduledReminders,
    formatBalanceForReminder(amount: string): string {
      return formatPaiseToDecimal(parseDecimalToPaise(amount) ?? 0n);
    },
  };
}
