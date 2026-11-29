/**
 * Process entry point (`npm start` runs the compiled dist/server.js).
 *
 * Responsibilities, in order:
 *  1. load and validate configuration (.env + environment), exiting with code 1 if invalid;
 *  2. build the Express app via createApp (src/app.ts) and start listening;
 *  3. handle shutdown: SIGTERM/SIGINT drain gracefully and exit 0; unhandled
 *     rejections / uncaught exceptions drain briefly and exit 1.
 *
 * Restarting after a crash is the orchestrator's job (Docker restart policy, Kubernetes);
 * nothing here restarts the process. Everything request-related lives in createApp,
 * so tests can build the app without opening a port.
 */
import 'dotenv/config';
import { createApp } from './app';
import { ConfigError, loadConfig } from './config/app.config';
import { AppLifecycle, registerProcessHandlers } from './utils/process';
import { createLogger } from './utils/logger';

/** After an uncaught error the state is suspect: drain briefly, then exit. */
const FATAL_GRACE_MS = 3_000;

const describeListenError = (error: NodeJS.ErrnoException, port: number): string => {
  switch (error.code) {
    case 'EADDRINUSE':
      return `port ${port} is already in use (is another instance running?)`;
    case 'EACCES':
      return `permission denied to listen on port ${port}`;
    default:
      return error.message;
  }
};

const start = (): void => {
  let config;
  try {
    config = loadConfig();
  } catch (error) {
    if (error instanceof ConfigError) {
      // Logger is configured from config, so report config problems directly.
      console.error(error.message);
      console.error(
        '\nSettings are read from environment variables or a .env file. For local development:\n' +
          '  cp .env.example .env\n' +
          'All settings are described in docs/CONFIGURATION.md.',
      );
      process.exit(1);
    }
    throw error;
  }

  const logger = createLogger(config.logLevel);
  if (config.auth.disabled) {
    logger.warn(
      'API key authentication is DISABLED (AUTH_DISABLED=true). Local development only; ' +
        'it is refused when NODE_ENV=production.',
    );
  }

  if (config.nodeEnv === 'production' && config.auth.plaintextKeysConfigured) {
    logger.warn(
      'Plaintext API keys are configured via API_KEYS. Prefer API_KEY_HASHES in production ' +
        '(generate with: npm run hash-key -- --generate).',
    );
  }

  const lifecycle = new AppLifecycle();
  const app = createApp(config, { logger, lifecycle });

  // Express 5 passes listen failures (e.g. port in use) to this callback.
  const server = app.listen(config.port, (error?: Error) => {
    if (error) {
      logger.fatal(
        { err: error },
        `Could not start the server: ${describeListenError(error as NodeJS.ErrnoException, config.port)}`,
      );
      process.exit(1);
    }
    const address = server.address();
    const port = typeof address === 'object' && address !== null ? address.port : config.port;
    logger.info(
      {
        port,
        quantityPrecision: config.order.quantityPrecision,
        defaultStockPrice: config.order.defaultStockPrice,
        authenticatedPartners: [...new Set(config.auth.apiKeys.map((k) => k.partnerId))],
        market: config.market,
      },
      `Order splitter API listening on http://localhost:${String(port)}`,
    );
  });

  // Slow-client protection (slowloris): headers must arrive within 20 s and the whole
  // request within 30 s (headersTimeout must not exceed requestTimeout to have any effect).
  server.headersTimeout = 20_000;
  server.requestTimeout = 30_000;
  // Keep idle connections open longer than a typical load balancer's idle timeout (60s),
  // otherwise the LB may reuse a socket Node has just closed and return a 502.
  server.keepAliveTimeout = 65_000;

  /**
   * Graceful shutdown:
   *  1. fail readiness (503) so the load balancer stops sending new traffic, but keep
   *     serving for `delayMs` while it notices (SHUTDOWN_DELAY_MS, e.g. 5 s on Kubernetes);
   *  2. stop accepting connections and let in-flight requests finish;
   *  3. exit, or force the exit after `timeoutMs`.
   */
  const shutdown = (reason: string, exitCode: 0 | 1, delayMs: number, timeoutMs: number): void => {
    if (lifecycle.isDraining) return;
    lifecycle.startDraining();
    logger.info({ reason, delayMs }, 'Shutting down: draining connections');

    setTimeout(() => {
      server.close(() => {
        logger.info('HTTP server closed');
        process.exit(exitCode);
      });
      server.closeIdleConnections();
    }, delayMs).unref();
    setTimeout(() => {
      logger.warn('Grace period elapsed; forcing exit');
      process.exit(exitCode === 0 ? 1 : exitCode);
    }, delayMs + timeoutMs).unref();
  };

  const { delayMs, timeoutMs } = config.shutdown;
  process.on('SIGTERM', () => {
    shutdown('SIGTERM', 0, delayMs, timeoutMs);
  });
  process.on('SIGINT', () => {
    shutdown('SIGINT', 0, delayMs, timeoutMs);
  });
  registerProcessHandlers(process, logger, (reason) => {
    if (lifecycle.isDraining) {
      // Already shutting down (e.g. a second fatal error): exit now.
      process.exit(1);
    }
    shutdown(reason, 1, 0, FATAL_GRACE_MS);
  });
};

start();
