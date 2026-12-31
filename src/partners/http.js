/* Shared HTTP helpers for the partner connector clients.
 *
 * Every partner call goes to a connector gateway base URL
 * (http://sprite.internal/v1/gateway/<provider>/<connection-id>) and never
 * carries an Authorization header: the gateway attaches the credential. */

export class GatewayError extends Error {
  constructor(message, { status = 0, body = null } = {}) {
    super(message);
    this.name = 'GatewayError';
    this.status = status;
    this.body = body;
  }
}

function describeError(data, raw, status) {
  if (data && typeof data === 'object') {
    const parts = [];
    if (typeof data.error === 'string') parts.push(data.error);
    else if (data.error && typeof data.error === 'object') parts.push(data.error.message || JSON.stringify(data.error));
    if (data.message) parts.push(data.message);
    if (data.code && !parts.some((part) => part.includes(String(data.code)))) parts.push(`code ${data.code}`);
    if (parts.length) return `${parts.join(': ')} (HTTP ${status})`;
  }
  const text = String(raw || '').trim().slice(0, 200);
  return text ? `The service returned HTTP ${status}: ${text}` : `The service returned HTTP ${status}.`;
}

function buildUrl(baseUrl, path) {
  const base = String(baseUrl || '').replace(/\/+$/, '');
  const tail = String(path || '').replace(/^\/+/, '');
  return `${base}/${tail}`;
}

export async function callJson({ baseUrl, path, method = 'GET', headers = {}, json, form, body, timeoutMs = 30000, fetchImpl = fetch }) {
  const url = buildUrl(baseUrl, path);
  const finalHeaders = { accept: 'application/json', ...headers };
  let payload = body;
  if (json !== undefined) {
    finalHeaders['content-type'] = 'application/json';
    payload = JSON.stringify(json);
  } else if (form !== undefined) {
    payload = form;
  }
  let response;
  try {
    response = await fetchImpl(url, { method, headers: finalHeaders, body: payload, signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    throw new GatewayError(`Could not reach the service: ${error.message}`, { status: 0 });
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
  if (!response.ok) throw new GatewayError(describeError(data, raw, response.status), { status: response.status, body: data });
  return data || {};
}

export async function callRaw({ baseUrl, path, method = 'POST', headers = {}, json, body, timeoutMs = 120000, fetchImpl = fetch }) {
  const url = buildUrl(baseUrl, path);
  const finalHeaders = { ...headers };
  let payload = body;
  if (json !== undefined) {
    finalHeaders['content-type'] = 'application/json';
    payload = JSON.stringify(json);
  }
  let response;
  try {
    response = await fetchImpl(url, { method, headers: finalHeaders, body: payload, signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    throw new GatewayError(`Could not reach the service: ${error.message}`, { status: 0 });
  }
  const contentType = response.headers.get('content-type') || 'application/octet-stream';
  const buffer = Buffer.from(await response.arrayBuffer());
  if (!response.ok) {
    const raw = buffer.toString('utf8');
    let data = null;
    try {
      data = JSON.parse(raw);
    } catch {
      data = null;
    }
    throw new GatewayError(describeError(data, raw, response.status), { status: response.status, body: data });
  }
  return { buffer, contentType };
}
