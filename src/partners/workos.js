import crypto from 'node:crypto';
import { callJson } from './http.js';
import { kvGet, kvSet } from '../db.js';

/**
 * WorkOS AuthKit sign-in (authorization code flow with PKCE).
 *
 * The browser is sent to WorkOS to sign in. The code exchange needs only the
 * client id and the PKCE verifier. When the deployment has a Custom API
 * connector for api.workos.com (WORKOS_GATEWAY_URL), the exchange goes
 * through the Sprites gateway; otherwise it goes directly to WorkOS.
 */
export function workosConfigured(config) {
  const w = config?.partners?.workos;
  return Boolean(w?.clientId && w?.redirectUri);
}

function tokenEndpoint(config) {
  const w = config.partners.workos;
  return w.gatewayUrl || w.apiBase || 'https://api.workos.com';
}

function safeNext(value) {
  const next = typeof value === 'string' ? value : '/';
  return next.startsWith('/') && !next.startsWith('//') ? next : '/';
}

export function startWorkosAuthorization(ctx, { next = '/' } = {}) {
  const { db, config } = ctx;
  const w = config.partners.workos;
  if (!workosConfigured(config)) throw new Error('WorkOS sign-in is not configured for this deployment.');

  const state = crypto.randomBytes(18).toString('base64url');
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  kvSet(db, `auth:state:${state}`, JSON.stringify({
    verifier,
    next: safeNext(next),
    exp: Date.now() + 10 * 60 * 1000,
  }));

  const params = new URLSearchParams({
    client_id: w.clientId,
    redirect_uri: w.redirectUri,
    response_type: 'code',
    provider: 'authkit',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
  });
  return `${w.apiBase}/user_management/authorize?${params.toString()}`;
}

export async function completeWorkosAuthorization(ctx, { code, state, fetchImpl = fetch }) {
  const { db, config } = ctx;
  if (!workosConfigured(config)) throw new Error('WorkOS sign-in is not configured for this deployment.');
  if (!code || !state) throw new Error('The sign-in response is missing a code or a state value.');

  const raw = kvGet(db, `auth:state:${state}`);
  if (!raw) throw new Error('This sign-in attempt is unknown or has already been used.');
  db.prepare('DELETE FROM kv WHERE key = ?').run(`auth:state:${state}`);

  let saved;
  try {
    saved = JSON.parse(raw);
  } catch {
    throw new Error('This sign-in attempt could not be read.');
  }
  if (!saved || Date.now() > saved.exp) throw new Error('This sign-in attempt has expired. Please start again.');

  const data = await callJson({
    baseUrl: tokenEndpoint(config),
    path: 'user_management/authenticate',
    method: 'POST',
    json: {
      client_id: config.partners.workos.clientId,
      grant_type: 'authorization_code',
      code,
      code_verifier: saved.verifier,
    },
    fetchImpl,
  });

  const user = data.user || {};
  if (!user.id) throw new Error('WorkOS did not return a user for this sign-in.');
  return {
    user: {
      id: user.id,
      email: user.email || '',
      firstName: user.first_name || '',
      lastName: user.last_name || '',
      organizationId: data.organization_id || null,
    },
    next: safeNext(saved.next),
  };
}

export function displayName(user) {
  if (!user) return '';
  const name = [user.firstName, user.lastName].filter(Boolean).join(' ').trim();
  return name || user.email || user.sub || 'Signed in';
}
