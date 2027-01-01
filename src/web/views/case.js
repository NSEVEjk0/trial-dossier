import { html, formatDate, formatDateTime, formatMoney, hostOf, truncate, shortSha } from '../../util.js';
import {
  chip, icon, sealSvg, caseStatus, compactDate, compactDateTime, formatBytes,
  outcomeLabel, roleLabel, evidenceKindLabel, integritySummaryText,
} from './components.js';
import { LIMITS, nextSteps } from '../../dossier/text.js';

/* ------------------------------------------------------------------ */
/* Timeline                                                            */
/* ------------------------------------------------------------------ */

function buildTimeline(model) {
  const items = [];

  for (const doc of model.documents) {
    const kind = doc.doc_role === 'charge' ? 'charge'
      : doc.doc_role === 'signup' ? 'signup'
        : doc.doc_role === 'cancellation' ? 'cancel' : 'system';
    items.push({
      at: doc.sent_at || doc.received_at,
      kind,
      role: roleLabel(doc.doc_role),
      title: `Message from ${doc.from_name || doc.from_addr || 'an unknown sender'}`,
      meta: [doc.subject, doc.from_addr].filter(Boolean).join(' · '),
      quote: doc.doc_excerpt || null,
      body: null,
      doc,
    });
  }

  const kindFor = (kind) => {
    if (kind === 'reminder') return 'reminder';
    if (kind === 'cancellation_confirmed' || kind === 'cancellation_requested' || kind === 'trial_cancelled') return 'cancel';
    return 'system';
  };
  const roleFor = (kind) => (kind === 'reminder' ? 'Reminder' : 'Agent record');

  for (const ev of [...model.trialEvents, ...model.events]) {
    if (ev.kind === 'charge_recorded' && model.chargeDoc) continue;
    if (ev.kind === 'trial_added' && !model.signupDoc) continue;
    items.push({
      at: ev.at,
      kind: kindFor(ev.kind),
      role: roleFor(ev.kind),
      title: ev.title,
      meta: null,
      quote: null,
      body: ev.detail || null,
      doc: null,
    });
  }

  items.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  return items;
}

function renderTimeline(model) {
  const items = buildTimeline(model);
  return html`<ol class="timeline">
    ${items.map((item) => html`<li class="tl-item" data-kind="${item.kind}">
      <span class="tl-dot" aria-hidden="true"></span>
      <div class="tl-content">
        <div class="tl-head">
          <span class="tl-time">${formatDateTime(item.at)}</span>
          <span class="tl-role">${item.role}</span>
        </div>
        <h3 class="tl-title">${item.title}</h3>
        ${item.meta ? html`<p class="tl-meta">${item.meta}</p>` : ''}
        ${item.quote ? html`<blockquote class="tl-quote quote">“${item.quote}”</blockquote>` : ''}
        ${item.body ? html`<div class="tl-body"><p>${item.body}</p></div>` : ''}
        ${item.doc && item.doc.body_text
          ? html`<details class="msg-details"><summary>Read the full message</summary><pre>${truncate(item.doc.body_text, 4500)}</pre></details>`
          : ''}
      </div>
    </li>`)}
  </ol>`;
}

/* ------------------------------------------------------------------ */
/* Summary comparison                                                  */
/* ------------------------------------------------------------------ */

