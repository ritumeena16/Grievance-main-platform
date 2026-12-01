import test from 'node:test';
import assert from 'node:assert/strict';
import { api, getToken, setToken } from '../src/services/api.js';

function installMockStorage() {
  const mem = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null),
    setItem: (k: string, v: string) => {
      mem.set(k, String(v));
    },
    removeItem: (k: string) => {
      mem.delete(k);
    },
  };
  Object.defineProperty(globalThis, 'localStorage', {
    value: mockStorage,
    configurable: true,
    writable: true,
  });
  return mem;
}

test('token helpers store, retrieve, and clear token safely', () => {
  installMockStorage();
  assert.equal(getToken(), null);

  setToken('tok-123');
  assert.equal(getToken(), 'tok-123');

  setToken(null);
  assert.equal(getToken(), null);
});

test('api service sends Authorization header and refreshes token on updateProfile', async () => {
  installMockStorage();
  setToken('initial.token');

  const captured: Array<{ url: string; init: RequestInit | undefined }> = [];
  const origFetch = globalThis.fetch;

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    captured.push({ url: String(input), init });
    return new Response(
      JSON.stringify({
        user: { email: 'a@b.gov', name: 'New Name' },
        token: 'refreshed.token',
      }),
      {
        status: 200,
        headers: { 'content-type': 'application/json' },
      },
    );
  }) as typeof fetch;

  try {
    const res = await api.updateProfile({ name: 'New Name' });
    assert.equal(res.user.name, 'New Name');
    assert.equal(getToken(), 'refreshed.token');
    assert.equal(captured[0].url, '/api/auth/profile');
    assert.equal(
      (captured[0].init?.headers as Record<string, string>).Authorization,
      'Bearer initial.token',
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('api service rejects non-JSON HTML responses on JSON endpoints', async () => {
  installMockStorage();
  const origFetch = globalThis.fetch;

  globalThis.fetch = (async () =>
    new Response('<!doctype html><html><body>Not API</body></html>', {
      status: 200,
      headers: { 'content-type': 'text/html' },
    })) as typeof fetch;

  try {
    await assert.rejects(
      () => api.login('officer@municipal.gov.in', 'demo1234'),
      /non-JSON response/i,
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('api service surfaces backend JSON error messages and allows rawResponse for CSV', async () => {
  installMockStorage();
  const origFetch = globalThis.fetch;

  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes('sample-csv')) {
      return new Response('id,description\nGRV-1,Test', {
        status: 200,
        headers: { 'content-type': 'text/csv' },
      });
    }
    return new Response(JSON.stringify({ error: 'Email and password are required' }), {
      status: 422,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    await assert.rejects(
      () => api.login('', ''),
      /Email and password are required/,
    );
    const csvRes = await api.getSampleCsv();
    const csvText = await csvRes.text();
    assert.match(csvText, /^id,description/);
  } finally {
    globalThis.fetch = origFetch;
  }
});
