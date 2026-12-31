/* Deterministic analysis of trial and subscription messages.
 *
 * Nothing in this file talks to the network. Given a normalized message it
 * returns a category, the merchant, money and date details, the sentences that
 * state terms, and a ranking of links that might lead to subscription settings.
 */

import {
  normalizeWhitespace,
  truncate,
  registrableDomain,
  sameSite,
  titleFromHost,
  normalizeCurrency,
  parseAmountToCents,
} from '../util.js';
import { cleanSubject } from './forward.js';

const MONTHS = {
  january: 1, jan: 1, february: 2, feb: 2, march: 3, mar: 3, april: 4, apr: 4,
  may: 5, june: 6, jun: 6, july: 7, jul: 7, august: 8, aug: 8,
  september: 9, sept: 9, sep: 9, october: 10, oct: 10, november: 11, nov: 11, december: 12, dec: 12,
};
const MONTH_PATTERN = 'january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec';

const FREEMAIL = new Set([
  'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com',
  'yahoo.com', 'ymail.com', 'icloud.com', 'me.com', 'mac.com', 'proton.me', 'protonmail.com',
  'pm.me', 'aol.com', 'gmx.com', 'mail.com', 'zoho.com', 'fastmail.com',
]);

const PROCESSORS = new Set([
  'stripe.com', 'paypal.com', 'paddle.com', 'paddle.net', 'chargebee.com', 'chargify.com',
  'fastspring.com', 'gumroad.com', 'lemonsqueezy.com', 'square.com', 'squareup.com',
  'shopify.com', 'apple.com', 'google.com', 'amazon.com', 'microsoft.com', 'intuit.com',
  'wise.com', 'recurly.com',
]);

const GENERIC_NAMES = /^(no[- ]?reply|do[- ]?not[- ]?reply|billing|billing team|billing department|support|support team|team|hello|hi|info|notifications?|notifications team|receipts?|invoices?|payments?|accounts?|account team|admin|mail|news|updates?|orders?|customer (care|service|support)|help)$/i;

/* ------------------------------------------------------------------ */
/* Dates                                                               */
/* ------------------------------------------------------------------ */

function validUtcDate(year, month, day) {
  if (!(year >= 1990 && year <= 2100)) return null;
  if (!(month >= 1 && month <= 12)) return null;
  if (!(day >= 1 && day <= 31)) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date.toISOString();
}

