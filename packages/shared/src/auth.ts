import { z } from 'zod';

export const MagicLinkLoginSchema = z.object({
  email: z.string().trim().email('Please enter a valid email address'),
});

export type MagicLinkLoginInput = z.infer<typeof MagicLinkLoginSchema>;
