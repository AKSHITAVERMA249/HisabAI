import type { ApiEnv } from '../../config/env.js';
import type { Logger } from '../../lib/logger.js';

export interface WhatsAppButton {
  id: string;
  title: string;
}

export interface WhatsAppListRow {
  id: string;
  title: string;
  description?: string;
}

export interface WhatsAppListOptions {
  body: string;
  buttonText: string;
  sectionTitle: string;
  rows: WhatsAppListRow[];
}

export interface WhatsAppTemplateOptions {
  name: string;
  languageCode: string;
  components?: unknown[];
}

export interface WhatsAppClient {
  sendText(toPhoneE164: string, body: string): Promise<void>;
  sendButtons(toPhoneE164: string, body: string, buttons: WhatsAppButton[]): Promise<void>;
  sendList(toPhoneE164: string, options: WhatsAppListOptions): Promise<void>;
  sendTemplate(toPhoneE164: string, options: WhatsAppTemplateOptions): Promise<void>;
}

export interface WhatsAppClientDeps {
  env: Pick<
    ApiEnv,
    | 'WHATSAPP_ACCESS_TOKEN'
    | 'WHATSAPP_PHONE_NUMBER_ID'
    | 'WHATSAPP_API_VERSION'
    | 'WHATSAPP_API_BASE_URL'
  >;
  logger?: Logger;
  fetchImpl?: typeof fetch;
  retryDelaysMs?: number[];
}

function toMetaRecipientDigits(phoneE164: string): string {
  return phoneE164.replace(/\D/g, '');
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || (status >= 500 && status <= 599);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function createWhatsAppClient(deps: WhatsAppClientDeps): WhatsAppClient {
  const { env, logger } = deps;
  const fetchFn = deps.fetchImpl ?? fetch;
  const retryDelaysMs = deps.retryDelaysMs ?? [250, 750];
  const endpoint = `${env.WHATSAPP_API_BASE_URL}/${env.WHATSAPP_API_VERSION}/${env.WHATSAPP_PHONE_NUMBER_ID}/messages`;

  async function postPayload(payload: Record<string, unknown>): Promise<void> {
    const totalAttempts = retryDelaysMs.length + 1;

    for (let attempt = 0; attempt < totalAttempts; attempt += 1) {
      let lastError: unknown;
      let shouldRetry = false;
      let statusCode: number | undefined;

      try {
        const response = await fetchFn(endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${env.WHATSAPP_ACCESS_TOKEN}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(15_000),
        });

        if (response.ok) {
          return;
        }

        statusCode = response.status;
        shouldRetry = isRetryableStatus(response.status);
        lastError = new Error(`WhatsApp Cloud API returned HTTP ${response.status}`);
      } catch (err) {
        shouldRetry = true;
        lastError = err;
      }

      const hasMoreAttempts = attempt < totalAttempts - 1;
      if (shouldRetry && hasMoreAttempts) {
        const delayMs = retryDelaysMs[attempt] ?? 250;
        logger?.warn(
          { attempt: attempt + 1, statusCode, delayMs },
          'Retrying outbound WhatsApp API call',
        );
        await sleep(delayMs);
        continue;
      }

      logger?.error(
        { attempt: attempt + 1, statusCode, err: lastError },
        'Outbound WhatsApp API call failed',
      );
      throw lastError instanceof Error ? lastError : new Error('Outbound WhatsApp API call failed');
    }
  }

  return {
    async sendText(toPhoneE164: string, body: string): Promise<void> {
      await postPayload({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: toMetaRecipientDigits(toPhoneE164),
        type: 'text',
        text: {
          preview_url: false,
          body,
        },
      });
    },

    async sendButtons(toPhoneE164: string, body: string, buttons: WhatsAppButton[]): Promise<void> {
      if (buttons.length === 0 || buttons.length > 3) {
        throw new Error('WhatsApp interactive buttons support between 1 and 3 buttons');
      }

      await postPayload({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: toMetaRecipientDigits(toPhoneE164),
        type: 'interactive',
        interactive: {
          type: 'button',
          body: { text: body },
          action: {
            buttons: buttons.map((btn) => ({
              type: 'reply',
              reply: {
                id: btn.id,
                title: btn.title.slice(0, 20),
              },
            })),
          },
        },
      });
    },

    async sendList(toPhoneE164: string, options: WhatsAppListOptions): Promise<void> {
      if (options.rows.length === 0 || options.rows.length > 10) {
        throw new Error('WhatsApp interactive list supports between 1 and 10 rows');
      }

      await postPayload({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: toMetaRecipientDigits(toPhoneE164),
        type: 'interactive',
        interactive: {
          type: 'list',
          body: { text: options.body },
          action: {
            button: options.buttonText.slice(0, 20),
            sections: [
              {
                title: options.sectionTitle.slice(0, 24),
                rows: options.rows.map((row) => ({
                  id: row.id,
                  title: row.title.slice(0, 24),
                  ...(row.description ? { description: row.description.slice(0, 72) } : {}),
                })),
              },
            ],
          },
        },
      });
    },

    async sendTemplate(toPhoneE164: string, options: WhatsAppTemplateOptions): Promise<void> {
      await postPayload({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: toMetaRecipientDigits(toPhoneE164),
        type: 'template',
        template: {
          name: options.name,
          language: {
            code: options.languageCode,
          },
          ...(options.components ? { components: options.components } : {}),
        },
      });
    },
  };
}
