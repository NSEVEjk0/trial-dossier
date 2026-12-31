import { html, raw, esc, formatDate, formatDateShort, formatMoney } from '../../util.js';
import { calendarDayDiff } from '../../util.js';
import { OUTCOME_LABELS } from '../../capture/summary.js';

/* ------------------------------------------------------------------ */
/* Icons (inline SVG, 16px grid)                                       */
/* ------------------------------------------------------------------ */

const ICON_PATHS = {
  arrowRight: '<path d="M3 8h9M8.5 4l4 4-4 4"/>',
  arrowLeft: '<path d="M13 8H4M7.5 4l-4 4 4 4"/>',
  download: '<path d="M8 2.6v7.4M4.9 7.1L8 10.2l3.1-3.1M2.8 13h10.4"/>',
  refresh: '<path d="M13 8a5 5 0 1 1-1.5-3.6M13 2.9v2.6h-2.6"/>',
  check: '<path d="M3 8.6l3.1 3 6.9-7"/>',
  alert: '<path d="M8 2.6l6 10.6H2z"/><path d="M8 6.5v3M8 11.4v.1"/>',
  copy: '<rect x="5.3" y="5.3" width="8" height="8" rx="1.4"/><path d="M10.7 5.3V4a1.2 1.2 0 0 0-1.2-1.2H4A1.2 1.2 0 0 0 2.8 4v5.5A1.2 1.2 0 0 0 4 10.7h1.3"/>',
  print: '<path d="M4.6 6V2.8h6.8V6M4.6 11.4H2.8V6h10.4v5.4h-1.8M4.6 9.6h6.8v3.6H4.6z"/>',
  file: '<path d="M4.2 2.5h5l2.8 2.8v8.2H4.2z"/><path d="M9.2 2.5v2.8h2.8"/>',
  play: '<path d="M5.6 3.4l7 4.6-7 4.6z" fill="currentColor" stroke="none"/>',
  external: '<path d="M6.6 3.2H3.2v9.6h9.6V9.4M9.4 3.2h3.4v3.4M12.5 3.5L7.1 8.9"/>',
  inbox: '<path d="M2.5 9.2l1.7-5h7.6l1.7 5v3.6h-11z"/><path d="M2.5 9.2h3.4l.7 1.6h2.8l.7-1.6h3.4"/>',
  shield: '<path d="M8 2.2l4.6 1.8v3.7c0 2.7-1.8 4.8-4.6 6-2.8-1.2-4.6-3.3-4.6-6V4z"/><path d="M5.7 8.1l1.7 1.7 3-3.1"/>',
  document: '<path d="M4 2.5h6l2.2 2.2v8.8H4z"/><path d="M6.2 6.6h4.6M6.2 8.9h4.6M6.2 11.1h2.8"/>',
  archive: '<path d="M2.5 4.4h11v2.2h-11zM3.7 6.6v6.4h8.6V6.6M6.3 9.1h3.4"/>',
};

export function icon(name, extraClass = '') {
  const body = ICON_PATHS[name] || '';
  return html`<svg class="${extraClass}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${raw(body)}</svg>`;
}

/* ------------------------------------------------------------------ */
/* The seal                                                            */
/* ------------------------------------------------------------------ */

let sealCounter = 0;

export function sealSvg({ ref = '', date = '', small = false, label = '' } = {}) {
  sealCounter += 1;
  const uid = `seal-arc-${sealCounter}`;
  const arcText = `TRIAL DOSSIER · RECORDED${date ? ` · ${date.toUpperCase()}` : ''} · `;
  const cls = small ? 'seal seal-sm' : 'seal';
  return html`<svg class="${cls}" viewBox="0 0 120 120" role="img" aria-label="${label || `Recorded seal${ref ? ` for reference ${ref}` : ''}`}">
    <defs><path id="${uid}" d="M 60,60 m -43,0 a 43,43 0 1,1 86,0 a 43,43 0 1,1 -86,0" /></defs>
    <circle cx="60" cy="60" r="56" fill="none" stroke="currentColor" stroke-width="2" />
    <circle cx="60" cy="60" r="49.5" fill="none" stroke="currentColor" stroke-width="0.8" />
    <circle cx="60" cy="60" r="30" fill="none" stroke="currentColor" stroke-width="1" />
    <text class="seal-arc-text"><textPath href="#${uid}" startOffset="0">${arcText}</textPath></text>
    <text x="60" y="60" text-anchor="middle" class="seal-center">Recorded</text>
    <text x="60" y="73" text-anchor="middle" class="seal-sub">${ref || 'TD'}</text>
  </svg>`;
}

