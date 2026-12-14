import { z } from 'zod';
import { IsoDateOnlySchema } from './khata.js';
import { BusinessStatusSchema, BusinessTypeSchema } from './tenant.js';

export const PlatformAdminRoleSchema = z.enum(['super_admin', 'support']);

export const PlatformAdminProfileSchema = z.object({
  id: z.string().uuid(),
  user_id: z.string().uuid(),
  role: PlatformAdminRoleSchema,
  is_active: z.boolean(),
  created_at: z.string(),
});

export const SupportAccessGrantSchema = z.object({
  id: z.string().uuid(),
  admin_id: z.string().uuid(),
  admin_role: PlatformAdminRoleSchema.optional(),
  business_id: z.string().uuid(),
  business_name: z.string().optional(),
  reason: z.string(),
  granted_by: z.string().uuid(),
  expires_at: z.string(),
  created_at: z.string(),
});

export const CreateSupportGrantBodySchema = z
  .object({
    admin_id: z.string().uuid('Invalid admin_id').optional(),
    business_id: z.string().uuid('Invalid business_id'),
    reason: z
      .string()
      .trim()
      .min(3, 'Reason must be at least 3 characters')
      .max(500, 'Reason must be at most 500 characters'),
    duration_minutes: z.coerce.number().int().min(1).max(1440).default(60),
  })
  .strict();

export const TenantStatusActionBodySchema = z
  .object({
    reason: z.string().trim().min(3, 'Reason must be at least 3 characters').max(500).optional(),
  })
  .strict();

export const DisableUserBodySchema = z
  .object({
    reason: z
      .string()
      .trim()
      .min(3, 'Reason must be at least 3 characters')
      .max(500, 'Reason must be at most 500 characters'),
  })
  .strict();

export const AdminPaginationQuerySchema = z.object({
  q: z.string().trim().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).default(0),
});

export const AdminTenantsQuerySchema = AdminPaginationQuerySchema.extend({
  status: BusinessStatusSchema.optional(),
  business_type: BusinessTypeSchema.optional(),
});

export const AdminWhatsAppQuerySchema = AdminPaginationQuerySchema.extend({
  status: z.enum(['received', 'processing', 'done', 'failed']).optional(),
});

export const AdminAiQuerySchema = AdminPaginationQuerySchema.extend({
  status: z.enum(['success', 'retry_success', 'validation_failed', 'error']).optional(),
});

export const AdminAuditLogsQuerySchema = AdminPaginationQuerySchema.extend({
  business_id: z.string().uuid().optional(),
  action: z.string().trim().optional(),
  resource_type: z.string().trim().optional(),
  from: IsoDateOnlySchema.optional(),
  to: IsoDateOnlySchema.optional(),
});

export type PlatformAdminRole = z.infer<typeof PlatformAdminRoleSchema>;
export type PlatformAdminProfile = z.infer<typeof PlatformAdminProfileSchema>;
export type SupportAccessGrant = z.infer<typeof SupportAccessGrantSchema>;
export type CreateSupportGrantBody = z.infer<typeof CreateSupportGrantBodySchema>;
export type TenantStatusActionBody = z.infer<typeof TenantStatusActionBodySchema>;
export type DisableUserBody = z.infer<typeof DisableUserBodySchema>;
