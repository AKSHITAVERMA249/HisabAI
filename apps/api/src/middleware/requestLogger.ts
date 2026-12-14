import type { RequestHandler } from 'express';
import type { Logger } from '../lib/logger.js';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      log: Logger;
    }
  }
}

export function sanitizeLoggedPath(originalUrl: string): string {
  return originalUrl.replace(/(\/api\/auth\/magic-link\/)[^/?#]+/gi, '$1[REDACTED]');
}

export function createRequestLoggerMiddleware(logger: Logger): RequestHandler {
  return (req, res, next) => {
    const start = performance.now();
    req.log = logger.child({ requestId: req.id });

    res.on('finish', () => {
      const durationMs = Math.max(0, Math.round((performance.now() - start) * 100) / 100);
      req.log.info(
        {
          requestId: req.id,
          method: req.method,
          path: sanitizeLoggedPath(req.originalUrl),
          statusCode: res.statusCode,
          durationMs,
        },
        'HTTP request completed',
      );
    });

    next();
  };
}
