import { htmlToText, extractLinksFromHtml, extractTextUrls, mergeLinks, decodeEntities } from './text.js';

/**
 * Parse an RFC 5322 style address such as `Paperkite <hello@paperkite.example>`
 * or a bare address. Returns the display name and the lower-cased address.
 */
export function parseAddress(input) {
  const value = decodeEntities(String(input ?? '')).replace(/\s+/g, ' ').trim();
  if (!value) return { name: '', address: '' };
  const angle = /^(.*?)\s*<([^<>\s]+@[^<>\s]+)>/.exec(value);
  if (angle) {
    return { name: cleanDisplayName(angle[1]), address: angle[2].toLowerCase() };
  }
  const bare = /([^\s<>"]+@[^\s<>"]+)/.exec(value);
  if (bare) return { name: '', address: bare[1].toLowerCase() };
  return { name: cleanDisplayName(value), address: '' };
}

function cleanDisplayName(name) {
  return String(name ?? '')
    .replace(/^["'\s]+|["'\s]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function cleanSubject(subject) {
  let value = String(subject ?? '').replace(/\s+/g, ' ').trim();
  let previous;
  do {
    previous = value;
    value = value.replace(/^\s*(re|fwd?|fw|wg|aw|sv)\s*:\s*/i, '').trim();
  } while (value !== previous);
  return value;
}

function normalizeLineBreaks(text) {
  return String(text ?? '').replace(/\r\n?/g, '\n').replace(/ /g, ' ');
}

/**
 * Attempt to read a forwarded or inline-replied message so that the original
 * sender, subject and date are used instead of the forwarder's.
 *
 * Handles the formats produced by Gmail, Apple Mail and Outlook.
 */
export function parseForwardedBlock(bodyText) {
  const text = normalizeLineBreaks(bodyText);
  if (!text) return null;

  const markers = [
    /^-{2,}\s*Forwarded message\s*-{2,}\s*$/im,
    /^Begin forwarded message:\s*$/im,
    /^-{2,}\s*Original Message\s*-{2,}\s*$/im,
  ];

  for (const marker of markers) {
    const hit = marker.exec(text);
    if (!hit) continue;
    const afterMarker = text.slice(hit.index + hit[0].length);
    const lines = afterMarker.split('\n');
    const headers = {};
    let cursor = 0;
    // Skip blank lines between the marker and the header block.
    while (cursor < lines.length && lines[cursor].trim() === '') cursor += 1;
    while (cursor < lines.length) {
      const line = lines[cursor];
      if (line.trim() === '') {
        cursor += 1;
        break;
      }
      const header = /^(From|Date|Sent|Subject|To|Cc|Reply-To)\s*:\s*(.*)$/i.exec(line);
      if (!header) break;
      headers[header[1].toLowerCase()] = header[2].trim();
      cursor += 1;
    }
    if (!headers.from && !headers.subject) continue;
    const content = lines.slice(cursor).join('\n').trim();
    return {
      headers,
      content,
      parsedFrom: parseAddress(headers.from || ''),
      subject: cleanSubject(headers.subject || ''),
      date: parseDateValue(headers.date || headers.sent || ''),
    };
  }
  return null;
}

/** Parse a header date string into an ISO timestamp when possible. */
export function parseDateValue(value) {
  const input = String(value ?? '').trim();
  if (!input) return null;
  // Drop a trailing "(UTC)" style comment that some clients add.
  const cleaned = input.replace(/\s*\([^)]*\)\s*$/, '').replace(/\bat\b/, ' ');
  let date = new Date(cleaned);
  if (!Number.isNaN(date.getTime())) return date.toISOString();
  // Apple Mail style without a timezone: "17 December 2026, 10:24:00"
  date = new Date(`${cleaned} UTC`);
  if (!Number.isNaN(date.getTime())) return date.toISOString();
  return null;
}

/**
 * Strip the quoted copy of an earlier message from a reply so that the
 * newest content is classified first. Keeps forwarded blocks intact.
 */
export function stripQuotedReply(text) {
  const lines = normalizeLineBreaks(text).split('\n');
  const out = [];
  let inQuote = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!inQuote && /^On .+wrote:\s*$/i.test(line.trim())) {
      inQuote = true;
      // Drop the preceding greeting line only if it is just a closing word.
      if (out.length && /^(thanks|thank you|best|cheers|regards)[,!.]?$/i.test(out[out.length - 1].trim())) {
        out.pop();
      }
      continue;
    }
    if (!inQuote && /^-{2,}\s*Original Message\s*-{2,}/i.test(line)) {
      break;
    }
    if (inQuote) continue;
    out.push(line);
  }
  return out.join('\n').trim();
}

