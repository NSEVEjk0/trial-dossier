import fs from 'node:fs';
import path from 'node:path';
import { callRaw, GatewayError } from './http.js';
import { addEvent, resolveCase } from '../domain/ledger.js';
import { nowIso, sha256File } from '../util.js';

const AUDIO_EXTENSIONS = [
  [/webm/i, 'webm'], [/wav/i, 'wav'], [/mpeg|mp3/i, 'mp3'], [/ogg/i, 'ogg'], [/mp4|m4a|aac/i, 'm4a'], [/flac/i, 'flac'],
];

function extensionFor(mime) {
  for (const [pattern, extension] of AUDIO_EXTENSIONS) {
    if (pattern.test(String(mime || ''))) return extension;
  }
  return 'bin';
}

/** Deepgram behind the Sprites connector gateway: listen and speak. */
export class DeepgramClient {
  constructor({ gatewayUrl, listenModel = 'nova-3', speakModel = 'aura-asteria-en', fetchImpl = fetch, timeoutMs = 120_000 }) {
    this.gatewayUrl = String(gatewayUrl || '').replace(/\/+$/, '');
    this.listenModel = listenModel;
    this.speakModel = speakModel;
    this.fetchImpl = fetchImpl;
    this.timeoutMs = timeoutMs;
    if (!this.gatewayUrl) throw new Error('The Deepgram client requires a connector gateway URL.');
  }

  async transcribe({ buffer, mime = 'audio/wav', model = this.listenModel }) {
    const query = new URLSearchParams({ model, smart_format: 'true', language: 'en' });
    const { buffer: responseBuffer } = await callRaw({
      baseUrl: this.gatewayUrl,
      path: `v1/listen?${query.toString()}`,
      method: 'POST',
      headers: { 'content-type': mime || 'audio/wav', accept: 'application/json' },
      body: buffer,
      timeoutMs: this.timeoutMs,
      fetchImpl: this.fetchImpl,
    });
    let data;
    try {
      data = JSON.parse(responseBuffer.toString('utf8'));
    } catch {
      throw new GatewayError('The transcription service returned an unreadable response.', { status: 0 });
    }
    const alternative = data?.results?.channels?.[0]?.alternatives?.[0] || {};
    const transcript = String(alternative.transcript || '').trim();
    if (!transcript) throw new GatewayError('The transcription service returned an empty transcript.', { status: 0, body: data });
    return {
      transcript,
      confidence: typeof alternative.confidence === 'number' ? alternative.confidence : null,
      durationSeconds: typeof data?.metadata?.duration === 'number' ? data.metadata.duration : null,
      model: data?.metadata?.model_name || data?.metadata?.model_uuid || model,
    };
  }

  async synthesize({ text, model = this.speakModel }) {
    const query = new URLSearchParams({ model, encoding: 'linear16', container: 'wav', sample_rate: '16000' });
    const { buffer, contentType } = await callRaw({
      baseUrl: this.gatewayUrl,
      path: `v1/speak?${query.toString()}`,
      method: 'POST',
      headers: { accept: 'audio/wav' },
      json: { text: String(text || '') },
      timeoutMs: this.timeoutMs,
      fetchImpl: this.fetchImpl,
    });
    return { buffer, contentType };
  }
}

export function createDeepgramClient(config, deps = {}) {
  const d = config?.partners?.deepgram;
  if (!d?.gatewayUrl) return null;
  return new DeepgramClient({ gatewayUrl: d.gatewayUrl, listenModel: d.listenModel, speakModel: d.speakModel, ...deps });
}

export function deepgramConfigured(config) {
  return Boolean(config?.partners?.deepgram?.gatewayUrl);
}

/**
 * Store a voice statement for a case: transcribe the audio with Deepgram
 * (unless a transcript is supplied), save the audio as an evidence file and
 * write the statement into the record.
 */
