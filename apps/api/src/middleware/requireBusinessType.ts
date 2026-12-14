import type { RequestHandler } from 'express';
import type { BusinessType } from '@hisabai/shared';
import { AppError } from './errorHandler.js';

export function requireBusinessType(...allowedTypes: BusinessType[]): RequestHandler {
  return (req, _res, next) => {
    if (!req.business) {
      next(new AppError(403, 'FORBIDDEN', 'Access denied to business'));
      return;
    }

    if (!allowedTypes.includes(req.business.business_type)) {
      next(
        new AppError(
          403,
          'FORBIDDEN',
          `This feature is only available for ${allowedTypes.join('/')} businesses`,
        ),
      );
      return;
    }

    next();
  };
}