function renderSummary(model, c, { canAct, recorded, capturing, failed }) {
  if (recorded) {
    const promise = model.cancellationPromise?.text || model.promises[0]?.text || null;
    const signupMeta = model.signupDoc
      ? `From “${model.signupDoc.subject || 'the sign-up message'}”, dated ${formatDate(model.signupDoc.sent_at)}.`
      : null;
    const otherPromises = model.promises.filter((item) => item.text !== promise).slice(0, 3);
    const startHost = hostOf(c.target_url) || 'the starting address';
    return html`<div class="compare">
      <div class="compare-col">
        <div class="compare-label"><span class="dot dot-ok"></span><span class="eyebrow">Stated in the sign-up message</span></div>
        ${promise
          ? html`<p class="compare-quote">“${promise}”</p>`
          : html`<p class="compare-meta">The sign-up message does not contain a sentence about cancelling.</p>`}
        ${signupMeta ? html`<p class="compare-meta">${signupMeta}</p>` : ''}
        ${otherPromises.length
          ? html`<p class="compare-meta">Also stated: ${otherPromises.map((item, index) => html`${index ? '; ' : ''}“${item.text}”`)}</p>`
          : ''}
      </div>
      <div class="compare-col compare-col-seal">
        <div class="compare-label"><span class="dot dot-seal"></span><span class="eyebrow">Observed in the public walkthrough · ${formatDate(c.capture_finished_at)}</span></div>
        <p class="compare-found">${outcomeLabel(c.capture_outcome)}</p>
        <p class="compare-meta">${model.steps.length} public ${model.steps.length === 1 ? 'page' : 'pages'} recorded from ${startHost}${model.instructions.length ? ` · ${model.instructions[0].steps.length} cancellation steps published` : ''}.</p>
      </div>
      <div class="compare-foot">${c.capture_summary}</div>
    </div>`;
  }

  if (capturing) {
    return html`<div class="notice notice-accent">
      <div>
        <div class="notice-title">The walkthrough is running.</div>
        <p>It opens the starting address in a fresh browser profile, follows links that relate to cancellation, and records each page as it goes. This page updates when the walkthrough finishes.</p>
      </div>
    </div>`;
  }

  const title = failed ? 'The walkthrough did not complete.' : 'The public walkthrough has not been run yet.';
  const text = failed
    ? (c.capture_summary || c.capture_error || 'The walkthrough could not finish. Running it again records a new set of pages.')
    : `The walkthrough opens ${c.target_url ? hostOf(c.target_url) : 'the merchant’s website'} in a fresh browser profile, follows public links that relate to cancellation, and records each page as it goes. It does not sign in, submit a form or activate a cancellation control.`;
  return html`<div class="notice ${failed ? 'notice-seal' : 'notice-accent'}">
    <div>
      <div class="notice-title">${title}</div>
      <p>${text}</p>
      ${canAct
        ? html`<p class="notice-action"><button class="btn btn-primary btn-small" type="button" data-run-capture="${c.id}">${icon('play')} ${failed ? 'Run the walkthrough again' : 'Run the public walkthrough'}</button></p>`
        : html`<p class="notice-meta">Actions are reserved to the owner through the private action key.</p>`}
    </div>
  </div>`;
}

/* ------------------------------------------------------------------ */
/* Walkthrough                                                         */
/* ------------------------------------------------------------------ */

function renderWalkthrough(model, c) {
  const steps = model.steps.map((step) => {
    const shot = model.screenshotByStep.get(step.step_no);
    return html`<article class="walk-step">
      <div class="walk-head">
        <span class="walk-no">${String(step.step_no).padStart(2, '0')}</span>
        <div class="walk-titles">
          <span class="walk-action">${step.action}</span>
          ${step.title ? html`<p class="walk-meta">${step.title}</p>` : ''}
        </div>
      </div>
      ${step.note ? html`<p class="walk-note">${step.note}</p>` : ''}
      ${shot
        ? html`<figure class="walk-figure">
            <div class="browser-frame">
              <div class="browser-bar" aria-hidden="true">
                <span class="browser-dots"><i></i><i></i><i></i></span>
                <span class="browser-url">${step.url}</span>
              </div>
              <a class="browser-view" href="/evidence/${shot.id}" target="_blank" rel="noopener"><img src="/evidence/${shot.id}" alt="Screenshot recorded at step ${step.step_no}" loading="lazy"></a>
            </div>
            <figcaption class="walk-cap"><span>Captured ${compactDateTime(step.observed_at)}</span><span>Open full size</span></figcaption>
          </figure>`
        : html`<p class="walk-url">${step.url}</p>`}
    </article>`;
  });

  const instructions = model.instructions.map((list) => html`<div class="instructions">
    <div class="instructions-head">
      <div class="instructions-title">${list.title}</div>
      <div class="instructions-source">${list.source_url}</div>
    </div>
    <ol class="steps-ol">${list.steps.map((item) => html`<li>${item}</li>`)}</ol>
  </div>`);

  return html`<div class="walkthrough">${steps}</div>
    ${instructions}
    <div class="outcome-line">
      <span class="eyebrow">Outcome</span>
      <span class="outcome-label">${outcomeLabel(c.capture_outcome)}</span>
    </div>`;
}

