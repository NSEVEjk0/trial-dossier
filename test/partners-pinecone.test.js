import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { prepareRecordedCase, startFixtureSite } from './support.js';
import { buildCaseModel } from '../src/dossier/model.js';
import { caseMemoryText, indexCaseInMemory, findRelatedInMemory } from '../src/partners/pinecone.js';
import { runAfterCapturePartners } from '../src/partners/hooks.js';

const DIM = 8;

/* A deterministic embedding so that the mock can compare vectors. */
function fakeEmbed(text, dim = DIM) {
  const out = [];
  let seed = crypto.createHash('sha256').update(String(text)).digest();
  while (out.length < dim) {
    for (const byte of seed) {
      out.push((byte - 127.5) / 127.5);
      if (out.length === dim) break;
    }
    seed = crypto.createHash('sha256').update(seed).digest();
  }
  return out;
}

function cosine(a, b) {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let index = 0; index < a.length; index += 1) {
    dot += a[index] * b[index];
    na += a[index] * a[index];
    nb += b[index] * b[index];
  }
  return dot / ((Math.sqrt(na) * Math.sqrt(nb)) || 1);
}

/** A stand-in for api.pinecone.io behind the Sprites connector gateway. */
async function startMockPinecone() {
  const state = { indexes: new Map(), vectors: new Map(), requests: [], creates: 0 };

  const site = await startFixtureSite(async (req, res) => {
    const url = new URL(req.url, 'http://mock.pinecone');
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks);
    let body = null;
    try {
      body = raw.length ? JSON.parse(raw.toString('utf8')) : null;
    } catch {
      body = null;
    }
    state.requests.push({ method: req.method, path: url.pathname, headers: { ...req.headers }, body });
    const json = (status, payload) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(payload));
    };
    const prefix = '/v1/gateway/pinecone/conn_test';
    if (!url.pathname.startsWith(prefix)) return json(404, { error: { code: 'NOT_FOUND', message: 'Route not found.' } });
    const apiPath = url.pathname.slice(prefix.length);

    if (apiPath === '/embed' && req.method === 'POST') {
      return json(200, {
        model: body.model,
        vector_type: 'dense',
        data: body.inputs.map((input) => ({ values: fakeEmbed(input.text, DIM), vector_type: 'dense' })),
        usage: { total_tokens: 16 },
      });
    }

    if (apiPath === '/indexes' && req.method === 'POST') {
      if (state.indexes.has(body.name)) return json(409, { error: { code: 'ALREADY_EXISTS', message: 'Index exists.' } });
      state.creates += 1;
      const index = { name: body.name, dimension: body.dimension, metric: body.metric, vector_type: 'dense', status: { ready: true, state: 'Ready' }, host: 'mock-index-host' };
      state.indexes.set(body.name, index);
      return json(201, index);
    }

    const describe = /^\/indexes\/([^/]+)$/.exec(apiPath);
    if (describe && req.method === 'GET') {
      const index = state.indexes.get(decodeURIComponent(describe[1]));
      if (!index) return json(404, { error: { code: 'NOT_FOUND', message: 'Index not found.' } });
      return json(200, index);
    }

    const upsert = /^\/indexes\/([^/]+)\/vectors\/upsert$/.exec(apiPath);
    if (upsert && req.method === 'POST') {
      if (!state.indexes.has(decodeURIComponent(upsert[1]))) return json(404, { error: { code: 'NOT_FOUND', message: 'Index not found.' } });
      for (const vector of body.vectors || []) {
        state.vectors.set(vector.id, { values: vector.values, metadata: vector.metadata || {}, namespace: body.namespace || '' });
      }
      return json(200, { upsertedCount: (body.vectors || []).length });
    }

    const query = /^\/indexes\/([^/]+)\/query$/.exec(apiPath);
    if (query && req.method === 'POST') {
      const namespace = body.namespace || '';
      const matches = [...state.vectors.entries()]
        .filter(([, stored]) => stored.namespace === namespace)
        .map(([id, stored]) => ({
          id,
          score: cosine(body.vector, stored.values),
          metadata: body.includeMetadata ? stored.metadata : undefined,
        }))
        .sort((a, b) => b.score - a.score)
        .slice(0, body.topK || 10);
      return json(200, { matches, namespace, usage: { read_units: 1 } });
    }

    return json(404, { error: { code: 'NOT_FOUND', message: `No mock route for ${req.method} ${apiPath}.` } });
  });

  return { state, site };
}

