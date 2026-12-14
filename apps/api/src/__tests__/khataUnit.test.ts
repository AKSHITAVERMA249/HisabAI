import { describe, expect, it } from 'vitest';
import {
  CreateTransactionBodySchema,
  CustomerPhoneSchema,
  formatPaiseToDecimal,
  parseDecimalToPaise,
} from '@hisabai/shared';
import {
  getIstDateString,
  getIstDayRangeUtc,
  normalizeCustomerName,
  scoreCustomerMatch,
} from '../modules/khata/normalize.js';

describe('khata normalization, money precision & Asia/Kolkata date helpers', () => {
  it('normalizes Hindi/Hinglish customer names and strips honorifics', () => {
    expect(normalizeCustomerName('  Shri. Ramesh   Ji ')).toBe('ramesh');
    expect(normalizeCustomerName('Suresh Bhai Kirana')).toBe('suresh kirana');
    expect(normalizeCustomerName('Meena Didi')).toBe('meena');
    expect(normalizeCustomerName('Bhai')).toBe('bhai');

    expect(scoreCustomerMatch('ramesh', normalizeCustomerName('Ramesh Ji'))).toBe(0);
    expect(scoreCustomerMatch('ramesh kumar', normalizeCustomerName('Ramesh'))).toBe(1);
    expect(scoreCustomerMatch('ramesh', normalizeCustomerName('Rames'))).not.toBeNull();
  });

  it('parses exact decimal money without floats and rejects >2 decimals or invalid amounts', () => {
    expect(parseDecimalToPaise('500')).toBe(50000n);
    expect(parseDecimalToPaise('500.5')).toBe(50050n);
    expect(parseDecimalToPaise(300.25)).toBe(30025n);
    expect(parseDecimalToPaise('-125.50', { allowNegative: true })).toBe(-12550n);
    expect(formatPaiseToDecimal(-12550n)).toBe('-125.50');

    expect(parseDecimalToPaise('10.123')).toBeNull();
    expect(parseDecimalToPaise(10.123)).toBeNull();

    expect(() =>
      CreateTransactionBodySchema.parse({
        customer_id: '11111111-1111-4111-8111-111111111111',
        transaction_type: 'CREDIT',
        amount: '100.123',
        idempotency_key: 'k1',
      }),
    ).toThrow();

    expect(() =>
      CreateTransactionBodySchema.parse({
        customer_id: '11111111-1111-4111-8111-111111111111',
        transaction_type: 'ADJUSTMENT',
        amount: '-50.00',
        idempotency_key: 'k2',
      }),
    ).toThrow(/description|reason/i);

    const validAdj = CreateTransactionBodySchema.parse({
      customer_id: '11111111-1111-4111-8111-111111111111',
      transaction_type: 'ADJUSTMENT',
      amount: '-50.5',
      description: 'Round-off discount',
      idempotency_key: 'k3',
    });
    expect(validAdj.amount).toBe('-50.50');
  });

  it('normalizes 10-digit Indian mobile numbers to E.164', () => {
    expect(CustomerPhoneSchema.parse('9876543210')).toBe('+919876543210');
    expect(CustomerPhoneSchema.parse('+91 98765-43210')).toBe('+919876543210');
  });

  it('computes Asia/Kolkata day boundaries accurately around midnight IST', () => {
    // 18:15 UTC == 23:45 IST (same calendar day)
    expect(getIstDateString(new Date('2026-12-14T18:15:00.000Z'))).toBe('2026-12-14');
    // 18:45 UTC == 00:15 IST (next calendar day in IST, still Dec 14 in UTC)
    expect(getIstDateString(new Date('2026-12-14T18:45:00.000Z'))).toBe('2026-12-15');

    expect(getIstDayRangeUtc('2026-12-15')).toEqual({
      startUtc: '2026-12-14T18:30:00.000Z',
      endUtc: '2026-12-15T18:30:00.000Z',
    });
  });
});
