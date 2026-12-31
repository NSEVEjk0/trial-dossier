/* Pure page-reading rules. They take the facts returned by `inspectPage` and
 * decide what the page is, what it offers, and where a read-only walkthrough
 * could reasonably continue. No network access and no side effects. */

import { normalizeWhitespace, sameSite, registrableDomain } from '../util.js';

function pathOfUrl(value) {
  try {
    return new URL(value).pathname.toLowerCase();
  } catch {
    return '';
  }
}

function hostOfUrl(value) {
  try {
    return new URL(value).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function stripHash(value) {
  try {
    const url = new URL(value);
    url.hash = '';
    return url.toString();
  } catch {
    return value;
  }
}

export function isBotCheck(page) {
  const haystack = `${page.title || ''} ${String(page.text || '').slice(0, 4000)}`;
  return /just a moment|verify you are human|verify that you are human|are you a robot|unusual traffic|attention required|checking your browser|complete the security check|request blocked|access to this page has been denied|press (?:&|and) hold/i.test(haystack);
}

export function isLoginWall(page) {
  if (page.passwordFields > 0) {
    return { hit: true, reason: 'The page contains a password field.' };
  }
  const haystack = normalizeWhitespace(`${page.title || ''} ${page.text || ''}`);
  if (/\b(sign in|log in|login) to (?:continue|proceed|your account|manage|view|cancel|access|see)\b/i.test(haystack) && (page.forms > 0 || page.textFields > 0)) {
    return { hit: true, reason: 'The page asks the visitor to sign in before continuing.' };
  }
  if (/\b(enter your (?:email|password)|welcome back[,!. ]+(?:sign|log)|continue with (?:google|apple|microsoft|email)|use a passkey|enter the (?:verification|security) code)\b/i.test(haystack) && page.forms > 0) {
    return { hit: true, reason: 'The page presents an account sign-in form.' };
  }
  const path = pathOfUrl(page.url);
  if (/\/(login|signin|sign-in|auth|sso|account\/login)\b/i.test(path) && /\b(sign in|log in|welcome back|password)\b/i.test(haystack)) {
    return { hit: true, reason: 'The address is a sign-in page.' };
  }
  return { hit: false };
}

export function isNotFound(page, status) {
  if (status === 404 || status === 410) return true;
  const headingText = (page.headings || []).join(' ');
  const haystack = `${page.title || ''} ${headingText}`.slice(0, 500);
  return /\b(page not found|404 error|error 404|404\b|this page (?:doesn't|does not) exist|we can't find (?:that|this) page|sorry, we couldn't find)\b/i.test(haystack);
}

/* ------------------------------------------------------------------ */
/* Cancellation controls                                               */
/* ------------------------------------------------------------------ */

const CANCEL_PHRASE = /\b(cancel (?:my |the |your )?(?:subscription|plan|membership|account|renewal)|cancel subscription|cancel plan|cancel membership|cancel account|cancellation of (?:your )?(?:subscription|plan|membership)|unsubscribe from|confirm (?:the )?cancell?ation|confirm cancel|proceed to cancel|cancel now)\b/i;
const DISMISS_ONLY = /^(cancel|close|never mind|no thanks|not now|back|cancel and go back|dismiss)$/i;
const INFORMATIONAL = /\b(how (?:to|do i|can i)|guide|article|help|faq|learn more|read more|step[- ]by[- ]step|knowledge base)\b/i;

/**
 * A control is an interface element that would start or confirm a
 * cancellation if it were pressed: a button labelled with a cancellation
 * action. Links are not controls; the walkthrough follows them like any other
 * page and records where they lead.
 */
export function detectCancelControls(page) {
  const controls = [];
  const seen = new Set();
  for (const button of page.buttons || []) {
    const text = normalizeWhitespace(button.text || '');
    if (!text || DISMISS_ONLY.test(text) || INFORMATIONAL.test(text)) continue;
    if (!CANCEL_PHRASE.test(text)) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    controls.push({ type: 'button', text, href: null });
  }
  return controls;
}

/* ------------------------------------------------------------------ */
/* Instruction lists                                                   */
/* ------------------------------------------------------------------ */

export function extractInstructionLists(page) {
  const found = [];
  for (const list of page.lists || []) {
    const items = (list.items || []).map((item) => normalizeWhitespace(item)).filter(Boolean);
    if (items.length < 2 || items.length > 14) continue;
    const haystack = `${list.heading || ''} ${items.join(' ')}`;
    const mentionsCancellation = /cancel/i.test(haystack) && /subscription|plan|membership|account|billing|renew/i.test(haystack);
    const soundsProcedural = items.some((item) => /\b(sign in|log in|click|select|choose|press|tap|open|go to|navigate|confirm|follow the (?:steps|instructions|prompts))\b/i.test(item));
    if (mentionsCancellation && soundsProcedural) {
      found.push({ title: normalizeWhitespace(list.heading || 'Cancellation steps').slice(0, 140), items: items.slice(0, 14) });
    }
  }
  return found.slice(0, 2);
}

/* ------------------------------------------------------------------ */
/* Choosing the next page                                              */
/* ------------------------------------------------------------------ */

export function rankNextLinks(page, pageUrl, { visited = new Set(), merchantDomain = '' } = {}) {
  const here = registrableDomain(pageUrl);
  const targetSite = merchantDomain ? registrableDomain(merchantDomain) : here;
  const results = [];
  const seen = new Set();

  for (const link of page.links || []) {
    const href = stripHash(link.href || '');
    if (!href || visited.has(href) || href === stripHash(pageUrl) || seen.has(href)) continue;
    const host = hostOfUrl(href);
    if (!host) continue;
    if (!sameSite(host, targetSite) && !sameSite(host, here)) continue;
    const text = normalizeWhitespace(link.text || '');
    const path = pathOfUrl(href);
    let score = 0;

    const cancelWords = /\bcancel|cancellation|unsubscribe\b/i.test(text) || /\/(cancel|cancellation|unsubscribe)\b/i.test(path);
    const helpWords = /\b(help|support|faq|help cent(?:er|re)|contact us|customer (?:care|service|support)|billing|manage (?:subscription|plan|account)|account settings|subscriptions?|membership|plans?)\b/i.test(text)
      || /\/(help|support|faq|billing|account|subscription|subscriptions|membership|manage|settings)\b/i.test(path);

    if (cancelWords) {
      const informational = INFORMATIONAL.test(text) || text.trim().endsWith('?');
      score += informational ? 5 : 6;
    } else if (helpWords) {
      score += 3;
    }

    if (/^(home|about|pricing|features|product|company|contact|blog|careers|terms|privacy|cookie|legal|sitemap|sign in|log in|sign up|start (?:a )?free trial|get started|try (?:it )?free|buy|download)\b/i.test(text)) score -= 5;
    const accountAction = /\b(account settings|account|subscription|subscriptions|plan|plans|billing|membership|manage|settings|help|support|faq)\b/i.test(text);
    if (/sign in|log ?in|sign up|create (?:an )?account|register|forgot|password|email preferences|privacy|terms|cookie|legal/i.test(text)) score -= 6;
    // A link that leads to a sign-in path is only worth avoiding when its
    // label is not itself an account or cancellation route: "Account settings"
    // that resolves to a sign-in page is a finding, not a dead end.
    if (/\/(login|signin|sign-in|signup|sign-up|register|privacy|terms|cookies?|legal|blog|careers|about|contact)\b/i.test(path) && !accountAction) score -= 6;
    if (/\.(pdf|zip|png|jpe?g|gif|svg|mp4|mp3|webp|exe|dmg)(\?|$)/i.test(path)) score -= 10;
    if (!text) score -= 1;

    results.push({ href, text: text.slice(0, 120), score, isCancel: cancelWords, isHelp: helpWords });
    seen.add(href);
  }
  results.sort((a, b) => b.score - a.score || a.href.localeCompare(b.href));
  return results;
}

export function pageHost(value) {
  return hostOfUrl(value);
}
