import { callJson, GatewayError } from './http.js';
import { buildCaseModel } from '../dossier/model.js';
import { addEvent, resolveCase } from '../domain/ledger.js';
import { kvGet, kvSet } from '../db.js';
import { OUTCOME_LABELS } from '../capture/summary.js';
import { nowIso, formatDate, formatMoney, sleep } from '../util.js';

const VECTOR_VERSION = '2025-10';
const EMBED_VERSION = '2026-10';

/**
 * Pinecone behind the Sprites connector gateway. The gateway resolves the
 * index host from the index name, so every data-plane call uses
 * /indexes/<name>/<operation> paths.
 */
export class PineconeClient {
  constructor({ gatewayUrl, embedModel = 'multilingual-e5-large', fetchImpl = fetch, timeoutMs = 40_000 }) {
    this.gatewayUrl = String(gatewayUrl || '').replace(/\/+$/, '');
    this.embedModel = embedModel;
    this.fetchImpl = fetchImpl;
    this.timeoutMs = timeoutMs;
    if (!this.gatewayUrl) throw new Error('The Pinecone client requires a connector gateway URL.');
  }

  call(path, options = {}) {
    return callJson({ baseUrl: this.gatewayUrl, path, timeoutMs: this.timeoutMs, fetchImpl: this.fetchImpl, ...options });
  }

  async embed(texts, inputType = 'passage') {
    const data = await this.call('embed', {
      method: 'POST',
      headers: { 'x-pinecone-api-version': EMBED_VERSION },
      json: {
        model: this.embedModel,
        inputs: texts.map((text) => ({ text })),
        parameters: { input_type: inputType, truncate: 'END' },
      },
    });
    const items = Array.isArray(data.data) ? data.data : [];
    const vectors = items.map((item) => item.values).filter((values) => Array.isArray(values) && values.length > 0);
    if (vectors.length !== texts.length) {
      throw new GatewayError('The embedding service returned an unexpected number of vectors.', { status: 0, body: data });
    }
    return vectors;
  }

  async describeIndex(name) {
    try {
      return await this.call(`indexes/${encodeURIComponent(name)}`, { headers: { 'x-pinecone-api-version': VECTOR_VERSION } });
    } catch (error) {
      if (error instanceof GatewayError && error.status === 404) return null;
      throw error;
    }
  }

  async ensureIndex(name, { dimension, cloud, region }) {
    const existing = await this.describeIndex(name);
    if (existing) return { index: existing, created: false };
    try {
      await this.call('indexes', {
        method: 'POST',
        headers: { 'x-pinecone-api-version': VECTOR_VERSION },
        json: { name, dimension, metric: 'cosine', spec: { serverless: { cloud, region } } },
      });
    } catch (error) {
      if (!(error instanceof GatewayError && error.status === 409)) throw error;
    }
    let described = null;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      described = await this.describeIndex(name);
      const state = String(described?.status?.state || '').toLowerCase();
      if (described && (described.status?.ready || state === 'ready')) break;
      await sleep(2000);
    }
    return { index: described, created: true };
  }

  async upsertVectors(name, vectors, namespace) {
    return this.call(`indexes/${encodeURIComponent(name)}/vectors/upsert`, {
      method: 'POST',
      headers: { 'x-pinecone-api-version': VECTOR_VERSION },
      json: { vectors, namespace },
    });
  }

  async query(name, { vector, topK = 5, namespace, includeMetadata = true }) {
    return this.call(`indexes/${encodeURIComponent(name)}/query`, {
      method: 'POST',
      headers: { 'x-pinecone-api-version': VECTOR_VERSION },
      json: { vector, topK, includeMetadata, namespace },
    });
  }
}

export function createPineconeClient(config, deps = {}) {
  const p = config?.partners?.pinecone;
  if (!p?.gatewayUrl) return null;
  return new PineconeClient({ gatewayUrl: p.gatewayUrl, embedModel: p.embedModel, ...deps });
}

