import { html, formatMoney } from '../../util.js';
import { chip, compactDate, caseStatus } from './components.js';

export function caseCard(c) {
  const st = caseStatus(c);
  const amount = c.charge_amount_cents ? formatMoney(c.charge_amount_cents, c.currency || 'USD') : 'Amount not stated';
  const summary = c.capture_summary || 'The public walkthrough has not been recorded for this case yet.';
  return html`<a class="case-card" href="/cases/${c.id}">
    <div>
      <div class="case-card-top">
        <span class="eyebrow">Case ${c.ref}</span>
        ${chip(st.label, st.cls)}
        ${c.origin === 'demo' ? chip('Demonstration', 'chip-muted chip-plain') : ''}
      </div>
      <div class="case-card-title">${c.merchant}</div>
      <p class="case-card-summary clamp-3">${summary}</p>
    </div>
    <div class="case-card-side">
      <div class="case-card-amount">${amount}</div>
      <div class="case-card-date">Charged ${compactDate(c.charge_date)}</div>
    </div>
  </a>`;
}

export function renderCasesPage(ctx, data) {
  const { cases, counts } = data;
  const body = html`
    <header class="page-head">
      <div class="eyebrow">Cases</div>
      <h1 class="page-title">Every charge on record.</h1>
      <p class="lede">A case is opened automatically when a receipt arrives in the mailbox. Each case brings together the relevant messages, a public walkthrough of the merchant’s cancellation path, and the files recorded during that walkthrough.</p>
    </header>

    ${cases.length === 0
      ? html`<div class="empty">
          <h2 class="empty-title">No cases have been opened yet.</h2>
          <p class="empty-body">When a receipt for a recurring subscription arrives, the agent opens a case here and records the public cancellation path. Forward a receipt to the mailbox address to see it happen.</p>
        </div>`
      : html`<div class="cases-summary">
          <p class="section-note">${counts.total} ${counts.total === 1 ? 'case' : 'cases'} on record · ${counts.recorded} with a completed walkthrough</p>
        </div>
        <div class="case-list">${cases.map((c) => caseCard(c))}</div>`}
  `;
  return body;
}
