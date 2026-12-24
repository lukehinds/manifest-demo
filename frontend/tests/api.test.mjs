import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  ApiError,
  DEFAULT_BASE_URL,
  buildTodoQuery,
  createApiClient,
  extractErrorMessage,
  normalizeListResponse,
  resolveBaseUrl,
  sanitizeBaseUrl,
} from '../js/api.js';

function jsonResponse(status, body) {
  const text = body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body);
  return {
    status,
    ok: status >= 200 && status < 300,
    text: async () => text,
  };
}

function stubFetch(responder) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init, body: init.body ? JSON.parse(init.body) : undefined });
    return responder(url, init);
  };
  fn.calls = calls;
  return fn;
}

describe('sanitizeBaseUrl / resolveBaseUrl', () => {
  test('accepts same-origin absolute paths and strips trailing slash', () => {
    assert.equal(sanitizeBaseUrl('/api/v1'), '/api/v1');
    assert.equal(sanitizeBaseUrl('/api/v1/'), '/api/v1');
    assert.equal(sanitizeBaseUrl(' /prefix/api/v1 '), '/prefix/api/v1');
  });

  test('rejects cross-origin, protocol-relative and script URLs', () => {
    for (const bad of ['//evil.example', 'https://evil.example/api', 'javascript:alert(1)', 'api/v1', '/api?x=1', '', null, 42]) {
      assert.equal(sanitizeBaseUrl(bad), DEFAULT_BASE_URL, String(bad));
    }
  });

  test('resolveBaseUrl reads the meta tag and falls back safely', () => {
    const doc = (content) => ({
      querySelector: () => (content === undefined ? null : { getAttribute: () => content }),
    });
    assert.equal(resolveBaseUrl(doc('/custom/api')), '/custom/api');
    assert.equal(resolveBaseUrl(doc('https://evil.example')), DEFAULT_BASE_URL);
    assert.equal(resolveBaseUrl(doc(undefined)), DEFAULT_BASE_URL);
    assert.equal(resolveBaseUrl(undefined), DEFAULT_BASE_URL);
  });
});

describe('buildTodoQuery', () => {
  test('drops empty values and "all" sentinels except for status', () => {
    assert.equal(buildTodoQuery({}), '');
    assert.equal(
      buildTodoQuery({ status: 'all', priority: 'all', category: 'all', search: '  ', sort: 'created_desc' }),
      '?status=all&sort=created_desc',
    );
  });

  test('encodes user search text', () => {
    const qs = buildTodoQuery({ status: 'active', priority: 'high', category: 'Work', search: 'a&b=<c> #1', sort: 'due_asc' });
    const params = new URLSearchParams(qs.slice(1));
    assert.equal(params.get('search'), 'a&b=<c> #1');
    assert.equal(params.get('priority'), 'high');
    assert.equal(params.get('category'), 'Work');
    assert.ok(!qs.includes('<'));
  });

  test('ignores unknown keys', () => {
    assert.equal(buildTodoQuery({ evil: 'x', status: 'completed' }), '?status=completed');
  });
});

describe('extractErrorMessage', () => {
  test('uses FastAPI string detail', () => {
    assert.equal(extractErrorMessage({ detail: 'Todo not found' }, 404), 'Todo not found');
  });
  test('flattens FastAPI validation errors', () => {
    const msg = extractErrorMessage(
      { detail: [{ loc: ['body', 'title'], msg: 'String should have at least 1 character' }] },
      422,
    );
    assert.equal(msg, 'title: String should have at least 1 character');
  });
  test('falls back by status', () => {
    assert.match(extractErrorMessage(null, 401), /not authorized/);
    assert.match(extractErrorMessage(null, 404), /not found/);
    assert.match(extractErrorMessage(null, 503), /server/);
    assert.match(extractErrorMessage(null, 418), /HTTP 418/);
  });
});

describe('normalizeListResponse', () => {
  test('fills in missing stats and filters junk items', () => {
    const r = normalizeListResponse({ items: [{ id: 1 }, null, 'x'], stats: { total: '3', active: -1 } });
    assert.deepEqual(r.items, [{ id: 1 }]);
    assert.deepEqual(r.stats, { total: 3, completed: 0, active: 0, overdue: 0 });
    assert.deepEqual(normalizeListResponse(null), { items: [], stats: { total: 0, completed: 0, active: 0, overdue: 0 } });
  });
});

