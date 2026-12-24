/**
 * API client for the Todo backend (/api/v1).
 *
 * No DOM access here, so it can be unit-tested under Node with a stub fetch.
 */

export const DEFAULT_BASE_URL = '/api/v1';
export const DEFAULT_TIMEOUT_MS = 10000;

/** Error raised for any failed request. `status` is 0 for network/timeout errors. */
export class ApiError extends Error {
  constructor(message, { status = 0, code = 'http_error', details = null } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }

  get isUnauthorized() {
    return this.status === 401 || this.status === 403;
  }

  get isNotFound() {
    return this.status === 404;
  }
}

/**
 * Accept only a same-origin absolute path ("/api/v1") as a base URL override.
 * Anything else (protocol-relative "//evil", "javascript:", full URLs) falls back to the default.
 */
export function sanitizeBaseUrl(candidate) {
  if (typeof candidate !== 'string') return DEFAULT_BASE_URL;
  const value = candidate.trim();
  if (!/^\/(?!\/)[A-Za-z0-9._~\-/]*$/.test(value)) return DEFAULT_BASE_URL;
  return value.replace(/\/+$/, '') || DEFAULT_BASE_URL;
}

/** Read an optional <meta name="api-base-url" content="/api/v1"> override. */
export function resolveBaseUrl(doc = globalThis.document) {
  const meta = doc && typeof doc.querySelector === 'function'
    ? doc.querySelector('meta[name="api-base-url"]')
    : null;
  const content = meta ? meta.getAttribute('content') : null;
  return content ? sanitizeBaseUrl(content) : DEFAULT_BASE_URL;
}

const QUERY_KEYS = ['status', 'priority', 'category', 'search', 'sort'];

/** Build a query string for GET /todos, dropping empty values and "all" sentinels. */
export function buildTodoQuery(filters = {}) {
  const params = new URLSearchParams();
  for (const key of QUERY_KEYS) {
    let value = filters[key];
    if (value === undefined || value === null) continue;
    value = String(value).trim();
    if (value === '') continue;
    if (value === 'all' && key !== 'status') continue;
    params.set(key, value);
  }
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

/** Turn a FastAPI-style error body into a readable message. */
export function extractErrorMessage(body, status) {
  if (body && typeof body === 'object') {
    const { detail } = body;
    if (typeof detail === 'string' && detail.trim()) return detail;
    if (Array.isArray(detail) && detail.length) {
      return detail
        .map((d) => {
          if (!d || typeof d !== 'object') return String(d);
          const loc = Array.isArray(d.loc) ? d.loc.filter((p) => p !== 'body').join('.') : '';
          const msg = typeof d.msg === 'string' ? d.msg : 'Invalid value';
          return loc ? `${loc}: ${msg}` : msg;
        })
        .join('; ');
    }
    if (typeof body.message === 'string' && body.message.trim()) return body.message;
  }
  if (status === 401 || status === 403) return 'You are not authorized to perform this action.';
  if (status === 404) return 'The requested item was not found.';
  if (status >= 500) return 'The server encountered an error. Please try again.';
  return `Request failed (HTTP ${status}).`;
}

function encodeId(id) {
  if (id === undefined || id === null || String(id).trim() === '') {
    throw new ApiError('A todo id is required.', { code: 'invalid_id' });
  }
  return encodeURIComponent(String(id));
}

/**
 * @param {object} [options]
 * @param {string} [options.baseUrl]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {number} [options.timeoutMs]
 */
export function createApiClient({
  baseUrl = DEFAULT_BASE_URL,
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const base = sanitizeBaseUrl(baseUrl);
  if (typeof fetchImpl !== 'function') {
    throw new TypeError('createApiClient requires a fetch implementation');
  }

  async function request(method, path, { body, signal } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs);
    const onAbort = () => controller.abort(signal.reason);
    if (signal) {
      if (signal.aborted) controller.abort(signal.reason);
      else signal.addEventListener('abort', onAbort, { once: true });
    }

    const headers = { Accept: 'application/json' };
    const init = {
      method,
      headers,
      credentials: 'same-origin',
      signal: controller.signal,
    };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }

    let response;
    try {
      response = await fetchImpl.call(globalThis, `${base}${path}`, init);
    } catch (err) {
      if (signal && signal.aborted) {
        throw new ApiError('Request was cancelled.', { code: 'aborted' });
      }
      if (controller.signal.aborted) {
        throw new ApiError('The server took too long to respond.', { code: 'timeout' });
      }
      throw new ApiError('Could not reach the server. Check your connection.', { code: 'network' });
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    }

    if (response.status === 204) return null;

    const text = await response.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        if (response.ok) {
          throw new ApiError('The server returned an invalid response.', {
            status: response.status,
            code: 'bad_json',
          });
        }
      }
    }

    if (!response.ok) {
      throw new ApiError(extractErrorMessage(data, response.status), {
        status: response.status,
        code: response.status === 401 || response.status === 403 ? 'unauthorized' : 'http_error',
        details: data,
      });
    }
    return data;
  }

  return {
    baseUrl: base,
    health: (opts) => request('GET', '/health', opts),
    async listTodos(filters = {}, opts) {
      const data = await request('GET', `/todos${buildTodoQuery(filters)}`, opts);
      return normalizeListResponse(data);
    },
    createTodo: (todo, opts) => request('POST', '/todos', { ...opts, body: todo }),
    updateTodo: (id, patch, opts) => request('PATCH', `/todos/${encodeId(id)}`, { ...opts, body: patch }),
    deleteTodo: (id, opts) => request('DELETE', `/todos/${encodeId(id)}`, opts),
    bulkComplete: (completed, opts) =>
      request('POST', '/todos/bulk/complete', { ...opts, body: { completed: Boolean(completed) } }),
    clearCompleted: (opts) => request('DELETE', '/todos/completed', opts),
  };
}

function toCount(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
}

/** Defensive shape check so the UI never renders on malformed data. */
export function normalizeListResponse(data) {
  const items = data && Array.isArray(data.items) ? data.items.filter((t) => t && typeof t === 'object') : [];
  const s = (data && data.stats) || {};
  return {
    items,
    stats: {
      total: toCount(s.total),
      completed: toCount(s.completed),
      active: toCount(s.active),
      overdue: toCount(s.overdue),
    },
  };
}
