import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const trimSlash = (value) => String(value || '').replace(/\/+$/, '');

export function loadConfig(env = process.env) {
  const port = Number(env.PORT || 8080);
  const dataDir = path.resolve(env.DATA_DIR || path.join(ROOT, 'var'));
  return {
    root: ROOT,
    dataDir,
    port,
    publicUrl: trimSlash(env.PUBLIC_URL || `http://localhost:${port}`),
    nodeEnv: env.NODE_ENV || 'development',
    actionKey: env.ACTION_KEY || '',
    demo: env.DEMO_SITE_ENABLED !== 'false',
    mailboxAddress: env.MAILBOX_ADDRESS || env.AGENTMAIL_INBOX_ID || '',
    agentmail: {
      gatewayUrl: trimSlash(env.AGENTMAIL_GATEWAY_URL || ''),
      apiBase: trimSlash(env.AGENTMAIL_API_BASE || ''),
      apiKey: env.AGENTMAIL_API_KEY || '',
      inboxId: env.AGENTMAIL_INBOX_ID || '',
    },
    capture: {
      enabled: env.CAPTURE_ENABLED !== 'false',
      chromiumPath: env.CAPTURE_CHROMIUM_PATH || '',
      maxSteps: Number(env.CAPTURE_MAX_STEPS || 6),
      budgetMs: Number(env.CAPTURE_BUDGET_MS || 75000),
    },
    autoCapture: env.AUTO_CAPTURE !== 'false',
    tickIntervalMs: Number(env.IN_PROCESS_TICK_MS || 0),
    tickSchedule: env.TICK_SCHEDULE || '',
    sessionSecret: env.SESSION_SECRET || '',
    partners: {
      box: {
        gatewayUrl: trimSlash(env.BOX_GATEWAY_URL || ''),
        folderName: env.BOX_FOLDER_NAME || 'Trial Dossier',
        autoArchive: env.BOX_AUTO_ARCHIVE !== 'false',
      },
      pinecone: {
        gatewayUrl: trimSlash(env.PINECONE_GATEWAY_URL || ''),
        indexName: env.PINECONE_INDEX_NAME || 'trial-dossier',
        namespace: env.PINECONE_NAMESPACE || 'cases',
        embedModel: env.PINECONE_EMBED_MODEL || 'multilingual-e5-large',
        dimension: Number(env.PINECONE_DIMENSION || 1024),
        cloud: env.PINECONE_CLOUD || 'aws',
        region: env.PINECONE_REGION || 'us-east-1',
        autoIndex: env.PINECONE_AUTO_INDEX !== 'false',
      },
      deepgram: {
        gatewayUrl: trimSlash(env.DEEPGRAM_GATEWAY_URL || ''),
        listenModel: env.DEEPGRAM_LISTEN_MODEL || 'nova-3',
        speakModel: env.DEEPGRAM_SPEAK_MODEL || 'aura-asteria-en',
      },
      workos: {
        gatewayUrl: trimSlash(env.WORKOS_GATEWAY_URL || ''),
        apiBase: trimSlash(env.WORKOS_API_BASE || 'https://api.workos.com'),
        clientId: env.WORKOS_CLIENT_ID || '',
        redirectUri: env.WORKOS_REDIRECT_URI || '',
      },
    },
  };
}

export function mailboxClientOptions(config) {
  // A Sprites connector gateway answers for the Sprite and attaches the
  // credential itself, so no API key is read from the environment.
  if (config.agentmail.gatewayUrl) {
    return { baseUrl: config.agentmail.gatewayUrl, apiKey: '' };
  }
  if (config.agentmail.apiBase && config.agentmail.apiKey) {
    return { baseUrl: config.agentmail.apiBase, apiKey: config.agentmail.apiKey };
  }
  return null;
}
