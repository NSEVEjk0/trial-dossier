import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../src/config.js';
import { makeCtx } from './support.js';
import { normalizeAgentMailMessage } from '../src/mail/forward.js';
import { analyzeMessage } from '../src/mail/classify.js';
import { ingestMessage, recomputeReminders } from '../src/domain/ledger.js';

const PUBLIC_URL = 'https://dossier.test';
const NOW = new Date('2026-12-31T12:00:00.000Z');

function fixtureRaw(name) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'fixtures', 'mail', name), 'utf8').replaceAll('{{PUBLIC_URL}}', PUBLIC_URL));
}

function message(name) {
  return normalizeAgentMailMessage(fixtureRaw(name));
}

test('sign-up, ending notice and receipt build one trial and one case', () => {
  const { ctx } = makeCtx();
  const { db } = ctx;

  const welcome = ingestMessage(db, message('01-paperkite-welcome.json'), { origin: 'demo', now: NOW });
  assert.equal(welcome.status, 'ingested');
  assert.equal(welcome.category, 'trial_started');
  assert.deepEqual(welcome.actions.map((action) => action.type), ['trial_created']);

  let trial = db.prepare('SELECT * FROM trials').get();
  assert.equal(trial.ref, 'TR-0001');
  assert.equal(trial.merchant, 'Paperkite');
  assert.equal(trial.status, 'watching');
  assert.equal(trial.trial_end_at, '2026-12-31T00:00:00.000Z');
  assert.equal(trial.amount_cents, 1800);
  assert.equal(trial.product, 'Paperkite Monthly');

  const again = ingestMessage(db, message('01-paperkite-welcome.json'), { now: NOW });
  assert.equal(again.status, 'duplicate');
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM trials').get().c, 1);

  const ending = ingestMessage(db, message('02-paperkite-ending-notice.json'), { now: NOW });
  assert.equal(ending.category, 'trial_ending');
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM trials').get().c, 1);

  const receipt = ingestMessage(db, message('03-paperkite-receipt.json'), { origin: 'demo', now: NOW });
  assert.equal(receipt.category, 'charge_receipt');
  assert.deepEqual(receipt.actions.map((action) => action.type), ['case_created']);

  trial = db.prepare('SELECT * FROM trials').get();
  assert.equal(trial.status, 'charged');
  const caseRow = db.prepare('SELECT * FROM cases').get();
  assert.equal(caseRow.ref, 'TD-0001');
  assert.equal(caseRow.merchant, 'Paperkite');
  assert.equal(caseRow.charge_amount_cents, 1800);
  assert.equal(caseRow.charge_date, '2026-12-31T08:05:00.000Z');
  assert.equal(caseRow.status, 'open');
  assert.equal(caseRow.target_url, 'https://paperkite.example/');
  assert.equal(caseRow.target_source, 'merchant website');
  assert.equal(trial.charge_case_id, caseRow.id);

  const docs = db.prepare('SELECT role FROM case_documents WHERE case_id = ?').all(caseRow.id).map((row) => row.role).sort();
  assert.deepEqual(docs, ['charge', 'signup']);

  const kinds = db.prepare('SELECT kind FROM events ORDER BY id').all().map((row) => row.kind);
  assert.ok(kinds.includes('trial_added'));
  assert.ok(kinds.includes('charge_recorded'));
  assert.ok(kinds.includes('case_opened'));
  db.close();
});

test('a reminder is recorded once when a trial is within two days of ending', () => {
  const { ctx } = makeCtx();
  const { db } = ctx;
  const raw = fixtureRaw('01-paperkite-welcome.json');
  raw.message_id = 'welcome-reminder-test';
  raw.text = raw.text.replaceAll('31 December 2026', '1 January 2027');
  raw.html = raw.html.replaceAll('31 December 2026', '1 January 2027');

  const now = new Date('2026-12-31T09:00:00.000Z');
  ingestMessage(db, normalizeAgentMailMessage(raw), { now });
  const trial = db.prepare('SELECT * FROM trials').get();
  assert.equal(trial.trial_end_at, '2027-01-01T00:00:00.000Z');

  const created = recomputeReminders(db, { now });
  assert.equal(created.length, 1);
  assert.equal(created[0].daysLeft, 1);

  const after = db.prepare('SELECT * FROM trials').get();
  assert.equal(after.status, 'reminder_sent');
  assert.ok(after.reminder_sent_at);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM reminders').get().c, 1);

  assert.equal(recomputeReminders(db, { now }).length, 0);
  const reminderEvents = db.prepare(`SELECT * FROM events WHERE kind = 'reminder'`).all();
  assert.equal(reminderEvents.length, 1);
  assert.match(reminderEvents[0].title, /ends tomorrow/i);
  assert.match(reminderEvents[0].detail, /Paperkite/);
  db.close();
});

