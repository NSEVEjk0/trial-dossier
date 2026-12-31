import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { createApp } from './web/server.js';
import { resolveActionKey } from './web/auth.js';
import { runTick } from './domain/tick.js';

const config = loadConfig();
const db = openDb(config.dataDir);
const ctx = { db, config };
const app = createApp(ctx);

// Make sure an action key exists before the first request arrives.
resolveActionKey(ctx);

const server = app.listen(config.port, '0.0.0.0', () => {
  const address = server.address();
  const port = address && typeof address === 'object' ? address.port : config.port;
  app.locals.localBaseUrl = `http://127.0.0.1:${port}`;
  ctx.localBaseUrl = app.locals.localBaseUrl;
  console.log(`[trial-dossier] listening on 0.0.0.0:${port}`);
  console.log(`[trial-dossier] public URL: ${config.publicUrl}`);
  console.log(`[trial-dossier] data directory: ${config.dataDir}`);
  if (!config.actionKey) {
    console.log('[trial-dossier] ACTION_KEY is not set in the environment; a generated key is stored in the database. Run "node src/cli.js key" to print it.');
  }
  if (config.tickIntervalMs > 0) {
    const timer = setInterval(() => {
      runTick(ctx, { baseUrl: app.locals.localBaseUrl }).catch((error) => {
        console.error(`[trial-dossier] scheduled check failed: ${error.message}`);
      });
    }, config.tickIntervalMs);
    if (typeof timer.unref === 'function') timer.unref();
    console.log(`[trial-dossier] in-process check interval: ${config.tickIntervalMs} ms`);
  }
});

function shutdown(signal) {
  console.log(`[trial-dossier] received ${signal}; closing`);
  server.close(() => {
    try {
      db.close();
    } catch {
      /* already closed */
    }
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 5000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
