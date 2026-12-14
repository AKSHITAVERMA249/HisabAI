import { Router, type RequestHandler } from 'express';
import {
  BusinessDetailResponseSchema,
  BusinessesListResponseSchema,
  BusinessMembersResponseSchema,
  UpdateBusinessBodySchema,
  type Business,
  type BusinessMemberItem,
  type BusinessWithRole,
} from '@hisabai/shared';
import { AppError } from '../middleware/errorHandler.js';
import { requireRole } from '../middleware/requireRole.js';
import { writeAuditLog, type DbPoolLike } from '../services/auditLog.js';

export interface BusinessesRouterDeps {
  pool: DbPoolLike;
  requireAuth: RequestHandler;
  resolveBusiness: RequestHandler;
}

export function createBusinessesRouter({
  pool,
  requireAuth,
  resolveBusiness,
}: BusinessesRouterDeps): Router {
  const router = Router();

  router.get('/api/businesses', requireAuth, async (req, res) => {
    const user = req.user!;

    const result = await pool.query<BusinessWithRole>(
      `SELECT
         b.id,
         b.name,
         b.business_type,
         b.status,
         b.created_at::text AS created_at,
         bm.role
       FROM public.businesses b
       INNER JOIN public.business_members bm
         ON bm.business_id = b.id
       WHERE bm.user_id = $1
         AND bm.status = 'active'
       ORDER BY b.created_at ASC, b.id ASC`,
      [user.id],
    );

    const payload = BusinessesListResponseSchema.parse({
      businesses: result.rows,
    });

    res.status(200).json(payload);
  });

  router.get('/api/businesses/:id', requireAuth, resolveBusiness, (req, res) => {
    const payload = BusinessDetailResponseSchema.parse({
      business: req.business,
      role: req.role,
    });

    res.status(200).json(payload);
  });

  router.get(
    '/api/businesses/:id/members',
    requireAuth,
    resolveBusiness,
    requireRole('owner', 'manager', 'staff'),
    async (req, res) => {
      const currentBusiness = req.business!;

      const membersResult = await pool.query<BusinessMemberItem>(
        `SELECT
           bm.id,
           bm.user_id,
           bm.role,
           bm.status,
           u.name,
           u.phone_e164,
           bm.created_at::text AS created_at
         FROM public.business_members bm
         INNER JOIN public.users_profile u
           ON u.id = bm.user_id
         WHERE bm.business_id = $1
           AND bm.status <> 'removed'
         ORDER BY
           CASE bm.role
             WHEN 'owner' THEN 1
             WHEN 'manager' THEN 2
             ELSE 3
           END ASC,
           bm.created_at ASC`,
        [currentBusiness.id],
      );

      const payload = BusinessMembersResponseSchema.parse({
        members: membersResult.rows,
      });

      res.status(200).json(payload);
    },
  );

  router.patch(
    '/api/businesses/:id',
    requireAuth,
    resolveBusiness,
    requireRole('owner'),
    async (req, res) => {
      const parsedBody = UpdateBusinessBodySchema.parse(req.body);
      const currentBusiness = req.business!;
      if (currentBusiness.status === 'suspended') {
        throw new AppError(
          403,
          'FORBIDDEN',
          'This business is temporarily suspended. Please contact support.',
        );
      }
      const actor = req.user!;
      const role = req.role!;

      const client = await pool.connect();
      let updatedBusiness: Business | undefined;

      try {
        await client.query('BEGIN');

        const updateResult = await client.query<Business>(
          `UPDATE public.businesses
           SET name = $1
           WHERE id = $2
           RETURNING
             id,
             name,
             business_type,
             status,
             created_at::text AS created_at`,
          [parsedBody.name, currentBusiness.id],
        );

        updatedBusiness = updateResult.rows[0];
        if (!updatedBusiness) {
          throw new AppError(403, 'FORBIDDEN', 'Access denied to business');
        }

        await writeAuditLog(client, {
          businessId: currentBusiness.id,
          actorId: actor.id,
          action: 'business.updated',
          resourceType: 'business',
          resourceId: currentBusiness.id,
          metadata: {
            previousName: currentBusiness.name,
            newName: updatedBusiness.name,
          },
        });

        await client.query('COMMIT');
      } catch (error) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // Ignore rollback error and surface original failure
        }
        throw error;
      } finally {
        client.release();
      }

      const payload = BusinessDetailResponseSchema.parse({
        business: updatedBusiness,
        role,
      });

      res.status(200).json(payload);
    },
  );

  return router;
}
