import { html, formatDate, formatDateTime, formatMoney, calendarDayDiff } from '../../util.js';
import { chip, icon, trialStatus } from './components.js';
import { caseCard } from './cases.js';

export function renderOverview(ctx, data, { canAct = false } = {}) {
  const { now, mailbox, counts, trials, cases, attention } = data;
  const active = data.active;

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
            ? html`<a class="attention-action" href="/cases/${trial.charge_case_id}">Open the case →</a>`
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
        <h2 class="empty-title">No trials recorded yet.</h2>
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
    <header class="page-head head-row">
      <div>
        <div class="eyebrow">Overview · ${formatDate(now)}</div>
        <h1 class="page-title">Your trials, on record.</h1>
        <p class="lede">This ledger is built from the messages in your mailbox. When a subscription charge arrives, the agent opens a case and records the public cancellation path in a fresh browser profile.</p>
      </div>
      <div class="head-actions">
        ${canAct ? html`<button class="btn" type="button" data-run-sync>${icon('refresh')} Check mailbox</button>` : ''}
      </div>
    </header>

    ${connectionNotice}
    ${stats}

    <section class="section" aria-labelledby="attention-title">
      <div class="section-head">
        <div>
          <h2 class="section-title" id="attention-title">Needs attention</h2>
        </div>
      </div>
      ${attentionBlock}
    </section>

    <section class="section" aria-labelledby="ledger-title">
      <div class="section-head">
        <div>
          <h2 class="section-title" id="ledger-title">Trial ledger</h2>
          <p class="section-note">Each trial is taken from a sign-up confirmation. A message that states a later end date updates the entry.</p>
        </div>
      </div>
      ${ledgerBlock}
    </section>

    <section class="section" aria-labelledby="cases-title">
      <div class="section-head">
        <div>
          <h2 class="section-title" id="cases-title">Cases</h2>
        </div>
        ${cases.length > 0 ? html`<a class="link-arrow" href="/cases">All cases ${icon('arrowRight')}</a>` : ''}
      </div>
      ${casesBlock}
    </section>
  `;

  const generatedAt = formatDateTime(now);
  return { body, generatedAt };
}
