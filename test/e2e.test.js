import test from 'node:test';
import assert from 'node:assert/strict';
import { makeCtx, startTestApp, startFixtureSite } from './support.js';
import { readFixtureMessages } from '../src/domain/demo.js';
import { syncMailbox } from '../src/domain/sync.js';
import { runTick } from '../src/domain/tick.js';
import { verifyAllEvidence } from '../src/dossier/model.js';

test('mail arrives through a connector-style gateway and becomes a recorded case', async (t) => {
  const { ctx } = makeCtx();
  const app = await startTestApp(ctx);
  t.after(async () => {
    await app.close();
    ctx.db.close();
  });
  ctx.config.publicUrl = app.url;

  /* A stand-in for the AgentMail API behind a connector gateway. It serves the
     same paths the real gateway serves and, like the gateway, adds the
     credential upstream; requests from the Sprite carry no Authorization. */
  const fixtures = readFixtureMessages(app.url);
  const store = new Map(fixtures.map(({ raw }) => [raw.message_id, raw]));
  const authHeadersSeen = [];

  const gateway = await startFixtureSite((req, res) => {
    authHeadersSeen.push(req.headers.authorization || '');
    const url = new URL(req.url, 'http://gateway.test');
    const json = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const match = /^\/v1\/gateway\/agentmail\/conn_test(\/v0\/.*)$/.exec(url.pathname);
    if (!match) return json(404, { error: 'not_found' });
    const apiPath = match[1];
    if (apiPath === '/v0/inboxes') {
      return json(200, { count: 1, inboxes: [{ inbox_id: 'agent@agentmail.test', email: 'agent@agentmail.test' }] });
    }
    if (/^\/v0\/inboxes\/[^/]+\/messages$/.test(apiPath)) {
      const messages = [...store.values()].map((raw) => ({
        message_id: raw.message_id,
        thread_id: raw.thread_id,
        inbox_id: raw.inbox_id,
        timestamp: raw.timestamp,
        from: raw.from,
        to: raw.to,
        subject: raw.subject,
        preview: String(raw.text).slice(0, 80),
        labels: ['inbox'],
        size: 512,
        updated_at: raw.timestamp,
        created_at: raw.created_at,
      }));
      return json(200, { count: messages.length, messages, limit: 100 });
    }
    const messageMatch = /^\/v0\/inboxes\/[^/]+\/messages\/([^/]+)$/.exec(apiPath);
    if (messageMatch) {
      const raw = store.get(decodeURIComponent(messageMatch[1]));
      if (!raw) return json(404, { name: 'NotFound', message: 'Message not found.' });
      return json(200, raw);
    }
    return json(404, { error: 'not_found' });
  });
  t.after(async () => {
    await gateway.close();
  });

  ctx.config.agentmail.gatewayUrl = `${gateway.url}/v1/gateway/agentmail/conn_test`;
  ctx.config.agentmail.inboxId = '';
  ctx.config.agentmail.apiBase = '';
  ctx.config.agentmail.apiKey = '';
  ctx.config.mailboxAddress = '';

  const first = await syncMailbox(ctx, { now: new Date('2026-12-31T21:00:00.000Z') });
  assert.equal(first.ok, true);
  assert.equal(first.checked, 3);
  assert.equal(first.ingested, 3);
  assert.equal(first.trialIds.length, 1);
  assert.equal(first.caseIds.length, 1);

  // Requests passed through the gateway without an Authorization header.
  assert.ok(authHeadersSeen.length >= 4);
  assert.ok(authHeadersSeen.every((value) => value === ''), 'the Sprite must not send credentials through the gateway');

  // The inbox address was learned from the list endpoint.
  const mailbox = ctx.db.prepare(`SELECT value FROM kv WHERE key = 'mailbox:inbox_id'`).get();
  assert.equal(mailbox.value, 'agent@agentmail.test');

  const second = await syncMailbox(ctx, { now: new Date('2026-12-31T21:01:00.000Z') });
  assert.equal(second.ok, true);
  assert.equal(second.checked, 3);
  assert.equal(second.ingested, 0);

  const trial = ctx.db.prepare('SELECT * FROM trials').get();
  assert.equal(trial.status, 'charged');
  let caseRow = ctx.db.prepare('SELECT * FROM cases').get();
  assert.equal(caseRow.status, 'open');
  assert.equal(caseRow.charge_amount_cents, 1800);
  assert.equal(caseRow.target_source, 'merchant website');

  // The bundled fixtures describe a fictional merchant on a reserved .example
  // domain, so the test points the case at the built-in demonstration website
  // exactly as load-demo does for demonstration cases.
  ctx.db.prepare('UPDATE cases SET target_url = ?, target_source = ? WHERE id = ?').run(
    `${app.url}/demo/paperkite/`, 'link in the sign-up message', caseRow.id,
  );
  caseRow = ctx.db.prepare('SELECT * FROM cases').get();
  assert.equal(caseRow.target_url, `${app.url}/demo/paperkite/`);

  const tick = await runTick(ctx, { baseUrl: app.url, now: new Date('2026-12-31T21:05:00.000Z') });
  assert.equal(tick.sync.ok, true);
  assert.equal(tick.sync.ingested, 0);
  assert.equal(tick.captures.length, 1);
  assert.equal(tick.captures[0].ok, true);
  assert.equal(tick.captures[0].outcome, 'cancellation_instructions_found');
  assert.equal(tick.pdfs.length, 1);

  const recorded = ctx.db.prepare('SELECT * FROM cases').get();
  assert.equal(recorded.status, 'recorded');
  assert.equal(recorded.capture_outcome, 'cancellation_instructions_found');
  assert.match(recorded.capture_summary, /7 steps for cancelling/);

  const pdf = ctx.db.prepare(`SELECT * FROM evidence WHERE case_id = ? AND kind = 'dossier_pdf'`).get(recorded.id);
  assert.ok(pdf);
  assert.ok(pdf.bytes > 20_000);

  const integrity = verifyAllEvidence(ctx);
  assert.equal(integrity.total, 9);
  assert.equal(integrity.changed, 0);
  assert.equal(integrity.missing, 0);

  const tickSummary = ctx.db.prepare(`SELECT value FROM kv WHERE key = 'system:last_tick_result'`).get();
  assert.match(tickSummary.value, /Checked 3 messages/);
});