export function pineconeConfigured(config) {
  return Boolean(config?.partners?.pinecone?.gatewayUrl);
}

/** One text that describes the case for semantic recall. */
export function caseMemoryText(model) {
  const c = model.case;
  const parts = [];
  parts.push(`Merchant: ${c.merchant}${c.merchant_domain ? ` (${c.merchant_domain})` : ''}.`);
  if (c.charge_amount_cents) {
    parts.push(`Charge: ${formatMoney(c.charge_amount_cents, c.currency || 'USD')} on ${formatDate(c.charge_date)}.`);
  }
  const promise = model.cancellationPromise?.text || model.promises?.[0]?.text;
  if (promise) parts.push(`Term stated at sign-up: “${promise}”`);
  if (c.capture_outcome) {
    parts.push(`Public cancellation path observed on ${formatDate(c.capture_finished_at)}: ${OUTCOME_LABELS[c.capture_outcome] || c.capture_outcome}.`);
  }
  if (model.steps?.length) parts.push(`${model.steps.length} public ${model.steps.length === 1 ? 'page' : 'pages'} recorded.`);
  const instructions = model.instructions?.[0];
  if (instructions?.steps?.length) {
    parts.push(`Published cancellation steps (${instructions.steps.length}): ${instructions.steps.slice(0, 4).join(' ')}`);
  }
  if (c.capture_summary) parts.push(c.capture_summary);
  return parts.join(' ');
}

async function ensureIndexReady(ctx, client) {
  const { db, config } = ctx;
  const p = config.partners.pinecone;
  const marker = `pinecone:index_ready:${p.indexName}:${p.dimension}:${p.embedModel}`;
  if (kvGet(db, marker) === 'yes') return;
  const { index } = await client.ensureIndex(p.indexName, { dimension: p.dimension, cloud: p.cloud, region: p.region });
  const state = String(index?.status?.state || '').toLowerCase();
  if (index && (index.status?.ready || state === 'ready')) kvSet(db, marker, 'yes');
}

/**
 * Embed the case summary and store it in the Pinecone index so that later
 * cases can be compared with it.
 */
export async function indexCaseInMemory(ctx, caseId, { now = new Date(), client = null, log = () => {} } = {}) {
  const { db, config } = ctx;
  const caseRow = resolveCase(db, caseId);
  if (!caseRow) return { ok: false, error: 'not_found', message: 'Case not found.' };
  const pc = client || createPineconeClient(config);
  if (!pc) return { ok: false, error: 'not_configured', message: 'No Pinecone connector is configured for this deployment.' };
  const model = buildCaseModel(ctx, caseRow.id);
  if (!model.case.capture_finished_at) {
    return { ok: false, error: 'no_record', message: 'The case has no walkthrough record to index yet.' };
  }

  const p = config.partners.pinecone;
  const at = nowIso(now);
  try {
    await ensureIndexReady(ctx, pc);
    const text = caseMemoryText(model);
    const [vector] = await pc.embed([text], 'passage');
    if (p.dimension && vector.length !== p.dimension) {
      throw new Error(`The embedding model returned ${vector.length} values, but the index is configured for ${p.dimension}.`);
    }
    const promise = model.cancellationPromise?.text || model.promises?.[0]?.text || '';
    const metadata = {
      ref: caseRow.ref,
      merchant: caseRow.merchant,
      domain: caseRow.merchant_domain || '',
      charge_date: caseRow.charge_date || '',
      outcome: caseRow.capture_outcome || '',
      outcome_label: OUTCOME_LABELS[caseRow.capture_outcome] || '',
      promise: promise.slice(0, 400),
      summary: (caseRow.capture_summary || '').slice(0, 700),
      source: 'trial-dossier',
      indexed_at: at,
    };
    await pc.upsertVectors(p.indexName, [{ id: `case:${caseRow.id}`, values: vector, metadata }], p.namespace);
    kvSet(db, `pinecone:case:${caseRow.id}`, at);
    addEvent(db, {
      caseId: caseRow.id,
      at,
      kind: 'memory_indexed',
      title: 'Record added to Pinecone memory',
      detail: `The case summary and the terms stated at sign-up were embedded and stored in the “${p.indexName}” index (namespace “${p.namespace}”).`,
    });
    return { ok: true, id: `case:${caseRow.id}`, index: p.indexName, namespace: p.namespace, text };
  } catch (error) {
    const message = String(error?.message || error);
    log(`[pinecone] indexing failed: ${message}`);
    addEvent(db, { caseId: caseRow.id, at, kind: 'memory_index_failed', title: 'Pinecone memory was not updated', detail: message });
    return { ok: false, error: 'pinecone_error', message };
  }
}

