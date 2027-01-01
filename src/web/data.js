import fs from 'node:fs';
import path from 'node:path';
import { calendarDayDiff } from '../util.js';
import { kvGet } from '../db.js';
import { mailboxStatus } from '../domain/sync.js';
import { verifyAllEvidence } from '../dossier/model.js';
import { partnerStatus } from '../partners/hooks.js';

export function overviewData(ctx, now = new Date()) {
  const { db } = ctx;
  const trials = db.prepare(
    `SELECT * FROM trials
      ORDER BY CASE WHEN status IN ('watching', 'reminder_sent') THEN 0 ELSE 1 END,
               trial_end_at IS NULL, trial_end_at ASC, created_at DESC`,
  ).all();
  const cases = db.prepare(
    `SELECT c.*,
            t.ref AS trial_ref, t.status AS trial_status,
            (SELECT COUNT(*) FROM capture_steps s WHERE s.case_id = c.id) AS step_count,
            (SELECT COUNT(*) FROM evidence e WHERE e.case_id = c.id) AS evidence_count,
            (SELECT COUNT(*) FROM capture_instructions i WHERE i.case_id = c.id) AS instruction_count
       FROM cases c LEFT JOIN trials t ON t.id = c.trial_id
      ORDER BY c.created_at DESC`,
  ).all();
  const active = trials.filter((trial) => trial.status === 'watching' || trial.status === 'reminder_sent');
  const chargesAheadCents = active.reduce((sum, trial) => sum + (trial.amount_cents || 0), 0);
  const attention = active.filter((trial) => {
    if (!trial.trial_end_at) return false;
    const days = calendarDayDiff(trial.trial_end_at, now);
    return days <= 2;
  });
  const endingSoon = active.filter((trial) => {
    if (!trial.trial_end_at) return false;
    const days = calendarDayDiff(trial.trial_end_at, now);
    return days >= 0 && days <= 7;
  });
  const counts = {
    activeTrials: active.length,
    trials: trials.length,
    cases: cases.length,
    recordedCases: cases.filter((item) => item.status === 'recorded').length,
    pendingCases: cases.filter((item) => item.status === 'open' || item.status === 'capturing' || item.status === 'capture_failed').length,
    messages: db.prepare('SELECT COUNT(*) AS c FROM mail_messages').get().c,
    evidence: db.prepare('SELECT COUNT(*) AS c FROM evidence').get().c,
  };
  const featured = cases.find((item) => item.status === 'recorded') || cases[0] || null;
  return {
    trials, active, cases, attention, endingSoon, chargesAheadCents, counts, now, featured,
    integrity: verifyAllEvidence(ctx),
    mailbox: mailboxStatus(db, ctx.config),
  };
}

export function casesData(ctx) {
  const { db } = ctx;
  const cases = db.prepare(
    `SELECT c.*,
            t.ref AS trial_ref, t.status AS trial_status,
            (SELECT COUNT(*) FROM capture_steps s WHERE s.case_id = c.id) AS step_count,
            (SELECT COUNT(*) FROM evidence e WHERE e.case_id = c.id) AS evidence_count,
            (SELECT COUNT(*) FROM capture_instructions i WHERE i.case_id = c.id) AS instruction_count
       FROM cases c LEFT JOIN trials t ON t.id = c.trial_id
      ORDER BY c.created_at DESC`,
  ).all();
  const counts = {
    total: cases.length,
    recorded: cases.filter((item) => item.status === 'recorded').length,
    pending: cases.filter((item) => item.status !== 'recorded').length,
  };
  return { cases, counts };
}

export function systemData(ctx) {
  const { db, config } = ctx;
  const categories = db.prepare('SELECT category, COUNT(*) AS count FROM mail_messages GROUP BY category ORDER BY count DESC').all();
  const evidence = db.prepare('SELECT COUNT(*) AS count, COALESCE(SUM(bytes), 0) AS bytes FROM evidence').get();
  const cases = db.prepare('SELECT status, COUNT(*) AS count FROM cases GROUP BY status').all();
  const integrity = verifyAllEvidence(ctx);

  const dbFile = path.join(config.dataDir, 'dossier.sqlite');
  let dbBytes = 0;
  try {
    dbBytes = fs.statSync(dbFile).size;
  } catch {
    dbBytes = 0;
  }

  return {
    mailbox: mailboxStatus(db, config),
    categories,
    evidenceCount: evidence.count,
    evidenceBytes: evidence.bytes,
    caseStatuses: cases,
    integrity,
    dbBytes,
    dataDir: config.dataDir,
    tickSchedule: config.tickSchedule || '',
    connectorMode: config.agentmail.gatewayUrl ? 'Sprite connector gateway' : config.agentmail.apiBase ? 'Direct API (development)' : 'Not configured',
    captureEnabled: config.capture.enabled !== false,
    lastTickAt: kvGet(db, 'system:last_tick_at') || null,
    lastTickResult: kvGet(db, 'system:last_tick_result') || null,
    partners: partnerStatus(config),
  };
}