/* ------------------------------------------------------------------ */
/* Evidence                                                            */
/* ------------------------------------------------------------------ */

function renderEvidence(model) {
  const integrity = model.integrity;
  return html`
    <div class="integrity${integrity.ok ? '' : ' is-bad'}">
      ${icon(integrity.ok ? 'check' : 'alert')}
      <span>${integritySummaryText(integrity)}</span>
    </div>
    <p class="section-note">Every file was hashed with SHA-256 at the moment it was recorded. Those digests were recalculated from the files on disk just now.</p>

    ${model.recording
      ? html`<div class="walkthrough-media">
          <div class="recording">
            <video controls preload="metadata" playsinline src="/evidence/${model.recording.id}"></video>
            <div class="recording-cap">
              <span>Screen recording of the walkthrough · ${formatBytes(model.recording.bytes)} · ${compactDateTime(model.recording.captured_at)}</span>
              <a href="/evidence/${model.recording.id}">Open the file</a>
            </div>
          </div>
        </div>`
      : ''}

    <div class="manifest-wrap">
      <table class="manifest">
        <thead>
          <tr>
            <th>File</th>
            <th>Kind</th>
            <th>Size</th>
            <th>SHA-256</th>
            <th class="hide-sm">Recorded</th>
            <th>State</th>
          </tr>
        </thead>
        <tbody>
          ${model.evidence.map((row) => html`<tr>
            <td class="file-name">${row.filename}</td>
            <td class="kind">${evidenceKindLabel(row.kind)}</td>
            <td class="kind">${formatBytes(row.bytes)}</td>
            <td>
              <span class="hash">${shortSha(row.sha256, 12)}<button class="copy-btn" type="button" data-copy="${row.sha256}" title="${row.sha256}" aria-label="Copy the SHA-256 digest of ${row.filename}">${icon('copy')}</button></span>
            </td>
            <td class="kind hide-sm">${compactDateTime(row.captured_at)}</td>
            <td><span class="${row.integrity.state === 'verified' ? 'state-ok' : row.integrity.state === 'changed' ? 'state-bad' : 'state-missing'}">${row.integrity.state === 'verified' ? 'Matches' : row.integrity.state === 'changed' ? 'Changed' : 'Missing'}</span></td>
          </tr>`)}
        </tbody>
      </table>
    </div>
  `;
}

/* ------------------------------------------------------------------ */
/* Statements, related records, Box archive                            */
/* ------------------------------------------------------------------ */

function renderStatements(ctx, model, { canAct }) {
  const statements = model.statements || [];
  const deepgramOn = Boolean(ctx.config.partners?.deepgram?.gatewayUrl);
  if (statements.length === 0 && !deepgramOn) return null;

  return html`<section class="section" aria-labelledby="statements-title">
    <div class="section-head">
      <div>
        <div class="eyebrow">Voice notes</div>
        <h2 class="section-title" id="statements-title">Statements from the account holder</h2>
        <p class="section-note">Voice notes are transcribed with Deepgram and stored with the case. The audio file is listed in the evidence manifest with its own SHA-256 digest.</p>
      </div>
    </div>
    ${statements.length === 0
      ? html`<p class="quiet-line">No voice note has been added to this case yet.</p>`
      : statements.map((statement) => html`
          <blockquote class="quote">“${statement.transcript}”</blockquote>
          <p class="quote-source">${statement.source === 'tts-demo' ? 'Demonstration voice note (synthesised and transcribed with Deepgram)' : 'Voice note'} · ${compactDateTime(statement.created_at)}${statement.model ? ` · model ${statement.model}` : ''}${typeof statement.confidence === 'number' ? ` · confidence ${Math.round(statement.confidence * 100)}%` : ''} · <a href="/evidence/${statement.evidence_id}">Open the audio</a></p>`)}
    ${canAct && deepgramOn
      ? html`<form class="statement-form" data-statement-form data-case-id="${model.case.id}">
          <label class="field-label" for="statement-file">Add a voice note</label>
          <div class="field-row">
            <input id="statement-file" type="file" name="audio" accept="audio/*" required>
            <button class="btn btn-small" type="submit">Transcribe voice note</button>
          </div>
          <p class="field-hint">Record a short note on your phone or computer and choose the file here. It is sent through the Deepgram connector for transcription. Files are limited to 20 MB.</p>
          <p class="field-hint" data-statement-status role="status"></p>
        </form>`
      : (!deepgramOn ? html`<p class="section-note">Connect Deepgram on this deployment to transcribe voice notes.</p>` : '')}
  </section>`;
}

