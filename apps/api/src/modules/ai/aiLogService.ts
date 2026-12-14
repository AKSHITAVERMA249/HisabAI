import { AsyncLocalStorage } from 'node:async_hooks';
import type { Logger } from '../../lib/logger.js';
import type { DbQueryable } from '../../services/auditLog.js';

export type AIProcessingLogStatus = 'success' | 'retry_success' | 'validation_failed' | 'error';

export interface AIProcessingLogInput {
  businessId: string;
  intent: string | null;
  model: string;
  inputTokens: number | null;
  outputTokens: number | null;
  status: AIProcessingLogStatus;
  latencyMs: number;
}

const aiBusinessContextStorage = new AsyncLocalStorage<{ businessId: string }>();

export function runWithAIBusinessContext<T>(businessId: string, fn: () => Promise<T>): Promise<T> {
  return aiBusinessContextStorage.run({ businessId }, fn);
}

export function getActiveAIBusinessId(): string | null {
  return aiBusinessContextStorage.getStore()?.businessId ?? null;
}

export function createAILogService(pool: DbQueryable, logger?: Logger) {
  return {
    async record(entry: AIProcessingLogInput): Promise<void> {
      try {
        await pool.query(
          `INSERT INTO public.ai_processing_logs (
             business_id,
             intent,
             model,
             input_tokens,
             output_tokens,
             status,
             latency_ms
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            entry.businessId,
            entry.intent,
            entry.model,
            entry.inputTokens,
            entry.outputTokens,
            entry.status,
            Math.max(0, Math.round(entry.latencyMs)),
          ],
        );
      } catch (err) {
        logger?.warn({ err }, 'Failed to persist ai_processing_logs row');
      }
    },
  };
}