/** Find the closest records already stored in Pinecone for this case. */
export async function findRelatedInMemory(ctx, caseId, { now = new Date(), client = null, topK = 4, log = () => {} } = {}) {
  const { db, config } = ctx;
  const caseRow = resolveCase(db, caseId);
  if (!caseRow) return { ok: false, error: 'not_found', message: 'Case not found.' };
  const pc = client || createPineconeClient(config);
  if (!pc) return { ok: false, error: 'not_configured', message: 'No Pinecone connector is configured for this deployment.' };
  const model = buildCaseModel(ctx, caseRow.id);
  if (!model.case.capture_finished_at) {
    return { ok: false, error: 'no_record', message: 'The case has no walkthrough record to compare yet.' };
  }
  const p = config.partners.pinecone;
  const at = nowIso(now);
  try {
    await ensureIndexReady(ctx, pc);
    const text = caseMemoryText(model);
    const [vector] = await pc.embed([text], 'query');
    const data = await pc.query(p.indexName, { vector, topK: topK + 1, namespace: p.namespace, includeMetadata: true });
    const matches = (Array.isArray(data.matches) ? data.matches : [])
      .filter((match) => match.id !== `case:${caseRow.id}`)
      .slice(0, topK)
      .map((match) => {
        const metadata = match.metadata || {};
        const local = metadata.ref ? resolveCase(db, metadata.ref) : null;
        return {
          matchedRef: metadata.ref || '',
          matchedCaseId: local && local.id !== caseRow.id ? local.id : null,
          merchant: metadata.merchant || 'Unknown merchant',
          score: typeof match.score === 'number' ? match.score : null,
          snippet: metadata.summary || metadata.promise || '',
        };
      });

    db.prepare('DELETE FROM memory_matches WHERE case_id = ?').run(caseRow.id);
    for (const match of matches) {
      db.prepare(
        `INSERT INTO memory_matches (case_id, matched_ref, matched_case_id, merchant, score, snippet, queried_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(caseRow.id, match.matchedRef || null, match.matchedCaseId || null, match.merchant, match.score, match.snippet, at);
    }

    if (matches.length) {
      const nearest = matches[0];
      const scoreText = typeof nearest.score === 'number' ? ` (similarity ${nearest.score.toFixed(2)})` : '';
      addEvent(db, {
        caseId: caseRow.id,
        at,
        kind: 'memory_lookup',
        title: 'Related records found in Pinecone memory',
        detail: `The Pinecone index returned ${matches.length} related ${matches.length === 1 ? 'record' : 'records'}. The closest is ${nearest.merchant}${nearest.matchedRef ? ` (${nearest.matchedRef})` : ''}${scoreText}.`,
      });
    }
    return { ok: true, matches, queriedAt: at };
  } catch (error) {
    const message = String(error?.message || error);
    log(`[pinecone] related lookup failed: ${message}`);
    return { ok: false, error: 'pinecone_error', message };
  }
}

export function getRelatedMatches(db, caseId) {
  return db.prepare('SELECT * FROM memory_matches WHERE case_id = ? ORDER BY score DESC').all(caseId);
}

export function memoryIndexedAt(db, caseId) {
  return kvGet(db, `pinecone:case:${caseId}`);
}
