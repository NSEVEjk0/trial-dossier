import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { getCaseRow } from '../domain/ledger.js';
import { nowIso, sha256File } from '../util.js';

const pending = new Map();

function isFresh(caseRow, row) {
  if (!row) return false;
  if (!caseRow.capture_finished_at) return true;
  return String(row.captured_at) >= String(caseRow.capture_finished_at);
}

/**
 * Render the printable dossier page to a PDF with the same browser used for
 * capture and store it as part of the case record. Calls for the same case are
 * serialized, and an up-to-date PDF is returned without re-rendering.
 */
export function generateDossierPdf(ctx, caseId, options = {}) {
  const key = `${ctx.config.dataDir}:${caseId}`;
  const previous = pending.get(key) || Promise.resolve();
  const job = previous.catch(() => {}).then(() => buildDossierPdf(ctx, caseId, options));
  pending.set(key, job);
  job.then(
    () => { if (pending.get(key) === job) pending.delete(key); },
    () => { if (pending.get(key) === job) pending.delete(key); },
  );
  return job;
}

async function buildDossierPdf(ctx, caseId, { baseUrl = null } = {}) {
  const { db, config } = ctx;
  const caseRow = getCaseRow(db, caseId);
  if (!caseRow) throw new Error('Case not found.');

  const existing = db.prepare(
    `SELECT * FROM evidence WHERE case_id = ? AND kind = 'dossier_pdf' ORDER BY id DESC LIMIT 1`,
  ).get(caseId);
  if (isFresh(caseRow, existing)) {
    const existingPath = path.join(config.dataDir, existing.rel_path);
    if (fs.existsSync(existingPath)) {
      return {
        evidenceId: existing.id,
        filePath: existingPath,
        filename: existing.filename,
        sha256: existing.sha256,
        bytes: existing.bytes,
        capturedAt: existing.captured_at,
        reused: true,
      };
    }
  }

  const origin = String(baseUrl || `http://127.0.0.1:${config.port}`).replace(/\/+$/, '');
  const dir = path.join(config.dataDir, 'cases', caseId, 'dossier');
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, `dossier-${caseRow.ref}.pdf`);

  const browser = await chromium.launch({
    headless: true,
    executablePath: config.capture.chromiumPath || undefined,
    chromiumSandbox: false,
    args: ['--disable-dev-shm-usage'],
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 1400 } });
    await page.goto(`${origin}/cases/${encodeURIComponent(caseId)}/dossier?print=1`, { waitUntil: 'networkidle', timeout: 40_000 });
    await page.evaluate(() => (document.fonts ? document.fonts.ready.then(() => true) : true)).catch(() => {});
    await page.waitForTimeout(300);
    await page.pdf({
      path: filePath,
      format: 'A4',
      printBackground: true,
      preferCSSPageSize: true,
      displayHeaderFooter: false,
      margin: { top: '16mm', bottom: '18mm', left: '15mm', right: '15mm' },
    });
  } finally {
    await browser.close();
  }

  const sha256 = sha256File(filePath);
  const bytes = fs.statSync(filePath).size;
  const relPath = path.relative(config.dataDir, filePath).split(path.sep).join('/');
  const capturedAt = nowIso();

  db.prepare(`DELETE FROM evidence WHERE case_id = ? AND kind = 'dossier_pdf'`).run(caseId);
  const info = db.prepare(
    `INSERT INTO evidence (case_id, kind, step_no, filename, rel_path, mime, bytes, sha256, caption, captured_at)
     VALUES (?, 'dossier_pdf', NULL, ?, ?, 'application/pdf', ?, ?, ?, ?)`,
  ).run(caseId, path.basename(filePath), relPath, bytes, sha256, `Dossier document for reference ${caseRow.ref}`, capturedAt);

  return {
    evidenceId: Number(info.lastInsertRowid),
    filePath,
    filename: path.basename(filePath),
    sha256,
    bytes,
    capturedAt,
    reused: false,
  };
}
