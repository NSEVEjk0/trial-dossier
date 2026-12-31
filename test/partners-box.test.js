import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareRecordedCase, startFixtureSite } from './support.js';
import { archiveCaseToBox } from '../src/partners/box.js';

function parseMultipart(raw, contentType) {
  const match = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType || '');
  const boundary = match && (match[1] || match[2]);
  if (!boundary) return [];
  const parts = [];
  for (const chunk of raw.toString('latin1').split(`--${boundary}`)) {
    if (!chunk.includes('Content-Disposition')) continue;
    const index = chunk.indexOf('\r\n\r\n');
    if (index === -1) continue;
    const head = chunk.slice(0, index);
    const body = chunk.slice(index + 4).replace(/\r\n$/, '');
    parts.push({
      name: (/name="([^"]+)"/.exec(head) || [])[1] || '',
      filename: (/filename="([^"]+)"/.exec(head) || [])[1] || null,
      body,
    });
  }
  return parts;
}

/** A small stand-in for api.box.com behind the Sprites connector gateway. */
async function startMockBox() {
  const state = {
    children: new Map([['0', []]]),
    uploads: [],
    requests: [],
    folderPosts: 0,
    fail: false,
    nextId: 1,
  };
  const nextId = (prefix) => `${prefix}_${state.nextId++}`;

  const site = await startFixtureSite(async (req, res) => {
    const url = new URL(req.url, 'http://mock.box');
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks);
    state.requests.push({ method: req.method, path: url.pathname, headers: { ...req.headers } });
    const json = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const prefix = '/v1/gateway/box/conn_test';
    if (!url.pathname.startsWith(prefix)) return json(404, { message: 'Not found.' });
    const apiPath = url.pathname.slice(prefix.length);
    if (state.fail) return json(500, { message: 'Box gateway failure' });

    const itemsMatch = /^\/2\.0\/folders\/([^/]+)\/items$/.exec(apiPath);
    if (itemsMatch && req.method === 'GET') {
      const entries = (state.children.get(itemsMatch[1]) || []).map((item) => ({ id: item.id, name: item.name, type: item.type }));
      return json(200, { entries, total_count: entries.length });
    }

    if (apiPath === '/2.0/folders' && req.method === 'POST') {
      const body = JSON.parse(raw.toString('utf8'));
      state.folderPosts += 1;
      const siblings = state.children.get(body.parent.id) || [];
      const existing = siblings.find((item) => item.type === 'folder' && item.name === body.name);
      if (existing) {
        return json(409, {
          message: 'Item with the same name already exists.',
          context_info: { conflicts: [{ id: existing.id, name: existing.name, type: 'folder' }] },
        });
      }
      const folder = { id: nextId('folder'), name: body.name, type: 'folder' };
      siblings.push(folder);
      state.children.set(body.parent.id, siblings);
      state.children.set(folder.id, []);
      return json(201, { id: folder.id, name: folder.name, type: 'folder' });
    }

    if (apiPath === '/upload/files/content' && req.method === 'POST') {
      const parts = parseMultipart(raw, req.headers['content-type']);
      const attributesPart = parts.find((part) => part.name === 'attributes');
      const filePart = parts.find((part) => part.name === 'file');
      let attributes = null;
      try {
        attributes = JSON.parse(attributesPart.body);
      } catch {
        attributes = null;
      }
      const entry = {
        id: nextId('file'),
        name: attributes?.name || filePart?.filename || 'file',
        size: raw.length,
        type: 'file',
      };
      state.uploads.push({
        name: entry.name,
        filename: filePart?.filename || null,
        attributes,
        folderId: attributes?.parent?.id || null,
        attributesBeforeFile: Boolean(attributesPart && filePart) && parts.indexOf(attributesPart) < parts.indexOf(filePart),
      });
      return json(201, { entries: [entry] });
    }

    return json(404, { message: `The mock Box service has no route for ${req.method} ${apiPath}.` });
  });

  return { state, site };
}

