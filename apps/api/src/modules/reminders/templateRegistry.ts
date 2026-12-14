import { AppError } from '../../middleware/errorHandler.js';
import type { DbPoolLike } from '../../services/auditLog.js';
import type { WhatsAppTemplateOptions } from '../whatsapp/whatsappClient.js';

export interface ApprovedTemplateDefinition {
  name: string;
  languageCode: string;
  category: 'UTILITY';
  approved: boolean;
  paramNames: readonly string[];
}

export const TEMPLATE_PAYMENT_REMINDER = 'khata_payment_reminder_v1';
export const TEMPLATE_BALANCE_REMINDER = 'khata_balance_reminder_v1';

const APPROVED_TEMPLATES: Record<string, ApprovedTemplateDefinition> = {
  [TEMPLATE_PAYMENT_REMINDER]: {
    name: TEMPLATE_PAYMENT_REMINDER,
    languageCode: 'hi',
    category: 'UTILITY',
    approved: true,
    paramNames: ['customer_name', 'business_name', 'amount_formatted', 'payment_url'],
  },
  [TEMPLATE_BALANCE_REMINDER]: {
    name: TEMPLATE_BALANCE_REMINDER,
    languageCode: 'hi',
    category: 'UTILITY',
    approved: true,
    paramNames: ['customer_name', 'business_name', 'amount_formatted'],
  },
};

export function listApprovedTemplates(): ApprovedTemplateDefinition[] {
  return Object.values(APPROVED_TEMPLATES).map((tpl) => ({
    ...tpl,
    paramNames: [...tpl.paramNames],
  }));
}

export function getApprovedTemplate(templateName: string): ApprovedTemplateDefinition {
  const tpl = APPROVED_TEMPLATES[templateName];
  if (!tpl || !tpl.approved) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `Template "${templateName}" is not in the approved WhatsApp template registry`,
    );
  }
  return tpl;
}

export function buildApprovedTemplatePayload(
  templateName: string,
  params: Record<string, string>,
): WhatsAppTemplateOptions {
  const tpl = getApprovedTemplate(templateName);
  const bodyParameters = tpl.paramNames.map((paramName) => {
    const value = params[paramName]?.trim();
    if (!value) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `Missing required template parameter "${paramName}" for ${templateName}`,
      );
    }
    return {
      type: 'text',
      text: value,
    };
  });

  return {
    name: tpl.name,
    languageCode: tpl.languageCode,
    components: [
      {
        type: 'body',
        parameters: bodyParameters,
      },
    ],
  };
}

/**
 * Checks whether the recipient messaged this WhatsApp number within the last 24 hours.
 * Outside the 24h customer-service window, Meta requires approved utility templates only.
 */
export async function isWithin24hServiceWindow(
  pool: DbPoolLike,
  phoneE164: string,
  now: Date = new Date(),
): Promise<boolean> {
  const res = await pool.query<{ recent: boolean }>(
    `SELECT EXISTS (
       SELECT 1
       FROM public.whatsapp_messages
       WHERE sender_phone = $1
         AND created_at >= ($2::timestamptz - interval '24 hours')
     ) AS recent`,
    [phoneE164, now.toISOString()],
  );
  return Boolean(res.rows[0]?.recent);
}
