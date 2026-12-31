import fs from 'node:fs';
import path from 'node:path';
import { runCapture } from './engine.js';
import { shortOutcomeLabel } from './summary.js';
import { addEvent, getCaseRow } from '../domain/ledger.js';
import { nowIso, utcStamp, hostOf } from '../util.js';

let queue = Promise.resolve();
const active = new Set();

export function isCaptureActive(caseId) {
  return active.has(caseId);
}

/** Queue a capture so that only one walkthrough runs at a time in this process. */
export function enqueueCapture(ctx, caseId, options = {}) {
  const job = queue
    .then(() => performCapture(ctx, caseId, options))
    .catch((error) => ({ ok: false, error: String(error?.message || error) }));
  queue = job.then(() => undefined, () => undefined);
  return job;
}

function captionFor(artifact, run) {
  if (artifact.kind === 'screenshot') {
    const step = run.steps.find((item) => item.step_no === artifact.step_no);
    const title = step?.title ? ` — ${step.title}` : '';
    return `Screenshot of step ${artifact.step_no}${title}`;
  }
  if (artifact.kind === 'dom') {
    return `Page source of step ${artifact.step_no}`;
  }
  if (artifact.kind === 'recording') {
    return 'Screen recording of the walkthrough';
  }
  if (artifact.kind === 'manifest') {
    return 'SHA-256 hash manifest of this capture';
  }
  return artifact.file;
}

/**
 * Run one walkthrough for a case and persist its steps, instructions,
 * evidence rows and events.
 */
export async function performCapture(ctx, caseId, { now = new Date(), log = () => {} } = {}) {
  const { db, config } = ctx;
  const caseRow = getCaseRow(db, caseId);
  if (!caseRow) return { ok: false, error: 'not_found' };
  if (active.has(caseId) || caseRow.status === 'capturing') return { ok: false, error: 'already_capturing' };
  if (config.capture.enabled === false) return { ok: false, error: 'capture_disabled' };
  if (!caseRow.target_url) return { ok: false, error: 'no_target', message: 'No starting address is recorded for this case.' };

  active.add(caseId);
  try {
    const startedAt = nowIso(now);
    // A re-run replaces the earlier capture so that the record has a single,
    // consistent set of files.
    db.prepare('DELETE FROM evidence WHERE case_id = ?').run(caseId);
    db.prepare('DELETE FROM capture_steps WHERE case_id = ?').run(caseId);
    db.prepare('DELETE FROM capture_instructions WHERE case_id = ?').run(caseId);
    db.prepare(
      `UPDATE cases SET status = 'capturing', capture_started_at = ?, capture_finished_at = NULL,
         capture_outcome = NULL, capture_summary = NULL, capture_error = NULL, updated_at = ? WHERE id = ?`,
    ).run(startedAt, startedAt, caseId);
    addEvent(db, {
      caseId,
      at: startedAt,
      kind: 'capture_started',
      title: 'Public walkthrough started',
      detail: `The walkthrough opened ${caseRow.target_url} in a fresh browser profile with no account.`,
    });

    const caseDir = path.join(config.dataDir, 'cases', caseId);
    try {
      fs.rmSync(caseDir, { recursive: true, force: true });
    } catch {
      /* already absent */
    }
    const outputDir = path.join(caseDir, `capture-${utcStamp(now)}`);

    const run = await runCapture({
      startUrl: caseRow.target_url,
      outputDir,
      caseInfo: {
        id: caseId, ref: caseRow.ref, merchant: caseRow.merchant, merchantDomain: caseRow.merchant_domain || '',
      },
      config,
      log,
    });

    const dirRel = path.relative(config.dataDir, outputDir).split(path.sep).join('/');

    for (const step of run.steps) {
      db.prepare(
        `INSERT INTO capture_steps (case_id, step_no, url, title, action, note, signals_json, observed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        caseId, step.step_no, step.url, step.title || '', step.action || '', step.note || null,
        JSON.stringify({ kind: step.signalsKind, status: step.status ?? null }), step.observedAt,
      );
    }
    for (const list of run.instructions) {
      db.prepare('INSERT INTO capture_instructions (case_id, title, steps_json, source_url) VALUES (?, ?, ?, ?)').run(
        caseId, list.title, JSON.stringify(list.steps), list.sourceUrl,
      );
    }
    for (const artifact of run.artifacts) {
      db.prepare(
        `INSERT INTO evidence (case_id, kind, step_no, filename, rel_path, mime, bytes, sha256, caption, captured_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        caseId, artifact.kind, artifact.step_no ?? null, artifact.file, `${dirRel}/${artifact.file}`,
        artifact.mime, artifact.bytes, artifact.sha256, captionFor(artifact, run), run.finishedAt,
      );
    }

    const failed = run.outcome === 'capture_failed' || run.outcome === 'page_unreachable';
    db.prepare(
      `UPDATE cases SET status = ?, capture_outcome = ?, capture_summary = ?, capture_finished_at = ?,
         capture_error = ?, updated_at = ? WHERE id = ?`,
    ).run(
      failed ? 'capture_failed' : 'recorded', run.outcome, run.summary, run.finishedAt,
      run.error || null, run.finishedAt, caseId,
    );
    addEvent(db, {
      caseId,
      at: run.finishedAt,
      kind: 'capture_completed',
      title: `Public walkthrough completed — ${shortOutcomeLabel(run.outcome)}`,
      detail: run.summary,
    });

    return {
      ok: true,
      caseId,
      outcome: run.outcome,
      summary: run.summary,
      steps: run.steps.length,
      evidence: run.artifacts.length,
      failed,
    };
  } catch (error) {
    const at = nowIso();
    const message = String(error?.message || error);
    db.prepare(
      `UPDATE cases SET status = 'capture_failed', capture_error = ?, capture_finished_at = ?, updated_at = ? WHERE id = ?`,
    ).run(message, at, at, caseId);
    addEvent(db, { caseId, at, kind: 'capture_failed', title: 'Walkthrough did not complete', detail: message });
    return { ok: false, error: message };
  } finally {
    active.delete(caseId);
  }
}

/** Run captures for every open case that has a starting address. */
export async function runPendingCaptures(ctx, { now = new Date(), log = () => {} } = {}) {
  if (ctx.config.autoCapture === false) return [];
  const rows = ctx.db.prepare(
    `SELECT id FROM cases WHERE status = 'open' AND target_url IS NOT NULL ORDER BY created_at ASC`,
  ).all();
  const results = [];
  for (const row of rows) {
    results.push(await performCapture(ctx, row.id, { now, log }));
  }
  return results;
}

export function targetHost(url) {
  return hostOf(url);
}
