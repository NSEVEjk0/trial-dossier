import crypto from 'node:crypto';
import { kvGet, kvSet } from '../db.js';

/**
 * The action key protects routes that start work: checking the mailbox,
 * running a walkthrough and rebuilding a dossier. If ACTION_KEY is not set in
 * the environment, a random key is generated once and kept in the database.
 */
export function resolveActionKey(ctx) {
  if (ctx.config.actionKey) return ctx.config.actionKey;
  let key = kvGet(ctx.db, 'action:key');
  if (!key) {
    key = crypto.randomBytes(24).toString('base64url');
    kvSet(ctx.db, 'action:key', key);
  }
  return key;
}

export function safeEqual(a, b) {
  const left = Buffer.from(String(a ?? ''));
  const right = Buffer.from(String(b ?? ''));
  if (left.length === 0 || left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

export function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    const name = part.slice(0, index).trim();
    if (!name) continue;
    try {
      out[name] = decodeURIComponent(part.slice(index + 1).trim());
    } catch {
      out[name] = part.slice(index + 1).trim();
    }
  }
  return out;
}

export function actionCookieName() {
  return 'td_action';
}

export function hasActionKey(req, ctx) {
  const expected = resolveActionKey(ctx);
  const header = req.get('x-action-key');
  if (header && safeEqual(header, expected)) return true;
  const cookies = parseCookies(req.headers.cookie);
  const cookie = cookies[actionCookieName()];
  return Boolean(cookie && safeEqual(cookie, expected));
}
