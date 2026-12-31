import { mailboxClientOptions } from '../config.js';

export class MailError extends Error {
  constructor(message, { status = 0, code = '' } = {}) {
    super(message);
    this.name = 'MailError';
    this.status = status;
    this.code = code;
  }
}

/**
 * Small client for the AgentMail REST API.
 *
 * When `baseUrl` is a Sprites connector gateway, `apiKey` is empty: the
 * gateway identifies the calling Sprite and adds the credential upstream.
 */
export class AgentMailClient {
  constructor({ baseUrl, apiKey = '', fetchImpl = fetch, timeoutMs = 20000 }) {
    this.baseUrl = String(baseUrl || '').replace(/\/+$/, '');
    this.apiKey = apiKey || '';
    this.fetchImpl = fetchImpl;
    this.timeoutMs = timeoutMs;
    if (!this.baseUrl) throw new Error('AgentMail client requires a base URL.');
  }

  buildUrl(path, query) {
    const url = new URL(`${this.baseUrl}${path}`);
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value === undefined || value === null || value === '') continue;
        url.searchParams.set(key, String(value));
      }
    }
    return url;
  }

  async request(path, { method = 'GET', query, body } = {}) {
    const url = this.buildUrl(path, query);
    const headers = { accept: 'application/json' };
    if (this.apiKey) headers.authorization = `Bearer ${this.apiKey}`;
    if (body !== undefined) headers['content-type'] = 'application/json';
    let response;
    try {
      response = await this.fetchImpl(url, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      throw new MailError(`Could not reach the mailbox service: ${error.message}`, { code: 'network_error' });
    }
    const raw = await response.text();
    let data = null;
    if (raw) {
      try {
        data = JSON.parse(raw);
      } catch {
        data = null;
      }
    }
    if (!response.ok) {
      const detail = data && (data.message || data.error || data.name);
      throw new MailError(detail ? `Mailbox service returned HTTP ${response.status}: ${detail}` : `Mailbox service returned HTTP ${response.status}.`, {
        status: response.status,
        code: (data && (data.code || data.error)) || '',
      });
    }
    return data;
  }

  async listInboxes() {
    const data = await this.request('/v0/inboxes');
    return Array.isArray(data?.inboxes) ? data.inboxes : [];
  }

  async listMessages(inboxId, { limit = 50, pageToken, ascending } = {}) {
    const data = await this.request(`/v0/inboxes/${encodeURIComponent(inboxId)}/messages`, {
      query: { limit, page_token: pageToken, ascending },
    });
    return {
      messages: Array.isArray(data?.messages) ? data.messages : [],
      nextPageToken: data?.next_page_token || null,
      count: data?.count ?? 0,
    };
  }

  async getMessage(inboxId, messageId) {
    return this.request(`/v0/inboxes/${encodeURIComponent(inboxId)}/messages/${encodeURIComponent(messageId)}`);
  }

  async sendMessage(inboxId, { to, subject, text, html }) {
    return this.request(`/v0/inboxes/${encodeURIComponent(inboxId)}/messages/send`, {
      method: 'POST',
      body: { to: Array.isArray(to) ? to : [to], subject, text, html },
    });
  }
}

export function createMailClient(config, deps = {}) {
  const options = mailboxClientOptions(config);
  if (!options) return null;
  return new AgentMailClient({ ...options, ...deps });
}