/** Find calendar dates written in common formats. Returns positions in the text too. */
export function findDates(text) {
  const source = String(text ?? '');
  const found = [];
  const push = (index, iso) => {
    if (!iso) return;
    if (found.some((item) => item.index === index)) return;
    found.push({ index, iso, dateText: source.slice(index, index + 28).split(/\s{2,}/)[0].trim() });
  };

  let m;
  const dayMonthYear = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTH_PATTERN})\\.?,?\\s+(\\d{4})\\b`, 'gi');
  while ((m = dayMonthYear.exec(source)) !== null) {
    push(m.index, validUtcDate(Number(m[3]), MONTHS[m[2].toLowerCase()], Number(m[1])));
  }
  const monthDayYear = new RegExp(`\\b(${MONTH_PATTERN})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`, 'gi');
  while ((m = monthDayYear.exec(source)) !== null) {
    push(m.index, validUtcDate(Number(m[3]), MONTHS[m[1].toLowerCase()], Number(m[2])));
  }
  const isoDate = /\b(\d{4})-(\d{2})-(\d{2})\b/g;
  while ((m = isoDate.exec(source)) !== null) {
    push(m.index, validUtcDate(Number(m[1]), Number(m[2]), Number(m[3])));
  }
  const slashDate = /\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/g;
  while ((m = slashDate.exec(source)) !== null) {
    push(m.index, validUtcDate(Number(m[3]), Number(m[1]), Number(m[2])));
  }
  found.sort((a, b) => a.index - b.index);
  return found;
}

/** Split text into sentences with their character positions. */
export function sentencesWithPositions(text) {
  const source = String(text ?? '').replace(/\r\n?/g, '\n').replace(/ /g, ' ');
  const out = [];
  let start = 0;
  const flush = (end, includeChar) => {
    const rawSegment = source.slice(start, includeChar ? end + 1 : end);
    const clean = normalizeWhitespace(rawSegment);
    if (clean) {
      const lead = rawSegment.length - rawSegment.trimStart().length;
      out.push({ text: clean, start: start + lead, end: end + 1 });
    }
    start = end + 1;
  };
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '\n') {
      flush(i, false);
    } else if ((ch === '.' || ch === '!' || ch === '?') && (i + 1 >= source.length || /\s/.test(source[i + 1]))) {
      // Do not split inside a number such as 18.00 or a domain name.
      const before = source[i - 1] || '';
      const after = source[i + 1] || '';
      if (/\d/.test(before) && /\d/.test(after)) continue;
      flush(i, true);
    }
  }
  if (start < source.length) {
    const clean = normalizeWhitespace(source.slice(start));
    if (clean) out.push({ text: clean, start, end: source.length });
  }
  return out;
}

export function sentenceAround(text, index) {
  const sentences = sentencesWithPositions(text);
  const hit = sentences.find((item) => item.start <= index && index < item.end);
  return hit ? hit.text : normalizeWhitespace(String(text).slice(Math.max(0, index - 80), index + 120));
}

/* ------------------------------------------------------------------ */
/* Money                                                               */
/* ------------------------------------------------------------------ */

export function findAmounts(text) {
  const source = String(text ?? '');
  const found = [];
  const consider = (index, numeral, currencySymbol) => {
    const parsed = parseAmountToCents(numeral, normalizeCurrency(currencySymbol));
    if (!parsed) return;
    if (parsed.cents <= 0 || parsed.cents > 50_000_000) return;
    if (found.some((item) => Math.abs(item.index - index) < 4 && item.cents === parsed.cents)) return;
    const sentence = sentenceAround(source, index);
    let score = 0;
    if (/charged|charge|total|amount|paid|payment|due|renews?|billed|price|cost|subscription|membership|plan|monthly|yearly|annually|per (month|year)|\/\s?(mo|month|yr|year)\b/i.test(sentence)) score += 2;
    if (/charged|total|amount (paid|due|charged)|you paid|payment of|grand total/i.test(sentence)) score += 1;
    if (/save|saving|off\b|discount|coupon|credit\b|free\b|without charge|no charge|won't be charged|will not be charged/i.test(sentence)) score -= 2;
    if (/trial/i.test(sentence)) score -= 1;
    found.push({
      cents: parsed.cents,
      currency: parsed.currency,
      numeral: String(numeral),
      index,
      score,
      sentence: truncate(sentence, 200),
    });
  };

  let m;
  const symbolFirst = /(US\$|USD|EUR|GBP|CAD|AUD|NZD|INR|JPY|[$€£¥])\s?(\d{1,3}(?:,\d{3})*(?:\.\d{2})?|\d+(?:\.\d{2})?)(?!\d)/gi;
  while ((m = symbolFirst.exec(source)) !== null) {
    consider(m.index, m[2], m[1]);
  }
  const codeAfter = /(?<![\w$€£¥.])(\d{1,3}(?:,\d{3})*(?:\.\d{2})?|\d+(?:\.\d{2})?)\s?(USD|EUR|GBP|CAD|AUD|NZD|INR|JPY|US dollars?|euros?|pounds?)\b/gi;
  while ((m = codeAfter.exec(source)) !== null) {
    const cur = m[2].toLowerCase().startsWith('us') ? 'USD' : m[2].toLowerCase().startsWith('eur') ? 'EUR' : m[2].toLowerCase().startsWith('pound') ? 'GBP' : m[2];
    consider(m.index, m[1], cur);
  }
  found.sort((a, b) => b.score - a.score || a.index - b.index);
  return found;
}

/* ------------------------------------------------------------------ */
/* Trial length and dates                                              */
/* ------------------------------------------------------------------ */

const NUMBER_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, ten: 10, fourteen: 14, thirty: 30 };

export function extractTrialDays(text) {
  const source = String(text ?? '');
  const patterns = [
    /\b(\d{1,2})[- ]day free trial\b/i,
    /\b(?:free )?trial\b[^.\n]{0,40}?\b(?:for|of|is)\s+(\d{1,2})\s+days?\b/i,
    /\b(\d{1,2})\s+days?\s+(?:free\s+)?trial\b/i,
    /\b(?:seven|fourteen|thirty)[- ]day (?:free )?trial\b/i,
  ];
  for (const pattern of patterns) {
    const m = pattern.exec(source);
    if (!m) continue;
    const value = m[1] ? Number(m[1]) : NUMBER_WORDS[m[0].split(/[- ]/)[0].toLowerCase()];
    if (Number.isFinite(value) && value >= 1 && value <= 120) return value;
  }
  return null;
}

export function extractRelativeEndDays(text) {
  const m = /\b(?:ends?|expires?|ending)\s+(?:in|after)\s+(\d{1,2}|one|two|three|four|five|six|seven)\s+days?\b/i.exec(String(text ?? ''));
  if (!m) return null;
  const value = /^\d+$/.test(m[1]) ? Number(m[1]) : NUMBER_WORDS[m[1].toLowerCase()];
  return Number.isFinite(value) && value >= 1 && value <= 120 ? value : null;
}

function matchDateToContext(dates, text, contextPattern, prefersTrial) {
  const scored = [];
  for (const date of dates) {
    const sentence = sentenceAround(text, date.index);
    const contextHit = contextPattern.test(sentence);
    let score = 0;
    if (contextHit) score += 3;
    if (/trial/i.test(sentence)) score += prefersTrial ? 2 : 0;
    if (prefersTrial && !/trial/i.test(sentence)) score -= 1;
    if (score > 0) scored.push({ ...date, sentence, score });
  }
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored[0] || null;
}

const TRIAL_END_CONTEXT = /\b(?:trial|free trial|membership)\b[^.]{0,80}?\b(?:ends?|will end|expires?|expiring|conclud(?:e|es)|runs? (?:from [^.]{0,40}?)?(?:until|through|to)|lasts? until|is (?:active )?until)\b|\b(?:ends?|expires?|runs? (?:from [^.]{0,30}?)?until|through)\b[^.]{0,40}?\b(?:trial|free trial)\b/i;
const FIRST_CHARGE_CONTEXT = /\b(?:first|next|upcoming)?\s*(?:charge|payment|billing|invoice)\b[^.]{0,50}?\b(?:on|after|starting|from)\b|\b(?:you(?:'|’)?ll|you will|will)?\s?be (?:charged|billed)\b[^.]{0,50}?\b(?:on|after|starting)\b|\brenews? (?:on|at|after|for)\b|\bbilled (?:on|after|monthly|annually|yearly)\b|\bcharged on\b/i;
const TRIAL_START_CONTEXT = /\b(?:trial|membership|subscription|plan)\b[^.]{0,60}?\b(?:started|start(?:s|ing)?|began|begins|is (?:now )?active|has begun)\b|\bwelcome to\b/i;

/* ------------------------------------------------------------------ */
/* Sentences that state terms                                          */
/* ------------------------------------------------------------------ */

const PROMISE_RULES = [
  {
    kind: 'cancellation',
    priority: 0,
    pattern: /\bcancel (?:at )?any\s?time\b|\bcancel (?:anytime|whenever|when you (?:like|want))\b|\bno commitment\b|\bno questions asked\b|\bcancel (?:before|prior to)\b[^.]{0,80}\b(?:charged|billed|renew)|\bcancell?(?:ing|ation)? (?:is|takes|should take)\b[^.]{0,40}\b(?:easy|quick|simple|a minute|less than)\b|\b(?:open|go to|visit) (?:your |the )?(?:account )?settings\b[^.]{0,60}\bcancel\b|\b(?:manage|change) (?:your )?subscription\b|\bcancel (?:from|in|through) (?:your )?(?:account|settings|profile|app)\b|\bcancel your (?:subscription|plan|membership|account)\b|\bclicks?\b[^.]{0,40}\bcancel\b/i,
  },
  {
    kind: 'pricing',
    priority: 1,
    pattern: /\brenews? (?:at|for|on)\b|\bthen\s+(?:[$€£]|USD|EUR|GBP)\s?\d|\b(?:[$€£]\s?\d[\d.,]*|\d+\.\d{2}\s?(?:USD|EUR|GBP))\s?(?:per|a|\/|each)\s?(?:month|year|week|mo|yr)\b|\bbilled (?:monthly|annually|yearly|every (?:month|year))\b|\bafter (?:the|your) (?:free )?trial\b|\bfree for \d+ days\b|\bno charge (?:until|before|during)\b|\byou (?:will|'ll|won't|will not) be charged\b|\bcharged (?:on|after|at the end)/i,
  },
  {
    kind: 'trial',
    priority: 2,
    pattern: /\bfree trial\b[^.]{0,60}\b\d+\s?days?\b|\b\d+[- ]day (?:free )?trial\b|\btrial (?:ends?|expires?|runs? (?:until|through|for)|lasts?)\b/i,
  },
];

export function extractPromises(sentences) {
  const results = [];
  const seen = new Set();
  for (const sentence of sentences) {
    const text = normalizeWhitespace(sentence.text);
    if (text.length < 12 || text.length > 400) continue;
    for (const rule of PROMISE_RULES) {
      if (!rule.pattern.test(text)) continue;
      const key = text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      if (seen.has(key)) break;
      seen.add(key);
      results.push({ kind: rule.kind, priority: rule.priority, text: truncate(text, 280) });
      break;
    }
  }
  results.sort((a, b) => a.priority - b.priority);
  return results.slice(0, 8).map(({ kind, text }) => ({ kind, text }));
}

/* ------------------------------------------------------------------ */
/* Merchant                                                            */
/* ------------------------------------------------------------------ */

function cleanDisplayName(name) {
  return String(name ?? '')
    .replace(/\s+via\s+.+$/i, '')
    .replace(/\b(billing|receipts?|invoices?|notifications?|no[- ]?reply|do[- ]?not[- ]?reply|support team|support|team)\b\s*$/i, '')
    .replace(/^["'\s]+|["'\s]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function guessMerchantFromText(subject, content) {
  // Match within one line or sentence so that the next line's capitalised
  // opening word is not swept into the name.
  const segments = [subject, ...String(content || '').split(/\n+|(?<=[.!?])\s+/)].filter(Boolean);
  const patterns = [
    /\b(?:welcome to|receipt from|invoice from|payment to|charged by|billed by|subscription to|purchase from|order from|your receipt from)\s+([A-Z][\w&'’.\-]*(?:\s+[A-Z][\w&'’.\-]*){0,3})/,
    /\b([A-Z][\w&'’.\-]*(?:\s+[A-Z][\w&'’.\-]*){0,2})\s+(?:subscription|receipt|invoice|membership)\b/,
    /\byour\s+([A-Z][\w&'’.\-]*(?:\s+[A-Z][\w&'’.\-]*){0,2})\s+(?:account|subscription|trial|plan|receipt|membership)\b/,
  ];
  for (const segment of segments) {
    for (const pattern of patterns) {
      const m = pattern.exec(segment);
      if (!m) continue;
      const candidate = m[1].replace(/\s+(Monthly|Annual|Yearly|Premium|Pro|Plus|Basic|Standard|Plan|Subscription|Membership|Receipt|Invoice|Free|Trial)$/i, '').trim();
      if (candidate.length >= 2 && candidate.length <= 48 && !GENERIC_NAMES.test(candidate)) return candidate;
    }
  }
  return '';
}

export function extractMerchant({ fromName, fromAddr, subject, content }) {
  const host = fromAddr && fromAddr.includes('@') ? fromAddr.split('@')[1].toLowerCase() : '';
  const rdomain = registrableDomain(host);
  let name = '';
  let domain = null;
  let source = 'sender';

  if (rdomain && PROCESSORS.has(rdomain)) {
    source = 'processor';
    name = guessMerchantFromText(subject, content) || titleFromHost(rdomain);
  } else if (rdomain && FREEMAIL.has(rdomain)) {
    source = 'freemail';
    name = guessMerchantFromText(subject, content) || cleanDisplayName(fromName) || 'Unknown merchant';
  } else if (rdomain) {
    source = 'domain';
    domain = rdomain;
    const cleaned = cleanDisplayName(fromName);
    name = cleaned && !GENERIC_NAMES.test(cleaned) && cleaned.length <= 48 ? cleaned : titleFromHost(rdomain);
  } else {
    name = cleanDisplayName(fromName) || guessMerchantFromText(subject, content) || 'Unknown merchant';
  }

  name = normalizeWhitespace(name);
  if (!name) name = titleFromHost(rdomain) || 'Unknown merchant';
  const key = domain || `name:${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`;
  return { name, domain, senderDomain: rdomain || null, source, key };
}

/* ------------------------------------------------------------------ */
/* Links                                                               */
/* ------------------------------------------------------------------ */

const LINK_NOISE = /\b(sign in|log in|login|sign up|create (?:an )?account|register|forgot|privacy|terms|conditions|cookie|sitemap|careers|jobs|blog|newsletter|twitter|facebook|instagram|linkedin|youtube|tiktok|app store|google play|download the app|contact sales|book a demo)\b/i;

export function rankLinks(links, { merchantDomain = '', senderDomain = '' } = {}) {
  const ranked = [];
  for (const rawLink of links || []) {
    let url;
    try {
      url = new URL(rawLink.url);
    } catch {
      continue;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') continue;
    const href = String(rawLink.url);
    const path = url.pathname.toLowerCase();
    const query = url.search.toLowerCase();
    const text = normalizeWhitespace(rawLink.text || '').toLowerCase();
    const host = url.hostname.toLowerCase();
    let score = 0;

    const isEmailPreference = /unsubscribe/.test(path) && /(email|newsletter|preferences|list-manage|mailchimp|campaign|marketing|opt-?out)/.test(`${path} ${query} ${text}`);
    if (isEmailPreference) score -= 5;

    if (/\bcancel|unsubscribe\b/.test(path)) score += 2;
    if (/\b(cancel|cancellation|unsubscribe)\b/.test(text)) score += 3;
    if (/\b(subscription|membership|billing|account|settings|manage|renewal|plan)\b/.test(path)) score += 2;
    if (/\b(manage|subscription|billing|account settings|plan|renewal)\b/.test(text)) score += 2;
    if (/\b(how to cancel|cancel (?:my )?(?:subscription|plan|membership|account)|cancellation)\b/.test(text)) score += 2;
    if (/\b(cancel|unsubscribe)\b/.test(text) && /\b(subscription|plan|membership|account|billing)\b/.test(`${text} ${path}`)) score += 2;
    if (LINK_NOISE.test(text)) score -= 3;

    if (merchantDomain && sameSite(host, merchantDomain)) score += 2;
    else if (senderDomain && sameSite(host, senderDomain)) score += 1;
    else if (!merchantDomain && !senderDomain) score += 0;
    else score -= 6;

    ranked.push({ url: href, text: normalizeWhitespace(rawLink.text || ''), host, path, score });
  }
  ranked.sort((a, b) => b.score - a.score);
  return ranked;
}

/* ------------------------------------------------------------------ */
/* Category scoring                                                    */
/* ------------------------------------------------------------------ */

function scoreCategories(subject, content, { hasAmount, trialDays, relativeEndDays, hasRealDate }) {
  const s = String(subject || '').toLowerCase();
  const b = String(content || '').toLowerCase();
  const both = `${s}\n${b}`;
  const scores = {
    trial_started: 0,
    trial_ending: 0,
    charge_receipt: 0,
    cancellation_confirmed: 0,
    cancellation_requested: 0,
  };
  const reasons = [];

  /* charge receipt */
  if (/\b(receipt|invoice|payment received|payment confirmation|your bill|billing statement|order confirmation|payment successful)\b/.test(s)) {
    scores.charge_receipt += 4;
    reasons.push('subject names a receipt or invoice');
  }
  if (/\b(thank you for (your )?(payment|order)|we have charged|we've charged|you have been charged|you've been charged|your payment (was|has been) (successful|received|processed)|auto-?renewal (payment|charge)|payment received)\b/.test(b)) {
    scores.charge_receipt += 4;
    reasons.push('body confirms a payment');
  }
  if (hasAmount) scores.charge_receipt += 2;
  if (/\b(charged|charge|payment|paid|invoice|receipt|total|amount due|billed)\b/.test(b)) scores.charge_receipt += 1;
  if (/\b(subscription|membership|plan|renewal|renewed|monthly|annual|yearly)\b/.test(b)) scores.charge_receipt += 1;
  if (/\b(free trial|trial has started|trial started|your trial starts|your trial begins)\b/.test(s) && !/receipt|invoice|charged|payment/.test(s)) {
    scores.charge_receipt -= 3;
  }

  /* trial started */
  if (/\b(free trial|trial has started|trial started|trial confirmation|your trial|trial period|welcome to)\b/.test(s)) {
    scores.trial_started += 3;
    reasons.push('subject mentions a trial');
  }
  if (/\bfree trial\b|\btrial (?:has|is) (?:started|begun|active)\b|\byour \d+[- ]day (?:free )?trial\b|\btrial period\b/.test(b)) {
    scores.trial_started += 3;
  }
  if (/\b(welcome|thanks for (?:signing up|trying|joining)|good to have you|you're in)\b/.test(s)) {
    scores.trial_started += 2;
  }
  if (trialDays) scores.trial_started += 2;
  if (/\b(welcome to|your free trial|trial has (?:started|begun))\b/.test(s)) scores.trial_started += 2;

  /* trial ending */
  const endSubject = /\b(trial (?:ends|ending|expires|is ending)|ends? soon|expires? soon|last chance|final (?:reminder|notice)|ending soon)\b/.test(s);
  if (endSubject) {
    scores.trial_ending += 5;
    reasons.push('subject announces a trial ending');
  }
  if (/\b(?:trial|free trial)\b[^.]{0,40}?\b(?:ends?|expires?|will end)\b/.test(b)) {
    scores.trial_ending += 3;
  }
  if (relativeEndDays) {
    scores.trial_ending += 3;
    reasons.push('body states the number of days left');
  }
  if (/\b(last chance|final reminder|don't miss|ends soon|expires soon|only \d+ days? left)\b/.test(b)) {
    scores.trial_ending += 2;
  }
  // A welcome message that merely states the end date should not be read as an ending notice.
  if (/\b(welcome|has started|has begun|get started)\b/.test(s)) {
    scores.trial_ending -= 4;
  }

  /* cancellation */
  if (/\b(cancellation (?:is |has been )?(?:confirmed|complete|completed|processed|successful)|subscription (?:has been |is |was )?cancell?ed|cancell?ed your (?:subscription|membership|plan)|your (?:subscription|membership|plan) (?:has been |was )?cancell?ed|we have cancell?ed your|we've cancell?ed your)\b/.test(both)) {
    scores.cancellation_confirmed += 5;
    reasons.push('message confirms a cancellation');
  }
  if (/\b(received your (?:cancellation|request)|cancellation request|request to cancel|we're (?:processing|reviewing) your cancellation|your request has been received|we have received your request)\b/.test(b)) {
    scores.cancellation_requested += 3;
  }
  if (/\b(cancellation request|request to cancel|cancel request|re: cancel)\b/.test(s)) {
    scores.cancellation_requested += 2;
  }

  return { scores, reasons };
}

function pickCategory(scores) {
  const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  const [top, second] = ranked;
  if (!top || top[1] < 4) return { category: 'other', confidence: 0 };
  const margin = top[1] - (second ? second[1] : 0);
  return { category: top[0], confidence: Math.min(1, top[1] / 10) * (margin >= 2 ? 1 : 0.75) };
}

function extractProduct(subject, content, merchantName) {
  const text = `${subject}\n${content}`;
  const plan = /\b([A-Z][\w&'’.\-]*(?:\s+[A-Z][\w&'’.\-]*)?\s+(?:Monthly|Annual|Yearly|Pro|Plus|Premium|Basic|Standard|Team|Business))\b/.exec(text);
  if (plan) {
    const name = normalizeWhitespace(plan[1]).slice(0, 60);
    if (name.toLowerCase() !== String(merchantName || '').toLowerCase()) return name;
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Public entry point                                                  */
/* ------------------------------------------------------------------ */

export function analyzeMessage(normalized) {
  const subject = cleanSubject(normalized.subject || '');
  const content = String(normalized.bodyText || '');
  const contentClipped = content.slice(0, 20000);
  const subjectClipped = subject.slice(0, 300);
  const dates = findDates(contentClipped);
  const amounts = findAmounts(contentClipped);
  const sentences = sentencesWithPositions(contentClipped);
  const trialDays = extractTrialDays(contentClipped) ?? extractTrialDays(subjectClipped);
  const relativeEndDays = extractRelativeEndDays(contentClipped) ?? extractRelativeEndDays(subjectClipped);

  const bestAmount = amounts.find((item) => item.score > 0) || amounts[0] || null;
  const { scores, reasons } = scoreCategories(subjectClipped, contentClipped, {
    hasAmount: Boolean(bestAmount),
    trialDays,
    relativeEndDays,
  });
  const { category, confidence } = pickCategory(scores);

  const merchant = extractMerchant({
    fromName: normalized.fromName,
    fromAddr: normalized.fromAddr,
    subject: subjectClipped,
    content: contentClipped,
  });

  /* trial end date */
  let trialEndAt = null;
  let trialEndSource = null;
  let trialEndSentence = null;
  const TRIAL_END_CONTEXT_RE = new RegExp(TRIAL_END_CONTEXT.source, 'i');
  const FIRST_CHARGE_CONTEXT_RE = new RegExp(FIRST_CHARGE_CONTEXT.source, 'i');
  const endHit = matchDateToContext(dates, contentClipped, TRIAL_END_CONTEXT_RE, true);
  if (endHit && endHit.score >= 3) {
    trialEndAt = endHit.iso;
    trialEndSource = 'stated in the message';
    trialEndSentence = truncate(endHit.sentence, 220);
  } else {
    const chargeHit = matchDateToContext(dates, contentClipped, FIRST_CHARGE_CONTEXT_RE, false);
    if (chargeHit && chargeHit.score >= 3 && (category === 'trial_started' || category === 'trial_ending')) {
      trialEndAt = chargeHit.iso;
      trialEndSource = 'stated as the first charge date';
      trialEndSentence = truncate(chargeHit.sentence, 220);
    }
  }
  if (!trialEndAt && (category === 'trial_started' || category === 'trial_ending') && normalized.sentAt) {
    const base = new Date(normalized.sentAt);
    if (relativeEndDays && category === 'trial_ending') {
      trialEndAt = new Date(base.getTime() + relativeEndDays * 86_400_000).toISOString();
      trialEndSource = 'calculated from the days stated in the message';
    } else if (trialDays) {
      trialEndAt = new Date(base.getTime() + trialDays * 86_400_000).toISOString();
      trialEndSource = 'calculated from the trial length and the message date';
    }
  }

  /* trial start date */
  let trialStartAt = null;
  if (category === 'trial_started' || category === 'trial_ending') {
    const startHit = matchDateToContext(dates, contentClipped, new RegExp(TRIAL_START_CONTEXT.source, 'i'), true);
    if (startHit && !endHit && startHit.score >= 3) {
      trialStartAt = startHit.iso;
    } else if (normalized.sentAt) {
      trialStartAt = normalized.sentAt;
    }
  }

  const promises = extractPromises(sentences);
  const cancelLinks = rankLinks(normalized.links || [], {
    merchantDomain: merchant.domain || '',
    senderDomain: merchant.senderDomain || '',
  }).slice(0, 6);

  const excerptForAmount = bestAmount ? truncate(bestAmount.sentence, 200) : null;

  return {
    category,
    confidence: Number(confidence.toFixed(2)),
    reasons,
    scores,
    merchant,
    amount: bestAmount ? { cents: bestAmount.cents, currency: bestAmount.currency, sentence: excerptForAmount } : null,
    trialDays,
    trialStartAt,
    trialEndAt,
    trialEndSource,
    trialEndSentence,
    promises,
    cancelLinks,
    product: extractProduct(subjectClipped, contentClipped, merchant.name),
    subjectClean: subject,
  };
}
