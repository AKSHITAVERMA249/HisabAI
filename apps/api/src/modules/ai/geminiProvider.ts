import {
  IntentResultSchema,
  PhotoKhataResultSchema,
  SalesAnalysisAIResultSchema,
  type IntentResult,
  type PhotoKhataResult,
  type SalesAnalysisAIResult,
} from '@hisabai/shared';
import type { ApiEnv } from '../../config/env.js';
import type { Logger } from '../../lib/logger.js';
import {
  createAILogService,
  getActiveAIBusinessId,
  type AIProcessingLogStatus,
} from './aiLogService.js';
import {
  IMAGE_EXTRACT_SYSTEM_PROMPT_V1,
  INTENT_PROMPT_VERSION,
  INTENT_SYSTEM_PROMPT_V1,
  SALES_ANALYSIS_SYSTEM_PROMPT_V1,
  TRANSCRIBE_SYSTEM_PROMPT_V1,
} from './prompts/intent-v1.js';
import type {
  AIProvider,
  AnalyzeBusinessSalesInput,
  ExtractFromImageInput,
  ExtractIntentContext,
  ExtractIntentInput,
  TranscribeAudioInput,
} from './types.js';

export interface GeminiProviderDeps {
  env: Pick<ApiEnv, 'GEMINI_API_KEY' | 'GEMINI_MODEL' | 'GEMINI_API_BASE_URL'>;
  aiLogService?: ReturnType<typeof createAILogService>;
  logger?: Logger;
  fetchImpl?: typeof fetch;
}

interface GeminiGenerateResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{
        text?: string;
      }>;
    };
  }>;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    totalTokenCount?: number;
  };
}

const GEMINI_INTENT_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    intent: {
      type: 'STRING',
      enum: [
        'add_customer',
        'update_customer',
        'add_transaction',
        'record_payment',
        'check_balance',
        'get_history',
        'get_daily_summary',
        'send_reminder',
        'switch_business',
        'add_milk_record',
        'get_milk_summary',
        'open_dashboard',
        'get_sales_insights',
        'unknown',
      ],
    },
    customer_name: { type: 'STRING', nullable: true },
    new_name: { type: 'STRING', nullable: true },
    phone: { type: 'STRING', nullable: true },
    business_name: { type: 'STRING', nullable: true },
    amount: { type: 'NUMBER', nullable: true },
    quantity_litres: { type: 'NUMBER', nullable: true },
    session: { type: 'STRING', enum: ['morning', 'evening'], nullable: true },
    fat: { type: 'NUMBER', nullable: true },
    snf: { type: 'NUMBER', nullable: true },
    record_date: { type: 'STRING', nullable: true },
    entries: {
      type: 'ARRAY',
      nullable: true,
      items: {
        type: 'OBJECT',
        properties: {
          customer_name: { type: 'STRING', nullable: true },
          amount: { type: 'NUMBER', nullable: true },
          transaction_type: { type: 'STRING', enum: ['CREDIT', 'PAYMENT', 'SALE'], nullable: true },
          description: { type: 'STRING', nullable: true },
          quantity_litres: { type: 'NUMBER', nullable: true },
          session: { type: 'STRING', enum: ['morning', 'evening'], nullable: true },
          fat: { type: 'NUMBER', nullable: true },
          snf: { type: 'NUMBER', nullable: true },
          record_date: { type: 'STRING', nullable: true },
        },
      },
    },
    transaction_type: { type: 'STRING', enum: ['CREDIT', 'SALE', 'ADJUSTMENT'], nullable: true },
    currency: { type: 'STRING', nullable: true },
    description: { type: 'STRING', nullable: true },
    date: { type: 'STRING', nullable: true },
    date_from: { type: 'STRING', nullable: true },
    date_to: { type: 'STRING', nullable: true },
    period: { type: 'STRING', enum: ['7d', '30d', '90d'], nullable: true },
    focus: { type: 'STRING', enum: ['overall', 'products', 'growth'], nullable: true },
    confidence: { type: 'NUMBER' },
    requires_confirmation: { type: 'BOOLEAN', nullable: true },
    missing_fields: {
      type: 'ARRAY',
      items: { type: 'STRING' },
      nullable: true,
    },
    clarification_question: { type: 'STRING', nullable: true },
  },
  required: ['intent', 'confidence'],
};