describe('createApiClient', () => {
  test('requires a fetch implementation', () => {
    assert.throws(() => createApiClient({ fetchImpl: null }), TypeError);
  });

  test('GET /health', async () => {
    const fetchImpl = stubFetch(() => jsonResponse(200, { status: 'ok' }));
    const api = createApiClient({ fetchImpl });
    assert.deepEqual(await api.health(), { status: 'ok' });
    assert.equal(fetchImpl.calls[0].url, '/api/v1/health');
    assert.equal(fetchImpl.calls[0].init.method, 'GET');
    assert.equal(fetchImpl.calls[0].init.credentials, 'same-origin');
  });

  test('listTodos builds the query and normalises the result', async () => {
    const payload = {
      items: [{ id: 1, title: 'A', completed: false }],
      stats: { total: 1, completed: 0, active: 1, overdue: 0 },
    };
    const fetchImpl = stubFetch(() => jsonResponse(200, payload));
    const api = createApiClient({ fetchImpl });
    const res = await api.listTodos({ status: 'active', priority: 'all', search: 'milk', sort: 'title_asc' });
    assert.deepEqual(res, payload);
    assert.equal(fetchImpl.calls[0].url, '/api/v1/todos?status=active&search=milk&sort=title_asc');
  });

  test('createTodo POSTs JSON and returns the created todo', async () => {
    const created = { id: 7, title: 'New' };
    const fetchImpl = stubFetch(() => jsonResponse(201, created));
    const api = createApiClient({ fetchImpl });
    const body = { title: 'New', description: '', priority: 'high', category: 'Work', due_date: null };
    assert.deepEqual(await api.createTodo(body), created);
    const call = fetchImpl.calls[0];
    assert.equal(call.url, '/api/v1/todos');
    assert.equal(call.init.method, 'POST');
    assert.equal(call.init.headers['Content-Type'], 'application/json');
    assert.deepEqual(call.body, body);
  });

  test('updateTodo PATCHes with an encoded id and preserves null due_date', async () => {
    const fetchImpl = stubFetch(() => jsonResponse(200, { id: 'a/b', due_date: null }));
    const api = createApiClient({ fetchImpl });
    await api.updateTodo('a/b', { due_date: null });
    assert.equal(fetchImpl.calls[0].url, '/api/v1/todos/a%2Fb');
    assert.equal(fetchImpl.calls[0].init.method, 'PATCH');
    assert.deepEqual(fetchImpl.calls[0].body, { due_date: null });
  });

  test('deleteTodo handles 204 No Content', async () => {
    const fetchImpl = stubFetch(() => jsonResponse(204));
    const api = createApiClient({ fetchImpl });
    assert.equal(await api.deleteTodo(3), null);
    assert.equal(fetchImpl.calls[0].url, '/api/v1/todos/3');
    assert.equal(fetchImpl.calls[0].init.method, 'DELETE');
  });

  test('rejects empty ids without calling fetch', async () => {
    const fetchImpl = stubFetch(() => jsonResponse(200, {}));
    const api = createApiClient({ fetchImpl });
    assert.throws(() => api.deleteTodo(''), ApiError);
    assert.throws(() => api.updateTodo(null, {}), ApiError);
    assert.equal(fetchImpl.calls.length, 0);
  });

  test('bulkComplete and clearCompleted hit the right endpoints', async () => {
    const fetchImpl = stubFetch((url) => jsonResponse(200, url.endsWith('/completed') ? { deleted: 2 } : { updated: 5 }));
    const api = createApiClient({ fetchImpl });
    assert.deepEqual(await api.bulkComplete(1), { updated: 5 });
    assert.deepEqual(fetchImpl.calls[0].body, { completed: true });
    assert.equal(fetchImpl.calls[0].url, '/api/v1/todos/bulk/complete');
    assert.equal(fetchImpl.calls[0].init.method, 'POST');
    assert.deepEqual(await api.clearCompleted(), { deleted: 2 });
    assert.equal(fetchImpl.calls[1].url, '/api/v1/todos/completed');
    assert.equal(fetchImpl.calls[1].init.method, 'DELETE');
  });

  test('HTTP errors become ApiError with status and message', async () => {
    const fetchImpl = stubFetch(() => jsonResponse(422, { detail: [{ loc: ['body', 'title'], msg: 'too long' }] }));
    const api = createApiClient({ fetchImpl });
    await assert.rejects(api.createTodo({ title: 'x' }), (err) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.status, 422);
      assert.equal(err.message, 'title: too long');
      return true;
    });
  });

  test('401/403 are flagged as unauthorized', async () => {
    for (const status of [401, 403]) {
      const api = createApiClient({ fetchImpl: stubFetch(() => jsonResponse(status, '')) });
      await assert.rejects(api.listTodos(), (err) => err.isUnauthorized && err.code === 'unauthorized');
    }
  });

  test('404 is flagged as not found', async () => {
    const api = createApiClient({ fetchImpl: stubFetch(() => jsonResponse(404, { detail: 'Todo not found' })) });
    await assert.rejects(api.updateTodo(9, {}), (err) => err.isNotFound && err.message === 'Todo not found');
  });

  test('non-JSON error bodies still produce a readable error', async () => {
    const api = createApiClient({ fetchImpl: stubFetch(() => jsonResponse(502, '<html>Bad Gateway</html>')) });
    await assert.rejects(api.listTodos(), (err) => err.status === 502 && /server/.test(err.message));
  });

  test('invalid JSON on success is reported', async () => {
    const api = createApiClient({ fetchImpl: stubFetch(() => jsonResponse(200, 'not json')) });
    await assert.rejects(api.health(), (err) => err.code === 'bad_json');
  });

  test('network failures become ApiError(network)', async () => {
    const api = createApiClient({ fetchImpl: async () => { throw new TypeError('Failed to fetch'); } });
    await assert.rejects(api.listTodos(), (err) => err instanceof ApiError && err.code === 'network' && err.status === 0);
  });

  test('times out slow requests', async () => {
    const fetchImpl = (url, init) =>
      new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));
    const api = createApiClient({ fetchImpl, timeoutMs: 20 });
    await assert.rejects(api.listTodos(), (err) => err.code === 'timeout');
  });

  test('caller abort is reported as aborted', async () => {
    const fetchImpl = (url, init) =>
      new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));
    const api = createApiClient({ fetchImpl, timeoutMs: 5000 });
    const ctrl = new AbortController();
    const p = api.listTodos({}, { signal: ctrl.signal });
    ctrl.abort();
    await assert.rejects(p, (err) => err.code === 'aborted');
  });

  test('custom base URL is sanitised', async () => {
    const fetchImpl = stubFetch(() => jsonResponse(200, { status: 'ok' }));
    const api = createApiClient({ fetchImpl, baseUrl: '//evil.example' });
    await api.health();
    assert.equal(fetchImpl.calls[0].url, '/api/v1/health');
  });
});
