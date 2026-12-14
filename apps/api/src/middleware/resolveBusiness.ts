import type { RequestHandler } from 'express';
import { BusinessIdParamSchema, type Business, type BusinessRole } from '@hisabai/shared';
import type { DbQueryable } from '../services/auditLog.js';
import { AppError } from './errorHandler.js';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      business?: Business;
      role?: BusinessRole;
    }
  }
}

interface ResolvedBusinessRow {
  id: string;
  name: string;
  business_type: Business['business_type'];
  status: Business['status'];
  created_at: string;
  role: BusinessRole;
}

const ACCESS_DENIED_MESSAGE = 'Access denied to business';

export function createResolveBusiness(pool: DbQueryable): RequestHandler {
  return async (req, _res, next) => {
    try {
      if (!req.user) {
        next(new AppError(401, 'UNAUTHORIZED', 'Authentication required'));
        return;
      }

      const rawParamId = req.params['id'];
      const paramId = typeof rawParamId === 'string' ? rawParamId.trim() : undefined;
      const rawHeaderId = req.header('x-business-id');
      const headerId = rawHeaderId !== undefined ? rawHeaderId.trim() : undefined;

      if (paramId && headerId && paramId !== headerId) {
        next(new AppError(403, 'FORBIDDEN', ACCESS_DENIED_MESSAGE));
        return;
      }

      const candidateId = paramId || headerId;
      if (!candidateId) {
        next(new AppError(400, 'VALIDATION_ERROR', 'Business identifier is required'));
        return;
      }

      const parsedId = BusinessIdParamSchema.safeParse({ id: candidateId });
      if (!parsedId.success) {
        next(new AppError(400, 'VALIDATION_ERROR', 'Invalid business id', parsedId.error.issues));
        return;
      }

      const result = await pool.query<ResolvedBusinessRow>(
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
         WHERE b.id = $1
           AND bm.user_id = $2
           AND bm.status = 'active'
         LIMIT 1`,
        [parsedId.data.id, req.user.id],
      );

      const row = result.rows[0];
      if (!row) {
        // Identical 403 whether the business does not exist or caller is not an active member.
        next(new AppError(403, 'FORBIDDEN', ACCESS_DENIED_MESSAGE));
        return;
      }

      req.business = {
        id: row.id,
        name: row.name,
        business_type: row.business_type,
        status: row.status,
        created_at: row.created_at,
      };
      req.role = row.role;
      next();
    } catch (error) {
      next(error);
    }
  };
}
