import { html, formatMoney, formatDate } from '../../util.js';
import { chip, compactDate, caseStatus, outcomeLabel, icon } from './components.js';

export function caseCard(c) {
  const st = caseStatus(c);
  const amount = c.charge_amount_cents ? formatMoney(c.charge_amount_cents, c.currency || 'USD') : 'Amount not stated';
  const summary = c.capture_summary || 'The public walkthrough has not been recorded for this case yet.';
  const meta = [];
  if (c.step_count) meta.push(`${c.step_count} public ${c.step_count === 1 ? 'page' : 'pages'} recorded`);
  if (c.evidence_count) meta.push(`${c.evidence_count} evidence ${c.evidence_count === 1 ? 'file' : 'files'}`);
  if (c.status === 'recorded' && c.capture_finished_at) meta.push(`Recorded ${formatDate(c.capture_finished_at)}`);

  return html`<a class="case-card" href="/cases/${c.id}">
    <div class="case-card-main">
      <div class="case-card-top">
        <span class="case-ref">Case ${c.ref}</span>
        ${chip(st.label, st.cls)}
        ${c.origin === 'demo' ? chip('Demonstration', 'chip-muted chip-plain') : ''}
        ${c.status === 'recorded' && c.capture_outcome ? html`<span class="case-outcome">${outcomeLabel(c.capture_outcome)}</span>` : ''}
      </div>
      <div class="case-card-title">${c.merchant}</div>
      <p class="case-card-summary clamp-3">${summary}</p>
      ${meta.length ? html`<div class="case-card-meta">${meta.join(' · ')}</div>` : ''}
    </div>
    <div class="case-card-side">
      <div class="case-card-amount">${amount}</div>
      <div class="case-card-date">Charged ${compactDate(c.charge_date)}</div>
      <span class="case-card-go">Open case ${icon('arrowRight')}</span>
    </div>
  </a>`;
}

export function renderCasesPage(ctx, data) {
  const { cases, counts } = data;
  const body = html`
    <header class="page-head">
      <div class="container">
        <div class="eyebrow">Cases</div>
        <h1 class="page-title">Every charge on record.</h1>
        <p class="lede">A case is opened automatically when a receipt arrives in the mailbox. Each case brings together the relevant messages, a public walkthrough of the merchant’s cancellation path, and the files recorded during that walkthrough.</p>
      </div>
    </header>

    <div class="container page-body">
      ${cases.length === 0
        ? html`<div class="empty">
            <h2 class="empty-title">No cases have been opened yet.</h2>
            <p class="empty-body">When a receipt for a recurring subscription arrives, the agent opens a case here and records the public cancellation path. Forward a receipt to the mailbox address to see it happen.</p>
          </div>`
        : html`<div class="cases-summary">
            <p class="section-note">${counts.total} ${counts.total === 1 ? 'case' : 'cases'} on record · ${counts.recorded} with a completed walkthrough</p>
          </div>
          <div class="case-list">${cases.map((c) => caseCard(c))}</div>`}
    </div>
  `;
  return body;
}
