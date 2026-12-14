import { PositiveMoneyAmountSchema } from '@hisabai/shared';

export type ParsedWhatsAppCommand =
  | { type: 'MENU' }
  | { type: 'SWITCH_BUSINESS' }
  | { type: 'DAILY_SUMMARY' }
  | { type: 'BALANCE'; query: string }
  | { type: 'CREDIT'; customerQuery: string; amount: string }
  | { type: 'PAYMENT'; customerQuery: string; amount: string }
  | { type: 'UNKNOWN' };

function parseValidAmount(raw: string): string | null {
  const parsed = PositiveMoneyAmountSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

function parseNameAndAmount(rest: string): { customerQuery: string; amount: string } | null {
  const trimmed = rest.trim();
  if (!trimmed) {
    return null;
  }

  // Pattern 1: "<naam> <amount>" (primary spec syntax)
  const nameThenAmount = /^(.+?)\s+(\d+(?:\.\d{1,2})?)$/.exec(trimmed);
  if (nameThenAmount?.[1] && nameThenAmount[2]) {
    const amount = parseValidAmount(nameThenAmount[2]);
    if (amount) {
      return {
        customerQuery: nameThenAmount[1].trim(),
        amount,
      };
    }
  }

  // Pattern 2: "<amount> <naam>" convenience tolerance
  const amountThenName = /^(\d+(?:\.\d{1,2})?)\s+(.+)$/.exec(trimmed);
  if (amountThenName?.[1] && amountThenName[2]) {
    const amount = parseValidAmount(amountThenName[1]);
    if (amount) {
      return {
        customerQuery: amountThenName[2].trim(),
        amount,
      };
    }
  }

  return null;
}

export function parseWhatsAppCommand(rawText: string): ParsedWhatsAppCommand {
  const text = rawText.trim();
  if (!text) {
    return { type: 'UNKNOWN' };
  }

  if (/^(menu|help|madad|start|hi|hello|namaste|namaskar)$/i.test(text)) {
    return { type: 'MENU' };
  }

  if (/^(business\s*badlo|switch\s*business|change\s*business)$/i.test(text)) {
    return { type: 'SWITCH_BUSINESS' };
  }

  if (/^(hisab|hisaab|aaj\s+ka\s+hisab|aaj\s+ka\s+hisaab)$/i.test(text)) {
    return { type: 'DAILY_SUMMARY' };
  }

  const balanceMatch = /^balance\s+(.+)$/i.exec(text);
  if (balanceMatch?.[1]) {
    return { type: 'BALANCE', query: balanceMatch[1].trim() };
  }

  const creditMatch = /^udha{1,2}r\s+(.+)$/i.exec(text);
  if (creditMatch?.[1]) {
    const parsed = parseNameAndAmount(creditMatch[1]);
    return parsed
      ? { type: 'CREDIT', customerQuery: parsed.customerQuery, amount: parsed.amount }
      : { type: 'UNKNOWN' };
  }

  const paymentMatch = /^jama\s+(.+)$/i.exec(text);
  if (paymentMatch?.[1]) {
    const parsed = parseNameAndAmount(paymentMatch[1]);
    return parsed
      ? { type: 'PAYMENT', customerQuery: parsed.customerQuery, amount: parsed.amount }
      : { type: 'UNKNOWN' };
  }

  return { type: 'UNKNOWN' };
}
