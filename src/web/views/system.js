import { html, formatDateTime } from '../../util.js';
import { formatBytes, icon } from './components.js';

const CATEGORY_LABELS = {
  trial_started: 'Trial sign-up',
  trial_ending: 'Trial ending notice',
  charge_receipt: 'Receipt or charge',
  cancellation_confirmed: 'Cancellation confirmation',
  cancellation_requested: 'Cancellation request',
  other: 'Other correspondence',
};

export function renderSystemPage(ctx, data) {
  const { mailbox, categories, evidenceCount, evidenceBytes, integrity, dbBytes, dataDir, tickSchedule, lastTickAt, lastTickResult } = data;
  const mailboxDot = mailbox.configured ? (mailbox.lastSyncError ? 'dot-warn' : 'dot-ok') : 'dot-warn';

  const mailboxBody = mailbox.configured
    ? html`
        <dl class="sys-rows">
          <div class="sys-row"><dt>Mode</dt><dd>${mailbox.mode}</dd></div>
          <div class="sys-row"><dt>Inbox</dt><dd class="mono">${mailbox.address || mailbox.inboxId || '—'}</dd></div>
          <div class="sys-row"><dt>Last check</dt><dd>${mailbox.lastSyncAt ? formatDateTime(mailbox.lastSyncAt) : 'Not run yet'}</dd></div>
          <div class="sys-row"><dt>Last result</dt><dd>${mailbox.lastSyncError ? `Problem: ${mailbox.lastSyncError}` : mailbox.lastSyncSummary ? `${mailbox.lastSyncSummary.checked} checked · ${mailbox.lastSyncSummary.ingested} new` : 'No check recorded'}</dd></div>
        </dl>
        <p class="sys-body">Requests to the mailbox service pass through the gateway, which attaches the stored credential after the request leaves the Sprite.</p>`
    : html`
        <p class="sys-body">No mailbox connection is configured yet. Set <span class="mono">AGENTMAIL_GATEWAY_URL</span> and <span class="mono">AGENTMAIL_INBOX_ID</span> for this deployment, or provide <span class="mono">AGENTMAIL_API_BASE</span> and <span class="mono">AGENTMAIL_API_KEY</span> for local development.</p>`;

  const integrityBody = integrity.total === 0
    ? html`<p class="sys-body">No evidence files have been recorded yet. When a walkthrough runs, every file is hashed and checked here each time the page is opened.</p>`
    : html`
        <div class="integrity${integrity.ok ? '' : ' is-bad'}">
          ${icon(integrity.ok ? 'check' : 'alert')}
          <span>${integrity.verified} of ${integrity.total} files match their recorded SHA-256 digests.</span>
        </div>
        ${integrity.problems.length
          ? html`<ul class="limits-list">${integrity.problems.map((problem) => html`<li><span class="mono">${problem.filename}</span> — ${problem.state === 'changed' ? 'changed since capture' : 'missing from disk'} (case ${problem.case_id})</li>`)}</ul>`
          : ''}`;

  const categoriesBody = categories.length === 0
    ? html`<p class="sys-body">No messages have been read yet.</p>`
    : html`<dl class="sys-rows">
        ${categories.map((row) => html`<div class="sys-row"><dt>${CATEGORY_LABELS[row.category] || row.category}</dt><dd>${row.count}</dd></div>`)}
      </dl>`;

  const tickRows = html`
    <dl class="sys-rows">
      <div class="sys-row"><dt>Schedule</dt><dd>${tickSchedule || 'Recorded with the Sprite automation'}</dd></div>
      <div class="sys-row"><dt>Last run</dt><dd>${lastTickAt ? formatDateTime(lastTickAt) : 'Not recorded'}</dd></div>
      <div class="sys-row"><dt>Last result</dt><dd>${lastTickResult || '—'}</dd></div>
    </dl>`;

  const body = html`
    <header class="page-head">
      <div class="eyebrow">System</div>
      <h1 class="page-title">Connection and storage.</h1>
      <p class="lede">This page shows how the agent is wired on this Sprite: the mailbox connection, the scheduled check, the files on disk and the state of the evidence. Nothing here is needed to read a case.</p>
    </header>

    <div class="sys-grid">
      <section class="card sys-card" aria-labelledby="sys-mail">
        <div class="status-line"><span class="dot ${mailboxDot}"></span><span class="eyebrow">Mailbox</span></div>
        <h2 class="sys-title sys-title-after-status" id="sys-mail">AgentMail connection</h2>
        ${mailboxBody}
      </section>

      <section class="card sys-card" aria-labelledby="sys-tick">
        <span class="eyebrow">Schedule</span>
        <h2 class="sys-title" id="sys-tick">Scheduled check</h2>
        <p class="sys-body">A Sprite automation runs the check on a schedule, even while the Sprite is asleep, and wakes it when needed. The command reads new mail, updates the ledger, records reminders and runs any pending walkthroughs:</p>
        <pre class="code-block">node src/cli.js tick</pre>
        ${tickRows}
      </section>

      <section class="card sys-card" aria-labelledby="sys-store">
        <span class="eyebrow">Storage</span>
        <h2 class="sys-title" id="sys-store">On this Sprite</h2>
        <dl class="sys-rows">
          <div class="sys-row"><dt>Data directory</dt><dd class="mono">${dataDir}</dd></div>
          <div class="sys-row"><dt>Database</dt><dd>${formatBytes(dbBytes)}</dd></div>
          <div class="sys-row"><dt>Evidence files</dt><dd>${evidenceCount} · ${formatBytes(evidenceBytes)}</dd></div>
          <div class="sys-row"><dt>Capture engine</dt><dd>${data.captureEnabled ? 'Enabled (Chromium, fresh profile per run)' : 'Disabled'}</dd></div>
        </dl>
        <p class="sys-body">The database and all recorded files stay on this machine. Nothing is uploaded to another service.</p>
      </section>

      <section class="card sys-card" aria-labelledby="sys-integrity">
        <span class="eyebrow">Integrity</span>
        <h2 class="sys-title" id="sys-integrity">Evidence check</h2>
        ${integrityBody}
      </section>

      <section class="card sys-card" aria-labelledby="sys-kinds">
        <span class="eyebrow">Messages</span>
        <h2 class="sys-title" id="sys-kinds">What the mailbox has contained</h2>
        ${categoriesBody}
      </section>

      <section class="card sys-card" aria-labelledby="sys-actions">
        <span class="eyebrow">Actions</span>
        <h2 class="sys-title" id="sys-actions">Private actions</h2>
        <p class="sys-body">Reading every page needs no key. Checking the mailbox, running a walkthrough and rebuilding a dossier are reserved to the owner. Send the action key in an <span class="mono">X-Action-Key</span> header, or open <span class="mono">/?key=YOUR_KEY</span> once in a browser to set a private cookie for this site.</p>
        <p class="sys-body">The key is stored in the deployment’s environment as <span class="mono">ACTION_KEY</span>. It is never shown on a page and never written into a record.</p>
      </section>
    </div>
  `;
  return body;
}