function chooseBodyText(raw) {
  const extracted = raw.extracted_text ? String(raw.extracted_text) : '';
  const plain = raw.text ? String(raw.text) : '';
  const fromHtml = raw.html || raw.extracted_html ? htmlToText(raw.extracted_html || raw.html) : '';

  const candidates = [extracted, plain, fromHtml].filter((value) => value && value.trim());
  if (!candidates.length) return '';

  // For a forwarded message, prefer the candidate that carries the forwarded
  // header block so that the original message is visible in full.
  if (candidates.length > 1) {
    const hasForwardMarker = (value) => /Forwarded message|Begin forwarded message|Original Message/i.test(value);
    const marked = candidates.find(hasForwardMarker);
    if (marked) return marked;
  }
  // Prefer the longer of extracted text and HTML-derived text when both exist.
  return candidates.find((value) => value.trim().length > 0) || '';
}

/**
 * Normalize a raw AgentMail message object (from the list endpoint or the get
 * endpoint) into the shape used by the rest of the application.
 */
export function normalizeAgentMailMessage(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('Message payload is empty.');
  const messageId = String(raw.message_id || raw.id || '').trim();
  const inboxId = String(raw.inbox_id || '').trim();
  const threadId = String(raw.thread_id || '').trim();

  const sender = parseAddress(raw.from || '');
  const recipients = Array.isArray(raw.to) ? raw.to : raw.to ? [raw.to] : [];
  const ownSubject = String(raw.subject || '').trim();
  const receivedAt = toIsoOrNull(raw.timestamp || raw.created_at) || new Date().toISOString();
  const bodyHtml = String(raw.html || raw.extracted_html || '');
  const fullText = chooseBodyText(raw);

  const forwarded = parseForwardedBlock(fullText);
  let effective = {
    forwarded: false,
    fromName: sender.name,
    fromAddr: sender.address,
    subject: ownSubject,
    sentAt: receivedAt,
    contentText: stripQuotedReply(fullText) || fullText,
  };

  if (forwarded) {
    effective = {
      forwarded: true,
      fromName: forwarded.parsedFrom.name || sender.name,
      fromAddr: forwarded.parsedFrom.address || sender.address,
      subject: forwarded.subject || cleanSubject(ownSubject),
      sentAt: forwarded.date || receivedAt,
      contentText: forwarded.content || fullText,
      forwarder: sender,
      ownSubject,
    };
  }

  let cleanedBody = effective.contentText || '';
  // If the content opens with repeated greeting whitespace, tidy it.
  cleanedBody = cleanedBody.replace(/\n{3,}/g, '\n\n').trim();

  const links = mergeLinks(
    extractLinksFromHtml(bodyHtml),
    extractTextUrls(cleanedBody),
  );

  return {
    externalId: messageId,
    inboxId,
    threadId,
    fromAddr: effective.fromAddr,
    fromName: effective.fromName,
    toAddrs: recipients,
    subject: effective.subject,
    ownSubject,
    sentAt: effective.sentAt,
    receivedAt,
    bodyText: cleanedBody,
    bodyHtml,
    links,
    forwarded: effective.forwarded,
    forwarder: effective.forwarder ? { name: effective.forwarder.name, address: effective.forwarder.address } : null,
    labels: Array.isArray(raw.labels) ? raw.labels : [],
  };
}

function toIsoOrNull(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
