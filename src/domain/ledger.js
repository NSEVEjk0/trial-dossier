import { randomUUID } from 'node:crypto';
import { transaction, nextRef } from '../db.js';
import {
  nowIso, addDays, formatDate, formatMoney, truncate, normalizeWhitespace, calendarDayDiff,
} from '../util.js';
import { analyzeMessage } from '../mail/classify.js';

/* ------------------------------------------------------------------ */
/* Lookups                                                             */
/* ------------------------------------------------------------------ */

export function getCaseRow(db, id) {
  return db.prepare('SELECT * FROM cases WHERE id = ?').get(id) || null;
}

/** Look a case up by its internal id or by its public reference (for example TD-0001). */
export function resolveCase(db, idOrRef) {
  if (!idOrRef) return null;
  return db.prepare('SELECT * FROM cases WHERE id = ? OR upper(ref) = upper(?)').get(idOrRef, idOrRef) || null;
}

export function getTrialRow(db, id) {
  return db.prepare('SELECT * FROM trials WHERE id = ?').get(id) || null;
}

export function getMessageRow(db, id) {
  return db.prepare('SELECT * FROM mail_messages WHERE id = ?').get(id) || null;
}

function findActiveTrial(db, merchantKey) {
  return db.prepare(
    `SELECT * FROM trials WHERE merchant_key = ? AND status IN ('watching', 'reminder_sent') ORDER BY created_at DESC LIMIT 1`,
  ).get(merchantKey) || null;
}

function findRecentTrial(db, merchantKey) {
  return findActiveTrial(db, merchantKey)
    || db.prepare('SELECT * FROM trials WHERE merchant_key = ? ORDER BY updated_at DESC LIMIT 1').get(merchantKey)
    || null;
}

function findOpenCaseForMerchant(db, merchantKey) {
  return db.prepare(
    `SELECT c.* FROM cases c
       LEFT JOIN trials t ON t.id = c.trial_id
     WHERE (t.merchant_key = ? OR lower(c.merchant) = lower(?))
       AND c.status IN ('open', 'capturing', 'capture_failed', 'captured')
     ORDER BY c.created_at DESC LIMIT 1`,
  ).get(merchantKey, merchantKey.replace(/^name:/, '').replace(/-/g, ' ')) || null;
}

/* ------------------------------------------------------------------ */
/* Events and documents                                                */
/* ------------------------------------------------------------------ */