const GEMINI_IMAGE_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    entries: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          customer_name: { type: 'STRING', nullable: true },
          amount: { type: 'NUMBER', nullable: true },
          transaction_type: { type: 'STRING', enum: ['CREDIT', 'PAYMENT', 'SALE'] },
          description: { type: 'STRING', nullable: true },
        },
        required: ['transaction_type'],
      },
    },
    confidence: { type: 'NUMBER' },
    clarification_question: { type: 'STRING', nullable: true },
  },
  required: ['entries', 'confidence'],
};

const GEMINI_SALES_ANALYSIS_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    summary_headline: { type: 'STRING' },
    top_products: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          product_name: { type: 'STRING' },
          mention_count: { type: 'INTEGER' },
          demand_level: { type: 'STRING', enum: ['high', 'medium', 'emerging'] },
          approx_sales_note: { type: 'STRING' },
        },
        required: ['product_name', 'mention_count', 'demand_level', 'approx_sales_note'],
      },
    },
    demand_trend_note: { type: 'STRING' },
    sales_improvement_tips: {
      type: 'ARRAY',
      items: { type: 'STRING' },
    },
    khata_health_note: { type: 'STRING' },
    data_quality_note: { type: 'STRING', nullable: true },
  },
  required: [
    'summary_headline',
    'top_products',
    'demand_trend_note',
    'sales_improvement_tips',
    'khata_health_note',
  ],
};

function stripNullOptionalFields(raw: unknown): unknown {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return raw;
  }
  const record = raw as Record<string, unknown>;
  const cleaned: Record<string, unknown> = { ...record };

  if (cleaned['transaction_type'] === null) {
    delete cleaned['transaction_type'];
  }
  if (cleaned['currency'] === null) {
    delete cleaned['currency'];
  }
  if (cleaned['requires_confirmation'] === null) {
    delete cleaned['requires_confirmation'];
  }
  if (cleaned['missing_fields'] === null) {
    delete cleaned['missing_fields'];
  }
  if (cleaned['entries'] === null) {
    delete cleaned['entries'];
  }

  return cleaned;
}

