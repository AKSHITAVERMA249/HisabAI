import type { ErrorRequestHandler } from 'express';
import { ZodError } from 'zod';
import type { ApiError, ApiErrorCode } from '@hisabai/shared';
import type { Logger } from '../lib/logger.js';
import type { ErrorReporter } from '../lib/observability.js';

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: ApiErrorCode;
  public readonly details?: unknown;

  constructor(statusCode: number, code: ApiErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

function isPayloadTooLargeError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) {
    return false;
  }
  const record = err as { status?: unknown; statusCode?: unknown; type?: unknown };
  return record.status === 413 || record.statusCode === 413 || record.type === 'entity.too.large';
}

function isMalformedJsonError(err: unknown): boolean {
  if (!(err instanceof SyntaxError)) {
    return false;
  }
  const record = err as SyntaxError & { status?: unknown; statusCode?: unknown };
  return (record.status === 400 || record.statusCode === 400) && 'body' in err;
}

export function createErrorHandler(
  logger: Logger,
  errorReporter?: ErrorReporter,
): ErrorRequestHandler {
  return (err, req, res, next) => {
    void next;

    if (err instanceof AppError) {
      const payload: ApiError = {
        error: {
          code: err.code,
          message: err.message,
          requestId: req.id,
          ...(err.details !== undefined ? { details: err.details } : {}),
        },
      };
      res.status(err.statusCode).json(payload);
      return;
    }

    if (err instanceof ZodError) {
      const payload: ApiError = {
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Validation failed',
          requestId: req.id,
          details: err.issues,
        },
      };
      res.status(400).json(payload);
      return;
    }

    if (isPayloadTooLargeError(err)) {
      const payload: ApiError = {
        error: {
          code: 'PAYLOAD_TOO_LARGE',
          message: 'Request payload too large',
          requestId: req.id,
        },
      };
      res.status(413).json(payload);
      return;
    }

    if (isMalformedJsonError(err)) {
      const payload: ApiError = {
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid JSON payload',
          requestId: req.id,
        },
      };
      res.status(400).json(payload);
      return;
    }

    const activeLogger = req.log ?? logger;
    activeLogger.error({ err, requestId: req.id }, 'Unhandled request error');
    void errorReporter?.captureException(err, {
      requestId: req.id,
      method: req.method,
      path: req.path,
    });

    const payload: ApiError = {
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Internal server error',
        requestId: req.id,
      },
    };
    res.status(500).json(payload);
  };
}