function renderRelated(ctx, model, { canAct, recorded }) {
  const pineconeOn = Boolean(ctx.config.partners?.pinecone?.gatewayUrl);
  const related = model.related || [];
  if (!pineconeOn && related.length === 0) return null;
  const indexedAt = model.memoryIndexedAt;

  return html`<section class="section" aria-labelledby="related-title">
    <div class="section-head">
      <div>
        <div class="eyebrow">Memory</div>
        <h2 class="section-title" id="related-title">Related records</h2>
        <p class="section-note">Earlier cases closest to this one in the Pinecone memory, found from an embedded summary of the charge, the terms stated at sign-up and the cancellation path observed.${indexedAt ? ` This case was added to the memory on ${compactDateTime(indexedAt)}.` : ''}</p>
      </div>
      ${canAct && recorded && !indexedAt ? html`<button class="btn btn-small" type="button" data-run-memory="${model.case.id}">${icon('refresh')} Add to Pinecone memory</button>` : ''}
    </div>
    ${related.length
      ? html`<div class="related-list">${related.map((match) => html`<div class="related-item">
          <div class="related-main">
            <div class="related-title">${match.matched_case_id ? html`<a href="/cases/${match.matched_case_id}">${match.merchant}</a>` : match.merchant}${match.matched_ref ? html` <span class="mono muted">${match.matched_ref}</span>` : ''}</div>
            <p class="related-snippet clamp-2">${match.snippet || 'No summary was stored with this record.'}</p>
          </div>
          <div class="related-score" title="Cosine similarity">${typeof match.score === 'number' ? match.score.toFixed(2) : '—'}</div>
        </div>`)}</div>`
      : html`<p class="quiet-line">${indexedAt ? 'No earlier record is close to this one yet. Every new case is compared as the memory grows.' : 'This case has not been added to the memory yet.'}</p>`}
  </section>`;
}

function renderBoxBlock(ctx, model, c, { canAct, recorded }) {
  if (!ctx.config.partners?.box?.gatewayUrl) return '';
  const archive = model.archive;
  const uploaded = archive?.files?.filter((file) => file.state === 'uploaded') || [];
  return html`<div class="partner-block">
    <div class="partner-block-head">
      <span class="eyebrow">Box archive</span>
      ${archive?.status === 'archived' ? chip('Archived', 'chip-ok') : archive?.status === 'failed' ? chip('Did not complete', 'chip-seal') : chip('Not archived', 'chip-muted')}
    </div>
    ${archive?.status === 'archived'
      ? html`<p class="partner-block-text">${uploaded.length} ${uploaded.length === 1 ? 'file' : 'files'} in “${archive.folder_path}” · ${compactDateTime(archive.archived_at)}</p>`
      : archive?.status === 'failed'
        ? html`<p class="partner-block-text">The last attempt did not complete: ${archive.error}</p>`
        : html`<p class="partner-block-text">Copy the evidence set to the Box folder “${ctx.config.partners.box.folderName}”.</p>`}
    ${canAct && recorded
      ? html`<button class="btn btn-small" type="button" data-run-archive="${c.id}">${icon('archive')} ${archive?.status === 'archived' ? 'Update Box archive' : 'Archive to Box'}</button>`
      : ''}
  </div>`;
}

/* ------------------------------------------------------------------ */
/* Record card (aside)                                                 */
/* ------------------------------------------------------------------ */

