import crypto from 'node:crypto';
import fs from 'node:fs';

/* ------------------------------------------------------------------ */
/* Hashing                                                             */
/* ------------------------------------------------------------------ */

export function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

export function sha256Text(text) {
  return crypto.createHash('sha256').update(String(text)).digest('hex');
}

export function randomId(prefix) {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}

export function shortSha(sha, length = 12) {
  return String(sha || '').slice(0, length);
}

/* ------------------------------------------------------------------ */
/* HTML templating                                                     */
/* ------------------------------------------------------------------ */

export class SafeHtml {
  constructor(value) {
    this.value = String(value ?? '');
  }
  toString() {
    return this.value;
  }
}

export const raw = (value) => (value instanceof SafeHtml ? value : new SafeHtml(value));

export function esc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function renderValue(value) {
  if (value === null || value === undefined || value === false) return '';
  if (value instanceof SafeHtml) return value.value;
  if (Array.isArray(value)) return value.map(renderValue).join('');
  return esc(value);
}

/** Tagged template that escapes interpolated values unless they are SafeHtml. */
export function html(strings, ...values) {
  let out = '';
  for (let i = 0; i < strings.length; i += 1) {
    out += strings[i];
    if (i < values.length) out += renderValue(values[i]);
  }
  return new SafeHtml(out);
}

export function render(value) {
  return value instanceof SafeHtml ? value.value : String(value ?? '');
}

/* ------------------------------------------------------------------ */
/* Text helpers                                                        */
/* ------------------------------------------------------------------ */

export function normalizeWhitespace(text) {
  return String(text ?? '').replace(/ /g, ' ').replace(/\s+/g, ' ').trim();
}

export function truncate(text, max = 200, ellipsis = '…') {
  const value = String(text ?? '');
  if (value.length <= max) return value;
  return value.slice(0, Math.max(0, max - ellipsis.length)).trimEnd() + ellipsis;
}

export function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function safeSegment(value) {
  return String(value ?? '')
    .normalize('NFKD')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'file';
}

export function pluralize(count, singular, plural = `${singular}s`) {
  return `${count} ${count === 1 ? singular : plural}`;
}

export function titleFromHost(host) {
  const domain = registrableDomain(host);
  const first = domain.split('.')[0] || domain;
  return first
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

const SECOND_LEVEL_SUFFIXES = new Set([
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk', 'net.uk',
  'com.au', 'net.au', 'org.au', 'edu.au', 'gov.au',
  'co.nz', 'net.nz', 'org.nz',
  'co.jp', 'ne.jp', 'or.jp', 'ac.jp', 'go.jp',
  'com.br', 'net.br', 'org.br', 'gov.br',
  'co.za', 'org.za', 'com.mx', 'com.ar', 'com.co', 'com.sg', 'com.hk', 'com.my', 'com.tr',
  'co.in', 'net.in', 'org.in', 'co.kr', 'or.kr', 'com.cn', 'com.tw', 'cn.com', 'com.ua',
  'co.il', 'co.id', 'com.ph', 'com.vn', 'com.pk', 'com.eg', 'com.ng', 'com.gh', 'co.ke',
]);

export function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase().replace(/\.$/, '');
  } catch {
    return '';
  }
}

export function registrableDomain(hostOrUrl) {
  let host = String(hostOrUrl ?? '').trim().toLowerCase();
  if (!host) return '';
  if (host.includes('://')) host = hostOf(host);
  host = host.replace(/:\d+$/, '').replace(/\.$/, '');
  if (!host || host.includes(':') || /^\d+(\.\d+){3}$/.test(host)) return host;
  const parts = host.split('.').filter(Boolean);
  if (parts.length <= 2) return parts.join('.');
  const lastTwo = parts.slice(-2).join('.');
  if (SECOND_LEVEL_SUFFIXES.has(lastTwo)) {
    return parts.slice(-3).join('.');
  }
  return parts.slice(-2).join('.');
}

export function sameSite(a, b) {
  const da = registrableDomain(a);
  const db = registrableDomain(b);
  return Boolean(da) && da === db;
}

export function pathOf(url) {
  try {
    return new URL(url).pathname;
  } catch {
    return '';
  }
}

/* ------------------------------------------------------------------ */
/* Dates (all display in UTC)                                          */
/* ------------------------------------------------------------------ */

export const DAY_MS = 24 * 60 * 60 * 1000;

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

function toDate(value) {
  if (value instanceof Date) return value;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function nowIso(now = new Date()) {
  return (now instanceof Date ? now : new Date(now)).toISOString();
}

export function formatDate(value, { month = 'long', year = true } = {}) {
  const date = toDate(value);
  if (!date) return '—';
  const day = date.getUTCDate();
  const name = month === 'short' ? MONTHS[date.getUTCMonth()].slice(0, 3) : MONTHS[date.getUTCMonth()];
  return year ? `${day} ${name} ${date.getUTCFullYear()}` : `${day} ${name}`;
}

export function formatDateShort(value) {
  return formatDate(value, { month: 'short' });
}

export function formatDateTime(value) {
  const date = toDate(value);
  if (!date) return '—';
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mm = String(date.getUTCMinutes()).padStart(2, '0');
  return `${formatDate(date)} at ${hh}:${mm} UTC`;
}

export function formatTime(value) {
  const date = toDate(value);
  if (!date) return '—';
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mm = String(date.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm} UTC`;
}

export function formatIsoDate(value) {
  const date = toDate(value);
  if (!date) return '';
  return date.toISOString().slice(0, 10);
}

export function startOfUtcDay(value) {
  const date = toDate(value) || new Date();
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

/** Whole calendar days from `from` to `to` (negative when `to` is in the past). */
export function calendarDayDiff(to, from) {
  return Math.round((startOfUtcDay(to) - startOfUtcDay(from)) / DAY_MS);
}

/** "in 2 days" / "today" / "1 day ago" for a future or past moment. */
export function describeDayOffset(target, now = new Date()) {
  const days = calendarDayDiff(target, now);
  if (Number.isNaN(days)) return '';
  if (days === 0) return 'today';
  if (days === 1) return 'tomorrow';
  if (days === -1) return 'yesterday';
  if (days > 1) return `in ${days} days`;
  return `${Math.abs(days)} days ago`;
}

export function addDays(value, days) {
  const date = toDate(value) || new Date();
  return new Date(date.getTime() + days * DAY_MS).toISOString();
}

export function utcStamp(value = new Date()) {
  const date = toDate(value) || new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}-${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`;
}

/* ------------------------------------------------------------------ */
/* Money                                                               */
/* ------------------------------------------------------------------ */

const CURRENCY_SYMBOLS = { $: 'USD', '€': 'EUR', '£': 'GBP', '¥': 'JPY' };

export function normalizeCurrency(symbolOrCode) {
  const value = String(symbolOrCode || '').trim().toUpperCase();
  if (!value) return 'USD';
  if (CURRENCY_SYMBOLS[value]) return CURRENCY_SYMBOLS[value];
  if (value === 'US$') return 'USD';
  return value;
}

export function formatMoney(cents, currency = 'USD') {
  if (cents === null || cents === undefined) return '—';
  const code = normalizeCurrency(currency);
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: code }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2)} ${code}`;
  }
}

export function parseAmountToCents(numeral, currencyHint) {
  const cleaned = String(numeral ?? '').replace(/[,\s]/g, '');
  const value = Number(cleaned);
  if (!Number.isFinite(value)) return null;
  return { cents: Math.round(value * 100), currency: normalizeCurrency(currencyHint) };
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
