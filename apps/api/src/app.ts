import cors, { type CorsOptions } from 'cors';
import express, { type Express, type RequestHandler } from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import type { ApiError, DbStatus } from '@hisabai/shared';
import type { ApiEnv } from './config/env.js';
import { createLogger, type Logger } from './lib/logger.js';
import {
  createErrorReporter,
  evaluateOperationalAlerts,
  type ErrorReporter,
} from './lib/observability.js';
import {
  createSupabaseAdminClient,
  createSupabaseTokenVerifier,
  type VerifyAuthTokenFn,
} from './lib/supabase.js';
import { AppError, createErrorHandler } from './middleware/errorHandler.js';
import { initWebhookRawBody, isWebhookPath, rawBodyVerify } from './middleware/rawBody.js';
import { requestIdMiddleware } from './middleware/requestId.js';
import { createRequestLoggerMiddleware } from './middleware/requestLogger.js';
import { createRequireAuth } from './middleware/requireAuth.js';
import { requireBusinessType } from './middleware/requireBusinessType.js';
import { createRequireEntitlement } from './middleware/requireEntitlement.js';
import { createRequireInternalToken } from './middleware/requireInternalToken.js';
import { createRequirePlatformAdmin } from './middleware/requirePlatformAdmin.js';
import { createResolveBusiness } from './middleware/resolveBusiness.js';
import { createAdminService } from './modules/admin/adminService.js';
import { createAILogService } from './modules/ai/aiLogService.js';
import { createGeminiProvider } from './modules/ai/geminiProvider.js';
import type { AIProvider } from './modules/ai/types.js';
import { createStubBillingProvider } from './modules/billing/stubBillingProvider.js';
import type { BillingProvider } from './modules/billing/types.js';
import { createDairyService } from './modules/dairy/dairyService.js';
import { createSalesAnalysisService } from './modules/insights/salesAnalysisService.js';
import { createCustomerService } from './modules/khata/customerService.js';
import { createLedgerService } from './modules/khata/ledgerService.js';
import { createOnboardingService } from './modules/onboarding/service.js';
import { createMockPaymentProvider } from './modules/payments/mockProvider.js';
import { createPaymentService } from './modules/payments/paymentService.js';
import type { PaymentProvider } from './modules/payments/types.js';
import { createReminderService } from './modules/reminders/reminderService.js';
import { createSubscriptionService } from './modules/subscriptions/subscriptionService.js';
import { createInboundWhatsAppProcessor } from './modules/whatsapp/inboundProcessor.js';
import {
  createWhatsAppMediaClient,
  type WhatsAppMediaClient,
} from './modules/whatsapp/mediaClient.js';
import { createWhatsAppClient, type WhatsAppClient } from './modules/whatsapp/whatsappClient.js';
import { createAdminRouter } from './routes/admin.js';
import { createAuthRouter } from './routes/auth.js';
import { createBusinessesRouter } from './routes/businesses.js';
import { createCustomersRouter } from './routes/customers.js';
import { createDairyRouter } from './routes/dairy.js';
import { createHealthRouter } from './routes/health.js';
import { createLedgerRouter, createReportsRouter } from './routes/ledger.js';
import { createMeRouter } from './routes/me.js';
import { createPaymentsRouter } from './routes/payments.js';
import { createInternalRemindersRouter, createRemindersRouter } from './routes/reminders.js';
import {
  createInternalSubscriptionsRouter,
  createSubscriptionsRouter,
} from './routes/subscriptions.js';
import { createTransactionsRouter } from './routes/transactions.js';
import { createWebhooksRouter } from './routes/webhooks.js';
import type { DbPoolLike } from './services/auditLog.js';
import { createMagicLinkService, type ExchangeUserForSessionFn } from './services/magicLink.js';

export interface CreateAppDeps {
  env: ApiEnv;
  logger?: Logger;
  checkDb?: () => Promise<DbStatus>;
  pool?: DbPoolLike;
  verifyAuthToken?: VerifyAuthTokenFn;
  exchangeUserForSession?: ExchangeUserForSessionFn;
  whatsappClient?: WhatsAppClient;
  aiProvider?: AIProvider;
  mediaClient?: WhatsAppMediaClient;
  paymentProvider?: PaymentProvider;
  billingProvider?: BillingProvider;
  errorReporter?: ErrorReporter;
  now?: () => Date;
  onWebhookProcessorReady?: (processor: ReturnType<typeof createInboundWhatsAppProcessor>) => void;
  registerExtraRoutes?: (app: Express) => void;
}

