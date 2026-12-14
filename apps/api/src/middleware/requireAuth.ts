import type { RequestHandler } from 'express';
import type { AuthenticatedUser, VerifyAuthTokenFn } from '../lib/supabase.js';
import type { DbQueryable } from '../services/auditLog.js';
import { AppError } from './errorHandler.js';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
    }
  }
}

function extractBearerToken(authorizationHeader: string | undefined): string | null {
  if (!authorizationHeader) {
    return null;
  }

  const trimmed = authorizationHeader.trim();
  const match = /^Bearer\s+(\S+)$/i.exec(trimmed);
  return match?.[1] ?? null;
}

export function createRequireAuth(
  verifyAuthToken: VerifyAuthTokenFn,
  pool?: DbQueryable,
): RequestHandler {
  return async (req, _res, next) => {
    try {
      const token = extractBearerToken(req.headers.authorization);
      if (!token) {
        next(new AppError(401, 'UNAUTHORIZED', 'Authentication required'));
        return;
      }

      const user = await verifyAuthToken(token);
      if (!user) {
        next(new AppError(401, 'UNAUTHORIZED', 'Invalid or expired authentication token'));
        return;
      }

      if (pool) {
        const disabledCheck = await pool.query<{ disabled_at: string | null }>(
          `SELECT disabled_at::text AS disabled_at
           FROM public.users_profile
           WHERE id = $1
           LIMIT 1`,
          [user.id],
        );
        if (disabledCheck.rows[0]?.disabled_at) {
          next(new AppError(403, 'FORBIDDEN', 'Account is disabled'));
          return;
        }
      }

      req.user = user;
      next();
    } catch (error) {
      next(error);
    }
  };
}
