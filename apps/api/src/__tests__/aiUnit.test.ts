import { describe, expect, it, vi } from 'vitest';
import { IntentResultSchema } from '@hisabai/shared';
import { createLogger } from '../lib/logger.js';
import { runWithAIBusinessContext, type createAILogService } from '../modules/ai/aiLogService.js';
import { createGeminiProvider } from '../modules/ai/geminiProvider.js';
import { normalizeDevanagariDigits, parseHindiNumberWords } from '../modules/ai/hindiNumbers.js';
import { createWhatsAppMediaClient } from '../modules/whatsapp/mediaClient.js';

describe('GeminiProvider, Hindi numbers & WhatsApp media client unit tests', () => {
  it('normalizes Devanagari digits and parses Hindi/Hinglish number words', () => {
    expect(normalizeDevanagariDigits('रमेश को ५०० उधार')).toBe('रमेश को 500 उधार');
    expect(parseHindiNumberWords('paanch sau')).toBe(500);
    expect(parseHindiNumberWords('dhai hazaar')).toBe(2500);
    expect(parseHindiNumberWords('do hazaar paanch sau')).toBe(2500);
    expect(parseHindiNumberWords('dedh sau')).toBe(150);
    expect(parseHindiNumberWords('ek lakh')).toBe(100000);
    expect(parseHindiNumberWords('sawa sau')).toBe(125);
    expect(parseHindiNumberWords('saadhe teen sau')).toBe(350);
    expect(parseHindiNumberWords('Ramesh ko udhaar likho')).toBeNull();
  });

  it('strips unexpected tenant/ID fields from AI output and passes only message + customerNames to Gemini', async () => {
    const recordedLogs: Array<Parameters<ReturnType<typeof createAILogService>['record']>[0]> = [];
    let capturedRequestBody: Record<string, unknown> | undefined;

    const mockFetch: typeof fetch = vi.fn(async (_url, init) => {
      capturedRequestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      intent: 'add_transaction',
                      customer_name: 'Ramesh',
                      amount: 500,
                      transaction_type: 'CREDIT',
                      currency: 'INR',
                      confidence: 0.93,
                      requires_confirmation: true,
                      business_id: 'evil-injected-biz-id',
                      customer_id: 'evil-injected-cust-id',
                    }),
                  },
                ],
              },
            },
          ],
          usageMetadata: {
            promptTokenCount: 120,
            candidatesTokenCount: 35,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const provider = createGeminiProvider({
      env: {
        GEMINI_API_KEY: 'test-gemini-key',
        GEMINI_MODEL: 'gemini-2.5-flash',
        GEMINI_API_BASE_URL: 'https://generativelanguage.googleapis.com',
      },
      aiLogService: {
        async record(entry) {
          recordedLogs.push(entry);
        },
      },
      logger: createLogger({ LOG_LEVEL: 'silent' }),
      fetchImpl: mockFetch,
    });

    const bizId = '11111111-1111-4111-8111-111111111111';
    const result = await runWithAIBusinessContext(bizId, () =>
      provider.extractIntent(
        { message: 'Ramesh ko paanch sau udhaar likh do' },
        { customerNames: ['Ramesh', 'Suresh'] },
      ),
    );

    expect(result.intent).toBe('add_transaction');
    expect('business_id' in result).toBe(false);
    expect('customer_id' in result).toBe(false);

    // Ensure prompt context contains ONLY message & candidate customer names (no IDs/balances)
    const serializedReq = JSON.stringify(capturedRequestBody);
    expect(serializedReq).toContain('Ramesh');
    expect(serializedReq).toContain('Suresh');
    expect(serializedReq).not.toContain(bizId);

    // Verify token usage logged
    expect(recordedLogs.length).toBe(1);
    expect(recordedLogs[0]?.businessId).toBe(bizId);
    expect(recordedLogs[0]?.status).toBe('success');
    expect(recordedLogs[0]?.inputTokens).toBe(120);
    expect(recordedLogs[0]?.outputTokens).toBe(35);
  });

  it('retries once on invalid Gemini JSON/schema output and falls back cleanly on double failure', async () => {
    const recordedStatuses: string[] = [];
    let attempt = 0;

    const retrySucceedsFetch: typeof fetch = vi.fn(async () => {
      attempt += 1;
      if (attempt === 1) {
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: '{not-valid-json' }] } }],
            usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 10 },
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      intent: 'check_balance',
                      customer_name: 'Ramesh',
                      confidence: 0.91,
                    }),
                  },
                ],
              },
            },
          ],
          usageMetadata: { promptTokenCount: 60, candidatesTokenCount: 20 },
        }),
        { status: 200 },
      );
    });

    const providerRetry = createGeminiProvider({
      env: {
        GEMINI_API_KEY: 'test-gemini-key',
        GEMINI_MODEL: 'gemini-2.5-flash',
        GEMINI_API_BASE_URL: 'https://generativelanguage.googleapis.com',
      },
      aiLogService: {
        async record(entry) {
          recordedStatuses.push(entry.status);
        },
      },
      logger: createLogger({ LOG_LEVEL: 'silent' }),
      fetchImpl: retrySucceedsFetch,
    });

    const retried = await runWithAIBusinessContext('11111111-1111-4111-8111-111111111111', () =>
      providerRetry.extractIntent({ message: 'Ramesh ka balance' }, { customerNames: ['Ramesh'] }),
    );
    expect(retried.intent).toBe('check_balance');
    expect(recordedStatuses).toEqual(['retry_success']);

    // Double invalid -> friendly unknown fallback
    const alwaysInvalidFetch: typeof fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: '{"intent":"bogus_intent"}' }] } }],
          }),
          { status: 200 },
        ),
    );

    const providerFail = createGeminiProvider({
      env: {
        GEMINI_API_KEY: 'test-gemini-key',
        GEMINI_MODEL: 'gemini-2.5-flash',
        GEMINI_API_BASE_URL: 'https://generativelanguage.googleapis.com',
      },
      aiLogService: {
        async record(entry) {
          recordedStatuses.push(entry.status);
        },
      },
      logger: createLogger({ LOG_LEVEL: 'silent' }),
      fetchImpl: alwaysInvalidFetch,
    });

    const fallback = await runWithAIBusinessContext('11111111-1111-4111-8111-111111111111', () =>
      providerFail.extractIntent({ message: 'abc' }, { customerNames: [] }),
    );
    expect(IntentResultSchema.parse(fallback).intent).toBe('unknown');
    expect(recordedStatuses).toEqual(['retry_success', 'validation_failed']);
  });

  it('transcribes audio via Gemini and downloads Meta audio via WhatsAppMediaClient', async () => {
    const mediaFetch: typeof fetch = vi.fn(async (url) => {
      const urlStr = String(url);
      if (urlStr.includes('/media-123')) {
        return new Response(
          JSON.stringify({
            url: 'https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=123',
            mime_type: 'audio/ogg; codecs=opus',
          }),
          { status: 200 },
        );
      }
      return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
    });

    const mediaClient = createWhatsAppMediaClient({
      env: {
        WHATSAPP_ACCESS_TOKEN: 'wa-token',
        WHATSAPP_API_VERSION: 'v21.0',
        WHATSAPP_API_BASE_URL: 'https://graph.facebook.com',
      },
      fetchImpl: mediaFetch,
    });

    const downloaded = await mediaClient.downloadMedia('media-123');
    expect(downloaded.mimeType).toBe('audio/ogg');
    expect(downloaded.buffer.length).toBe(4);

    const geminiAudioFetch: typeof fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [{ text: 'Ramesh ko paanch sau udhaar likh do' }],
                },
              },
            ],
            usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 12 },
          }),
          { status: 200 },
        ),
    );

    const provider = createGeminiProvider({
      env: {
        GEMINI_API_KEY: 'test-gemini-key',
        GEMINI_MODEL: 'gemini-2.5-flash',
        GEMINI_API_BASE_URL: 'https://generativelanguage.googleapis.com',
      },
      fetchImpl: geminiAudioFetch,
    });

    const transcript = await provider.transcribe({
      audioBuffer: downloaded.buffer,
      mimeType: downloaded.mimeType,
    });
    expect(transcript).toBe('Ramesh ko paanch sau udhaar likh do');
  });

  it('extracts structured khata entries from image via GeminiProvider without leaking tenant IDs', async () => {
    const logged: Array<{ intent: string | null; status: string }> = [];
    let capturedBody: Record<string, unknown> | undefined;

    const imageFetch: typeof fetch = vi.fn(async (_url, init) => {
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      entries: [
                        {
                          customer_name: 'Ramesh',
                          amount: 500,
                          transaction_type: 'CREDIT',
                          description: 'Chini 2kg',
                        },
                        {
                          customer_name: 'Suresh',
                          amount: 300,
                          transaction_type: 'PAYMENT',
                          description: null,
                        },
                      ],
                      confidence: 0.92,
                    }),
                  },
                ],
              },
            },
          ],
          usageMetadata: { promptTokenCount: 310, candidatesTokenCount: 48 },
        }),
        { status: 200 },
      );
    });

    const provider = createGeminiProvider({
      env: {
        GEMINI_API_KEY: 'test-gemini-key',
        GEMINI_MODEL: 'gemini-2.5-flash',
        GEMINI_API_BASE_URL: 'https://generativelanguage.googleapis.com',
      },
      aiLogService: {
        async record(entry) {
          logged.push({ intent: entry.intent, status: entry.status });
        },
      },
      fetchImpl: imageFetch,
    });

    const bizId = '22222222-2222-4222-8222-222222222222';
    const result = await runWithAIBusinessContext(bizId, () =>
      provider.extractFromImage!(
        {
          imageBuffer: Buffer.from('fake-jpeg-bytes'),
          mimeType: 'image/jpeg',
          caption: 'Aaj ka register',
        },
        { customerNames: ['Ramesh', 'Suresh'] },
      ),
    );

    expect(result.entries).toHaveLength(2);
    expect(result.entries[0]).toMatchObject({
      customer_name: 'Ramesh',
      amount: 500,
      transaction_type: 'CREDIT',
    });
    expect(JSON.stringify(capturedBody)).not.toContain(bizId);
    expect(JSON.stringify(capturedBody)).toContain('image/jpeg');
    expect(logged).toEqual([{ intent: 'photo_extract', status: 'success' }]);
  });
});
