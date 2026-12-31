import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS kv (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS mail_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  external_id TEXT NOT NULL UNIQUE,
  origin TEXT NOT NULL DEFAULT 'mailbox',
  inbox_id TEXT,
  thread_id TEXT,
  from_addr TEXT,
  from_name TEXT,
  to_addrs TEXT,
  subject TEXT,
  sent_at TEXT,
  received_at TEXT,
  body_text TEXT,
  body_html TEXT,
  links_json TEXT,
  category TEXT,
  confidence REAL,
  merchant_key TEXT,
  analyzed_json TEXT,
  ingested_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS trials (
  id TEXT PRIMARY KEY,
  ref TEXT NOT NULL UNIQUE,
  merchant_key TEXT NOT NULL,
  merchant TEXT NOT NULL,
  merchant_domain TEXT,
  product TEXT,
  status TEXT NOT NULL DEFAULT 'watching',
  trial_start_at TEXT,
  trial_end_at TEXT,
  trial_end_source TEXT,
  amount_cents INTEGER,
  currency TEXT,
  reminder_sent_at TEXT,
  signup_message_id INTEGER,
  charge_case_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cases (
  id TEXT PRIMARY KEY,
  ref TEXT NOT NULL UNIQUE,
  origin TEXT NOT NULL DEFAULT 'mailbox',
  trial_id TEXT,
  merchant TEXT NOT NULL,
  merchant_domain TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  charge_amount_cents INTEGER,
  currency TEXT,
  charge_date TEXT,
  target_url TEXT,
  target_source TEXT,
  capture_outcome TEXT,
  capture_summary TEXT,
  capture_started_at TEXT,
  capture_finished_at TEXT,
  capture_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS case_documents (
  case_id TEXT NOT NULL,
  message_id INTEGER NOT NULL,
  role TEXT NOT NULL,
  excerpt TEXT,
  PRIMARY KEY (case_id, message_id)
);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  case_id TEXT,
  trial_id TEXT,
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  detail TEXT
);

CREATE TABLE IF NOT EXISTS capture_steps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  case_id TEXT NOT NULL,
  step_no INTEGER NOT NULL,
  url TEXT,
  title TEXT,
  action TEXT,
  note TEXT,
  signals_json TEXT,
  observed_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS capture_instructions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  case_id TEXT NOT NULL,
  title TEXT,
  steps_json TEXT NOT NULL,
  source_url TEXT
);

CREATE TABLE IF NOT EXISTS evidence (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  case_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  step_no INTEGER,
  filename TEXT NOT NULL,
  rel_path TEXT NOT NULL,
  mime TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  caption TEXT,
  captured_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reminders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  trial_id TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  due_at TEXT,
  acknowledged_at TEXT
);

CREATE TABLE IF NOT EXISTS archives (
  case_id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  folder_id TEXT,
  folder_path TEXT,
  files_json TEXT,
  status TEXT NOT NULL,
  error TEXT,
  archived_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS case_statements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  case_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'voice',
  source TEXT NOT NULL DEFAULT 'upload',
  filename TEXT,
  mime TEXT,
  transcript TEXT NOT NULL,
  confidence REAL,
  model TEXT,
  evidence_id INTEGER,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS memory_matches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  case_id TEXT NOT NULL,
  matched_ref TEXT,
  matched_case_id TEXT,
  merchant TEXT,
  score REAL,
  snippet TEXT,
  queried_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_trials_status ON trials(status);
CREATE INDEX IF NOT EXISTS idx_cases_status ON cases(status);
CREATE INDEX IF NOT EXISTS idx_events_case ON events(case_id);
CREATE INDEX IF NOT EXISTS idx_evidence_case ON evidence(case_id);
CREATE INDEX IF NOT EXISTS idx_steps_case ON capture_steps(case_id);
CREATE INDEX IF NOT EXISTS idx_documents_case ON case_documents(case_id);
CREATE INDEX IF NOT EXISTS idx_messages_category ON mail_messages(category);
CREATE INDEX IF NOT EXISTS idx_statements_case ON case_statements(case_id);
CREATE INDEX IF NOT EXISTS idx_memory_case ON memory_matches(case_id);
`;

export function openDb(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const dbPath = path.join(dataDir, 'dossier.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  return db;
}

export function closeDb(db) {
  try {
    db.close();
  } catch {
    /* already closed */
  }
}

/** Run `fn` inside a transaction. Nested calls reuse the outer transaction. */
export function transaction(db, fn) {
  if (db.__inTransaction) return fn();
  db.exec('BEGIN IMMEDIATE');
  db.__inTransaction = true;
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* nothing to roll back */
    }
    throw error;
  } finally {
    db.__inTransaction = false;
  }
}

export function kvGet(db, key) {
  const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(key);
  return row ? row.value : null;
}

export function kvSet(db, key, value) {
  db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value));
}

const REF_PREFIX = { case: 'TD', trial: 'TR' };

export function nextRef(db, namespace) {
  const key = `ref:${namespace}`;
  return transaction(db, () => {
    const current = Number(kvGet(db, key) || 0) + 1;
    kvSet(db, key, current);
    const prefix = REF_PREFIX[namespace] || namespace.toUpperCase().slice(0, 2);
    return `${prefix}-${String(current).padStart(4, '0')}`;
  });
}
