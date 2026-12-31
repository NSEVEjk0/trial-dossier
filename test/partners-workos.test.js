import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { makeCtx, startTestApp, startFixtureSite } from './support.js';
import { workosConfigured } from '../src/partners/workos.js';

function base64url(buffer) {
  return buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

test('WorkOS AuthKit sign-in unlocks the owner actions with a PKCE exchange', async (t) => {
  const { ctx } = makeCtx();
  const app = await startTestApp(ctx);
  t.after(async () => {
    await app.close();
    ctx.db.close();
  });

  const seen = [];
  const workos = await startFixtureSite(async (req, res) => {
    const url = new URL(req.url, 'http://mock.workos');
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks);
    const prefix = '/v1/gateway/workos/conn_test';
    const json = (status, payload) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(payload));
    };
    if (!url.pathname.startsWith(prefix)) return json(404, {});
    const apiPath = url.pathname.slice(prefix.length);
    let body = null;
    try {
      body = JSON.parse(raw.toString('utf8'));
    } catch {
      body = null;
    }
    seen.push({ path: apiPath, headers: { ...req.headers }, body });
    if (apiPath === '/user_management/authenticate' && req.method === 'POST') {
      return json(200, {
        user: { id: 'user_01', email: 'owner@example.test', first_name: 'Ada', last_name: 'Lovelace' },
        organization_id: 'org_01',
        access_token: 'token',
        refresh_token: 'refresh',
      });
    }
    return json(404, {});
  });
  t.after(() => workos.close());

  ctx.config.partners.workos.clientId = 'client_123';
  ctx.config.partners.workos.redirectUri = `${app.url}/auth/workos/callback`;
  ctx.config.partners.workos.apiBase = 'https://api.workos.test';
  ctx.config.partners.workos.gatewayUrl = `${workos.url}/v1/gateway/workos/conn_test`;
  assert.equal(workosConfigured(ctx.config), true);

  /* System page: the partner is connected and the sign-in button is offered. */
  const anonymousSystem = await (await fetch(`${app.url}/system`)).text();
  assert.match(anonymousSystem, /Sign in with WorkOS/);
  assert.match(anonymousSystem, /Partner connections/);

  /* Start the flow. */
  const start = await fetch(`${app.url}/auth/workos?next=/cases`, { redirect: 'manual' });
  assert.equal(start.status, 302);
  const location = new URL(start.headers.get('location'));
  assert.equal(location.origin + location.pathname, 'https://api.workos.test/user_management/authorize');
  assert.equal(location.searchParams.get('client_id'), 'client_123');
  assert.equal(location.searchParams.get('redirect_uri'), `${app.url}/auth/workos/callback`);
  assert.equal(location.searchParams.get('response_type'), 'code');
  assert.equal(location.searchParams.get('provider'), 'authkit');
  assert.equal(location.searchParams.get('code_challenge_method'), 'S256');
  const challenge = location.searchParams.get('code_challenge');
  const state = location.searchParams.get('state');
  assert.ok(challenge && state);
  assert.equal(location.searchParams.get('client_secret'), null);
  assert.equal(location.searchParams.get('api_key'), null);

  /* Callback exchanges the code together with the PKCE verifier. */
  const callback = await fetch(`${app.url}/auth/workos/callback?code=auth-code-1&state=${encodeURIComponent(state)}`, { redirect: 'manual' });
  assert.equal(callback.status, 302);
  assert.equal(callback.headers.get('location'), '/cases');
  const setCookie = callback.headers.get('set-cookie');
  assert.match(setCookie, /td_user=/);
  assert.match(setCookie, /HttpOnly/);

  assert.equal(seen.length, 1);
  assert.equal(seen[0].path, '/user_management/authenticate');
  assert.equal(seen[0].body.grant_type, 'authorization_code');
  assert.equal(seen[0].body.code, 'auth-code-1');
  assert.equal(seen[0].body.client_id, 'client_123');
  assert.equal(seen[0].body.client_secret, undefined);
  const computedChallenge = base64url(crypto.createHash('sha256').update(seen[0].body.code_verifier).digest());
  assert.equal(computedChallenge, challenge);
  assert.ok(!seen[0].headers.authorization, 'the exchange must not carry a credential');

  /* A state value cannot be used twice. */
  const replay = await fetch(`${app.url}/auth/workos/callback?code=auth-code-1&state=${encodeURIComponent(state)}`, { redirect: 'manual' });
  assert.equal(replay.status, 400);

  const tdCookie = setCookie.split(';')[0];

  /* Without a session the action is refused; with the session it passes the check. */
  const before = await fetch(`${app.url}/api/cases/does-not-exist/capture`, { method: 'POST' });
  assert.equal(before.status, 401);
  const after = await fetch(`${app.url}/api/cases/does-not-exist/capture`, { method: 'POST', headers: { cookie: tdCookie } });
  assert.equal(after.status, 404);

  const home = await (await fetch(`${app.url}/`, { headers: { cookie: tdCookie } })).text();
  assert.match(home, /Ada Lovelace/);
  assert.match(home, /Sign out/);
  const signedInSystem = await (await fetch(`${app.url}/system`, { headers: { cookie: tdCookie } })).text();
  assert.match(signedInSystem, /Signed in with WorkOS as/);
  assert.match(signedInSystem, /owner@example\.test/);

  /* A tampered cookie is rejected. */
  const tampered = `${tdCookie.slice(0, -2)}xx`;
  const bad = await fetch(`${app.url}/api/cases/does-not-exist/capture`, { method: 'POST', headers: { cookie: tampered } });
  assert.equal(bad.status, 401);

  /* Signing out clears the session cookie. */
  const logout = await fetch(`${app.url}/auth/logout`, { method: 'POST', headers: { cookie: tdCookie }, redirect: 'manual' });
  assert.equal(logout.status, 303);
  assert.match(logout.headers.get('set-cookie'), /td_user=;.*Max-Age=0/);
});

test('without WorkOS configuration the sign-in routes are not available', async (t) => {
  const { ctx } = makeCtx();
  const app = await startTestApp(ctx);
  t.after(async () => {
    await app.close();
    ctx.db.close();
  });
  const response = await fetch(`${app.url}/auth/workos`, { redirect: 'manual' });
  assert.equal(response.status, 404);
  const system = await (await fetch(`${app.url}/system`)).text();
  assert.match(system, /WorkOS sign-in is not configured/);
});
