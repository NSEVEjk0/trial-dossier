import { html, formatDate, formatDateTime, formatMoney } from '../../util.js';
import { chip, icon, trialStatus, sealSvg, caseStatus, compactDate } from './components.js';
import { caseCard } from './cases.js';

const PROCESS = [
  {
    n: '01',
    title: 'Read the mailbox.',
    text: 'Trial Dossier reads the trial confirmations, ending notices and receipts you forward to its inbox. On a Sprite the mailbox credential stays in the connector gateway and never enters the machine, the database or the logs.',
  },
  {
    n: '02',
    title: 'Keep the ledger.',
    text: 'Each sign-up message adds a trial with its end date, expected charge and plan. A later message that states a different end date updates the entry, and a reminder is recorded when a trial is close to converting.',
  },
  {
    n: '03',
    title: 'Walk the public path.',
    text: 'When a receipt arrives, the agent opens the merchant’s starting address in a fresh browser profile and follows public links that relate to cancelling, billing or account settings. Every page is recorded as it goes.',
  },
  {
    n: '04',
    title: 'Seal the dossier.',
    text: 'Each screenshot, page source and the screen recording is hashed with SHA-256 at the moment it is written. The digests are recalculated and checked every time the case is opened, and the dossier can be read on the web or downloaded as a PDF.',
  },
];

const PRINCIPLES = [
  {
    title: 'No account is ever used.',
    text: 'The walkthrough does not sign in, store passwords or reuse cookies from your browser. A cancellation flow that lives entirely behind a sign-in is recorded up to the sign-in page and no further.',
  },
  {
    title: 'Nothing changes on the merchant’s site.',
    text: 'Only links are followed. No form is submitted, no cancellation control is activated and nothing is paid.',
  },
  {
    title: 'No one is contacted on your behalf.',
    text: 'The agent does not write to the merchant, a bank or a card issuer. The record is prepared for you, and you decide what to do with it.',
  },
  {
    title: 'No claim is made beyond the evidence.',
    text: 'The dossier shows what the messages said and what the walkthrough observed on the day it ran. It does not give legal advice or promise that a charge can be reversed.',
  },
];

function renderHeroCard(featured, integrity) {
  if (!featured) {
    return html`<aside class="hero-card hero-card-empty" aria-label="Record preview">
      <div class="hero-card-top">
        <span class="hero-card-eyebrow">Record preview</span>
      </div>
      <div class="hero-card-body">
        <div class="hero-card-merchant">Your first case appears here.</div>
        <p class="hero-card-summary">Forward a trial confirmation or a receipt to the mailbox. When a charge arrives, the agent opens a case, records the public cancellation path in a fresh browser profile and seals the files into a dossier.</p>
      </div>
      <ol class="hero-steps">
        <li><span>01</span>Message read</li>
        <li><span>02</span>Ledger updated</li>
        <li><span>03</span>Public path recorded</li>
        <li><span>04</span>Dossier sealed</li>
      </ol>
    </aside>`;
  }

  const st = caseStatus(featured);
  const recorded = featured.status === 'recorded';
  const amount = featured.charge_amount_cents ? formatMoney(featured.charge_amount_cents, featured.currency || 'USD') : 'Not stated';
  const summary = featured.capture_summary || 'The public walkthrough has not been recorded for this case yet. It opens the merchant’s website in a fresh browser profile and follows public links that relate to cancellation.';
  const filesOk = recorded && integrity && integrity.total > 0 && integrity.ok;

  return html`<aside class="hero-card" aria-label="Latest record">
    <div class="hero-card-top">
      <span class="hero-card-eyebrow">Case ${featured.ref}</span>
      ${chip(st.label, st.cls)}
      ${featured.origin === 'demo' ? chip('Demonstration', 'chip-muted chip-plain') : ''}
    </div>
    <div class="hero-card-body">
      <div class="hero-card-merchant">${featured.merchant}</div>
      <p class="hero-card-summary">${summary}</p>
      ${recorded
        ? html`<div class="hero-card-seal">${sealSvg({ ref: featured.ref, date: compactDate(featured.capture_finished_at), small: true })}</div>`
        : ''}
    </div>
    <dl class="hero-card-facts">
      <div><dt>Charge</dt><dd>${amount}</dd></div>
      <div><dt>Pages recorded</dt><dd>${recorded ? featured.step_count : '—'}</dd></div>
      <div><dt>Evidence files</dt><dd>${featured.evidence_count || '—'}</dd></div>
      <div><dt>Integrity</dt><dd>${filesOk ? 'SHA-256 verified' : recorded ? 'Check on case' : 'Pending'}</dd></div>
    </dl>
    <div class="hero-card-foot">
      <span>${recorded ? `Recorded ${formatDate(featured.capture_finished_at)}` : `Opened ${formatDate(featured.created_at)}`}</span>
      <a class="link-arrow" href="/cases/${featured.id}">Open case ${icon('arrowRight')}</a>
    </div>
  </aside>`;
}

