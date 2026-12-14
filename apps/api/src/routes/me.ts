import { Router, type RequestHandler } from 'express';
import {
  MeResponseSchema,
  UpdateMeBodySchema,
  UserProfileSchema,
  type BusinessMembershipSummary,
  type BusinessRole,
  type BusinessStatus,
  type BusinessType,
  type MembershipStatus,
  type UserProfile,
} from '@hisabai/shared';
import { AppError } from '../middleware/errorHandler.js';
import type { DbQueryable } from '../services/auditLog.js';

export interface MeRouterDeps {
  pool: DbQueryable;
  requireAuth: RequestHandler;
}

interface MembershipRow {
  membership_id: string;
  role: BusinessRole;
  membership_status: MembershipStatus;
  membership_created_at: string;
  business_id: string;
  business_name: string;
  business_type: BusinessType;
  business_status: BusinessStatus;
  business_created_at: string;
}

export function createMeRouter({ pool, requireAuth }: MeRouterDeps): Router {
  const router = Router();

  router.get('/api/me', requireAuth, async (req, res) => {
    const user = req.user!;

    const [profileResult, membershipsResult] = await Promise.all([
      pool.query<UserProfile>(
        `SELECT
           id,
           phone_e164,
           name,
           language,
           created_at::text AS created_at
         FROM public.users_profile
         WHERE id = $1
         LIMIT 1`,
        [user.id],
      ),
      pool.query<MembershipRow>(
        `SELECT
           bm.id AS membership_id,
           bm.role,
           bm.status AS membership_status,
           bm.created_at::text AS membership_created_at,
           b.id AS business_id,
           b.name AS business_name,
           b.business_type,
           b.status AS business_status,
           b.created_at::text AS business_created_at
         FROM public.business_members bm
         INNER JOIN public.businesses b
           ON b.id = bm.business_id
         WHERE bm.user_id = $1
           AND bm.status = 'active'
         ORDER BY b.created_at ASC, b.id ASC`,
        [user.id],
      ),
    ]);

    const memberships: BusinessMembershipSummary[] = membershipsResult.rows.map((row) => ({
      membership_id: row.membership_id,
      role: row.role,
      status: row.membership_status,
      created_at: row.membership_created_at,
      business: {
        id: row.business_id,
        name: row.business_name,
        business_type: row.business_type,
        status: row.business_status,
        created_at: row.business_created_at,
      },
    }));

    const payload = MeResponseSchema.parse({
      user: {
        id: user.id,
        phone: user.phone,
        email: user.email,
      },
      profile: profileResult.rows[0] ?? null,
      memberships,
    });

    res.status(200).json(payload);
  });

  router.patch('/api/me', requireAuth, async (req, res) => {
    const user = req.user!;
    const body = UpdateMeBodySchema.parse(req.body);

    const updated = await pool.query<UserProfile>(
      `UPDATE public.users_profile
       SET
         language = COALESCE($2, language),
         name = COALESCE($3, name)
       WHERE id = $1
       RETURNING
         id,
         phone_e164,
         name,
         language,
         created_at::text AS created_at`,
      [user.id, body.language ?? null, body.name ?? null],
    );

    const row = updated.rows[0];
    if (!row) {
      throw new AppError(404, 'NOT_FOUND', 'User profile not found');
    }

    res.status(200).json({ profile: UserProfileSchema.parse(row) });
  });

  return router;
}
