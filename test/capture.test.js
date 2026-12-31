import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeCtx, startFixtureSite } from './support.js';
import { runCapture } from '../src/capture/engine.js';
import { sha256File } from '../src/util.js';

const PAGES = {
  '/landing': '<!doctype html><html><head><title>Example Home</title></head><body><h1>Example</h1><nav><a href="/help">Help</a> <a href="/signin">Sign in</a> <a href="/pricing">Pricing</a></nav></body></html>',
  '/help': '<!doctype html><html><head><title>Help Centre</title></head><body><h1>Help Centre</h1><ul><li><a href="/help/cancel">How do I cancel my subscription?</a></li><li><a href="/help/billing">Billing and receipts</a></li></ul></body></html>',
  '/help/cancel': '<!doctype html><html><head><title>How to cancel your subscription</title></head><body><article><h1>How to cancel your subscription</h1><h2>Steps</h2><ol><li>Sign in to your Example account.</li><li>Open Settings and select Billing.</li><li>Press Cancel plan and confirm.</li></ol></article></body></html>',
  '/landing-wall': '<!doctype html><html><head><title>Example</title></head><body><h1>Example</h1><a href="/signin">Account settings</a></body></html>',
  '/signin': '<!doctype html><html><head><title>Sign in to Example</title></head><body><h1>Sign in to Example</h1><p>Sign in to continue.</p><form><input type="email" name="email"><input type="password" name="password"><button type="submit">Sign in</button></form></body></html>',
  '/works': '<!doctype html><html><head><title>Account</title></head><body><h1>Account</h1><a href="/works/confirm">Cancel subscription</a></body></html>',
  '/works/confirm': '<!doctype html><html><head><title>Cancel subscription</title></head><body><h1>Cancel subscription</h1><p>We are sorry to see you go.</p><button>Cancel membership now</button></body></html>',
  '/blocked': '<!doctype html><html><head><title>Just a moment...</title></head><body><h1>Checking your browser</h1><p>Verify you are human to continue.</p></body></html>',
};

function handle(req, res) {
  const { pathname } = new URL(req.url, 'http://fixture.test');
  const body = PAGES[pathname];
  if (!body) {
    res.writeHead(404, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><title>Page not found</title><h1>Page not found</h1>');
    return;
  }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(body);
}

async function runFixture(pagePath) {
  const { ctx } = makeCtx();
  ctx.config.capture.maxSteps = 5;
  ctx.config.capture.budgetMs = 40_000;
  const site = await startFixtureSite(handle);
  const outDir = path.join(ctx.config.dataDir, `capture-${pagePath.replace(/\W+/g, '-')}`);
  try {
    const run = await runCapture({
      startUrl: `${site.url}${pagePath}`,
      outputDir: outDir,
      caseInfo: { id: 'case-test', ref: 'TD-0001', merchant: 'Example', merchantDomain: 'example.test' },
      config: ctx.config,
    });
    return { run, outDir };
  } finally {
    await site.close();
  }
}

test('the walkthrough follows public links and records published cancellation steps', async () => {
  const { run, outDir } = await runFixture('/landing');

  assert.equal(run.outcome, 'cancellation_instructions_found');
  assert.equal(run.steps.length, 3);
  assert.deepEqual(run.steps.map((step) => new URL(step.url).pathname), ['/landing', '/help', '/help/cancel']);
  assert.equal(run.instructions.length, 1);
  assert.equal(run.instructions[0].steps.length, 3);
  assert.match(run.instructions[0].steps[0], /Sign in/);
  assert.match(run.summary, /No cancellation control was reachable without an account/);
  assert.match(run.summary, /used no account, submitted no forms/);

  assert.equal(run.artifacts.filter((item) => item.kind === 'screenshot').length, 3);
  assert.equal(run.artifacts.filter((item) => item.kind === 'dom').length, 3);
  assert.equal(run.artifacts.filter((item) => item.kind === 'recording').length, 1);
  assert.equal(run.artifacts.filter((item) => item.kind === 'manifest').length, 1);

  for (const artifact of run.artifacts) {
    const full = path.join(outDir, artifact.file);
    assert.ok(fs.existsSync(full), `${artifact.file} should exist`);
    assert.equal(artifact.bytes, fs.statSync(full).size);
    assert.equal(artifact.sha256, sha256File(full));
  }

  const manifest = JSON.parse(fs.readFileSync(path.join(outDir, 'manifest.json'), 'utf8'));
  assert.equal(manifest.schema, 'trial-dossier/manifest@1');
  assert.equal(manifest.recorded.outcome, 'cancellation_instructions_found');
  assert.equal(manifest.steps.length, 3);
  assert.equal(manifest.method.account_used, false);
  assert.equal(run.manifestSha256, sha256File(path.join(outDir, 'manifest.json')));
  assert.ok(fs.statSync(path.join(outDir, 'recording.webm')).size > 1000);
});

test('a sign-in page ends the walkthrough and is recorded as the stopping point', async () => {
  const { run } = await runFixture('/landing-wall');
  assert.equal(run.outcome, 'login_required');
  assert.equal(run.loginStepNo, 2);
  assert.equal(run.steps.length, 2);
  assert.equal(new URL(run.finalUrl).pathname, '/signin');
  assert.match(run.steps[1].note, /Sign-in page/);
  assert.match(run.summary, /reaching a sign-in page at step 2/);
});

test('a visible cancellation button is recorded but never pressed', async () => {
  const { run } = await runFixture('/works');
  assert.equal(run.outcome, 'cancel_control_visible');
  assert.equal(run.controlStepNo, 2);
  assert.equal(run.controlText, 'Cancel membership now');
  assert.equal(new URL(run.finalUrl).pathname, '/works/confirm');
  assert.match(run.summary, /did not activate the control/);
  assert.match(run.summary, /Cancel membership now/);
});

test('an automated-access check stops the walkthrough', async () => {
  const { run } = await runFixture('/blocked');
  assert.equal(run.outcome, 'blocked_by_bot_check');
  assert.equal(run.botStepNo, 1);
  assert.equal(run.steps.length, 1);
  assert.match(run.summary, /automated-access check/);
});

test('a missing page is recorded as not found', async () => {
  const { run } = await runFixture('/missing');
  assert.equal(run.outcome, 'not_found');
  assert.equal(run.notFoundStepNo, 1);
  assert.match(run.summary, /page-not-found/);
});
