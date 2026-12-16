import { createApp } from './app.js';
import { loadEnvOrExit } from './config/env.js';
import { checkDbConnection, createDbPool } from './db/pool.js';
import { createLogger } from './lib/logger.js';

const env = loadEnvOrExit();
const logger = createLogger(env);
const pool = createDbPool(env);

let recoverInboundMessages: (() => Promise<void>) | undefined;
const app = createApp({
  env,
  logger,
  pool,
  checkDb: () => checkDbConnection(pool),
  onWebhookProcessorReady: (processor) => {
    recoverInboundMessages = processor.drainQueue;
  },
});

const server = app.listen(env.PORT, () => {
  logger.info(
    {
      port: env.PORT,
      nodeEnv: env.NODE_ENV,
      version: env.APP_VERSION,
    },
    'HisabAI API server listening',
  );
});

void recoverInboundMessages?.();
const inboundRecoveryTimer = setInterval(() => void recoverInboundMessages?.(), 5000);
inboundRecoveryTimer.unref();

let isShuttingDown = false;

function shutdown(signal: NodeJS.Signals): void {
  if (isShuttingDown) {
    return;
  }
  isShuttingDown = true;
  clearInterval(inboundRecoveryTimer);

  logger.info({ signal }, 'Shutting down HisabAI API server');

  const forceExitTimer = setTimeout(() => {
    logger.error('Forced shutdown after timeout');
    process.exit(1);
  }, 5000);
  forceExitTimer.unref();

  server.close((serverErr) => {
    if (serverErr) {
      logger.error({ err: serverErr }, 'Error closing HTTP server');
    }

    void pool
      .end()
      .then(() => {
        clearTimeout(forceExitTimer);
        logger.info('HisabAI API server shutdown complete');
        process.exit(serverErr ? 1 : 0);
      })
      .catch((poolErr: unknown) => {
        clearTimeout(forceExitTimer);
        logger.error({ err: poolErr }, 'Error closing database pool');
        process.exit(1);
      });
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