test('the evidence set is archived to Box through the connector gateway', async (t) => {
  const { ctx, app, caseId } = await prepareRecordedCase(t);
  const { state, site } = await startMockBox();
  t.after(() => site.close());

  ctx.config.partners.box.gatewayUrl = `${site.url}/v1/gateway/box/conn_test`;
  const result = await archiveCaseToBox(ctx, caseId);
  assert.equal(result.ok, true, result.message);
  assert.equal(result.folderPath, 'Trial Dossier / TD-0001 — Paperkite');

  const evidenceCount = ctx.db.prepare('SELECT COUNT(*) AS c FROM evidence WHERE case_id = ?').get(caseId).c;
  assert.equal(evidenceCount, 9);
  assert.equal(state.uploads.length, evidenceCount);
  assert.equal(result.files.filter((file) => file.state === 'uploaded').length, evidenceCount);

  const names = state.uploads.map((upload) => upload.name).sort();
  for (const expected of ['dossier-TD-0001.pdf', 'manifest.json', 'recording.webm', 'step-01.png', 'step-03.html']) {
    assert.ok(names.includes(expected), `${expected} should have been uploaded`);
  }

  const rootFolder = (state.children.get('0') || []).find((item) => item.name === 'Trial Dossier');
  const caseFolder = rootFolder ? (state.children.get(rootFolder.id) || []).find((item) => item.name === 'TD-0001 — Paperkite') : null;
  assert.ok(rootFolder && caseFolder, 'the root folder and the case folder should exist');
  for (const upload of state.uploads) {
    assert.equal(upload.attributesBeforeFile, true, 'attributes must precede the file in the multipart body');
    assert.equal(upload.folderId, caseFolder.id);
    assert.ok(upload.filename);
  }

  assert.ok(state.requests.every((request) => !request.headers.authorization), 'no credential may leave the Sprite');
  assert.equal(state.folderPosts, 2, 'one root folder and one case folder are created');

  const archiveRow = ctx.db.prepare('SELECT * FROM archives WHERE case_id = ?').get(caseId);
  assert.equal(archiveRow.status, 'archived');
  assert.equal(archiveRow.folder_path, 'Trial Dossier / TD-0001 — Paperkite');
  assert.ok(ctx.db.prepare(`SELECT * FROM events WHERE case_id = ? AND kind = 'box_archived'`).get(caseId));

  /* Archiving again reuses both folders. */
  const again = await archiveCaseToBox(ctx, caseId);
  assert.equal(again.ok, true);
  assert.equal(state.folderPosts, 2);

  /* The case page shows the archive; a freshly rendered dossier mentions it. */
  const page = await (await fetch(`${app.url}/cases/${caseId}`, { headers: { 'x-action-key': 'test-action-key' } })).text();
  assert.match(page, /Box archive/);
  assert.match(page, /Archived/);
  assert.match(page, /Trial Dossier \/ TD-0001 — Paperkite/);
  assert.match(page, /Update Box archive/);

  const dossier = await (await fetch(`${app.url}/cases/${caseId}/dossier`)).text();
  assert.match(dossier, /archived to Box/);
  assert.match(dossier, /Trial Dossier \/ TD-0001 — Paperkite/);
});

test('a Box failure is recorded on the case without touching the evidence', async (t) => {
  const { ctx, caseId } = await prepareRecordedCase(t);
  const { state, site } = await startMockBox();
  t.after(() => site.close());
  state.fail = true;

  ctx.config.partners.box.gatewayUrl = `${site.url}/v1/gateway/box/conn_test`;
  const result = await archiveCaseToBox(ctx, caseId);
  assert.equal(result.ok, false);
  assert.equal(result.error, 'box_error');
  assert.match(result.message, /Box gateway failure/);

  const row = ctx.db.prepare('SELECT * FROM archives WHERE case_id = ?').get(caseId);
  assert.equal(row.status, 'failed');
  assert.match(row.error, /Box gateway failure/);
  assert.ok(ctx.db.prepare(`SELECT * FROM events WHERE case_id = ? AND kind = 'box_archive_failed'`).get(caseId));

  const evidence = ctx.db.prepare('SELECT COUNT(*) AS c FROM evidence WHERE case_id = ?').get(caseId).c;
  assert.equal(evidence, 9);
});

test('without a Box connector the archive reports that it is not configured', async (t) => {
  const { ctx, caseId } = await prepareRecordedCase(t);
  const result = await archiveCaseToBox(ctx, caseId);
  assert.equal(result.ok, false);
  assert.equal(result.error, 'not_configured');
});
