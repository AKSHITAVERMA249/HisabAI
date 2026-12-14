import { z } from 'zod';

export const DbStatusSchema = z.object({
  connected: z.boolean(),
  latencyMs: z.number().nonnegative().optional(),
  error: z.string().optional(),
});

export const HealthResponseSchema = z.object({
  status: z.enum(['ok', 'error']),
  service: z.literal('hisabai-api'),
  version: z.string().min(1),
  timestamp: z.string().datetime(),
  db: DbStatusSchema,
});

export type DbStatus = z.infer<typeof DbStatusSchema>;
export type HealthResponse = z.infer<typeof HealthResponseSchema>;
