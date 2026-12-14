import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Request, RequestHandler } from 'express';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      rawBody?: Buffer;
    }
  }
}

export function isWebhookPath(url: string): boolean {
  const pathname = url.split('?')[0] ?? '';
  return (
    pathname === '/webhooks' ||
    pathname.startsWith('/webhooks/') ||
    pathname === '/api/webhooks' ||
    pathname.startsWith('/api/webhooks/')
  );
}

export const initWebhookRawBody: RequestHandler = (req, res, next) => {
  void res;
  if (isWebhookPath(req.originalUrl)) {
    req.rawBody = Buffer.alloc(0);
  }
  next();
};

export function rawBodyVerify(
  req: IncomingMessage,
  res: ServerResponse,
  buf: Buffer,
  encoding: string,
): void {
  void res;
  void encoding;
  const expressReq = req as Request;
  const targetUrl = expressReq.originalUrl || expressReq.url || '';
  if (isWebhookPath(targetUrl)) {
    expressReq.rawBody = Buffer.from(buf);
  }
}
