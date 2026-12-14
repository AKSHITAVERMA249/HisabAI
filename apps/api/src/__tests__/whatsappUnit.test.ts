import { describe, expect, it, vi } from 'vitest';
import { createLogger } from '../lib/logger.js';
import { parseWhatsAppCommand } from '../modules/whatsapp/commandRouter.js';
import { formatInrAmount } from '../modules/whatsapp/formatter.js';
import { computeMetaSignature, verifyMetaSignature } from '../modules/whatsapp/signature.js';
import { createWhatsAppClient } from '../modules/whatsapp/whatsappClient.js';

describe('WhatsApp signature, formatter, command router & outbound client unit tests', () => {
  it('verifies X-Hub-Signature-256 against raw body and rejects tampered/missing signatures', () => {
    const secret = 'my-whatsapp-app-secret';
    const rawBody = Buffer.from('{"entry":[{"id":"1"}]}', 'utf8');
    const validSig = computeMetaSignature(rawBody, secret);

    expect(verifyMetaSignature(rawBody, validSig, secret)).toBe(true);
    expect(
      verifyMetaSignature(Buffer.from('{"entry":[{"id":"2"}]}', 'utf8'), validSig, secret),
    ).toBe(false);
    expect(verifyMetaSignature(rawBody, undefined, secret)).toBe(false);
    expect(verifyMetaSignature(rawBody, 'sha256=nothex', secret)).toBe(false);
    expect(verifyMetaSignature(rawBody, validSig, 'wrong-secret')).toBe(false);
  });

  it('formats INR amounts with Indian grouping', () => {
    expect(formatInrAmount('1500.00')).toBe('₹1,500');
    expect(formatInrAmount('150000.00')).toBe('₹1,50,000');
    expect(formatInrAmount('42.50')).toBe('₹42.50');
    expect(formatInrAmount('-200.00')).toBe('-₹200');
  });

  it('parses temporary deterministic commands cleanly', () => {
    expect(parseWhatsAppCommand('menu')).toEqual({ type: 'MENU' });
    expect(parseWhatsAppCommand('hisab')).toEqual({ type: 'DAILY_SUMMARY' });
    expect(parseWhatsAppCommand('  Aaj ka Hisab  ')).toEqual({ type: 'DAILY_SUMMARY' });
    expect(parseWhatsAppCommand('balance Ramesh Ji')).toEqual({
      type: 'BALANCE',
      query: 'Ramesh Ji',
    });
    expect(parseWhatsAppCommand('udhaar Ramesh 500')).toEqual({
      type: 'CREDIT',
      customerQuery: 'Ramesh',
      amount: '500.00',
    });
    expect(parseWhatsAppCommand('jama Ramesh Kumar 300.5')).toEqual({
      type: 'PAYMENT',
      customerQuery: 'Ramesh Kumar',
      amount: '300.50',
    });
    expect(parseWhatsAppCommand('business badlo')).toEqual({ type: 'SWITCH_BUSINESS' });
    expect(parseWhatsAppCommand('kal ka mausam')).toEqual({ type: 'UNKNOWN' });
  });

  it('enforces max 3 buttons and retries outbound requests on 5xx and 429', async () => {
    const logger = createLogger({ LOG_LEVEL: 'silent' });
    let callCount = 0;

    const mockFetch: typeof fetch = vi.fn(async () => {
      callCount += 1;
      if (callCount === 1) {
        return new Response('rate limit', { status: 429 });
      }
      if (callCount === 2) {
        return new Response('server error', { status: 502 });
      }
      return new Response(JSON.stringify({ messages: [{ id: 'wamid.out.1' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const client = createWhatsAppClient({
      env: {
        WHATSAPP_ACCESS_TOKEN: 'test-token',
        WHATSAPP_PHONE_NUMBER_ID: '123456',
        WHATSAPP_API_VERSION: 'v21.0',
        WHATSAPP_API_BASE_URL: 'https://graph.facebook.com',
      },
      logger,
      fetchImpl: mockFetch,
      retryDelaysMs: [1, 1],
    });

    await client.sendText('+919876543210', 'Namaste');
    expect(callCount).toBe(3);

    await client.sendButtons('+919876543210', 'Confirm?', [
      { id: 'confirm_yes', title: 'Haan' },
      { id: 'confirm_no', title: 'Nahi' },
    ]);
    expect(callCount).toBe(4);

    await expect(
      client.sendButtons('+919876543210', 'Too many', [
        { id: '1', title: 'A' },
        { id: '2', title: 'B' },
        { id: '3', title: 'C' },
        { id: '4', title: 'D' },
      ]),
    ).rejects.toThrow(/between 1 and 3 buttons/i);

    await client.sendList('+919876543210', {
      body: 'Choose',
      buttonText: 'Pick',
      sectionTitle: 'Options',
      rows: [{ id: 'r1', title: 'Row 1' }],
    });

    await client.sendTemplate('+919876543210', {
      name: 'hello_world',
      languageCode: 'en_US',
    });

    expect(callCount).toBe(6);
  });
});
