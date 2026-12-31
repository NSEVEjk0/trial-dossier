import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db.js';
import { createApp } from '../src/web/server.js';

export function tempDir(prefix = 'td-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function makeCtx(env = {}) {
  const dir = tempDir();
  const config = loadConfig({
    DATA_DIR: dir,
    PORT: '0',
    PUBLIC_URL: 'https://dossier.test',
    ACTION_KEY: 'test-action-key',
    ...env,
  });
  const db = openDb(config.dataDir);
  return { ctx: { db, config }, dir };
}

export async function startTestApp(ctx) {
  const app = createApp(ctx);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  const url = `http://127.0.0.1:${port}`;
  app.locals.localBaseUrl = url;
  return {
    app,
    server,
    url,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

export async function startFixtureSite(handler) {
  const server = http.createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

export async function waitFor(check, { timeoutMs = 60_000, intervalMs = 250, label = 'condition' } = {}) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`Timed out waiting for ${label}.`);
}
