import type { RequestHandler } from 'express';
import type { PlatformAdminProfile, PlatformAdminRole } from '@hisabai/shared';
import type { DbQueryable } from '../services/auditLog.js';
import { AppError } from './errorHandler.js';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      platformAdmin?: PlatformAdminProfile;
    }
  }
}

export function createRequirePlatformAdmin(pool: DbQueryable) {
  return (...allowedRoles: PlatformAdminRole[]): RequestHandler => {
    return async (req, _res, next) => {
      try {
        if (!req.user) {
          next(new AppError(401, 'UNAUTHORIZED', 'Authentication required'));
          return;
        }

        const adminRes = await pool.query<PlatformAdminProfile>(
          `SELECT
             id,
             user_id,
             role,
             is_active,
             created_at::text AS created_at
           FROM public.platform_admins
           WHERE user_id = $1
             AND is_active = true
           LIMIT 1`,
          [req.user.id],
        );

        const admin = adminRes.rows[0];
        if (!admin) {
          next(new AppError(403, 'FORBIDDEN', 'Platform admin access required'));
          return;
        }

        if (req.user.aal !== 'aal2') {
          next(new AppError(403, 'MFA_REQUIRED', 'TOTP MFA verification (aal2) is required'));
          return;
        }

        if (allowedRoles.length > 0 && !allowedRoles.includes(admin.role)) {
          next(
            new AppError(
              403,
              'FORBIDDEN',
              `Requires platform admin role: ${allowedRoles.join(' or ')}`,
            ),
          );
          return;
        }

        req.platformAdmin = admin;
        next();
      } catch (error) {
        next(error);
      }
    };
  };
}
