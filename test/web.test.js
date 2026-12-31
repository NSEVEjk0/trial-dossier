import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeCtx, startTestApp, waitFor } from './support.js';
import { loadDemo } from '../src/domain/demo.js';

const KEY = 'test-action-key';
const NOW = new Date('2026-12-31T21:00:00.000Z');

test('pages render, cases resolve by reference and the record is protected', async (t) => {
  const { ctx } = makeCtx();
  const app = await startTestApp(ctx);
  t.after(async () => {
    await app.close();
    ctx.db.close();
  });
  ctx.config.publicUrl = app.url;
  loadDemo(ctx, { publicUrl: app.url, now: NOW });

  const home = await fetch(`${app.url}/`);
  assert.equal(home.status, 200);
  assert.match(home.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(home.headers.get('x-content-type-options'), 'nosniff');
  const homeHtml = await home.text();
  assert.match(homeHtml, /Your trials, on record\./);
  assert.match(homeHtml, /Paperkite/);
  assert.match(homeHtml, /No mailbox connection is configured/);
  assert.doesNotMatch(homeHtml, /data-run-sync/);

  const casesPage = await fetch(`${app.url}/cases`);
  assert.equal(casesPage.status, 200);
  const casesHtml = await casesPage.text();
  assert.match(casesHtml, /Case TD-0001/);
  assert.match(casesHtml, /Demonstration/);

  const byRef = await fetch(`${app.url}/cases/TD-0001`);
  assert.equal(byRef.status, 200);
  const caseHtml = await byRef.text();
  assert.match(caseHtml, /<title>Paperkite — Case TD-0001 · Trial Dossier<\/title>/);
  assert.match(caseHtml, /Message from Paperkite/);
  assert.match(caseHtml, /The public walkthrough has not been run yet\./);
  assert.match(caseHtml, /Actions are reserved to the owner through the private action key\./);

  const missing = await fetch(`${app.url}/cases/TD-9999`);
  assert.equal(missing.status, 404);
  assert.match(await missing.text(), /That page is not on record\./);

  assert.equal((await fetch(`${app.url}/method`)).status, 200);
  const system = await fetch(`${app.url}/system`);
  assert.equal(system.status, 200);
  assert.match(await system.text(), /AgentMail connection/);

  const demo = await fetch(`${app.url}/demo/paperkite/help/cancel-subscription`);
  assert.equal(demo.status, 200);
  assert.match(await demo.text(), /How to cancel your Paperkite subscription/);

  const apiStatus = await (await fetch(`${app.url}/api/status`)).json();
  assert.equal(apiStatus.ok, true);
  assert.equal(apiStatus.counts.cases, 1);
});

test('actions need the key; a walkthrough runs through the API and yields a dossier', async (t) => {
  const { ctx } = makeCtx();
  const app = await startTestApp(ctx);
  t.after(async () => {
    await app.close();
    ctx.db.close();
  });
  ctx.config.publicUrl = app.url;
  loadDemo(ctx, { publicUrl: app.url, now: NOW });

  const noKey = await fetch(`${app.url}/api/cases/TD-0001/capture`, { method: 'POST' });
  assert.equal(noKey.status, 401);
  const wrongKey = await fetch(`${app.url}/api/cases/TD-0001/capture`, { method: 'POST', headers: { 'x-action-key': 'wrong' } });
  assert.equal(wrongKey.status, 401);

  const cookieResponse = await fetch(`${app.url}/?key=${KEY}`, { redirect: 'manual' });
  assert.equal(cookieResponse.status, 302);
  const setCookie = cookieResponse.headers.get('set-cookie');
  assert.match(setCookie, /td_action=test-action-key/);
  assert.match(setCookie, /HttpOnly/);
  const cookie = setCookie.split(';')[0];

  const withCookie = await fetch(`${app.url}/`, { headers: { cookie } });
  assert.match(await withCookie.text(), /data-run-sync/);

  const capture = await fetch(`${app.url}/api/cases/TD-0001/capture`, { method: 'POST', headers: { 'x-action-key': KEY } });
  assert.equal(capture.status, 202);
  const started = await capture.json();
  assert.equal(started.ok, true);

  const final = await waitFor(async () => {
    const res = await fetch(`${app.url}/api/cases/TD-0001`);
    const data = await res.json();
    return data.status === 'recorded' ? data : null;
  }, { timeoutMs: 90_000, label: 'capture to finish' });
  assert.equal(final.captureOutcome, 'cancellation_instructions_found');

  const pdfResponse = await fetch(`${app.url}/cases/TD-0001/dossier.pdf`);
  assert.equal(pdfResponse.status, 200);
  assert.match(pdfResponse.headers.get('content-type'), /application\/pdf/);
  const pdfBytes = Buffer.from(await pdfResponse.arrayBuffer());
  assert.equal(pdfBytes.subarray(0, 5).toString(), '%PDF-');
  assert.ok(pdfBytes.length > 20_000);

  const caseHtml = await (await fetch(`${app.url}/cases/TD-0001`)).text();
  assert.match(caseHtml, /Public cancellation instructions found/);
  assert.match(caseHtml, /Followed the link/);
  assert.match(caseHtml, /All \d+ recorded files match their SHA-256 digests\./);

  const systemHtml = await (await fetch(`${app.url}/system`)).text();
  assert.match(systemHtml, /files match their recorded SHA-256 digests\./);
  assert.doesNotMatch(systemHtml, /integrity is-bad/);

  const dossierHtml = await (await fetch(`${app.url}/cases/TD-0001/dossier`)).text();
  assert.match(dossierHtml, /Trial Dossier · Evidence record/);
  assert.match(dossierHtml, /Terms stated at sign-up/);
  assert.match(dossierHtml, /Evidence manifest/);

  const evidenceMatch = /\/evidence\/(\d+)/.exec(caseHtml);
  assert.ok(evidenceMatch, 'the case page should reference evidence files');
  const fileResponse = await fetch(`${app.url}/evidence/${evidenceMatch[1]}`);
  assert.equal(fileResponse.status, 200);
  assert.ok((fileResponse.headers.get('content-type') || '').length > 0);

  /* Tampering with a recorded file is reported on the case page. */
  const screenshot = ctx.db.prepare(`SELECT * FROM evidence WHERE kind = 'screenshot' ORDER BY id LIMIT 1`).get();
  const screenshotPath = path.join(ctx.config.dataDir, screenshot.rel_path);
  const original = fs.readFileSync(screenshotPath);
  fs.appendFileSync(screenshotPath, 'tampered');
  const tamperedHtml = await (await fetch(`${app.url}/cases/TD-0001`)).text();
  assert.match(tamperedHtml, /1 changed since capture/);
  fs.writeFileSync(screenshotPath, original);
  const restoredHtml = await (await fetch(`${app.url}/cases/TD-0001`)).text();
  assert.match(restoredHtml, /All \d+ recorded files match their SHA-256 digests\./);
});
