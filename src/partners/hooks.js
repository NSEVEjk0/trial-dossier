import { boxConfigured, archiveCaseToBox } from './box.js';
import { pineconeConfigured, indexCaseInMemory, findRelatedInMemory } from './pinecone.js';
import { deepgramConfigured } from './deepgram.js';
import { workosConfigured } from './workos.js';

/**
 * Steps that run after a walkthrough is recorded: archive the evidence to
 * Box when Box is connected, and add the case to the Pinecone memory (then
 * look up related records). Every step is optional and failures never undo
 * the capture itself.
 */
export async function runAfterCapturePartners(ctx, caseId, { now = new Date(), baseUrl = null, log = () => {} } = {}) {
  const results = {};
  const { config } = ctx;

  if (boxConfigured(config) && config.partners.box.autoArchive !== false) {
    try {
      results.box = await archiveCaseToBox(ctx, caseId, { now, baseUrl, log });
    } catch (error) {
      results.box = { ok: false, error: 'box_error', message: String(error?.message || error) };
    }
  }

  if (pineconeConfigured(config) && config.partners.pinecone.autoIndex !== false) {
    try {
      results.pinecone = await indexCaseInMemory(ctx, caseId, { now, log });
      if (results.pinecone.ok) {
        results.related = await findRelatedInMemory(ctx, caseId, { now, log });
      }
    } catch (error) {
      results.pinecone = { ok: false, error: 'pinecone_error', message: String(error?.message || error) };
    }
  }

  return results;
}

/** Which partner connectors are configured on this deployment. */
export function partnerStatus(config) {
  const p = config.partners || {};
  return [
    {
      key: 'box',
      name: 'Box',
      configured: boxConfigured(config),
      role: 'Archives the complete evidence set of a case (PDF dossier, manifest, screenshots, page sources and recording) to a Box folder.',
      env: 'BOX_GATEWAY_URL',
      setupUrl: 'https://fly.io/dashboard/cryptfrani/sprites/connectors/new?type=box&sprite=trial-dossier',
      connectKind: 'Box account (OAuth, approved in the Fly.io dashboard)',
    },
    {
      key: 'pinecone',
      name: 'Pinecone',
      configured: pineconeConfigured(config),
      role: 'Stores an embedded summary of every recorded case and finds related records, so a new charge can be compared with earlier cases and their stated terms.',
      env: 'PINECONE_GATEWAY_URL',
      setupUrl: 'https://fly.io/dashboard/cryptfrani/sprites/connectors/new?type=pinecone&sprite=trial-dossier',
      connectKind: 'Pinecone API key (added in the Fly.io dashboard)',
    },
    {
      key: 'deepgram',
      name: 'Deepgram',
      configured: deepgramConfigured(config),
      role: 'Transcribes the account holder’s voice notes and adds them, with the audio file and hash, to the record. Text-to-speech is used to produce the demonstration voice note.',
      env: 'DEEPGRAM_GATEWAY_URL',
      setupUrl: 'https://fly.io/dashboard/cryptfrani/sprites/connectors/new?type=deepgram&sprite=trial-dossier',
      connectKind: 'Deepgram API key (added in the Fly.io dashboard)',
    },
    {
      key: 'workos',
      name: 'WorkOS AuthKit',
      configured: workosConfigured(config),
      role: 'Signs the owner in with WorkOS AuthKit (authorization code flow with PKCE) to unlock the actions: checking the mailbox, running a walkthrough, archiving and adding statements.',
      env: 'WORKOS_CLIENT_ID, WORKOS_REDIRECT_URI',
      setupUrl: 'https://workos.com/docs/authkit',
      connectKind: 'WorkOS account with AuthKit enabled; optionally a Custom API connector for api.workos.com',
    },
  ];
}
