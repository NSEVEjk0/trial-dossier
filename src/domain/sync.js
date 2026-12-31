import { kvGet, kvSet } from '../db.js';
import { nowIso } from '../util.js';
import { mailboxClientOptions } from '../config.js';
import { createMailClient } from '../mail/agentmail.js';
import { normalizeAgentMailMessage } from '../mail/forward.js';
import { ingestMessage, recomputeReminders } from './ledger.js';

export function mailboxStatus(db, config) {
  const summaryRaw = kvGet(db, 'mailbox:last_sync_summary');
  let summary = null;
  try {
    summary = summaryRaw ? JSON.parse(summaryRaw) : null;
  } catch {
    summary = null;
  }
  return {
    configured: Boolean(mailboxClientOptions(config)),
    mode: config.agentmail.gatewayUrl ? 'Sprite connector gateway' : config.agentmail.apiBase ? 'direct API (development)' : 'not configured',
    address: config.mailboxAddress || kvGet(db, 'mailbox:address') || config.agentmail.inboxId || '',
    inboxId: config.agentmail.inboxId || kvGet(db, 'mailbox:inbox_id') || '',
    lastSyncAt: kvGet(db, 'mailbox:last_sync_at') || null,
    lastSyncError: kvGet(db, 'mailbox:last_sync_error') || null,
    lastSyncSummary: summary,
  };
}

/**
 * Read new messages from the mailbox and feed them to the ledger.
 * Never throws for expected mailbox problems; returns a structured result.
 */
export async function syncMailbox(ctx, { now = new Date(), maxPages = 5, client = null } = {}) {
  const { db, config } = ctx;
  const mailClient = client || createMailClient(config);
  if (!mailClient) {
    return {
      ok: false,
      reason: 'not_configured',
      message: 'No mailbox connection is configured. Set a connector gateway or API credentials first.',
    };
  }

  const startedAt = nowIso(now);
  try {
    let inboxId = config.agentmail.inboxId || kvGet(db, 'mailbox:inbox_id') || '';
    let address = config.mailboxAddress || kvGet(db, 'mailbox:address') || '';
    if (!inboxId) {
      const inboxes = await mailClient.listInboxes();
      const first = inboxes[0];
      if (!first || !first.inbox_id) throw new Error('The connected AgentMail account does not contain an inbox.');
      inboxId = first.inbox_id;
      address = address || first.email || '';
      kvSet(db, 'mailbox:inbox_id', inboxId);
      if (address) kvSet(db, 'mailbox:address', address);
    } else if (address) {
      kvSet(db, 'mailbox:address', address);
    }

    const items = [];
    let pageToken = null;
    for (let page = 0; page < maxPages; page += 1) {
      const result = await mailClient.listMessages(inboxId, { limit: 100, pageToken });
      items.push(...result.messages);
      if (!result.nextPageToken || result.messages.length === 0) break;
      pageToken = result.nextPageToken;
    }

    const known = new Set(db.prepare('SELECT external_id FROM mail_messages').all().map((row) => row.external_id));
    const fresh = items
      .filter((item) => item && item.message_id && !known.has(String(item.message_id)))
      .sort((a, b) => String(a.timestamp || a.created_at || '').localeCompare(String(b.timestamp || b.created_at || '')));

    const result = { ingested: 0, checked: items.length, caseIds: [], trialIds: [], reminders: 0 };
    for (const item of fresh) {
      const full = await mailClient.getMessage(inboxId, item.message_id);
      const normalized = normalizeAgentMailMessage(full);
      const outcome = ingestMessage(db, normalized, { now });
      if (outcome.status !== 'ingested') continue;
      result.ingested += 1;
      for (const action of outcome.actions) {
        if (action.type === 'case_created') result.caseIds.push(action.caseId);
        if (action.type === 'trial_created') result.trialIds.push(action.trialId);
      }
    }

    const reminders = recomputeReminders(db, { now });
    result.reminders = reminders.length;

    kvSet(db, 'mailbox:last_sync_at', startedAt);
    kvSet(db, 'mailbox:last_sync_error', '');
    kvSet(db, 'mailbox:last_sync_summary', JSON.stringify({
      at: startedAt,
      checked: result.checked,
      ingested: result.ingested,
      cases: result.caseIds.length,
      reminders: result.reminders,
    }));
    return { ok: true, inboxId, ...result };
  } catch (error) {
    const message = String(error?.message || error);
    kvSet(db, 'mailbox:last_sync_at', startedAt);
    kvSet(db, 'mailbox:last_sync_error', message);
    return { ok: false, reason: 'error', message };
  }
}