export function renderOverview(ctx, data, { canAct = false } = {}) {
  const { now, mailbox, counts, trials, cases, attention } = data;
  const active = data.active;
  const featured = data.featured;

  const currencies = [...new Set(active.filter((trial) => trial.amount_cents).map((trial) => trial.currency || 'USD'))];
  const aheadText = data.chargesAheadCents > 0 && currencies.length <= 1
    ? formatMoney(data.chargesAheadCents, currencies[0] || 'USD')
    : '—';
  const aheadNote = currencies.length > 1
    ? 'Expected across several currencies'
    : 'Expected when trials convert';

  const endingWithinWeek = data.endingSoon.length;

  const stats = html`
    <div class="stats">
      <div class="stat">
        <div class="stat-value">${counts.activeTrials}</div>
        <div class="stat-label eyebrow">Active trials</div>
        <div class="stat-note">${counts.activeTrials === 0 ? 'Nothing being watched' : endingWithinWeek === 0 ? 'None ending within seven days' : `${endingWithinWeek} ending within seven days`}</div>
      </div>
      <div class="stat">
        <div class="stat-value">${aheadText}</div>
        <div class="stat-label eyebrow">Charges ahead</div>
        <div class="stat-note">${aheadNote}</div>
      </div>
      <div class="stat">
        <div class="stat-value">${counts.cases}</div>
        <div class="stat-label eyebrow">Cases on record</div>
        <div class="stat-note">${counts.cases === 0 ? 'No cases yet' : `${counts.recordedCases} recorded · ${counts.pendingCases} pending`}</div>
      </div>
      <div class="stat">
        <div class="stat-value">${counts.evidence}</div>
        <div class="stat-label eyebrow">Evidence files</div>
        <div class="stat-note">Hashed when recorded</div>
      </div>
    </div>
  `;

  const attentionBlock = attention.length === 0
    ? html`<p class="quiet-line">Nothing needs attention today. Trials that end within two days appear here when the scheduled check runs.</p>`
    : html`<div class="attention-list">
        ${attention.map((trial) => {
          const st = trialStatus(trial, now);
          const urgent = st.cls === 'chip-seal';
          const amountText = trial.amount_cents ? ` Expected charge ${formatMoney(trial.amount_cents, trial.currency || 'USD')}.` : '';
          const endText = trial.trial_end_at ? ` The trial is recorded as ending on ${formatDate(trial.trial_end_at)}.` : '';
          const action = trial.charge_case_id
            ? html`<a class="attention-action" href="/cases/${trial.charge_case_id}">Open the case ${icon('arrowRight')}</a>`
            : chip(st.label, st.cls);
          return html`<div class="attention-item${urgent ? ' is-urgent' : ''}">
            <div>
              <div class="attention-title">${trial.merchant}</div>
              <div class="attention-meta">${endText}${amountText}</div>
            </div>
            ${action}
          </div>`;
        })}
      </div>`;

  const ledgerBlock = trials.length === 0
    ? html`<div class="empty">
        <h3 class="empty-title">No trials recorded yet.</h3>
        <p class="empty-body">${mailbox.configured
          ? html`Forward a free-trial confirmation or a receipt to <span class="mono">${mailbox.address || 'the inbox address'}</span>. The agent reads the mailbox on a schedule and adds each trial to this ledger.`
          : 'Connect a mailbox on the System page, then forward a free-trial confirmation or a receipt to the inbox address. The agent adds each trial to this ledger.'}</p>
      </div>`
    : html`<div class="ledger-wrap">
        <table class="ledger">
          <thead>
            <tr>
              <th>Merchant</th>
              <th>Trial ends</th>
              <th class="num">Expected charge</th>
              <th class="col-status">Status</th>
            </tr>
          </thead>
          <tbody>
            ${trials.map((trial) => {
              const st = trialStatus(trial, now);
              const endMain = trial.trial_end_at ? formatDate(trial.trial_end_at) : 'Not stated';
              const endSub = trial.trial_end_source
                ? (trial.trial_end_source === 'stated in the message' ? 'Stated in the message' : trial.trial_end_source.charAt(0).toUpperCase() + trial.trial_end_source.slice(1))
                : 'From the sign-up message';
              return html`<tr>
                <td>
                  <div class="merchant-name">${trial.merchant}</div>
                  <div class="merchant-domain">${trial.merchant_domain || `Trial ${trial.ref}`}</div>
                </td>
                <td>
                  <div class="time-main">${endMain}</div>
                  <div class="time-sub">${endSub}</div>
                </td>
                <td class="num">
                  <div class="money">${trial.amount_cents ? formatMoney(trial.amount_cents, trial.currency || 'USD') : '—'}</div>
                  <div class="money-sub">${trial.amount_cents ? 'after the trial' : 'not stated'}</div>
                </td>
                <td class="col-status">
                  ${chip(st.label, st.cls)}
                  ${trial.charge_case_id ? html`<div class="time-sub"><a class="link-arrow" href="/cases/${trial.charge_case_id}">View case ${icon('arrowRight')}</a></div>` : ''}
                </td>
              </tr>`;
            })}
          </tbody>
        </table>
      </div>`;

  const casesBlock = cases.length === 0
    ? html`<p class="quiet-line">No cases have been opened yet. A case opens automatically when a receipt for a subscription arrives in the mailbox.</p>`
    : html`<div class="case-list">${cases.slice(0, 6).map((c) => caseCard(c))}</div>
        ${cases.length > 6 ? html`<p class="section-note"><a class="link-arrow" href="/cases">See all ${cases.length} cases ${icon('arrowRight')}</a></p>` : ''}`;

  const connectionNotice = !mailbox.configured
    ? html`<div class="notice notice-warn notice-spaced">
        <div>
          <div class="notice-title">No mailbox connection is configured.</div>
          <p>The ledger stays empty until a mailbox is connected. Open the <a href="/system">System</a> page to review what is missing.</p>
        </div>
      </div>`
    : null;

  const body = html`
    <header class="hero">
      <div class="container hero-grid">
        <div class="hero-copy">
          <div class="eyebrow eyebrow-on-dark">Personal trial ledger · Fly.io Sprite</div>
          <h1 class="hero-title">Your trials, on record.</h1>
          <p class="hero-lede">Trial Dossier is a personal agent that reads the trial confirmations, ending notices and receipts in your mailbox. It keeps a ledger of every free trial and its end date, and when a subscription charge arrives it records the merchant’s publicly reachable cancellation path into a dated, hash-sealed dossier that stands beside your own messages.</p>
          <div class="hero-actions">
            ${featured
              ? html`<a class="btn btn-brass" href="/cases/${featured.id}">Read the recorded case ${icon('arrowRight')}</a>`
              : html`<a class="btn btn-brass" href="/method">How a record is made ${icon('arrowRight')}</a>`}
            <a class="btn btn-ghost-light" href="/method">Method and limits</a>
          </div>
          <ul class="hero-facts">
            <li>Runs on a Fly.io Sprite</li>
            <li>Mailbox through a connector</li>
            <li>Files sealed with SHA-256</li>
          </ul>
        </div>
        <div class="hero-visual">
          ${renderHeroCard(featured, data.integrity)}
        </div>
      </div>
    </header>

    <div class="stats-band">
      <div class="container">${stats}</div>
    </div>

    <div class="container home-main">
      ${connectionNotice}

      <section class="section" aria-labelledby="attention-title">
        <div class="section-head">
          <div>
            <div class="eyebrow">Watchlist</div>
            <h2 class="section-title" id="attention-title">Needs attention</h2>
          </div>
          ${canAct ? html`<button class="btn btn-small" type="button" data-run-sync>${icon('refresh')} Check mailbox</button>` : ''}
        </div>
        ${attentionBlock}
      </section>

      <section class="section" aria-labelledby="ledger-title">
        <div class="section-head">
          <div>
            <div class="eyebrow">Ledger</div>
            <h2 class="section-title" id="ledger-title">Trial ledger</h2>
            <p class="section-note">Each trial is taken from a sign-up confirmation. A message that states a later end date updates the entry.</p>
          </div>
        </div>
        ${ledgerBlock}
      </section>

      <section class="section" aria-labelledby="cases-title">
        <div class="section-head">
          <div>
            <div class="eyebrow">Dossiers</div>
            <h2 class="section-title" id="cases-title">Cases</h2>
            <p class="section-note">A case opens automatically when a receipt arrives in the mailbox. Each one brings together the linked messages, the public walkthrough and every recorded file.</p>
          </div>
          ${cases.length > 0 ? html`<a class="link-arrow" href="/cases">All cases ${icon('arrowRight')}</a>` : ''}
        </div>
        ${casesBlock}
      </section>
    </div>

    <section class="band band-ink" aria-labelledby="process-title">
      <div class="container">
        <div class="band-head">
          <div class="eyebrow eyebrow-on-dark">How it works</div>
          <h2 class="band-title" id="process-title">From the first message to a sealed record.</h2>
          <p class="band-lede">The agent works in four steps. Each one leaves a trace in the ledger or the dossier, so a reader can follow the record from the original message to the recorded page.</p>
        </div>
        <ol class="process-grid">
          ${PROCESS.map((step) => html`<li class="process-step">
            <span class="process-num">${step.n}</span>
            <h3 class="process-title">${step.title}</h3>
            <p class="process-text">${step.text}</p>
          </li>`)}
        </ol>
      </div>
    </section>

    <section class="band band-paper" aria-labelledby="principles-title">
      <div class="container principles-grid">
        <div class="principles-lead">
          <div class="eyebrow">Principles</div>
          <h2 class="band-title" id="principles-title">A record is only useful if it is honest about its limits.</h2>
          <p class="band-lede">The dossier is written to be read by someone else: a support agent, a card issuer or a small claims panel. It states what the walkthrough observed, where each sentence came from, and what the agent deliberately did not do.</p>
          <a class="link-arrow" href="/method">Read the full method ${icon('arrowRight')}</a>
        </div>
        <ul class="principles-list">
          ${PRINCIPLES.map((item) => html`<li>
            <h3 class="principle-title">${item.title}</h3>
            <p class="principle-text">${item.text}</p>
          </li>`)}
        </ul>
      </div>
    </section>

    <section class="band band-sunk" aria-labelledby="connections-title">
      <div class="container connections-grid">
        <div>
          <div class="eyebrow">Connections</div>
          <h2 class="band-title" id="connections-title">Every connection is optional.</h2>
        </div>
        <div class="connections-copy">
          <p>The mailbox arrives through a Sprites connector, and the same gateway pattern carries each partner service. A case can be archived to Box, compared with earlier cases through Pinecone memory, and supplemented with a transcribed voice note through Deepgram. WorkOS AuthKit can sign the owner in. The agent works without any partner configured.</p>
          <p class="connections-foot"><a class="link-arrow" href="/system">Review the deployment ${icon('arrowRight')}</a> <span class="connection-state">${counts.activeTrials} active ${counts.activeTrials === 1 ? 'trial' : 'trials'} · ${counts.cases} ${counts.cases === 1 ? 'case' : 'cases'} · ${counts.evidence} recorded ${counts.evidence === 1 ? 'file' : 'files'}</span></p>
        </div>
      </div>
    </section>
  `;

  const generatedAt = formatDateTime(now);
  return { body, generatedAt };
}
