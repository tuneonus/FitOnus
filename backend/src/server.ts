// Expand threadpool before any libuv operations (crypto, DNS, file I/O)
process.env.UV_THREADPOOL_SIZE = process.env.UV_THREADPOOL_SIZE || '64';

import http from 'node:http';
import { createApp } from './app.js';
import { assertAiBackendConfigured, ConfigError, loadConfig, type AppConfig } from './config/env.js';
import { createContainer } from './container.js';
import { createPool } from './database/pool.js';
import { setupDnsFallback } from './database/dns-fallback.js';
import { createLogger } from './shared/logging/logger.js';

setupDnsFallback();

function loadConfigOrExit(): AppConfig {
  try {
    const config = loadConfig();
    assertAiBackendConfigured(config); // AI Coach needs the Python AI backend: fail at startup, not at the first chat
    return config;
  } catch (error) {
    // The logger needs config, so report on stderr as JSON. Issues name keys only, never values.
    const issues =
      error instanceof ConfigError ? error.issues : ['Unexpected error while reading configuration'];
    process.stderr.write(`${JSON.stringify({ level: 'fatal', msg: 'Invalid configuration', issues })}\n`);
    process.exit(1);
  }
}

function main(): void {
  const config = loadConfigOrExit();
  const logger = createLogger(config.log);
  if (config.isProduction && config.database.ssl === 'disable') {
    logger.warn('DATABASE_SSL=disable in production: only acceptable on a trusted private network');
  }

  if (config.email.provider === 'none') {
    logger.warn('EMAIL_PROVIDER is not configured: password reset is disabled (endpoints answer 503)');
  }

  if (!config.notifications.fcm) {
    logger.warn(
      'FCM_SERVICE_ACCOUNT_JSON/_BASE64 not configured: push notifications cannot be sent (inbox still works)',
    );
  } else {
    // The project id is not a secret; it must equal `project_id` in the mobile google-services.json.
    logger.info(
      {
        fcmProjectId: config.notifications.fcm.projectId,
        dryRun: config.notifications.fcm.dryRun,
        dispatcherEnabled: config.notifications.dispatcher.enabled,
      },
      'Push delivery configured (FCM HTTP v1)',
    );
    if (config.notifications.fcm.dryRun) {
      logger.warn('FCM_DRY_RUN=true: pushes are validated by FCM but never delivered');
    }
  }

  // Only the bucket name and public origin are logged (neither is a secret); the access keys never are.
  if (!config.media.r2) {
    logger.warn(
      'R2_* not configured: notification images cannot be uploaded (text notifications are unaffected)',
    );
  } else {
    logger.info(
      { r2Bucket: config.media.r2.bucket, mediaOrigin: config.media.r2.publicBaseUrl },
      'Notification image storage configured (Cloudflare R2)',
    );
  }

  // Only the bucket name is logged (not a secret); the access key and secret never are.
  if (!config.media.privateMedia) {
    logger.warn(
      'R2_PRIVATE_* not configured: profile pictures and progress photos are unavailable (the app shows "not available")',
    );
  } else {
    logger.info(
      {
        privateBucket: config.media.privateMedia.bucket,
        urlTtlSeconds: config.media.privateMedia.urlTtlSeconds,
        purgeEnabled: config.media.privateMedia.purgeEnabled,
      },
      'Private member-photo storage configured (Cloudflare R2)',
    );
  }

  // The URL carries the password and is never logged; host and TLS flag are logged when the connection opens.
  if (!config.redis) {
    logger.warn(
      'REDIS_URL not configured: rate limits, the AI burst limit and stream/token replay protection are per instance ' +
        '(exact only while the API runs as a single instance)',
    );
  }

  const pool = createPool(config.database, logger);
  const container = createContainer(config, pool, logger);
  const app = createApp({ config, logger, container });
  if (config.notifications.dispatcher.enabled) container.notifications?.dispatcher?.start();
  // Removes the private photos that members deleted (and those of deleted accounts) from the private bucket.
  if (container.privateMedia?.purgeEnabled) container.privateMedia.purger.start();
  // Records subscription expiries and queues lifecycle notices (expiry, reminders, AI usage warnings).
  if (config.subscriptions.lifecycle.enabled) container.subscriptions?.lifecycleWorker?.start();
  // Starts background memory extraction worker loop.
  container.coach?.memoryWorker?.start();
  // Wakes the AI backend now: on an idle host it was probably asleep too, and Node just woke for a request.
  void container.coach?.aiWarmer?.warmUp();
  const server = http.createServer(app);
  // Allow up to 65s at the socket layer so 25-28s AI calls and SSE streams do not race a 30s cutoff;
  // per-route AI calls and database queries still enforce their own shorter timeouts (15-28s / 10s).
  server.requestTimeout = 65_000;
  server.headersTimeout = 20_000;
  server.keepAliveTimeout = 5_000;

  let stopping = false;
  const shutdown = (reason: string, exitCode = 0): void => {
    if (stopping) return;
    stopping = true;
    container.lifecycle.beginShutdown();
    logger.info({ reason }, 'Shutting down');

    const forceExit = setTimeout(() => {
      logger.error('Graceful shutdown timed out; forcing exit');
      server.closeAllConnections();
      process.exit(1);
    }, config.http.shutdownTimeoutMs);
    forceExit.unref();

    // Stop scheduling new sends immediately; in-flight ones finish before the pool closes.
    const dispatcherStopped = Promise.all([
      container.notifications?.dispatcher?.stop() ?? Promise.resolve(),
      container.privateMedia?.purger.stop() ?? Promise.resolve(),
      container.coach?.memoryWorker?.stop() ?? Promise.resolve(),
      container.subscriptions?.lifecycleWorker?.stop() ?? Promise.resolve(),
    ]);

    server.close((error) => {
      dispatcherStopped
        .catch(() => undefined)
        // Redis closes after the HTTP server, so requests still in flight can finish their rate-limit and lock calls.
        .then(() => Promise.all([pool.end(), container.redis?.stop() ?? Promise.resolve()]))
        .catch((poolError: unknown) => logger.error({ err: poolError }, 'Error closing database pool'))
        .finally(() => {
          if (error) logger.error({ err: error }, 'Error closing HTTP server');
          logger.info('Shutdown complete');
          process.exit(error ? 1 : exitCode);
        });
    });
    // Keep-alive sockets with no in-flight request would otherwise hold close() open.
    server.closeIdleConnections();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('unhandledRejection', (reason) => {
    logger.fatal({ err: reason }, 'Unhandled promise rejection');
    shutdown('unhandledRejection', 1);
  });
  process.on('uncaughtException', (error) => {
    logger.fatal({ err: error }, 'Uncaught exception');
    shutdown('uncaughtException', 1);
  });

  server.on('error', (error) => {
    logger.fatal({ err: error }, 'HTTP server failed to start');
    process.exit(1);
  });
  const listen = (): void => {
    server.listen(config.http.port, config.http.host, () => {
      logger.info({ host: config.http.host, port: config.http.port, env: config.env }, 'Server listening');
      // Pre-warm database connection in background so initial client requests don't suffer cold-start delay
      pool
        .query('SELECT 1')
        .then(() => {
          logger.info('PostgreSQL connection pool pre-warmed and ready');
        })
        .catch((err) => {
          logger.warn({ err }, 'Background PostgreSQL pre-warm failed');
        });
    });
  };

  // Wait (bounded by REDIS_CONNECT_TIMEOUT_MS) for Redis before taking traffic, so fail-closed limiters do not refuse
  // the first requests while the connection is still opening. `start` never rejects: Redis being down never stops
  // the API from starting.
  void (container.redis ? container.redis.start() : Promise.resolve(true)).then(() => {
    if (!stopping) listen();
  });
}

main();
