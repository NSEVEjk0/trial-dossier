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

/* ------------------------------------------------------------------ */
/* Owner sessions (WorkOS AuthKit sign-in)                             */
/* ------------------------------------------------------------------ */

export function authSecret(ctx) {
  return ctx.config.sessionSecret || resolveActionKey(ctx);
}

export function signSessionPayload(secret, payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const mac = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${mac}`;
}

export function verifySessionPayload(secret, token) {
  if (!token || typeof token !== 'string') return null;
  const dot = token.lastIndexOf('.');
  if (dot <= 0) return null;
  const body = token.slice(0, dot);
  const mac = token.slice(dot + 1);
  const expected = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  if (!safeEqual(mac, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!payload || typeof payload !== 'object') return null;
    if (payload.exp && Date.now() > payload.exp) return null;
    return payload;
  } catch {
    return null;
  }
}

export function userCookieName() {
  return 'td_user';
}

export function createUserSession(ctx, user, ttlMs = 1000 * 60 * 60 * 24 * 14) {
  const name = [user.firstName, user.lastName].filter(Boolean).join(' ').trim();
  return signSessionPayload(authSecret(ctx), {
    sub: user.id,
    email: user.email || '',
    name,
    org: user.organizationId || null,
    exp: Date.now() + ttlMs,
  });
}

export function currentUser(req, ctx) {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[userCookieName()];
  if (!token) return null;
  const payload = verifySessionPayload(authSecret(ctx), token);
  if (!payload || !payload.sub) return null;
  return payload;
}

export function hasActionKey(req, ctx) {
  const expected = resolveActionKey(ctx);
  const header = req.get('x-action-key');
  if (header && safeEqual(header, expected)) return true;
  const cookies = parseCookies(req.headers.cookie);
  const cookie = cookies[actionCookieName()];
  if (cookie && safeEqual(cookie, expected)) return true;
  // A signed-in WorkOS user is an owner and may use the actions.
  return Boolean(currentUser(req, ctx));
}