test('a recorded case is embedded into Pinecone memory and related records are found', async (t) => {
  const { ctx, app, caseId } = await prepareRecordedCase(t);
  const { state, site } = await startMockPinecone();
  t.after(() => site.close());
  ctx.config.partners.pinecone.gatewayUrl = `${site.url}/v1/gateway/pinecone/conn_test`;
  ctx.config.partners.pinecone.dimension = DIM;

  const indexed = await indexCaseInMemory(ctx, caseId);
  assert.equal(indexed.ok, true, indexed.message);
  assert.equal(indexed.id, `case:${caseId}`);
  assert.equal(state.creates, 1);
  assert.ok(state.indexes.has('trial-dossier'));

  const stored = state.vectors.get(`case:${caseId}`);
  assert.ok(stored, 'the case vector should be stored');
  assert.equal(stored.metadata.ref, 'TD-0001');
  assert.equal(stored.metadata.merchant, 'Paperkite');
  assert.match(stored.metadata.promise, /Cancelling before the trial ends/);
  assert.equal(stored.metadata.outcome, 'cancellation_instructions_found');
  assert.equal(stored.namespace, 'cases');

  const embedRequest = state.requests.find((request) => request.path.endsWith('/embed'));
  assert.equal(embedRequest.headers['x-pinecone-api-version'], '2026-10');
  assert.equal(embedRequest.body.model, 'multilingual-e5-large');
  assert.equal(embedRequest.body.parameters.input_type, 'passage');

  const createRequest = state.requests.find((request) => request.method === 'POST' && /\/indexes$/.test(request.path));
  assert.equal(createRequest.headers['x-pinecone-api-version'], '2025-10');
  assert.equal(createRequest.body.dimension, DIM);
  assert.equal(createRequest.body.metric, 'cosine');
  assert.deepEqual(createRequest.body.spec, { serverless: { cloud: 'aws', region: 'us-east-1' } });

  const upsertRequest = state.requests.find((request) => request.path.endsWith('/vectors/upsert'));
  assert.equal(upsertRequest.headers['x-pinecone-api-version'], '2025-10');
  assert.equal(upsertRequest.body.namespace, 'cases');

  /* A second indexing reuses the ready index and its cached marker. */
  const second = await indexCaseInMemory(ctx, caseId);
  assert.equal(second.ok, true);
  assert.equal(state.creates, 1);
  const marker = ctx.db.prepare('SELECT value FROM kv WHERE key = ?').get(`pinecone:index_ready:trial-dossier:${DIM}:multilingual-e5-large`);
  assert.equal(marker.value, 'yes');

  /* Seed an earlier record with the same text so that the similarity is high. */
  const model = buildCaseModel(ctx, caseId);
  const text = caseMemoryText(model);
  state.vectors.set('case:earlier', {
    values: fakeEmbed(text, DIM),
    metadata: { ref: 'TD-0000', merchant: 'Northlight', summary: 'An earlier trial case with a closely related cancellation path.' },
    namespace: 'cases',
  });

  const related = await findRelatedInMemory(ctx, caseId);
  assert.equal(related.ok, true, related.message);
  assert.equal(related.matches.length, 1);
  assert.equal(related.matches[0].merchant, 'Northlight');
  assert.equal(related.matches[0].matchedRef, 'TD-0000');
  assert.equal(related.matches[0].matchedCaseId, null);
  assert.ok(related.matches[0].score > 0.99);

  const rows = ctx.db.prepare('SELECT * FROM memory_matches WHERE case_id = ?').all(caseId);
  assert.equal(rows.length, 1);
  assert.ok(ctx.db.prepare(`SELECT * FROM events WHERE case_id = ? AND kind = 'memory_lookup'`).get(caseId));

  /* The case page shows the related record and the memory note. */
  const page = await (await fetch(`${app.url}/cases/${caseId}`)).text();
  assert.match(page, /Related records/);
  assert.match(page, /Northlight/);
  assert.match(page, /TD-0000/);
  assert.match(page, /added to the memory on/);

  assert.ok(state.requests.every((request) => !request.headers.authorization), 'no credential may leave the Sprite');

  /* The automatic partner step after a capture also indexes the case. */
  const hook = await runAfterCapturePartners(ctx, caseId);
  assert.equal(hook.pinecone.ok, true);
  assert.equal(hook.related.ok, true);
});

test('a mismatched embedding size is reported instead of stored', async (t) => {
  const { ctx, caseId } = await prepareRecordedCase(t);
  const { state, site } = await startMockPinecone();
  t.after(() => site.close());
  ctx.config.partners.pinecone.gatewayUrl = `${site.url}/v1/gateway/pinecone/conn_test`;
  ctx.config.partners.pinecone.dimension = 1024;

  const result = await indexCaseInMemory(ctx, caseId);
  assert.equal(result.ok, false);
  assert.match(result.message, /returned 8 values, but the index is configured for 1024/);
  assert.equal(state.vectors.size, 0);
  assert.ok(ctx.db.prepare(`SELECT * FROM events WHERE case_id = ? AND kind = 'memory_index_failed'`).get(caseId));
});

test('without a Pinecone connector the memory steps report that they are not configured', async (t) => {
  const { ctx, caseId } = await prepareRecordedCase(t);
  const indexed = await indexCaseInMemory(ctx, caseId);
  assert.equal(indexed.ok, false);
  assert.equal(indexed.error, 'not_configured');
  const related = await findRelatedInMemory(ctx, caseId);
  assert.equal(related.ok, false);
  assert.equal(related.error, 'not_configured');
});