export async function addVoiceStatement(ctx, caseId, {
  audio, mime = 'audio/webm', transcript = null, source = 'upload', now = new Date(), client = null,
} = {}) {
  const { db, config } = ctx;
  const caseRow = resolveCase(db, caseId);
  if (!caseRow) return { ok: false, error: 'not_found', message: 'Case not found.' };
  if (!audio || audio.length === 0) return { ok: false, error: 'no_audio', message: 'No audio was provided.' };

  const dg = client || createDeepgramClient(config);
  const at = nowIso(now);
  let result;
  let usedModel = null;

  if (transcript && String(transcript).trim()) {
    result = { transcript: String(transcript).trim(), confidence: null, durationSeconds: null };
  } else {
    if (!dg) return { ok: false, error: 'not_configured', message: 'No Deepgram connector is configured for this deployment.' };
    try {
      result = await dg.transcribe({ buffer: audio, mime });
      usedModel = result.model || config.partners.deepgram.listenModel;
    } catch (error) {
      return { ok: false, error: 'deepgram_error', message: String(error?.message || error) };
    }
  }

  const count = db.prepare('SELECT COUNT(*) AS c FROM case_statements WHERE case_id = ?').get(caseRow.id).c + 1;
  const dir = path.join(config.dataDir, 'cases', caseRow.id, 'statements');
  fs.mkdirSync(dir, { recursive: true });
  const filename = `statement-${String(count).padStart(2, '0')}.${extensionFor(mime)}`;
  const full = path.join(dir, filename);
  fs.writeFileSync(full, audio);
  const relPath = path.relative(config.dataDir, full).split(path.sep).join('/');
  const sha256 = sha256File(full);
  const caption = source === 'tts-demo'
    ? 'Voice note from the account holder (demonstration; synthesised with Deepgram)'
    : 'Voice note from the account holder';

  const evidenceInfo = db.prepare(
    `INSERT INTO evidence (case_id, kind, step_no, filename, rel_path, mime, bytes, sha256, caption, captured_at)
     VALUES (?, 'statement_audio', NULL, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(caseRow.id, filename, relPath, mime, audio.length, sha256, caption, at);
  const evidenceId = Number(evidenceInfo.lastInsertRowid);

  const statementInfo = db.prepare(
    `INSERT INTO case_statements (case_id, kind, source, filename, mime, transcript, confidence, model, evidence_id, created_at)
     VALUES (?, 'voice', ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(caseRow.id, source, filename, mime, result.transcript, result.confidence ?? null, usedModel, evidenceId, at);

  addEvent(db, {
    caseId: caseRow.id,
    at,
    kind: 'statement_added',
    title: 'Voice statement added',
    detail: source === 'tts-demo'
      ? 'A demonstration voice note was synthesised and transcribed with Deepgram and added to the record.'
      : `A voice note was transcribed with Deepgram${usedModel ? ` (${usedModel})` : ''} and added to the record.`,
  });

  return {
    ok: true,
    statementId: Number(statementInfo.lastInsertRowid),
    evidenceId,
    transcript: result.transcript,
    confidence: result.confidence ?? null,
    durationSeconds: result.durationSeconds ?? null,
    model: usedModel,
    filename,
    sha256,
    source,
  };
}

/**
 * Demonstration helper: synthesise a spoken statement with Deepgram TTS and
 * then run it through the same transcription path as a real voice note.
 */
export async function createDemoVoiceStatement(ctx, caseId, { text, now = new Date(), client = null } = {}) {
  const dg = client || createDeepgramClient(ctx.config);
  if (!dg) return { ok: false, error: 'not_configured', message: 'No Deepgram connector is configured for this deployment.' };
  if (!text || !String(text).trim()) return { ok: false, error: 'no_text', message: 'Provide the words to synthesise.' };
  let audio;
  try {
    audio = await dg.synthesize({ text: String(text).trim() });
  } catch (error) {
    return { ok: false, error: 'deepgram_error', message: String(error?.message || error) };
  }
  return addVoiceStatement(ctx, caseId, {
    audio: audio.buffer,
    mime: 'audio/wav',
    source: 'tts-demo',
    now,
    client: dg,
  });
}

export function getStatements(db, caseId) {
  return db.prepare('SELECT * FROM case_statements WHERE case_id = ? ORDER BY id ASC').all(caseId);
}
