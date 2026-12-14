import { z } from 'zod';

export const BusinessTypeSchema = z.enum(['shopkeeper', 'dairy']);
export const BusinessStatusSchema = z.enum(['trial', 'active', 'suspended']);
export const BusinessRoleSchema = z.enum(['owner', 'manager', 'staff']);
export const MembershipStatusSchema = z.enum(['active', 'invited', 'removed']);

export const UserProfileSchema = z.object({
  id: z.string().uuid(),
  phone_e164: z.string().regex(/^\+[1-9][0-9]{6,14}$/),
  name: z.string().nullable(),
  language: z.string(),
  created_at: z.string(),
});

export const BusinessSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1),
  business_type: BusinessTypeSchema,
  status: BusinessStatusSchema,
  created_at: z.string(),
});

export const BusinessMembershipSummarySchema = z.object({
  membership_id: z.string().uuid(),
  role: BusinessRoleSchema,
  status: MembershipStatusSchema,
  created_at: z.string(),
  business: BusinessSchema,
});

export const MeResponseSchema = z.object({
  user: z.object({
    id: z.string().uuid(),
    phone: z.string().nullable().optional(),
    email: z.string().nullable().optional(),
  }),
  profile: UserProfileSchema.nullable(),
  memberships: z.array(BusinessMembershipSummarySchema),
});

export const BusinessWithRoleSchema = BusinessSchema.extend({
  role: BusinessRoleSchema,
});

export const BusinessesListResponseSchema = z.object({
  businesses: z.array(BusinessWithRoleSchema),
});

export const BusinessDetailResponseSchema = z.object({
  business: BusinessSchema,
  role: BusinessRoleSchema,
});

export const BusinessIdParamSchema = z.object({
  id: z.string().uuid('Invalid business id'),
});

export const UpdateBusinessBodySchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, 'Business name is required')
      .max(80, 'Business name must be at most 80 characters'),
  })
  .strict();

export const UserLanguageSchema = z.enum(['hinglish', 'en']);

export const UpdateMeBodySchema = z
  .object({
    language: UserLanguageSchema.optional(),
    name: z
      .string()
      .trim()
      .min(1, 'Name cannot be empty')
      .max(80, 'Name must be at most 80 characters')
      .optional(),
  })
  .strict()
  .refine(
    (data) => data.language !== undefined || data.name !== undefined,
    'At least one field (language or name) must be provided',
  );

export const BusinessMemberItemSchema = z.object({
  id: z.string().uuid(),
  user_id: z.string().uuid(),
  role: BusinessRoleSchema,
  status: MembershipStatusSchema,
  name: z.string().nullable(),
  phone_e164: z.string(),
  created_at: z.string(),
});

export const BusinessMembersResponseSchema = z.object({
  members: z.array(BusinessMemberItemSchema),
});

export type BusinessType = z.infer<typeof BusinessTypeSchema>;
export type BusinessStatus = z.infer<typeof BusinessStatusSchema>;
export type BusinessRole = z.infer<typeof BusinessRoleSchema>;
export type MembershipStatus = z.infer<typeof MembershipStatusSchema>;
export type UserProfile = z.infer<typeof UserProfileSchema>;
export type Business = z.infer<typeof BusinessSchema>;
export type BusinessMembershipSummary = z.infer<typeof BusinessMembershipSummarySchema>;
export type MeResponse = z.infer<typeof MeResponseSchema>;
export type BusinessWithRole = z.infer<typeof BusinessWithRoleSchema>;
export type BusinessesListResponse = z.infer<typeof BusinessesListResponseSchema>;
export type BusinessDetailResponse = z.infer<typeof BusinessDetailResponseSchema>;
export type BusinessIdParam = z.infer<typeof BusinessIdParamSchema>;
export type UpdateBusinessBody = z.infer<typeof UpdateBusinessBodySchema>;
export type UserLanguage = z.infer<typeof UserLanguageSchema>;
export type UpdateMeBody = z.infer<typeof UpdateMeBodySchema>;
export type BusinessMemberItem = z.infer<typeof BusinessMemberItemSchema>;
export type BusinessMembersResponse = z.infer<typeof BusinessMembersResponseSchema>;