export function createApp(deps: CreateAppDeps): Express {
  const { env } = deps;
  const logger = deps.logger ?? createLogger(env);
  const checkDb =
    deps.checkDb ??
    (async (): Promise<DbStatus> => ({
      connected: false,
      error: 'Database check not configured',
    }));

  const app = express();
  app.set('trust proxy', 1);

  // 1. Request ID middleware
  app.use(requestIdMiddleware);

  // 2. Structured request logger middleware
  app.use(createRequestLoggerMiddleware(logger));

  // 3. Security headers
  app.use(helmet());

  // 4. CORS allowlist
  const corsOptions: CorsOptions = {
    origin(origin, callback) {
      if (!origin) {
        callback(null, true);
        return;
      }
      if (env.corsAllowedOrigins.includes(origin)) {
        callback(null, true);
        return;
      }
      callback(new AppError(403, 'FORBIDDEN', 'Origin not allowed by CORS policy'));
    },
  };
  app.use(cors(corsOptions));

  // 5. Rate limiter (webhooks use dedicated webhookLimiter below)
  app.use(
    rateLimit({
      windowMs: env.RATE_LIMIT_WINDOW_MS,
      limit: env.RATE_LIMIT_MAX_REQUESTS,
      skip: (req) => isWebhookPath(req.originalUrl || req.url),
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
    }),
  );

  // 6. Webhook raw-body capture + JSON/URL-encoded body parsers
  app.use(initWebhookRawBody);
  app.use(express.json({ limit: '1mb', verify: rawBodyVerify }));
  app.use(express.urlencoded({ extended: false, limit: '1mb', verify: rawBodyVerify }));

  // 7. Routes
  app.use(createHealthRouter({ appVersion: env.APP_VERSION, checkDb }));
  if (deps.pool) {
    const supabaseAdmin = createSupabaseAdminClient(env);
    const verifyAuthToken = deps.verifyAuthToken ?? createSupabaseTokenVerifier(supabaseAdmin);
    const requireAuth = createRequireAuth(verifyAuthToken, deps.pool);
    const requirePlatformAdmin = createRequirePlatformAdmin(deps.pool);
    const resolveBusiness = createResolveBusiness(deps.pool);
    const magicLinkService = createMagicLinkService({
      env,
      pool: deps.pool,
      supabaseAdmin,
      logger,
      exchangeUserForSession: deps.exchangeUserForSession,
    });

    const customerService = createCustomerService(deps.pool);
    const ledgerService = createLedgerService({
      pool: deps.pool,
      maxTransactionAmountInr: env.MAX_TRANSACTION_AMOUNT_INR,
      now: deps.now,
    });
    const onboardingService = createOnboardingService({
      pool: deps.pool,
      supabaseAdmin,
      createMagicLink: magicLinkService.createMagicLink,
      logger,
      now: deps.now,
    });
    const whatsappClient = deps.whatsappClient ?? createWhatsAppClient({ env, logger });
    const allowDemoCheckout = env.ALLOW_DEMO_CHECKOUT ?? env.NODE_ENV !== 'production';
    const paymentProvider =
      deps.paymentProvider ??
      createMockPaymentProvider({
        apiPublicUrl: env.API_PUBLIC_URL,
        webhookSecret: env.PAYMENT_WEBHOOK_SECRET,
      });
    const paymentService = createPaymentService({
      pool: deps.pool,
      paymentProvider,
      checkoutEnabled: allowDemoCheckout || paymentProvider.name !== 'mock',
      ledgerService,
      logger,
      now: deps.now,
    });
    const reminderService = createReminderService({
      pool: deps.pool,
      ledgerService,
      paymentService,
      whatsappClient,
      logger,
      now: deps.now,
    });
    const dairyService = createDairyService({
      pool: deps.pool,
      ledgerService,
      now: deps.now,
    });
    const billingProvider = deps.billingProvider ?? createStubBillingProvider(env.API_PUBLIC_URL);
    const subscriptionService = createSubscriptionService({
      pool: deps.pool,
      billingProvider,
      demoCheckoutEnabled: allowDemoCheckout,
      logger,
      now: deps.now,
    });
    const aiLogService = createAILogService(deps.pool, logger);
    const aiProvider = deps.aiProvider ?? createGeminiProvider({ env, aiLogService, logger });
    const salesAnalysisService = createSalesAnalysisService({
      pool: deps.pool,
      aiProvider,
      logger,
      now: deps.now,
    });
    const mediaClient = deps.mediaClient ?? createWhatsAppMediaClient({ env });
    const inboundProcessor = createInboundWhatsAppProcessor({
      pool: deps.pool,
      whatsappClient,
      onboardingService,
      customerService,
      ledgerService,
      reminderService,
      dairyService,
      subscriptionService,
      salesAnalysisService,
      createMagicLink: magicLinkService.createMagicLink,
      aiProvider,
      mediaClient,
      aiConfidenceThreshold: env.AI_CONFIDENCE_THRESHOLD,
      maxTransactionAmountInr: env.MAX_TRANSACTION_AMOUNT_INR,
      largeAmountConfirmThresholdInr: env.LARGE_AMOUNT_CONFIRM_THRESHOLD_INR,
      logger,
      now: deps.now,
    });
    deps.onWebhookProcessorReady?.(inboundProcessor);

    const webhookLimiter = rateLimit({
      windowMs: env.WEBHOOK_RATE_LIMIT_WINDOW_MS,
      limit: env.WEBHOOK_RATE_LIMIT_MAX_REQUESTS,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      handler(req, res) {
        const payload: ApiError = {
          error: {
            code: 'RATE_LIMITED',
            message: 'Too many webhook requests, please try again shortly',
            requestId: req.id,
          },
        };
        res.status(429).json(payload);
      },
    });
    app.use('/api/webhooks', webhookLimiter);

    const checkReadEntitlement = createRequireEntitlement(subscriptionService, 'read');
    const checkWriteEntitlement = createRequireEntitlement(subscriptionService, 'write');
    const checkCustomerCreateEntitlement = createRequireEntitlement(
      subscriptionService,
      'create_customer',
    );
    const enforceMethodEntitlement =
      (options: { postCreatesCustomer?: boolean } = {}): RequestHandler =>
      (req, res, next) => {
        if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
          checkReadEntitlement(req, res, next);
          return;
        }
        if (options.postCreatesCustomer && req.method === 'POST') {
          checkCustomerCreateEntitlement(req, res, next);
          return;
        }
        checkWriteEntitlement(req, res, next);
      };

    app.use(createWebhooksRouter({ env, inboundProcessor, paymentService }));
    app.use(createAuthRouter({ env, consumeMagicLink: magicLinkService.consumeMagicLink }));
    app.use(createMeRouter({ pool: deps.pool, requireAuth }));
    app.use(createBusinessesRouter({ pool: deps.pool, requireAuth, resolveBusiness }));
    app.use(
      '/api/subscriptions',
      requireAuth,
      createSubscriptionsRouter({ subscriptionService, resolveBusiness }),
    );

    // Khata routes mount requireAuth + resolveBusiness at the prefix before sub-route :id params
    app.use(
      '/api/customers',
      requireAuth,
      resolveBusiness,
      enforceMethodEntitlement({ postCreatesCustomer: true }),
      createCustomersRouter({ customerService }),
    );
    app.use(
      '/api/transactions',
      requireAuth,
      resolveBusiness,
      enforceMethodEntitlement(),
      createTransactionsRouter({ ledgerService }),
    );
    app.use(
      '/api/ledger',
      requireAuth,
      resolveBusiness,
      checkReadEntitlement,
      createLedgerRouter({ ledgerService }),
    );
    app.use(
      '/api/reports',
      requireAuth,
      resolveBusiness,
      checkReadEntitlement,
      createReportsRouter({
        ledgerService,
        customerService,
        salesAnalysisService,
        subscriptionService,
      }),
    );
    app.use(
      '/api/reminders',
      requireAuth,
      resolveBusiness,
      enforceMethodEntitlement(),
      createRemindersRouter({ reminderService }),
    );
    app.use(
      '/api/payments',
      requireAuth,
      resolveBusiness,
      enforceMethodEntitlement(),
      createPaymentsRouter({ paymentService }),
    );
    app.use(
      '/api/dairy',
      requireAuth,
      resolveBusiness,
      requireBusinessType('dairy'),
      enforceMethodEntitlement(),
      createDairyRouter({ dairyService }),
    );
    app.use(
      '/api/internal/reminders',
      createRequireInternalToken(env.INTERNAL_REMINDERS_TOKEN),
      createInternalRemindersRouter({ reminderService }),
    );
    app.use(
      '/api/internal/subscriptions',
      createRequireInternalToken(env.INTERNAL_REMINDERS_TOKEN),
      createInternalSubscriptionsRouter({ subscriptionService, whatsappClient }),
    );

    const adminService = createAdminService({
      pool: deps.pool,
      supabaseAdmin,
      customerService,
      ledgerService,
      checkDb,
      now: deps.now,
    });
    app.use(
      '/api/admin',
      requireAuth,
      createAdminRouter({
        adminService,
        requirePlatformAdmin,
        evaluateAlerts: (windowHours) => evaluateOperationalAlerts(deps.pool!, windowHours),
      }),
    );
  }
  deps.registerExtraRoutes?.(app);

  // 8. 404 Not Found handler (Express 5-safe)
  app.use((req, res) => {
    const payload: ApiError = {
      error: {
        code: 'NOT_FOUND',
        message: 'Route not found',
        requestId: req.id,
      },
    };
    res.status(404).json(payload);
  });

  // 9. Central error handler + optional Sentry capture
  const errorReporter =
    deps.errorReporter ??
    createErrorReporter({
      dsn: env.SENTRY_DSN,
      environment: env.SENTRY_ENVIRONMENT,
      release: env.APP_VERSION,
      logger,
    });
  app.use(createErrorHandler(logger, errorReporter));

  return app;
}
