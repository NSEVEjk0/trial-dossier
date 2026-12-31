import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { prepareRecordedCase, startFixtureSite } from './support.js';
import { addVoiceStatement, createDemoVoiceStatement } from '../src/partners/deepgram.js';
import { verifyAllEvidence } from '../src/dossier/model.js';
import { sha256File } from '../src/util.js';

const TRANSCRIPT = 'I cancelled the plan on the 28th of December and the charge still arrived on the 31st.';

/** A stand-in for api.deepgram.com behind the Sprites connector gateway. */
async function startMockDeepgram() {
  const state = { requests: [], speakText: null, transcript: TRANSCRIPT };
  const site = await startFixtureSite(async (req, res) => {
    const url = new URL(req.url, 'http://mock.deepgram');
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks);
    const prefix = '/v1/gateway/deepgram/conn_test';
    if (!url.pathname.startsWith(prefix)) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end('{}');
      return;
    }
    const apiPath = url.pathname.slice(prefix.length);
    state.requests.push({ method: req.method, path: apiPath, search: url.search, headers: { ...req.headers }, body: raw });

    if (apiPath === '/v1/speak' && req.method === 'POST') {
      state.speakText = JSON.parse(raw.toString('utf8')).text;
      res.writeHead(200, { 'content-type': 'audio/wav' });
      res.end(Buffer.from(`RIFF${'\0'.repeat(40)}WAVEfmt `, 'latin1'));
      return;
    }
    if (apiPath === '/v1/listen' && req.method === 'POST') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        results: { channels: [{ alternatives: [{ transcript: state.transcript, confidence: 0.96, words: [] }] }] },
        metadata: { duration: 3.25, model_name: 'nova-3' },
      }));
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end('{}');
  });
  return { state, site };
}

test('a voice statement is synthesised, transcribed and stored as evidence', async (t) => {
  const { ctx, app, caseId } = await prepareRecordedCase(t);
  const { state, site } = await startMockDeepgram();
  t.after(() => site.close());
  ctx.config.partners.deepgram.gatewayUrl = `${site.url}/v1/gateway/deepgram/conn_test`;

  const spoken = 'I cancelled the plan on the 28th of December and the charge still arrived on the 31st.';
  const result = await createDemoVoiceStatement(ctx, caseId, { text: spoken });
  assert.equal(result.ok, true, result.message);
  assert.equal(result.source, 'tts-demo');
  assert.equal(result.transcript, TRANSCRIPT);
  assert.equal(result.confidence, 0.96);
  assert.equal(result.model, 'nova-3');
  assert.equal(result.filename, 'statement-01.wav');
  assert.equal(state.speakText, spoken);

  const speak = state.requests.find((request) => request.path === '/v1/speak');
  assert.match(speak.search, /model=aura-asteria-en/);
  assert.match(speak.search, /encoding=linear16/);
  assert.match(speak.search, /container=wav/);
  assert.equal(speak.headers['content-type'], 'application/json');

  const listen = state.requests.find((request) => request.path === '/v1/listen');
  assert.match(listen.search, /model=nova-3/);
  assert.match(listen.search, /smart_format=true/);
  assert.equal(listen.headers['content-type'], 'audio/wav');
  assert.ok(listen.body.length > 40);

  const statement = ctx.db.prepare('SELECT * FROM case_statements WHERE case_id = ?').get(caseId);
  assert.equal(statement.source, 'tts-demo');
  assert.equal(statement.transcript, TRANSCRIPT);
  assert.equal(statement.model, 'nova-3');
  assert.equal(statement.confidence, 0.96);

  const evidence = ctx.db.prepare('SELECT * FROM evidence WHERE id = ?').get(statement.evidence_id);
  assert.equal(evidence.kind, 'statement_audio');
  assert.equal(evidence.mime, 'audio/wav');
  const full = path.join(ctx.config.dataDir, evidence.rel_path);
  assert.ok(fs.existsSync(full));
  assert.equal(evidence.sha256, sha256File(full));
  assert.ok(ctx.db.prepare(`SELECT * FROM events WHERE case_id = ? AND kind = 'statement_added'`).get(caseId));

  const integrity = verifyAllEvidence(ctx);
  assert.equal(integrity.changed, 0);
  assert.equal(integrity.missing, 0);
  assert.equal(integrity.total, 10);

  const page = await (await fetch(`${app.url}/cases/${caseId}`)).text();
  assert.match(page, /Statements from the account holder/);
  assert.match(page, /I cancelled the plan on the 28th of December/);
  assert.match(page, /Open the audio/);
  assert.match(page, /Demonstration voice note/);

  const dossier = await (await fetch(`${app.url}/cases/${caseId}/dossier`)).text();
  assert.match(dossier, /Statements from the account holder/);
  assert.match(dossier, /Demonstration voice note/);
  assert.match(dossier, /statement-01\.wav/);
  assert.match(dossier, /Voice note/);

  assert.ok(state.requests.every((request) => !request.headers.authorization), 'no credential may leave the Sprite');
});

test('an uploaded recording is transcribed with its own content type', async (t) => {
  const { ctx, caseId } = await prepareRecordedCase(t);
  const { state, site } = await startMockDeepgram();
  t.after(() => site.close());
  ctx.config.partners.deepgram.gatewayUrl = `${site.url}/v1/gateway/deepgram/conn_test`;

  const audio = Buffer.from('fake-webm-audio-bytes');
  const result = await addVoiceStatement(ctx, caseId, { audio, mime: 'audio/webm', source: 'upload' });
  assert.equal(result.ok, true, result.message);
  assert.equal(result.filename, 'statement-01.webm');
  assert.equal(result.source, 'upload');
  const listen = state.requests.find((request) => request.path === '/v1/listen');
  assert.equal(listen.headers['content-type'], 'audio/webm');
  assert.equal(listen.body.toString('latin1'), audio.toString('latin1'));
  assert.equal(state.requests.filter((request) => request.path === '/v1/speak').length, 0);
});

test('without a Deepgram connector a voice note cannot be transcribed', async (t) => {
  const { ctx, caseId } = await prepareRecordedCase(t);
  const result = await addVoiceStatement(ctx, caseId, { audio: Buffer.from('audio'), mime: 'audio/webm' });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'not_configured');
  const demo = await createDemoVoiceStatement(ctx, caseId, { text: 'hello' });
  assert.equal(demo.ok, false);
  assert.equal(demo.error, 'not_configured');
});