export function addEvent(db, { caseId = null, trialId = null, at, kind, title, detail = null }) {
  const info = db.prepare(
    'INSERT INTO events (case_id, trial_id, at, kind, title, detail) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(caseId, trialId, at, kind, title, detail);
  return Number(info.lastInsertRowid);
}

export function linkDocument(db, caseId, messageId, role, excerpt) {
  db.prepare(
    `INSERT INTO case_documents (case_id, message_id, role, excerpt) VALUES (?, ?, ?, ?)
     ON CONFLICT(case_id, message_id) DO UPDATE SET
       role = CASE WHEN case_documents.role = 'signup' THEN case_documents.role ELSE excluded.role END,
       excerpt = COALESCE(NULLIF(excluded.excerpt, ''), case_documents.excerpt)`,
  ).run(caseId, messageId, role, excerpt || null);
}

function sentenceContaining(text, pattern) {
  const sentences = String(text || '').split(/\n+|(?<=[.!?])\s+/).map((s) => normalizeWhitespace(s)).filter(Boolean);
  return sentences.find((sentence) => pattern.test(sentence)) || null;
}

function documentExcerpt(db, messageId, role, analyzed) {
  const row = getMessageRow(db, messageId);
  if (!row) return null;
  const body = row.body_text || '';
  if (role === 'signup') {
    const promises = (analyzed?.promises || []).map((item) => item.text);
    if (promises.length) return truncate(promises.slice(0, 3).join(' '), 480);
    return truncate(sentenceContaining(body, /trial|renews?|cancel|charge/i) || body, 480);
  }
  if (role === 'charge') {
    if (analyzed?.amount?.sentence) return truncate(analyzed.amount.sentence, 320);
    return truncate(sentenceContaining(body, /charged|paid|total|payment|receipt/i) || body, 320);
  }
  if (role === 'cancellation') {
    return truncate(sentenceContaining(body, /cancel/i) || body, 320);
  }
  return truncate(body, 320);
}

/* ------------------------------------------------------------------ */
/* Choosing the page where a public walkthrough should start           */
/* ------------------------------------------------------------------ */

function linkFromAnalyzed(analyzed, minScore = 3) {
  for (const link of analyzed?.cancelLinks || []) {
    if (link.score >= minScore && /^https?:/i.test(link.url)) return link;
  }
  return null;
}

export function chooseTargetUrl(db, analyzed, trial) {
  const fromReceipt = linkFromAnalyzed(analyzed);
  if (fromReceipt) return { url: fromReceipt.url, source: 'link in the receipt message' };

  if (trial?.signup_message_id) {
    const signup = getMessageRow(db, trial.signup_message_id);
    try {
      const signupAnalyzed = signup?.analyzed_json ? JSON.parse(signup.analyzed_json) : null;
      const fromSignup = linkFromAnalyzed(signupAnalyzed);
      if (fromSignup) return { url: fromSignup.url, source: 'link in the sign-up message' };
    } catch {
      /* ignore malformed records */
    }
  }

  if (analyzed?.merchant?.domain) {
    return { url: `https://${analyzed.merchant.domain}/`, source: 'merchant website' };
  }
  if (trial?.merchant_domain) {
    return { url: `https://${trial.merchant_domain}/`, source: 'merchant website' };
  }
  return { url: null, source: null };
}

/* ------------------------------------------------------------------ */
/* Ledger application                                                  */
/* ------------------------------------------------------------------ */

function applyToLedger(db, { mailRowId, normalized, analyzed, now, origin }) {
  const at = nowIso(now);
  const sentAt = normalized.sentAt || at;
  const key = analyzed.merchant.key;
  const actions = [];
  const category = analyzed.category;

  if (category === 'trial_started' || category === 'trial_ending') {
    const existing = findActiveTrial(db, key);
    if (existing) {
      const changes = [];
      let nextEnd = existing.trial_end_at;
      let nextEndSource = existing.trial_end_source;
      if (analyzed.trialEndAt && analyzed.trialEndAt !== existing.trial_end_at && analyzed.trialEndSource === 'stated in the message') {
        nextEnd = analyzed.trialEndAt;
        nextEndSource = analyzed.trialEndSource;
        changes.push('end date');
      } else if (analyzed.trialEndAt && !existing.trial_end_at) {
        nextEnd = analyzed.trialEndAt;
        nextEndSource = analyzed.trialEndSource;
        changes.push('end date');
      }
      let nextAmount = existing.amount_cents;
      let nextCurrency = existing.currency;
      if (analyzed.amount?.cents && !existing.amount_cents) {
        nextAmount = analyzed.amount.cents;
        nextCurrency = analyzed.amount.currency;
        changes.push('amount');
      }
      if (changes.length) {
        db.prepare(
          `UPDATE trials SET trial_end_at = ?, trial_end_source = ?, amount_cents = ?, currency = ?, updated_at = ? WHERE id = ?`,
        ).run(nextEnd, nextEndSource, nextAmount, nextCurrency, at, existing.id);
        addEvent(db, {
          trialId: existing.id,
          at: sentAt,
          kind: 'trial_updated',
          title: 'Trial details updated',
          detail: `A later message changed the ${changes.join(' and ')} for this trial.`,
        });
        actions.push({ type: 'trial_updated', trialId: existing.id });
      } else {
        actions.push({ type: 'trial_unchanged', trialId: existing.id });
      }
      return actions;
    }

    const ref = nextRef(db, 'trial');
    const id = `tr_${randomUUID()}`;
    const startAt = analyzed.trialStartAt || sentAt;
    let endAt = analyzed.trialEndAt;
    let endSource = analyzed.trialEndSource;
    if (!endAt && analyzed.trialDays) {
      endAt = addDays(startAt, analyzed.trialDays);
      endSource = 'calculated from the trial length and the message date';
    }
    db.prepare(
      `INSERT INTO trials (id, ref, merchant_key, merchant, merchant_domain, product, status,
         trial_start_at, trial_end_at, trial_end_source, amount_cents, currency, signup_message_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'watching', ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id, ref, key, analyzed.merchant.name, analyzed.merchant.domain, analyzed.product || null,
      startAt, endAt || null, endSource || null, analyzed.amount?.cents ?? null,
      analyzed.amount?.currency || (analyzed.amount?.cents ? 'USD' : null),
      mailRowId, at, at,
    );
    const detailParts = [];
    if (analyzed.trialDays) detailParts.push(`The message states a ${analyzed.trialDays}-day trial.`);
    if (endAt) detailParts.push(`The trial is recorded as ending on ${formatDate(endAt)}${endSource ? ` (${endSource})` : ''}.`);
    if (!endAt) detailParts.push('The message did not state when the trial ends.');
    if (analyzed.amount?.cents) detailParts.push(`The listed price is ${formatMoney(analyzed.amount.cents, analyzed.amount.currency)}.`);
    addEvent(db, {
      trialId: id,
      at: sentAt,
      kind: 'trial_added',
      title: `Trial recorded — ${analyzed.merchant.name}`,
      detail: detailParts.join(' '),
    });
    actions.push({ type: 'trial_created', trialId: id });
    return actions;
  }

  if (category === 'charge_receipt') {
    const trial = findRecentTrial(db, key);

    // A receipt for the same trial and date does not open a second case.
    if (trial?.charge_case_id) {
      const existingCase = getCaseRow(db, trial.charge_case_id);
      if (existingCase && existingCase.charge_date === sentAt) {
        linkDocument(db, existingCase.id, mailRowId, 'charge', documentExcerpt(db, mailRowId, 'charge', analyzed));
        actions.push({ type: 'case_exists', caseId: existingCase.id });
        return actions;
      }
    }

    const ref = nextRef(db, 'case');
    const id = `cs_${randomUUID()}`;
    const merchantName = trial?.merchant || analyzed.merchant.name;
    const merchantDomain = trial?.merchant_domain || analyzed.merchant.domain || null;
    const target = chooseTargetUrl(db, analyzed, trial);
    const amountCents = analyzed.amount?.cents ?? trial?.amount_cents ?? null;
    const currency = analyzed.amount?.currency || trial?.currency || (amountCents ? 'USD' : null);

    db.prepare(
      `INSERT INTO cases (id, ref, origin, trial_id, merchant, merchant_domain, status,
         charge_amount_cents, currency, charge_date, target_url, target_source, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id, ref, origin, trial?.id || null, merchantName, merchantDomain,
      amountCents, currency, sentAt, target.url, target.source, at, at,
    );

    if (trial?.signup_message_id) {
      let signupAnalyzed = null;
      try {
        signupAnalyzed = JSON.parse(getMessageRow(db, trial.signup_message_id)?.analyzed_json || 'null');
      } catch {
        signupAnalyzed = null;
      }
      linkDocument(db, id, trial.signup_message_id, 'signup', documentExcerpt(db, trial.signup_message_id, 'signup', signupAnalyzed));
    }
    linkDocument(db, id, mailRowId, 'charge', documentExcerpt(db, mailRowId, 'charge', analyzed));

    // Attach any earlier cancellation correspondence for the same merchant.
    const cancellationRows = db.prepare(
      `SELECT id, analyzed_json FROM mail_messages
        WHERE merchant_key = ? AND category IN ('cancellation_confirmed', 'cancellation_requested')
        ORDER BY sent_at ASC`,
    ).all(key);
    for (const row of cancellationRows) {
      let parsed = null;
      try {
        parsed = JSON.parse(row.analyzed_json || 'null');
      } catch {
        parsed = null;
      }
      linkDocument(db, id, row.id, 'cancellation', documentExcerpt(db, row.id, 'cancellation', parsed));
    }

    if (trial) {
      db.prepare(`UPDATE trials SET status = 'charged', charge_case_id = ?, updated_at = ? WHERE id = ?`).run(id, at, trial.id);
    }

    const amountText = amountCents ? formatMoney(amountCents, currency) : 'an amount that was not stated';
    addEvent(db, {
      caseId: id,
      at: sentAt,
      kind: 'charge_recorded',
      title: `Charge recorded — ${amountText}`,
      detail: `A receipt from ${merchantName} dated ${formatDate(sentAt)} records a charge of ${amountText}.`,
    });
    addEvent(db, {
      caseId: id,
      at,
      kind: 'case_opened',
      title: 'Case opened',
      detail: 'The agent opened this record automatically when the receipt arrived.',
    });
    actions.push({ type: 'case_created', caseId: id, ref });
    return actions;
  }

  if (category === 'cancellation_confirmed' || category === 'cancellation_requested') {
    const trial = db.prepare('SELECT * FROM trials WHERE merchant_key = ? ORDER BY updated_at DESC LIMIT 1').get(key) || null;
    if (!trial) {
      actions.push({ type: 'not_linked' });
      return actions;
    }
    const openCase = trial.charge_case_id ? getCaseRow(db, trial.charge_case_id) : findOpenCaseForMerchant(db, key);
    if (category === 'cancellation_confirmed') {
      db.prepare(
        `UPDATE trials SET status = 'cancelled', updated_at = ? WHERE id = ? AND status IN ('watching', 'reminder_sent', 'charged')`,
      ).run(at, trial.id);
      addEvent(db, {
        trialId: trial.id,
        at: sentAt,
        kind: 'trial_cancelled',
        title: 'Cancellation confirmed',
        detail: `A message dated ${formatDate(sentAt)} confirms the cancellation.`,
      });
      actions.push({ type: 'trial_cancelled', trialId: trial.id });
    }
    if (openCase) {
      linkDocument(db, openCase.id, mailRowId, 'cancellation', documentExcerpt(db, mailRowId, 'cancellation', analyzed));
      addEvent(db, {
        caseId: openCase.id,
        at: sentAt,
        kind: category === 'cancellation_confirmed' ? 'cancellation_confirmed' : 'cancellation_requested',
        title: category === 'cancellation_confirmed' ? 'Cancellation confirmation received' : 'Cancellation request received',
        detail: category === 'cancellation_confirmed'
          ? `A message dated ${formatDate(sentAt)} confirms that the subscription was cancelled.`
          : `A message dated ${formatDate(sentAt)} acknowledges a cancellation request.`,
      });
      actions.push({ type: 'document_linked', caseId: openCase.id });
    }
    return actions;
  }

  // Any other message is attached to an open case for the same merchant as correspondence.
  const openCase = findOpenCaseForMerchant(db, key);
  if (openCase) {
    linkDocument(db, openCase.id, mailRowId, 'correspondence', documentExcerpt(db, mailRowId, 'correspondence', analyzed));
    addEvent(db, {
      caseId: openCase.id,
      at: sentAt,
      kind: 'correspondence',
      title: 'Message added to the case',
      detail: `“${cleanTitle(normalized.subject)}” from ${normalized.fromAddr || 'an unknown sender'}.`,
    });
    actions.push({ type: 'document_linked', caseId: openCase.id });
  }
  return actions;
}

function cleanTitle(subject) {
  return truncate(normalizeWhitespace(subject || 'No subject'), 120);
}

/* ------------------------------------------------------------------ */
/* Public ingestion entry point                                        */
/* ------------------------------------------------------------------ */

export function ingestMessage(db, normalized, { now = new Date(), origin = 'mailbox', analyzed = null } = {}) {
  const analysis = analyzed || analyzeMessage(normalized);
  return transaction(db, () => {
    const existing = db.prepare('SELECT id FROM mail_messages WHERE external_id = ?').get(normalized.externalId);
    if (existing) {
      return { status: 'duplicate', messageId: existing.id, category: analysis.category, actions: [] };
    }
    const at = nowIso(now);
    const info = db.prepare(
      `INSERT INTO mail_messages (external_id, origin, inbox_id, thread_id, from_addr, from_name, to_addrs,
         subject, sent_at, received_at, body_text, body_html, links_json, category, confidence, merchant_key, analyzed_json, ingested_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      normalized.externalId || `local_${randomUUID()}`,
      origin,
      normalized.inboxId || null,
      normalized.threadId || null,
      normalized.fromAddr || null,
      normalized.fromName || null,
      JSON.stringify(normalized.toAddrs || []),
      analysis.subjectClean || normalized.subject || null,
      normalized.sentAt || at,
      normalized.receivedAt || null,
      normalized.bodyText || '',
      normalized.bodyHtml ? String(normalized.bodyHtml).slice(0, 200_000) : null,
      JSON.stringify(normalized.links || []),
      analysis.category,
      analysis.confidence,
      analysis.merchant.key,
      JSON.stringify(analysis),
      at,
    );
    const mailRowId = Number(info.lastInsertRowid);
    const actions = applyToLedger(db, { mailRowId, normalized, analyzed: analysis, now, origin });
    return { status: 'ingested', messageId: mailRowId, category: analysis.category, actions };
  });
}

/* ------------------------------------------------------------------ */
/* Reminders                                                           */
/* ------------------------------------------------------------------ */

export function recomputeReminders(db, { now = new Date() } = {}) {
  const at = nowIso(now);
  const created = [];
  const watching = db.prepare(`SELECT * FROM trials WHERE status = 'watching' AND reminder_sent_at IS NULL`).all();
  for (const trial of watching) {
    if (!trial.trial_end_at) continue;
    const daysLeft = calendarDayDiff(trial.trial_end_at, now);
    if (daysLeft < 0 || daysLeft > 2) continue;
    const phrase = daysLeft === 0 ? 'ends today' : daysLeft === 1 ? 'ends tomorrow' : `ends in ${daysLeft} days`;
    db.prepare(`UPDATE trials SET status = 'reminder_sent', reminder_sent_at = ?, updated_at = ? WHERE id = ?`).run(at, at, trial.id);
    db.prepare('INSERT OR IGNORE INTO reminders (trial_id, created_at, due_at) VALUES (?, ?, ?)').run(trial.id, at, trial.trial_end_at);
    const amountText = trial.amount_cents ? ` A charge of ${formatMoney(trial.amount_cents, trial.currency || 'USD')} is expected when the trial ends.` : '';
    addEvent(db, {
      trialId: trial.id,
      at,
      kind: 'reminder',
      title: `Reminder: the trial ${phrase}`,
      detail: `${trial.merchant}'s trial is recorded as ending on ${formatDate(trial.trial_end_at)}.${amountText} Cancel before then if you do not want to continue.`,
    });
    created.push({ trialId: trial.id, daysLeft });
  }
  return created;
}
