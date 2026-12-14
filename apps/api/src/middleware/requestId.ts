import crypto from 'node:crypto';
import type { RequestHandler } from 'express';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      id: string;
    }
  }
}

const VALID_REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export const requestIdMiddleware: RequestHandler = (req, res, next) => {
  const incomingId = req.header('x-request-id');
  const requestId =
    incomingId !== undefined && VALID_REQUEST_ID_PATTERN.test(incomingId)
      ? incomingId
      : crypto.randomUUID();

  req.id = requestId;
  res.setHeader('X-Request-Id', requestId);
  next();
};
