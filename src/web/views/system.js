import { html, formatDateTime } from '../../util.js';
import { chip, formatBytes, icon } from './components.js';
import { workosConfigured } from '../../partners/workos.js';

const CATEGORY_LABELS = {
  trial_started: 'Trial sign-up',
  trial_ending: 'Trial ending notice',
  charge_receipt: 'Receipt or charge',
  cancellation_confirmed: 'Cancellation confirmation',
  cancellation_requested: 'Cancellation request',
  other: 'Other correspondence',
};

export function renderSystemPage(ctx, data, { canAct = false, user = null } = {}) {
  const {
    mailbox, categories, evidenceCount, evidenceBytes, integrity, dbBytes, dataDir, tickSchedule,
    lastTickAt, lastTickResult, partners = [],
  } = data;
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

  const partnerCards = partners.map((partner) => html`
    <section class="card partner-card" aria-labelledby="partner-${partner.key}">
      <div class="card-head">
        <span class="eyebrow">Partner connector</span>
        ${chip(partner.configured ? 'Connected' : 'Not connected', partner.configured ? 'chip-ok' : 'chip-muted')}
      </div>
      <h2 class="sys-title" id="partner-${partner.key}">${partner.name}</h2>
      <p class="sys-body">${partner.role}</p>
      ${partner.configured
        ? html`<p class="sys-body sys-body-quiet">Calls pass through the Sprites connector gateway; the credential stays in the gateway and never enters this Sprite.</p>`
        : html`<p class="sys-body sys-body-quiet">Not connected on this deployment. Connect ${partner.connectKind}, then set <span class="mono">${partner.env}</span> and restart the service. <a class="link-arrow" href="${partner.setupUrl}" target="_blank" rel="noopener">Connector setup ${icon('external')}</a></p>`}
    </section>`);

  const workosOn = workosConfigured(ctx.config);
  const signInBody = workosOn
    ? (user
      ? html`<p class="sys-body">Signed in with WorkOS as <strong>${user.name || user.email}</strong>${user.email && user.name ? html` (<span class="mono">${user.email}</span>)` : ''}. The owner’s actions are unlocked for this browser.</p>
          <form method="post" action="/auth/logout"><button class="btn btn-small" type="submit">Sign out</button></form>`
      : html`<p class="sys-body">Sign in with WorkOS AuthKit to unlock the owner’s actions for this browser. The sign-in uses the authorization code flow with PKCE; no client secret is kept on the Sprite.</p>
          <a class="btn btn-primary btn-small" href="/auth/workos?next=/system">Sign in with WorkOS</a>`)
    : html`<p class="sys-body">WorkOS sign-in is not configured on this deployment. Create an AuthKit application, then set <span class="mono">WORKOS_CLIENT_ID</span> and <span class="mono">WORKOS_REDIRECT_URI</span>. A Custom API connector for <span class="mono">api.workos.com</span> can carry the token exchange through the gateway (<span class="mono">WORKOS_GATEWAY_URL</span>).</p>`;

  const body = html`
    <header class="page-head">
      <div class="container">
        <div class="eyebrow">System</div>
        <h1 class="page-title">Connection and storage.</h1>
        <p class="lede">This page shows how the agent is wired on this Sprite: the mailbox connection, the scheduled check, the files on disk, the partner connectors and the state of the evidence. Nothing here is needed to read a case.</p>
      </div>
    </header>

    <div class="container page-body">
      <div class="sys-grid">
        <section class="card sys-card" aria-labelledby="sys-mail">
          <div class="card-head">
            <span class="card-status"><span class="dot ${mailboxDot}"></span><span class="eyebrow">Mailbox</span></span>
            ${chip(mailbox.configured ? (mailbox.lastSyncError ? 'Needs attention' : 'Connected') : 'Not connected', mailbox.configured ? (mailbox.lastSyncError ? 'chip-warn' : 'chip-ok') : 'chip-muted')}
          </div>
          <h2 class="sys-title" id="sys-mail">AgentMail connection</h2>
          ${mailboxBody}
        </section>

        <section class="card sys-card" aria-labelledby="sys-tick">
          <div class="card-head"><span class="eyebrow">Schedule</span></div>
          <h2 class="sys-title" id="sys-tick">Scheduled check</h2>
          <p class="sys-body">A Sprite automation runs the check on a schedule, even while the Sprite is asleep, and wakes it when needed. The command reads new mail, updates the ledger, records reminders and runs any pending walkthroughs:</p>
          <pre class="code-block">node src/cli.js tick</pre>
          ${tickRows}
        </section>

        <section class="card sys-card" aria-labelledby="sys-store">
          <div class="card-head"><span class="eyebrow">Storage</span></div>
          <h2 class="sys-title" id="sys-store">On this Sprite</h2>
          <dl class="sys-rows">
            <div class="sys-row"><dt>Data directory</dt><dd class="mono">${dataDir}</dd></div>
            <div class="sys-row"><dt>Database</dt><dd>${formatBytes(dbBytes)}</dd></div>
            <div class="sys-row"><dt>Evidence files</dt><dd>${evidenceCount} · ${formatBytes(evidenceBytes)}</dd></div>
            <div class="sys-row"><dt>Capture engine</dt><dd>${data.captureEnabled ? 'Enabled (Chromium, fresh profile per run)' : 'Disabled'}</dd></div>
          </dl>
          <p class="sys-body">The database and all recorded files stay on this machine. Nothing is uploaded to another service except through the partner connectors listed below.</p>
        </section>

        <section class="card sys-card" aria-labelledby="sys-integrity">
          <div class="card-head"><span class="eyebrow">Integrity</span></div>
          <h2 class="sys-title" id="sys-integrity">Evidence check</h2>
          ${integrityBody}
        </section>

        <section class="card sys-card" aria-labelledby="sys-kinds">
          <div class="card-head"><span class="eyebrow">Messages</span></div>
          <h2 class="sys-title" id="sys-kinds">What the mailbox has contained</h2>
          ${categoriesBody}
        </section>

        <section class="card sys-card" aria-labelledby="sys-actions">
          <div class="card-head"><span class="eyebrow">Actions</span></div>
          <h2 class="sys-title" id="sys-actions">Private actions</h2>
          <p class="sys-body">Reading every page needs no key. Checking the mailbox, running a walkthrough, archiving to Box, adding a voice note and rebuilding a dossier are reserved to the owner. The owner is identified by the action key — sent in an <span class="mono">X-Action-Key</span> header or set once by opening <span class="mono">/?key=YOUR_KEY</span> in a browser — or by signing in with WorkOS below.</p>
          <p class="sys-body">The action key is stored in the deployment’s environment as <span class="mono">ACTION_KEY</span>. It is never shown on a page and never written into a record. ${canAct ? 'This browser currently has owner access.' : 'This browser does not have owner access yet.'}</p>
        </section>

        <section class="card sys-card" aria-labelledby="sys-signin">
          <div class="card-head"><span class="eyebrow">Owner sign-in</span></div>
          <h2 class="sys-title" id="sys-signin">WorkOS AuthKit</h2>
          ${signInBody}
        </section>
      </div>

      <section class="section" aria-labelledby="sys-partners">
        <div class="section-head">
          <div>
            <div class="eyebrow">Partners</div>
            <h2 class="section-title" id="sys-partners">Partner connections</h2>
            <p class="section-note">Each partner integration is optional. When its connector is configured, the agent uses it automatically whenever a case is recorded; every call goes through the Sprites connector gateway.</p>
          </div>
        </div>
        <div class="sys-grid">${partnerCards}</div>
      </section>
    </div>
  `;
  return body;
}
