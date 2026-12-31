/* Plain-text helpers for email bodies: entity decoding, HTML to text, link extraction. */

const NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  mdash: '—', ndash: '–', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“',
  copy: '©', reg: '®', trade: '™', euro: '€', pound: '£', yen: '¥', cent: '¢',
  middot: '·', bull: '•', times: '×', divide: '÷', rarr: '→', larr: '←', uarr: '↑', darr: '↓',
  laquo: '«', raquo: '»', sect: '§', deg: '°', plusmn: '±', frac12: '½', hearts: '♥',
};

export function decodeEntities(input) {
  return String(input ?? '').replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]+);/gi, (match, code) => {
    if (code[0] === '#') {
      const hex = code[1] === 'x' || code[1] === 'X';
      const value = Number.parseInt(code.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (Number.isFinite(value) && value > 0 && value <= 0x10ffff) {
        try {
          return String.fromCodePoint(value);
        } catch {
          return match;
        }
      }
      return match;
    }
    const named = NAMED_ENTITIES[code.toLowerCase()];
    return named !== undefined ? named : match;
  });
}

export function htmlToText(input) {
  if (!input) return '';
  let text = String(input);
  text = text.replace(/<!--[\s\S]*?-->/g, ' ');
  text = text.replace(/<(script|style|head|noscript|template|title)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');
  text = text.replace(/<br\s*\/?>/gi, '\n');
  text = text.replace(/<hr\s*\/?>/gi, '\n');
  text = text.replace(/<\/(p|div|section|article|main|header|footer|tr|table|ul|ol|h[1-6]|blockquote|li|dt|dd)>/gi, '\n');
  text = text.replace(/<li\b[^>]*>/gi, '\n• ');
  text = text.replace(/<t[dh]\b[^>]*>/gi, ' ');
  text = text.replace(/<[^>]+>/g, ' ');
  text = decodeEntities(text);
  text = text.replace(/\r\n?/g, '\n');
  text = text.replace(/[ \t\f\v]+/g, ' ');
  text = text.replace(/ *\n */g, '\n');
  text = text.replace(/\n{3,}/g, '\n\n');
  return text.trim();
}

function cleanAnchorText(value) {
  return decodeEntities(String(value ?? '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

/**
 * Extract anchors from HTML.
 * @returns {{url: string, text: string}[]}
 */
export function extractLinksFromHtml(htmlInput, baseUrl = '') {
  const results = [];
  if (!htmlInput) return results;
  const htmlText = String(htmlInput);
  const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = anchorRe.exec(htmlText)) !== null) {
    const attrs = match[1];
    const hrefMatch = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
    if (!hrefMatch) continue;
    const rawHref = decodeEntities((hrefMatch[1] ?? hrefMatch[2] ?? hrefMatch[3] ?? '').trim());
    if (!rawHref || rawHref.startsWith('#') || /^(mailto|tel|javascript|data):/i.test(rawHref)) continue;
    let url;
    try {
      url = baseUrl ? new URL(rawHref, baseUrl).toString() : new URL(rawHref).toString();
    } catch {
      continue;
    }
    if (!/^https?:/i.test(url)) continue;
    results.push({ url, text: cleanAnchorText(match[2]).slice(0, 160) });
  }
  return results;
}

/** Find bare URLs written in plain text. */
export function extractTextUrls(text) {
  const results = [];
  if (!text) return results;
  const re = /https?:\/\/[^\s<>"'`)\]]+/gi;
  let match;
  while ((match = re.exec(String(text))) !== null) {
    let url = match[0].replace(/[.,;:!?]+$/, '');
    try {
      url = new URL(url).toString();
    } catch {
      continue;
    }
    results.push({ url, text: '' });
  }
  return results;
}

export function mergeLinks(...lists) {
  const seen = new Map();
  for (const list of lists) {
    for (const link of list || []) {
      if (!link || !link.url) continue;
      const existing = seen.get(link.url);
      if (existing) {
        if (!existing.text && link.text) existing.text = link.text;
      } else {
        seen.set(link.url, { url: link.url, text: link.text || '' });
      }
    }
  }
  return [...seen.values()];
}