export function createGeminiProvider(deps: GeminiProviderDeps): AIProvider {
  const { env, aiLogService, logger } = deps;
  const fetchFn = deps.fetchImpl ?? fetch;
  const endpoint = `${env.GEMINI_API_BASE_URL}/v1beta/models/${env.GEMINI_MODEL}:generateContent`;

  async function callGemini(body: Record<string, unknown>): Promise<{
    text: string;
    inputTokens: number | null;
    outputTokens: number | null;
  }> {
    const response = await fetchFn(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': env.GEMINI_API_KEY,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });

    if (!response.ok) {
      throw new Error(`Gemini API returned HTTP ${response.status}`);
    }

    const payload = (await response.json()) as GeminiGenerateResponse;
    const text =
      payload.candidates?.[0]?.content?.parts
        ?.map((part) => part.text ?? '')
        .join('')
        .trim() ?? '';

    if (!text) {
      throw new Error('Gemini API returned empty content');
    }

    return {
      text,
      inputTokens: payload.usageMetadata?.promptTokenCount ?? null,
      outputTokens: payload.usageMetadata?.candidatesTokenCount ?? null,
    };
  }

  async function logCall(params: {
    intent: string | null;
    inputTokens: number | null;
    outputTokens: number | null;
    status: AIProcessingLogStatus;
    latencyMs: number;
  }): Promise<void> {
    const businessId = getActiveAIBusinessId();
    if (!businessId || !aiLogService) {
      return;
    }

    await aiLogService.record({
      businessId,
      intent: params.intent,
      model: `${env.GEMINI_MODEL}@${INTENT_PROMPT_VERSION}`,
      inputTokens: params.inputTokens,
      outputTokens: params.outputTokens,
      status: params.status,
      latencyMs: params.latencyMs,
    });
  }

  function buildIntentRequestBody(
    input: ExtractIntentInput,
    context: ExtractIntentContext,
    retryHint?: string,
  ): Record<string, unknown> {
    // Strictly pass ONLY the message and candidate customer names for this business.
    // Never pass IDs, balances, business_id, or other tenants' data.
    const userPayload = JSON.stringify({
      message: input.message,
      is_voice_transcript: Boolean(input.isVoiceTranscript),
      candidate_customer_names: context.customerNames,
      ...(retryHint ? { validation_retry_note: retryHint } : {}),
    });

    return {
      systemInstruction: {
        parts: [{ text: INTENT_SYSTEM_PROMPT_V1 }],
      },
      contents: [
        {
          role: 'user',
          parts: [{ text: userPayload }],
        },
      ],
      generationConfig: {
        temperature: 0.1,
        responseMimeType: 'application/json',
        responseSchema: GEMINI_INTENT_RESPONSE_SCHEMA,
      },
    };
  }

  function buildImageRequestBody(
    input: ExtractFromImageInput,
    context: ExtractIntentContext,
    retryHint?: string,
  ): Record<string, unknown> {
    const contextText = JSON.stringify({
      caption: input.caption ?? null,
      candidate_customer_names: context.customerNames,
      ...(retryHint ? { validation_retry_note: retryHint } : {}),
    });

    return {
      systemInstruction: {
        parts: [{ text: IMAGE_EXTRACT_SYSTEM_PROMPT_V1 }],
      },
      contents: [
        {
          role: 'user',
          parts: [
            {
              inlineData: {
                mimeType: input.mimeType,
                data: input.imageBuffer.toString('base64'),
              },
            },
            { text: contextText },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.1,
        responseMimeType: 'application/json',
        responseSchema: GEMINI_IMAGE_RESPONSE_SCHEMA,
      },
    };
  }

  return {
    async extractIntent(
      input: ExtractIntentInput,
      context: ExtractIntentContext,
    ): Promise<IntentResult> {
      const startedAt = performance.now();
      let totalInputTokens = 0;
      let totalOutputTokens = 0;
      let hasTokenData = false;

      try {
        const first = await callGemini(buildIntentRequestBody(input, context));
        if (first.inputTokens !== null) {
          totalInputTokens += first.inputTokens;
          hasTokenData = true;
        }
        if (first.outputTokens !== null) {
          totalOutputTokens += first.outputTokens;
          hasTokenData = true;
        }

        try {
          const parsedJson = stripNullOptionalFields(JSON.parse(first.text));
          const validated = IntentResultSchema.parse(parsedJson);
          await logCall({
            intent: validated.intent,
            inputTokens: hasTokenData ? totalInputTokens : null,
            outputTokens: hasTokenData ? totalOutputTokens : null,
            status: 'success',
            latencyMs: performance.now() - startedAt,
          });
          return validated;
        } catch (firstParseErr) {
          logger?.warn(
            { err: firstParseErr },
            'Gemini intent output failed validation; retrying once',
          );

          const retry = await callGemini(
            buildIntentRequestBody(
              input,
              context,
              'Previous JSON output failed schema validation. Return strict valid JSON matching the schema only.',
            ),
          );
          if (retry.inputTokens !== null) {
            totalInputTokens += retry.inputTokens;
            hasTokenData = true;
          }
          if (retry.outputTokens !== null) {
            totalOutputTokens += retry.outputTokens;
            hasTokenData = true;
          }

          try {
            const retryJson = stripNullOptionalFields(JSON.parse(retry.text));
            const retryValidated = IntentResultSchema.parse(retryJson);
            await logCall({
              intent: retryValidated.intent,
              inputTokens: hasTokenData ? totalInputTokens : null,
              outputTokens: hasTokenData ? totalOutputTokens : null,
              status: 'retry_success',
              latencyMs: performance.now() - startedAt,
            });
            return retryValidated;
          } catch {
            await logCall({
              intent: 'unknown',
              inputTokens: hasTokenData ? totalInputTokens : null,
              outputTokens: hasTokenData ? totalOutputTokens : null,
              status: 'validation_failed',
              latencyMs: performance.now() - startedAt,
            });

            return {
              intent: 'unknown',
              confidence: 0,
              clarification_question:
                'Maaf kijiye, main aapki baat samajh nahi paya. Kripya thoda saaf likhein, jaise "Ramesh ko 500 udhaar likho".',
            };
          }
        }
      } catch (err) {
        await logCall({
          intent: null,
          inputTokens: hasTokenData ? totalInputTokens : null,
          outputTokens: hasTokenData ? totalOutputTokens : null,
          status: 'error',
          latencyMs: performance.now() - startedAt,
        });
        throw err;
      }
    },

    async transcribe(audio: TranscribeAudioInput): Promise<string> {
      const startedAt = performance.now();
      try {
        const result = await callGemini({
          systemInstruction: {
            parts: [{ text: TRANSCRIBE_SYSTEM_PROMPT_V1 }],
          },
          contents: [
            {
              role: 'user',
              parts: [
                {
                  inlineData: {
                    mimeType: audio.mimeType,
                    data: audio.audioBuffer.toString('base64'),
                  },
                },
                {
                  text: 'Transcribe this voice note verbatim.',
                },
              ],
            },
          ],
          generationConfig: {
            temperature: 0,
          },
        });

        await logCall({
          intent: 'transcribe',
          inputTokens: result.inputTokens,
          outputTokens: result.outputTokens,
          status: 'success',
          latencyMs: performance.now() - startedAt,
        });

        return result.text;
      } catch (err) {
        await logCall({
          intent: 'transcribe',
          inputTokens: null,
          outputTokens: null,
          status: 'error',
          latencyMs: performance.now() - startedAt,
        });
        throw err;
      }
    },

    async extractFromImage(
      input: ExtractFromImageInput,
      context: ExtractIntentContext,
    ): Promise<PhotoKhataResult> {
      const startedAt = performance.now();
      let totalInputTokens = 0;
      let totalOutputTokens = 0;
      let hasTokenData = false;

      try {
        const first = await callGemini(buildImageRequestBody(input, context));
        if (first.inputTokens !== null) {
          totalInputTokens += first.inputTokens;
          hasTokenData = true;
        }
        if (first.outputTokens !== null) {
          totalOutputTokens += first.outputTokens;
          hasTokenData = true;
        }

        try {
          const validated = PhotoKhataResultSchema.parse(JSON.parse(first.text));
          await logCall({
            intent: 'photo_extract',
            inputTokens: hasTokenData ? totalInputTokens : null,
            outputTokens: hasTokenData ? totalOutputTokens : null,
            status: 'success',
            latencyMs: performance.now() - startedAt,
          });
          return validated;
        } catch (firstErr) {
          logger?.warn({ err: firstErr }, 'Gemini image output failed validation; retrying once');
          const retry = await callGemini(
            buildImageRequestBody(
              input,
              context,
              'Previous JSON output failed schema validation. Return strict valid JSON matching the schema only.',
            ),
          );
          if (retry.inputTokens !== null) {
            totalInputTokens += retry.inputTokens;
            hasTokenData = true;
          }
          if (retry.outputTokens !== null) {
            totalOutputTokens += retry.outputTokens;
            hasTokenData = true;
          }

          try {
            const retryValidated = PhotoKhataResultSchema.parse(JSON.parse(retry.text));
            await logCall({
              intent: 'photo_extract',
              inputTokens: hasTokenData ? totalInputTokens : null,
              outputTokens: hasTokenData ? totalOutputTokens : null,
              status: 'retry_success',
              latencyMs: performance.now() - startedAt,
            });
            return retryValidated;
          } catch {
            await logCall({
              intent: 'photo_extract',
              inputTokens: hasTokenData ? totalInputTokens : null,
              outputTokens: hasTokenData ? totalOutputTokens : null,
              status: 'validation_failed',
              latencyMs: performance.now() - startedAt,
            });
            return {
              entries: [],
              confidence: 0,
              clarification_question:
                'Photo se hisab saaf samajh nahi aaya. Kripya thodi saaf photo bhejein ya text mein likhein.',
            };
          }
        }
      } catch (err) {
        await logCall({
          intent: 'photo_extract',
          inputTokens: hasTokenData ? totalInputTokens : null,
          outputTokens: hasTokenData ? totalOutputTokens : null,
          status: 'error',
          latencyMs: performance.now() - startedAt,
        });
        throw err;
      }
    },

    async analyzeBusinessSales(input: AnalyzeBusinessSalesInput): Promise<SalesAnalysisAIResult> {
      const startedAt = performance.now();
      let totalInputTokens = 0;
      let totalOutputTokens = 0;
      let hasTokenData = false;

      const buildBody = (retryHint?: string) => ({
        systemInstruction: {
          parts: [{ text: SALES_ANALYSIS_SYSTEM_PROMPT_V1 }],
        },
        contents: [
          {
            role: 'user',
            parts: [
              {
                text: JSON.stringify({
                  business_type: input.businessType,
                  period: input.period,
                  metrics: input.metrics,
                  anonymized_items: input.anonymizedItems,
                  ...(retryHint ? { validation_retry_note: retryHint } : {}),
                }),
              },
            ],
          },
        ],
        generationConfig: {
          temperature: 0.2,
          responseMimeType: 'application/json',
          responseSchema: GEMINI_SALES_ANALYSIS_RESPONSE_SCHEMA,
        },
      });

      try {
        const first = await callGemini(buildBody());
        if (first.inputTokens !== null) {
          totalInputTokens += first.inputTokens;
          hasTokenData = true;
        }
        if (first.outputTokens !== null) {
          totalOutputTokens += first.outputTokens;
          hasTokenData = true;
        }

        try {
          const validated = SalesAnalysisAIResultSchema.parse(JSON.parse(first.text));
          await logCall({
            intent: 'sales_analysis',
            inputTokens: hasTokenData ? totalInputTokens : null,
            outputTokens: hasTokenData ? totalOutputTokens : null,
            status: 'success',
            latencyMs: performance.now() - startedAt,
          });
          return validated;
        } catch (firstErr) {
          logger?.warn({ err: firstErr }, 'Gemini sales analysis failed validation; retrying once');
          const retry = await callGemini(
            buildBody(
              'Previous JSON output failed schema validation. Return strict valid JSON only.',
            ),
          );
          if (retry.inputTokens !== null) {
            totalInputTokens += retry.inputTokens;
            hasTokenData = true;
          }
          if (retry.outputTokens !== null) {
            totalOutputTokens += retry.outputTokens;
            hasTokenData = true;
          }

          const retryValidated = SalesAnalysisAIResultSchema.parse(JSON.parse(retry.text));
          await logCall({
            intent: 'sales_analysis',
            inputTokens: hasTokenData ? totalInputTokens : null,
            outputTokens: hasTokenData ? totalOutputTokens : null,
            status: 'retry_success',
            latencyMs: performance.now() - startedAt,
          });
          return retryValidated;
        }
      } catch (err) {
        await logCall({
          intent: 'sales_analysis',
          inputTokens: hasTokenData ? totalInputTokens : null,
          outputTokens: hasTokenData ? totalOutputTokens : null,
          status: 'error',
          latencyMs: performance.now() - startedAt,
        });
        throw err;
      }
    },
  };
}