function renderRecordCard(ctx, model, c, { canAct, recorded, capturing, failed }) {
  const st = caseStatus(c);
  const amountText = c.charge_amount_cents ? formatMoney(c.charge_amount_cents, c.currency || 'USD') : 'Not stated';
  return html`<aside class="case-aside" aria-label="Record card">
    <div class="record-card">
      <div class="record-card-head">
        <span class="eyebrow eyebrow-on-dark">The record</span>
        ${chip(st.label, st.cls)}
      </div>
      ${recorded ? html`<div class="record-seal">${sealSvg({ ref: c.ref, date: compactDate(c.capture_finished_at) })}</div>` : ''}
      <dl class="record-rows">
        <div class="record-row"><dt>Reference</dt><dd class="mono">${c.ref}</dd></div>
        <div class="record-row"><dt>Charge</dt><dd>${amountText}</dd></div>
        <div class="record-row"><dt>Charge date</dt><dd>${c.charge_date ? formatDate(c.charge_date) : '—'}</dd></div>
        <div class="record-row"><dt>Walkthrough</dt><dd>${recorded ? `${model.steps.length} ${model.steps.length === 1 ? 'page' : 'pages'} · ${compactDate(c.capture_finished_at)}` : capturing ? 'In progress' : 'Not recorded'}</dd></div>
        <div class="record-row"><dt>Outcome</dt><dd>${recorded ? outcomeLabel(c.capture_outcome) : '—'}</dd></div>
        <div class="record-row"><dt>Files</dt><dd>${model.evidence.length}</dd></div>
      </dl>
      <div class="record-actions">
        ${recorded
          ? html`<a class="btn btn-primary" href="/cases/${c.id}/dossier.pdf">${icon('download')} Download dossier (PDF)</a>
              <a class="btn" href="/cases/${c.id}/dossier">Printable dossier</a>`
          : ''}
        ${canAct && !capturing
          ? html`<button class="btn ${recorded ? 'btn-quiet btn-small' : 'btn-accent'}" type="button" data-run-capture="${c.id}">${icon('refresh')} ${recorded || failed ? 'Run the walkthrough again' : 'Run public walkthrough'}</button>`
          : ''}
      </div>
      ${model.evidence.length ? html`<p class="record-foot">${integritySummaryText(model.integrity)}</p>` : ''}
      ${renderBoxBlock(ctx, model, c, { canAct, recorded })}
      ${model.origin === 'demo'
        ? html`<p class="record-note">This record was assembled from the demonstration mailbox included with this deployment. The messages were read from local sample files rather than received through the live mailbox connection.</p>`
        : ''}
    </div>
    ${!canAct && !recorded
      ? html`<p class="aside-plain">Checking the mailbox and running a walkthrough are reserved to the owner through a private action key. Reading a recorded case needs no key.</p>`
      : ''}
  </aside>`;
}

/* ------------------------------------------------------------------ */
/* Page                                                                */
/* ------------------------------------------------------------------ */