/* ------------------------------------------------------------------ */
/* Formatting helpers                                                  */
/* ------------------------------------------------------------------ */

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function compactDateTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  const day = date.getUTCDate();
  const mon = SHORT_MONTHS[date.getUTCMonth()];
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mm = String(date.getUTCMinutes()).padStart(2, '0');
  return `${day} ${mon} · ${hh}:${mm} UTC`;
}

export function compactDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return `${date.getUTCDate()} ${SHORT_MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

export function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(value < 10 * 1024 ? 1 : 0)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

export function shortRef(ref) {
  return ref || '—';
}

export function outcomeLabel(outcome) {
  return OUTCOME_LABELS[outcome] || (outcome ? 'Walkthrough recorded' : 'Not recorded');
}

export function roleLabel(role) {
  return ({
    signup: 'Sign-up message',
    charge: 'Receipt',
    cancellation: 'Cancellation message',
    correspondence: 'Correspondence',
  })[role] || 'Message';
}

export function evidenceKindLabel(kind) {
  return ({
    screenshot: 'Screenshot',
    dom: 'Page source',
    recording: 'Recording',
    manifest: 'Manifest',
    dossier_pdf: 'Dossier PDF',
    statement_audio: 'Voice note',
  })[kind] || kind;
}

/* ------------------------------------------------------------------ */
/* Status chips                                                        */
/* ------------------------------------------------------------------ */

export function trialStatus(trial, now = new Date()) {
  if (trial.status === 'cancelled') return { label: 'Cancelled', cls: 'chip-muted' };
  if (trial.status === 'charged') return { label: 'Charged', cls: 'chip-seal' };
  if (!trial.trial_end_at) {
    return { label: trial.status === 'reminder_sent' ? 'Reminder sent' : 'Watching', cls: trial.status === 'reminder_sent' ? 'chip-gold' : 'chip-muted' };
  }
  const days = calendarDayDiff(trial.trial_end_at, now);
  if (days < 0) {
    const abs = Math.abs(days);
    return { label: abs === 1 ? 'Trial ended yesterday' : `Trial ended ${abs} days ago`, cls: 'chip-muted' };
  }
  if (days === 0) return { label: 'Ends today', cls: 'chip-seal' };
  if (days === 1) return { label: 'Ends tomorrow', cls: 'chip-warn' };
  if (days <= 7) return { label: `Ends in ${days} days`, cls: 'chip-gold' };
  return { label: `Ends in ${days} days`, cls: 'chip-muted' };
}

export function caseStatus(caseRow) {
  switch (caseRow.status) {
    case 'capturing':
      return { label: 'Walkthrough in progress', cls: 'chip-seal' };
    case 'recorded':
      return { label: 'Recorded', cls: 'chip-ok' };
    case 'capture_failed':
      return { label: 'Walkthrough did not complete', cls: 'chip-seal' };
    default:
      return { label: 'Open — walkthrough pending', cls: 'chip-warn' };
  }
}

export function chip(label, cls = 'chip-muted') {
  return html`<span class="chip ${cls}">${label}</span>`;
}

export function integritySummaryText(summary) {
  if (!summary) return 'No files have been recorded yet.';
  if (summary.total === 0) return 'No files have been recorded yet.';
  const total = summary.total;
  if (summary.ok) {
    return `All ${total} recorded ${total === 1 ? 'file matches its' : 'files match their'} SHA-256 ${total === 1 ? 'digest' : 'digests'}.`;
  }
  const parts = [];
  if (summary.changed) parts.push(`${summary.changed} changed since capture`);
  if (summary.missing) parts.push(`${summary.missing} missing from disk`);
  return `${parts.join(' and ')} out of ${total} recorded ${total === 1 ? 'file' : 'files'}.`;
}

/* Re-exports used often in views. */
export { formatDate, formatDateShort, formatMoney, esc };
