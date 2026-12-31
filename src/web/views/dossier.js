import { html, formatDate, formatDateTime, formatMoney } from '../../util.js';
import {
  sealSvg, compactDate, formatBytes, outcomeLabel, roleLabel, evidenceKindLabel, integritySummaryText, icon,
} from './components.js';
import { LIMITS, nextSteps, purposeParagraphs } from '../../dossier/text.js';
import { summarizeIntegrity } from '../../dossier/model.js';

/**
 * Render the complete dossier as a standalone document. The same HTML is shown
 * on screen and used by the PDF generator.
 */
export function renderDossierDocument(ctx, model, { generatedAt }) {
  const c = model.case;
  const recorded = c.status === 'recorded';
  const amountText = c.charge_amount_cents ? formatMoney(c.charge_amount_cents, c.currency || 'USD') : null;
  const chargeDateText = c.charge_date ? formatDate(c.charge_date) : null;
  const generatedDate = formatDate(generatedAt);
  const publicUrl = ctx.config.publicUrl || '';
  const env = model.manifest?.environment || null;
  // The dossier document cannot list its own digest, so its manifest covers
  // the files recorded by the capture; the generated PDF is listed on the
  // case page alongside them.
  const manifestEvidence = model.evidence.filter((row) => row.kind !== 'dossier_pdf');
  const manifestIntegrity = summarizeIntegrity(manifestEvidence);

  // Sections 01 and 02 are written below; the remaining sections take the
  // next number in the order they are built.
  let sectionCounter = 2;
  const sectionNo = () => String((sectionCounter += 1)).padStart(2, '0');

  const messagesSection = html`
    <h2 class="dossier-h"><span class="dossier-num">${sectionNo()}</span>Messages in the record</h2>
    ${model.documents.length === 0
      ? html`<p>No messages are linked to this case.</p>`
      : html`<p>The following messages are linked to this case. Quoted sentences are reproduced as they appear in the message text.</p>
          <table class="dtable">
            <thead><tr><th>Date</th><th>From</th><th>Subject</th><th>Role</th></tr></thead>
            <tbody>
              ${model.documents.map((doc) => html`<tr>
                <td>${formatDate(doc.sent_at)}</td>
                <td>${doc.from_name || doc.from_addr || 'Unknown sender'}${doc.from_name && doc.from_addr ? html`<br><span class="mono">${doc.from_addr}</span>` : ''}</td>
                <td>${doc.subject || '—'}</td>
                <td>${roleLabel(doc.doc_role)}</td>
              </tr>`)}
            </tbody>
          </table>
          ${model.documents.filter((doc) => doc.doc_excerpt).map((doc) => html`
            <blockquote class="dossier-quote">“${doc.doc_excerpt}”</blockquote>
            <p class="dossier-quote-source">${roleLabel(doc.doc_role)} · ${doc.from_name || doc.from_addr || 'Unknown sender'} · ${formatDate(doc.sent_at)} · “${doc.subject || 'No subject'}”</p>`)}
        `}
  `;

  const termsSection = html`
    <h2 class="dossier-h"><span class="dossier-num">${sectionNo()}</span>Terms stated at sign-up</h2>
    ${model.promises.length
      ? html`<p>These sentences are taken from the sign-up message${model.signupDoc ? ` dated ${formatDate(model.signupDoc.sent_at)}` : ''} and are reproduced as written.</p>
          ${model.promises.map((item) => html`<blockquote class="dossier-quote">“${item.text}”</blockquote>`)}
          ${model.signupDoc ? html`<p class="dossier-quote-source">Source: “${model.signupDoc.subject || 'Sign-up message'}” from ${model.signupDoc.from_addr || 'the merchant'}, ${formatDateTime(model.signupDoc.sent_at)}.</p>` : ''}`
      : html`<p>${model.signupDoc ? 'The sign-up message does not contain a sentence that states the trial terms or the cancellation procedure.' : 'No sign-up message is linked to this case.'}</p>`}
  `;

  const walkthroughSection = html`
    <h2 class="dossier-h"><span class="dossier-num">${sectionNo()}</span>The public cancellation path${recorded ? ` on ${formatDate(c.capture_finished_at)}` : ''}</h2>
    ${recorded && model.steps.length
      ? html`<p>The walkthrough opened <span class="mono">${c.target_url}</span>${c.target_source ? ` (${c.target_source})` : ''} in a fresh browser profile with no account, and followed public links that relate to cancellation. The pages are listed in the order they were recorded. All times are UTC.</p>
          <ol class="dossier-steps">
            ${model.steps.map((step) => {
              const shot = model.screenshotByStep.get(step.step_no);
              return html`<li>
                <div class="ds-action">${step.action}</div>
                <div class="ds-url">${step.url}${step.title ? ` · ${step.title}` : ''} · recorded ${formatDateTime(step.observed_at)}</div>
                ${step.note ? html`<div class="ds-note">${step.note}</div>` : ''}
                ${shot ? html`<figure><img src="/evidence/${shot.id}" alt="Screenshot recorded at step ${step.step_no}"></figure>` : ''}
              </li>`;
            })}
          </ol>
          ${model.instructions.map((list) => html`
            <p><strong>Published cancellation steps.</strong> The page at <span class="mono">${list.source_url}</span> lists the following steps${list.title ? ` under “${list.title}”` : ''}:</p>
            <ol>${list.steps.map((item) => html`<li>${item}</li>`)}</ol>`)}
          <div class="dossier-callout is-seal"><strong>Outcome.</strong> ${outcomeLabel(c.capture_outcome)}. ${c.capture_summary}</div>`
      : html`<p>No public walkthrough is recorded for this case.</p>`}
  `;

  const statements = model.statements || [];
  const statementsSection = statements.length
    ? html`
      <h2 class="dossier-h"><span class="dossier-num">${sectionNo()}</span>Statements from the account holder</h2>
      <p>${statements.length === 1 ? 'One voice note has been added to this record.' : `${statements.length} voice notes have been added to this record.`} Each note was transcribed by the service named below, and the audio file is listed in the evidence manifest with its own digest.</p>
      ${statements.map((statement) => html`
        <blockquote class="dossier-quote">“${statement.transcript}”</blockquote>
        <p class="dossier-quote-source">${statement.source === 'tts-demo' ? 'Demonstration voice note (synthesised and transcribed with Deepgram)' : 'Voice note supplied by the account holder'} · recorded ${formatDateTime(statement.created_at)}${statement.model ? ` · model ${statement.model}` : ''}${typeof statement.confidence === 'number' ? ` · confidence ${Math.round(statement.confidence * 100)}%` : ''}${statement.filename ? ` · audio file ${statement.filename}` : ''}</p>`)}
    `
    : '';

  const recordingSection = model.recording
    ? html`
      <h2 class="dossier-h"><span class="dossier-num">${sectionNo()}</span>Screen recording</h2>
      <p>A screen recording of the walkthrough was saved with the case as <span class="mono">${model.recording.filename}</span> (${formatBytes(model.recording.bytes)}, SHA-256 <span class="mono hash-full">${model.recording.sha256}</span>). It is stored in the evidence set and is not embedded in this document.</p>
    `
    : '';

  const methodSection = html`
    <h2 class="dossier-h"><span class="dossier-num">${sectionNo()}</span>Method and integrity</h2>
    <p>The walkthrough ran in ${env?.browser || 'Chromium'} under Playwright with a viewport of ${env?.viewport ? `${env.viewport.width} × ${env.viewport.height}` : '1360 × 900'} pixels and the timezone set to UTC. The browser profile was empty: no cookies, no saved passwords and no signed-in sessions. Only links were followed; no form was submitted and no cancellation control was activated.</p>
    <table class="dtable">
      <thead><tr><th>Record fact</th><th>Value</th></tr></thead>
      <tbody>
        <tr><td>Walkthrough started</td><td>${model.manifest?.recorded?.started_at ? formatDateTime(model.manifest.recorded.started_at) : '—'}</td></tr>
        <tr><td>Walkthrough finished</td><td>${model.manifest?.recorded?.finished_at ? formatDateTime(model.manifest.recorded.finished_at) : '—'}</td></tr>
        <tr><td>Pages recorded</td><td>${model.steps.length}</td></tr>
        <tr><td>Account used</td><td>No</td></tr>
        <tr><td>Forms submitted</td><td>No</td></tr>
        <tr><td>Cancellation controls activated</td><td>No</td></tr>
        <tr><td>Start address source</td><td>${c.target_source || '—'}</td></tr>
      </tbody>
    </table>
    <p>Every file in the evidence set was hashed with SHA-256 at the moment it was written. The manifest that follows lists each file with its size, capture time and digest. ${integritySummaryText(manifestIntegrity)} The digests were recalculated when this dossier was generated on ${formatDateTime(generatedAt)}.</p>
  `;

  const archivedCount = model.archive?.files?.filter((file) => file.state === 'uploaded').length || 0;
  const manifestSection = html`
    <h2 class="dossier-h"><span class="dossier-num">${sectionNo()}</span>Evidence manifest</h2>
    ${manifestEvidence.length === 0
      ? html`<p>No evidence files are recorded for this case.</p>`
      : html`<p>The dossier document itself is generated from this record; its file is listed with the case’s other files. The manifest below covers the files written by the walkthrough and any voice notes added to the case.</p>
          <table class="dtable">
          <thead><tr><th>File</th><th>Kind</th><th>Recorded (UTC)</th><th>SHA-256</th></tr></thead>
          <tbody>
            ${manifestEvidence.map((row) => html`<tr>
              <td><span class="mono">${row.filename}</span><br><span class="dossier-muted">${formatBytes(row.bytes)}</span></td>
              <td>${evidenceKindLabel(row.kind)}</td>
              <td>${formatDateTime(row.captured_at)}</td>
              <td><span class="mono hash-full">${row.sha256}</span></td>
            </tr>`)}
          </tbody>
        </table>`}
    ${model.archive?.status === 'archived'
      ? html`<p>A copy of ${archivedCount} ${archivedCount === 1 ? 'file was' : 'files were'} archived to Box on ${formatDateTime(model.archive.archived_at)} in the folder “${model.archive.folder_path}”.</p>`
      : ''}
  `;

  const limitsSection = html`
    <h2 class="dossier-h"><span class="dossier-num">${sectionNo()}</span>Limits of this record</h2>
    <ul>${LIMITS.map((item) => html`<li>${item}</li>`)}</ul>
  `;

  const optionsSection = html`
    <h2 class="dossier-h"><span class="dossier-num">${sectionNo()}</span>Options for the account holder</h2>
    <ol>${nextSteps(model).map((step) => html`<li>${step}</li>`)}</ol>
  `;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Dossier — ${escapeHtml(c.merchant)} — ${escapeHtml(c.ref)}</title>
  <meta name="color-scheme" content="light">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/fonts/fonts.css">
  <link rel="stylesheet" href="/styles.css">
  <script src="/app.js" defer></script>
</head>
<body class="dossier-page">
  <div class="dossier-bar no-print">
    <a class="btn btn-small" href="/cases/${encodeURIComponent(c.id)}">${icon('arrowLeft')} Back to case</a>
    <span class="bar-title">Dossier · ${escapeHtml(c.ref)}</span>
    <span class="spacer"></span>
    ${recorded ? `<a class="btn btn-small" href="/cases/${encodeURIComponent(c.id)}/dossier.pdf">${icon('download')} Download PDF</a>` : ''}
    <button class="btn btn-primary btn-small" type="button" data-print>${icon('print')} Print</button>
  </div>

  <article class="dossier-sheet">
    <header class="dossier-cover">
      <div class="eyebrow">Trial Dossier · Evidence record</div>
      <div class="cover-grid">
        <div>
          <h1 class="cover-title">${escapeHtml(c.merchant)}</h1>
          <p class="cover-sub">Reference ${escapeHtml(c.ref)} · Prepared ${escapeHtml(generatedDate)} · Trial Dossier</p>
        </div>
        ${recorded ? `<div>${sealSvg({ ref: c.ref, date: compactDate(c.capture_finished_at) })}</div>` : ''}
      </div>
      <dl class="cover-facts">
        <div><dt>Charge</dt><dd>${escapeHtml(amountText || 'Not stated')}</dd></div>
        <div><dt>Charge date</dt><dd>${escapeHtml(chargeDateText || 'Not stated')}</dd></div>
        <div><dt>Walkthrough</dt><dd>${recorded ? `${escapeHtml(formatDate(c.capture_finished_at))} · ${model.steps.length} ${model.steps.length === 1 ? 'page' : 'pages'}` : 'Not recorded'}</dd></div>
        <div><dt>Outcome</dt><dd>${recorded ? escapeHtml(outcomeLabel(c.capture_outcome)) : 'No walkthrough on record'}</dd></div>
      </dl>
    </header>

    <section class="dossier-section">
      <h2 class="dossier-h"><span class="dossier-num">01</span>Purpose and scope</h2>
      ${purposeParagraphs(model).map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`).join('\n')}
    </section>

    <section class="dossier-section">
      <h2 class="dossier-h"><span class="dossier-num">02</span>Summary</h2>
      ${recorded
        ? `<div class="dossier-callout is-seal"><strong>Outcome of the walkthrough.</strong> ${escapeHtml(outcomeLabel(c.capture_outcome))}. ${escapeHtml(c.capture_summary)}</div>
           <p>Starting address: <span class="mono">${escapeHtml(c.target_url || '')}</span>${c.target_source ? ` (${escapeHtml(c.target_source)})` : ''}. Pages recorded: ${model.steps.length}.${model.instructions.length ? ` Published cancellation steps: ${model.instructions[0].steps.length}.` : ''}</p>`
        : '<p>No public walkthrough is recorded for this case. The sections below contain the linked messages only.</p>'}
    </section>

    <section class="dossier-section">${messagesSection}</section>
    <section class="dossier-section">${termsSection}</section>
    <section class="dossier-section">${walkthroughSection}</section>
    ${statementsSection ? `<section class="dossier-section">${statementsSection}</section>` : ''}
    ${recordingSection ? `<section class="dossier-section">${recordingSection}</section>` : ''}
    <section class="dossier-section">${methodSection}</section>
    <section class="dossier-section">${manifestSection}</section>
    <section class="dossier-section">${limitsSection}</section>
    <section class="dossier-section">${optionsSection}</section>

    <footer class="dossier-foot">
      <span>Prepared by Trial Dossier · ${escapeHtml(generatedDate)} · Reference ${escapeHtml(c.ref)}</span>
      <span>${publicUrl ? `${escapeHtml(publicUrl)}/cases/${escapeHtml(c.id)}` : `Case ${escapeHtml(c.ref)}`}${model.origin === 'demo' ? ' · Demonstration dataset' : ''}</span>
    </footer>
  </article>
</body>
</html>`;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}