export function renderCasePage(ctx, model, { canAct = false } = {}) {
  const c = model.case;
  const st = caseStatus(c);
  const recorded = c.status === 'recorded';
  const capturing = c.status === 'capturing';
  const failed = c.status === 'capture_failed';
  const amountText = c.charge_amount_cents ? formatMoney(c.charge_amount_cents, c.currency || 'USD') : null;
  const dateText = c.charge_date ? formatDate(c.charge_date) : null;

  const lede = recorded
    ? `A charge${amountText ? ` of ${amountText}` : ''} recorded on ${dateText || 'an unknown date'}. Below are the messages linked to this case and a public walkthrough of the cancellation path performed on ${formatDate(c.capture_finished_at)}.`
    : capturing
      ? `A charge${amountText ? ` of ${amountText}` : ''} recorded on ${dateText || 'an unknown date'}. A walkthrough of the public cancellation path is running now.`
      : failed
        ? `A charge${amountText ? ` of ${amountText}` : ''} recorded on ${dateText || 'an unknown date'}. The public walkthrough did not complete.`
        : `A charge${amountText ? ` of ${amountText}` : ''} recorded on ${dateText || 'an unknown date'}. The public walkthrough has not been run yet.`;

  const walkSection = model.steps.length
    ? html`<section class="section" aria-labelledby="walk-title">
        <div class="section-head">
          <div>
            <div class="eyebrow">Walkthrough</div>
            <h2 class="section-title" id="walk-title">The public cancellation path</h2>
            <p class="section-note">Pages reached by following public links from the starting address (${c.target_source || 'recorded with the case'}). No account was used and no form was submitted.</p>
          </div>
        </div>
        ${renderWalkthrough(model, c)}
      </section>`
    : '';

  const evidenceSection = model.evidence.length
    ? html`<section class="section" aria-labelledby="evidence-title">
        <div class="section-head">
          <div>
            <div class="eyebrow">Integrity</div>
            <h2 class="section-title" id="evidence-title">Evidence files</h2>
          </div>
        </div>
        ${renderEvidence(model)}
      </section>`
    : '';

  const statementsSection = renderStatements(ctx, model, { canAct });
  const relatedSection = renderRelated(ctx, model, { canAct, recorded });

  const body = html`
    <header class="case-hero">
      <div class="container">
        <nav class="breadcrumb" aria-label="Breadcrumb">
          <a href="/cases">Cases</a><span class="sep">/</span><span>${c.ref}</span>
        </nav>
        <div class="case-hero-grid">
          <div>
            <div class="eyebrow eyebrow-on-dark">Case ${c.ref} · Opened ${formatDate(c.created_at)}</div>
            <h1 class="hero-title">${c.merchant}</h1>
            <p class="hero-lede">${lede}</p>
            <div class="case-head-chips">
              ${chip(st.label, st.cls)}
              ${recorded ? chip(outcomeLabel(c.capture_outcome), 'chip-gold chip-plain') : ''}
              ${model.trial ? chip(`Trial ${model.trial.ref}`, 'chip-muted chip-plain') : ''}
              ${c.origin === 'demo' ? chip('Demonstration record', 'chip-muted chip-plain') : ''}
            </div>
          </div>
          ${recorded
            ? html`<div class="case-hero-seal">${sealSvg({ ref: c.ref, date: compactDate(c.capture_finished_at) })}</div>`
            : ''}
        </div>
      </div>
    </header>

    <div class="container case-container">
      ${capturing
        ? html`<div class="capture-live" data-capture-live data-status-url="/api/cases/${c.id}" role="status">
            <span class="pulse" aria-hidden="true"></span>
            <span>Recording the public cancellation path in a fresh browser profile. This page updates when the walkthrough finishes.</span>
          </div>`
        : ''}

      <div class="case-layout">
        <div class="case-main">
          <section class="section section-first" aria-labelledby="summary-title">
            <div class="section-head">
              <div>
                <div class="eyebrow">At a glance</div>
                <h2 class="section-title" id="summary-title">Summary</h2>
              </div>
            </div>
            ${renderSummary(model, c, { canAct, recorded, capturing, failed })}
          </section>

          <section class="section" aria-labelledby="timeline-title">
            <div class="section-head">
              <div>
                <div class="eyebrow">Chronology</div>
                <h2 class="section-title" id="timeline-title">Timeline</h2>
                <p class="section-note">Messages, ledger entries and the walkthrough in the order they occurred. All times are UTC.</p>
              </div>
            </div>
            ${renderTimeline(model)}
          </section>

          ${walkSection}
          ${statementsSection || ''}
          ${evidenceSection}
          ${relatedSection || ''}

          <section class="section" aria-labelledby="limits-title">
            <div class="section-head">
              <div>
                <div class="eyebrow">Scope</div>
                <h2 class="section-title" id="limits-title">Limits of this record</h2>
              </div>
            </div>
            <ul class="limits-list">${LIMITS.map((item) => html`<li>${item}</li>`)}</ul>
          </section>

          <section class="section" aria-labelledby="next-title">
            <div class="section-head">
              <div>
                <div class="eyebrow">Next</div>
                <h2 class="section-title" id="next-title">What you can do next</h2>
              </div>
            </div>
            <ul class="next-list">
              ${nextSteps(model).map((step, index) => html`<li><span class="n">${String(index + 1).padStart(2, '0')}</span><span>${step}</span></li>`)}
            </ul>
          </section>
        </div>

        ${renderRecordCard(ctx, model, c, { canAct, recorded, capturing, failed })}
      </div>
    </div>
  `;

  return { body };
}
