import pino, { type Logger } from 'pino';
import type { ApiEnv } from '../config/env.js';

export type { Logger };

export const LOG_REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-api-key"]',
  'serviceRoleKey',
  'SUPABASE_SERVICE_ROLE_KEY',
  'WHATSAPP_APP_SECRET',
  'WHATSAPP_ACCESS_TOKEN',
  'WHATSAPP_VERIFY_TOKEN',
  'GEMINI_API_KEY',
  'PAYMENT_WEBHOOK_SECRET',
  'INTERNAL_REMINDERS_TOKEN',
  'prompt',
  'transcript',
  'password',
  'token',
  'rawToken',
  'magicLinkUrl',
  'accessToken',
  'refreshToken',
  'jwt',
  'phone',
  'phoneNumber',
  'phone_e164',
  'sender_phone',
  'senderPhone',
  'recipient_id',
  'to',
  '*.serviceRoleKey',
  '*.SUPABASE_SERVICE_ROLE_KEY',
  '*.WHATSAPP_APP_SECRET',
  '*.WHATSAPP_ACCESS_TOKEN',
  '*.WHATSAPP_VERIFY_TOKEN',
  '*.GEMINI_API_KEY',
  '*.PAYMENT_WEBHOOK_SECRET',
  '*.INTERNAL_REMINDERS_TOKEN',
  '*.prompt',
  '*.transcript',
  '*.password',
  '*.token',
  '*.rawToken',
  '*.magicLinkUrl',
  '*.accessToken',
  '*.refreshToken',
  '*.jwt',
  '*.phone',
  '*.phoneNumber',
  '*.phone_e164',
  '*.sender_phone',
  '*.senderPhone',
  '*.recipient_id',
  '*.to',
];

export function createLogger(env: Pick<ApiEnv, 'LOG_LEVEL'>): Logger {
  return pino({
    level: env.LOG_LEVEL,
    redact: {
      paths: LOG_REDACT_PATHS,
      censor: '[REDACTED]',
    },
  });
}
