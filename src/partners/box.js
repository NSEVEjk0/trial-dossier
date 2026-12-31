import fs from 'node:fs';
import path from 'node:path';
import { callJson, GatewayError } from './http.js';
import { buildCaseModel } from '../dossier/model.js';
import { generateDossierPdf } from '../dossier/pdf.js';
import { addEvent, resolveCase } from '../domain/ledger.js';
import { nowIso } from '../util.js';

/** Box behind the Sprites connector gateway (api.box.com and upload files). */
export class BoxClient {
  constructor({ gatewayUrl, fetchImpl = fetch, timeoutMs = 90_000 }) {
    this.gatewayUrl = String(gatewayUrl || '').replace(/\/+$/, '');
    this.fetchImpl = fetchImpl;
    this.timeoutMs = timeoutMs;
    if (!this.gatewayUrl) throw new Error('The Box client requires a connector gateway URL.');
  }

  call(path, options = {}) {
    return callJson({
      baseUrl: this.gatewayUrl,
      path,
      timeoutMs: this.timeoutMs,
      fetchImpl: this.fetchImpl,
      ...options,
    });
  }

  async listFolderItems(folderId = '0') {
    const data = await this.call(`2.0/folders/${encodeURIComponent(folderId)}/items?fields=id,name,type&limit=100`);
    return Array.isArray(data.entries) ? data.entries : [];
  }

  /** Return a folder with this name under the parent, creating it when absent. */
  async ensureFolder(name, parentId = '0') {
    const items = await this.listFolderItems(parentId);
    const existing = items.find((item) => item.type === 'folder' && item.name === name);
    if (existing) return { id: existing.id, name, created: false };
    try {
      const data = await this.call('2.0/folders', { method: 'POST', json: { name, parent: { id: parentId } } });
      return { id: data.id, name: data.name || name, created: true };
    } catch (error) {
      const conflictId = error?.body?.context_info?.conflicts?.[0]?.id;
      if (error instanceof GatewayError && error.status === 409 && conflictId) {
        return { id: conflictId, name, created: false };
      }
      throw error;
    }
  }

  /**
   * Upload one file through the gateway's upload route. Box expects the
   * `attributes` field before the `file` field in the multipart body.
   */
  async uploadFile(folderId, { name, mime, content }) {
    const form = new FormData();
    form.append('attributes', JSON.stringify({ name, parent: { id: folderId } }));
    form.append('file', new Blob([content], { type: mime || 'application/octet-stream' }), name);
    const data = await this.call('upload/files/content', { method: 'POST', form });
    const entry = Array.isArray(data.entries) ? data.entries[0] : null;
    if (!entry) throw new GatewayError('Box did not return an entry for the uploaded file.', { status: 0, body: data });
    return entry;
  }
}

export function createBoxClient(config, deps = {}) {
  const gatewayUrl = config?.partners?.box?.gatewayUrl;
  if (!gatewayUrl) return null;
  return new BoxClient({ gatewayUrl, ...deps });
}

export function boxConfigured(config) {
  return Boolean(config?.partners?.box?.gatewayUrl);
}

/**
 * Archive the complete evidence set of a case to a Box folder:
 *   <root folder> / <reference> — <merchant> / <evidence files>
 * Returns a structured result; failures are recorded on the archive row and
 * as an event so that the case page can show what happened.
 */
export async function archiveCaseToBox(ctx, caseId, { now = new Date(), client = null, baseUrl = null, log = () => {} } = {}) {
  const { db, config } = ctx;
  const caseRow = resolveCase(db, caseId);
  if (!caseRow) return { ok: false, error: 'not_found', message: 'Case not found.' };

  const box = client || createBoxClient(config);
  if (!box) {
    return {
      ok: false,
      error: 'not_configured',
      message: 'No Box connector is configured for this deployment.',
    };
  }

  const at = nowIso(now);
  try {
    // Make sure the dossier PDF exists and matches the latest capture.
    try {
      await generateDossierPdf(ctx, caseRow.id, { baseUrl: baseUrl || ctx.localBaseUrl || `http://127.0.0.1:${config.port}` });
    } catch (error) {
      log(`[box] the dossier PDF could not be prepared: ${error.message}`);
    }

    const model = buildCaseModel(ctx, caseRow.id);
    const files = (model?.evidence || []).filter((item) => item.integrity.state !== 'missing');
    if (files.length === 0) throw new Error('The case has no evidence files to archive.');

    const root = await box.ensureFolder(config.partners.box.folderName, '0');
    const caseFolderName = `${caseRow.ref} — ${caseRow.merchant}`.slice(0, 200);
    const folder = await box.ensureFolder(caseFolderName, root.id);

    const uploaded = [];
    for (const item of files) {
      const full = path.join(config.dataDir, item.rel_path);
      if (!fs.existsSync(full)) {
        uploaded.push({ filename: item.filename, kind: item.kind, state: 'missing' });
        continue;
      }
      const content = fs.readFileSync(full);
      if (content.length > 45 * 1024 * 1024) {
        uploaded.push({ filename: item.filename, kind: item.kind, state: 'skipped', reason: 'larger than the Box upload limit' });
        continue;
      }
      const entry = await box.uploadFile(folder.id, { name: item.filename, mime: item.mime, content });
      uploaded.push({
        filename: item.filename,
        kind: item.kind,
        state: 'uploaded',
        boxFileId: entry.id || null,
        bytes: content.length,
        sha256: item.sha256,
      });
    }

    const sent = uploaded.filter((item) => item.state === 'uploaded');
    if (sent.length === 0) throw new Error('No evidence file could be uploaded to Box.');

    const folderPath = `${root.name} / ${folder.name}`;
    db.prepare(
      `INSERT INTO archives (case_id, provider, folder_id, folder_path, files_json, status, error, archived_at)
       VALUES (?, 'box', ?, ?, ?, 'archived', NULL, ?)
       ON CONFLICT(case_id) DO UPDATE SET
         provider = 'box', folder_id = excluded.folder_id, folder_path = excluded.folder_path,
         files_json = excluded.files_json, status = 'archived', error = NULL, archived_at = excluded.archived_at`,
    ).run(caseRow.id, folder.id, folderPath, JSON.stringify(uploaded), at);

    addEvent(db, {
      caseId: caseRow.id,
      at,
      kind: 'box_archived',
      title: 'Evidence archived to Box',
      detail: `${sent.length} ${sent.length === 1 ? 'file was' : 'files were'} copied to the Box folder “${folderPath}”.`,
    });

    return { ok: true, provider: 'box', folderId: folder.id, folderPath, files: uploaded, archivedAt: at };
  } catch (error) {
    const message = String(error?.message || error);
    db.prepare(
      `INSERT INTO archives (case_id, provider, folder_id, folder_path, files_json, status, error, archived_at)
       VALUES (?, 'box', NULL, NULL, '[]', 'failed', ?, ?)
       ON CONFLICT(case_id) DO UPDATE SET status = 'failed', error = excluded.error, archived_at = excluded.archived_at`,
    ).run(caseRow.id, message, at);
    addEvent(db, {
      caseId: caseRow.id,
      at,
      kind: 'box_archive_failed',
      title: 'Box archive did not complete',
      detail: message,
    });
    return { ok: false, error: 'box_error', message };
  }
}

export function getArchiveRow(db, caseId) {
  return db.prepare('SELECT * FROM archives WHERE case_id = ?').get(caseId) || null;
}