test('a cancellation confirmation closes the trial and joins the case', () => {
  const { ctx } = makeCtx();
  const { db } = ctx;
  for (const name of ['01-paperkite-welcome.json', '02-paperkite-ending-notice.json', '03-paperkite-receipt.json']) {
    ingestMessage(db, message(name), { now: NOW });
  }
  const cancellation = normalizeAgentMailMessage({
    message_id: 'cancel-confirm-1',
    inbox_id: 'agent@agentmail.test',
    thread_id: 'demo-paperkite-trial',
    timestamp: '2027-01-02T10:00:00.000Z',
    from: 'Paperkite <billing@paperkite.example>',
    to: ['agent@agentmail.test'],
    subject: 'Your subscription has been cancelled',
    text: 'Your subscription has been cancelled. You will not be charged again. Thank you for trying Paperkite.',
  });
  const outcome = ingestMessage(db, cancellation, { now: NOW });
  assert.equal(outcome.category, 'cancellation_confirmed');

  const trial = db.prepare('SELECT * FROM trials').get();
  assert.equal(trial.status, 'cancelled');
  const caseRow = db.prepare('SELECT * FROM cases').get();
  const docs = db.prepare('SELECT role FROM case_documents WHERE case_id = ?').all(caseRow.id).map((row) => row.role).sort();
  assert.deepEqual(docs, ['cancellation', 'charge', 'signup']);
  const events = db.prepare(`SELECT kind FROM events WHERE case_id = ?`).all(caseRow.id).map((row) => row.kind);
  assert.ok(events.includes('cancellation_confirmed'));
  db.close();
});

test('a repeated receipt for the same trial and date does not open a second case', () => {
  const { ctx } = makeCtx();
  const { db } = ctx;
  ingestMessage(db, message('01-paperkite-welcome.json'), { now: NOW });
  ingestMessage(db, message('03-paperkite-receipt.json'), { now: NOW });

  const raw = fixtureRaw('03-paperkite-receipt.json');
  raw.message_id = 'demo-paperkite-receipt-duplicate-content';
  const outcome = ingestMessage(db, normalizeAgentMailMessage(raw), { now: NOW });
  assert.equal(outcome.status, 'ingested');
  assert.deepEqual(outcome.actions.map((action) => action.type), ['case_exists']);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM cases').get().c, 1);
  db.close();
});

test('a cancellation link in the receipt becomes the walkthrough start', () => {
  const { ctx } = makeCtx();
  const { db } = ctx;
  ingestMessage(db, message('01-paperkite-welcome.json'), { now: NOW });

  const raw = fixtureRaw('03-paperkite-receipt.json');
  raw.message_id = 'receipt-with-link';
  raw.html = '<p>Your subscription has renewed. <a href="https://paperkite.example/account/billing">Manage your subscription</a></p>';
  const normalized = normalizeAgentMailMessage(raw);
  const analysis = analyzeMessage(normalized);
  assert.equal(analysis.cancelLinks[0].url, 'https://paperkite.example/account/billing');
  ingestMessage(db, normalized, { now: NOW, analyzed: analysis });

  const caseRow = db.prepare('SELECT * FROM cases').get();
  assert.equal(caseRow.target_url, 'https://paperkite.example/account/billing');
  assert.equal(caseRow.target_source, 'link in the receipt message');
  db.close();
});

test('a receipt without a tracked trial still opens a case', () => {
  const { ctx } = makeCtx();
  const { db } = ctx;
  const raw = fixtureRaw('03-paperkite-receipt.json');
  raw.message_id = 'receipt-only';
  const outcome = ingestMessage(db, normalizeAgentMailMessage(raw), { now: NOW });
  assert.deepEqual(outcome.actions.map((action) => action.type), ['case_created']);
  const caseRow = db.prepare('SELECT * FROM cases').get();
  assert.equal(caseRow.trial_id, null);
  assert.equal(caseRow.charge_amount_cents, 1800);
  db.close();
});
