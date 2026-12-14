import crypto from 'node:crypto';
import type { RequestHandler } from 'express';
import { AppError } from './errorHandler.js';

function timingSafeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Guards narrowly-scoped internal automation endpoints (such as n8n reminder triggers).
 * Never grants DB credentials or tenant selection powers to the caller.
 */
export function createRequireInternalToken(expectedToken: string): RequestHandler {
  return (req, _res, next) => {
    const authHeader = req.headers.authorization?.trim();
    const match = authHeader ? /^Bearer\s+(\S+)$/i.exec(authHeader) : null;
    const provided = match?.[1] ?? req.header('x-internal-token')?.trim() ?? null;

    if (!provided) {
      next(new AppError(401, 'UNAUTHORIZED', 'Internal service token required'));
      return;
    }

    if (!timingSafeEquals(provided, expectedToken)) {
      next(new AppError(403, 'FORBIDDEN', 'Invalid internal service token'));
      return;
    }

    next();
  };
}
