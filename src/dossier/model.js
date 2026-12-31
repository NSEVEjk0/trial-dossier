import fs from 'node:fs';
import path from 'node:path';
import { sha256File } from '../util.js';
import { kvGet } from '../db.js';

function safeParse(value) {
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

export function evidenceIntegrity(config, row) {
  const full = path.join(config.dataDir, row.rel_path);
  if (!fs.existsSync(full)) return { state: 'missing', actual: null };
  const actual = sha256File(full);
  return { state: actual === row.sha256 ? 'verified' : 'changed', actual };
}

export function summarizeIntegrity(evidence) {
  const summary = { total: evidence.length, verified: 0, changed: 0, missing: 0 };
  for (const item of evidence) {
    if (item.integrity?.state === 'verified') summary.verified += 1;
    else if (item.integrity?.state === 'changed') summary.changed += 1;
    else summary.missing += 1;
  }
  summary.ok = summary.changed === 0 && summary.missing === 0;
  return summary;
}

/**
 * Assemble everything known about a case: the row itself, linked messages,
 * events, captured pages, instructions and evidence rows with a fresh
 * integrity check of every file on disk.
 */
export function buildCaseModel(ctx, caseId) {
  const { db, config } = ctx;
  const caseRow = db.prepare('SELECT * FROM cases WHERE id = ?').get(caseId);
  if (!caseRow) return null;

  const trial = caseRow.trial_id ? db.prepare('SELECT * FROM trials WHERE id = ?').get(caseRow.trial_id) : null;

  const documentRows = db.prepare(
    `SELECT d.role AS doc_role, d.excerpt AS doc_excerpt, m.*
       FROM case_documents d
       JOIN mail_messages m ON m.id = d.message_id
      WHERE d.case_id = ?
      ORDER BY m.sent_at ASC, m.id ASC`,
  ).all(caseId);
  const documents = documentRows.map((row) => ({ ...row, analyzed: safeParse(row.analyzed_json) }));

  const events = db.prepare('SELECT * FROM events WHERE case_id = ? ORDER BY at ASC, id ASC').all(caseId);

  const trialEvents = trial
    ? db.prepare(
      `SELECT * FROM events WHERE trial_id = ? AND case_id IS NULL ORDER BY at ASC, id ASC`,
    ).all(trial.id)
    : [];

  const steps = db.prepare('SELECT * FROM capture_steps WHERE case_id = ? ORDER BY step_no ASC').all(caseId);

  const instructions = db.prepare('SELECT * FROM capture_instructions WHERE case_id = ? ORDER BY id ASC').all(caseId)
    .map((row) => ({ ...row, steps: safeParse(row.steps_json) || [] }));

  const evidence = db.prepare('SELECT * FROM evidence WHERE case_id = ? ORDER BY id ASC').all(caseId)
    .map((row) => ({ ...row, integrity: evidenceIntegrity(config, row) }));

  const manifestRow = evidence.find((row) => row.kind === 'manifest');
  let manifest = null;
  if (manifestRow) {
    try {
      manifest = JSON.parse(fs.readFileSync(path.join(config.dataDir, manifestRow.rel_path), 'utf8'));
    } catch {
      manifest = null;
    }
  }

  const screenshotByStep = new Map();
  for (const item of evidence) {
    if (item.kind === 'screenshot' && item.step_no) screenshotByStep.set(item.step_no, item);
  }
  const recording = evidence.find((item) => item.kind === 'recording') || null;
  const dossierPdf = evidence.find((item) => item.kind === 'dossier_pdf') || null;

  /* Sign-up promises: quoted sentences from the linked sign-up message. */
  const signupDoc = documents.find((doc) => doc.doc_role === 'signup') || null;
  const promises = signupDoc?.analyzed?.promises || [];
  const cancellationPromise = promises.find((item) => item.kind === 'cancellation') || null;
  const pricingPromises = promises.filter((item) => item.kind === 'pricing');
  const trialPromises = promises.filter((item) => item.kind === 'trial');

  const chargeDoc = documents.find((doc) => doc.doc_role === 'charge') || null;
  const cancellationDocs = documents.filter((doc) => doc.doc_role === 'cancellation');
  const correspondence = documents.filter((doc) => !['signup', 'charge', 'cancellation'].includes(doc.doc_role));

  /* Partner additions: Box archive, voice statements and Pinecone memory. */
  const archiveRow = db.prepare('SELECT * FROM archives WHERE case_id = ?').get(caseRow.id) || null;
  const archive = archiveRow ? { ...archiveRow, files: safeParse(archiveRow.files_json) || [] } : null;
  const statements = db.prepare('SELECT * FROM case_statements WHERE case_id = ? ORDER BY id ASC').all(caseRow.id);
  const related = db.prepare('SELECT * FROM memory_matches WHERE case_id = ? ORDER BY score DESC').all(caseRow.id);
  const memoryIndexedAt = kvGet(db, `pinecone:case:${caseRow.id}`);

  return {
    case: caseRow,
    trial,
    documents,
    signupDoc,
    chargeDoc,
    cancellationDocs,
    correspondence,
    promises,
    cancellationPromise,
    pricingPromises,
    trialPromises,
    events,
    trialEvents,
    steps,
    instructions,
    evidence,
    manifest,
    screenshotByStep,
    recording,
    dossierPdf,
    integrity: summarizeIntegrity(evidence),
    origin: caseRow.origin || 'mailbox',
    archive,
    statements,
    related,
    memoryIndexedAt,
  };
}

/** Verify every evidence file in the database. Returns counts by state. */
export function verifyAllEvidence(ctx) {
  const rows = ctx.db.prepare('SELECT * FROM evidence').all();
  const summary = { total: rows.length, verified: 0, changed: 0, missing: 0, problems: [] };
  for (const row of rows) {
    const integrity = evidenceIntegrity(ctx.config, row);
    if (integrity.state === 'verified') summary.verified += 1;
    else if (integrity.state === 'changed') { summary.changed += 1; summary.problems.push({ id: row.id, case_id: row.case_id, filename: row.filename, state: 'changed' }); }
    else { summary.missing += 1; summary.problems.push({ id: row.id, case_id: row.case_id, filename: row.filename, state: 'missing' }); }
  }
  summary.ok = summary.changed === 0 && summary.missing === 0;
  return summary;
}
