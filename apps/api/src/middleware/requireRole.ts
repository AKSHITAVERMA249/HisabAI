import type { RequestHandler } from 'express';
import type { BusinessRole } from '@hisabai/shared';
import { AppError } from './errorHandler.js';

export function requireRole(...allowedRoles: BusinessRole[]): RequestHandler {
  return (req, _res, next) => {
    if (!req.role || !allowedRoles.includes(req.role)) {
      next(new AppError(403, 'FORBIDDEN', 'Insufficient role permissions'));
      return;
    }

    next();
  };
}
