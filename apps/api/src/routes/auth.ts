import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import type { ApiError } from '@hisabai/shared';
import type { ApiEnv } from '../config/env.js';

export type ConsumeMagicLinkFn = (rawToken: string) => Promise<
  | {
      ok: true;
      userId: string;
      session: { accessToken: string; refreshToken: string };
    }
  | { ok: false }
>;

export interface AuthRouterDeps {
  env: Pick<
    ApiEnv,
    'WEB_APP_URL' | 'MAGIC_LINK_RATE_LIMIT_WINDOW_MS' | 'MAGIC_LINK_RATE_LIMIT_MAX_REQUESTS'
  >;
  consumeMagicLink: ConsumeMagicLinkFn;
}

export function createAuthRouter({ env, consumeMagicLink }: AuthRouterDeps): Router {
  const router = Router();

  const magicLinkLimiter = rateLimit({
    windowMs: env.MAGIC_LINK_RATE_LIMIT_WINDOW_MS,
    limit: env.MAGIC_LINK_RATE_LIMIT_MAX_REQUESTS,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler(req, res) {
      const payload: ApiError = {
        error: {
          code: 'RATE_LIMITED',
          message: 'Too many requests, please try again later',
          requestId: req.id,
        },
      };
      res.status(429).json(payload);
    },
  });

  router.get('/api/auth/magic-link/:token', magicLinkLimiter, async (req, res) => {
    const rawToken = typeof req.params['token'] === 'string' ? req.params['token'] : '';
    const result = await consumeMagicLink(rawToken);

    if (!result.ok) {
      res.redirect(302, `${env.WEB_APP_URL}/login?error=magic_link_invalid`);
      return;
    }

    const fragment = new URLSearchParams({
      access_token: result.session.accessToken,
      refresh_token: result.session.refreshToken,
      type: 'magiclink',
    }).toString();

    res.redirect(302, `${env.WEB_APP_URL}/login#${fragment}`);
  });

  return router;
}
