import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../config.js';
import { ingestMessage, recomputeReminders } from './ledger.js';
import { normalizeAgentMailMessage } from '../mail/forward.js';

/** Read the demonstration messages, substituting the deployment's public URL. */
export function readFixtureMessages(publicUrl) {
  const dir = path.join(ROOT, 'fixtures', 'mail');
  if (!fs.existsSync(dir)) return [];
  const url = String(publicUrl || '').replace(/\/+$/, '');
  return fs.readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((file) => {
      const rawText = fs.readFileSync(path.join(dir, file), 'utf8').replaceAll('{{PUBLIC_URL}}', url);
      return { file, raw: JSON.parse(rawText) };
    });
}

/**
 * Point demonstration cases whose starting address is a reserved .example
 * domain at the built-in demonstration website instead.
 */
export function applyDemoSiteTargets(db, publicUrl) {
  const url = String(publicUrl || '').replace(/\/+$/, '');
  const demoCases = db.prepare(`SELECT id, ref, target_url FROM cases WHERE origin = 'demo'`).all();
  for (const row of demoCases) {
    if (!row.target_url || /^https?:\/\/[^/]*\.example(\/|$)/i.test(row.target_url)) {
      db.prepare('UPDATE cases SET target_url = ?, target_source = ? WHERE id = ?').run(
        `${url}/demo/paperkite/`, 'link in the sign-up message', row.id,
      );
    }
  }
  return demoCases.map(({ id, ref }) => ({ id, ref }));
}

/**
 * Load the demonstration dataset into the ledger through the same pipeline
 * that mailbox messages take. Every message is marked with origin "demo".
 */
export function loadDemo(ctx, { publicUrl = null, now = new Date() } = {}) {
  const { db, config } = ctx;
  const url = String(publicUrl || config.publicUrl || `http://localhost:${config.port}`).replace(/\/+$/, '');
  const results = [];

  for (const { file, raw } of readFixtureMessages(url)) {
    const normalized = normalizeAgentMailMessage(raw);
    const outcome = ingestMessage(db, normalized, { origin: 'demo', now });
    results.push({
      file,
      status: outcome.status,
      category: outcome.category,
      actions: outcome.actions.map((action) => action.type),
    });
  }

  const cases = applyDemoSiteTargets(db, url);
  const reminders = recomputeReminders(db, { now });
  return { results, reminders: reminders.length, cases };
}
