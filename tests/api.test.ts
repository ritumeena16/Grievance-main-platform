import test from 'node:test';
import assert from 'node:assert/strict';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import type { Request, Response } from 'express';
import handler from '../api/[...path]';
import { store } from '../server/store';

type JsonValue = Record<string, unknown> & ArrayLike<unknown>;

function invoke(
  method: string,
  url: string,
  body?: unknown,
  headers: Record<string, string> = {},
) {
  return new Promise<{ status: number; text: string; json: Record<string, unknown> | unknown[] | null }>(
    (resolve) => {
      const socket = new Socket();
      const req = new IncomingMessage(socket);
      req.method = method;
      req.url = url;
      const raw = body !== undefined ? JSON.stringify(body) : '';
      req.headers = {
        ...headers,
        ...(body !== undefined
          ? {
              'content-type': 'application/json',
              'content-length': String(Buffer.byteLength(raw)),
            }
          : {}),
      };
      if (raw) req.push(raw);
      req.push(null);

      const res = new ServerResponse(req);
      const chunks: Buffer[] = [];
      const origWrite = res.write.bind(res) as (...args: unknown[]) => boolean;
      res.write = ((chunk: string | Uint8Array, ...args: unknown[]) => {
        if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        return origWrite(chunk, ...args);
      }) as typeof res.write;
      const origEnd = res.end.bind(res) as (...args: unknown[]) => ServerResponse;
      res.end = ((chunk?: string | Uint8Array, ...args: unknown[]) => {
        if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        const out = origEnd(chunk, ...args);
        const text = Buffer.concat(chunks).toString('utf8');
        let parsed: Record<string, unknown> | unknown[] | null = null;
        try {
          parsed = text ? (JSON.parse(text) as Record<string, unknown> | unknown[]) : null;
        } catch {
          parsed = null;
        }
        resolve({ status: res.statusCode, text, json: parsed });
        return out;
      }) as typeof res.end;

      handler(req as unknown as Request, res as unknown as Response);
    },
  );
}

function asObj(val: unknown): Record<string, unknown> {
  return (val && typeof val === 'object' ? val : {}) as Record<string, unknown>;
}

test('health and reference endpoints return seeded data', async () => {
  const health = await invoke('GET', '/api/health');
  assert.equal(health.status, 200);
  assert.equal(asObj(health.json).status, 'ok');

  const ref = await invoke('GET', '/api/reference');
  assert.equal(ref.status, 200);
  const refObj = asObj(ref.json);
  assert.equal((refObj.wards as JsonValue).length, 5);
  assert.ok(Array.isArray(refObj.departments));
  assert.ok(Array.isArray(refObj.categories));
});

test('auth login, profile, notifications, and logout work across cold starts', async () => {
  const missing = await invoke('POST', '/api/auth/login', { email: '', password: '' });
  assert.equal(missing.status, 422);

  const login = await invoke('POST', '/api/auth/login', {
    email: 'aditya.mehta@municipal.gov.in',
    password: 'demo1234',
  });
  assert.equal(login.status, 200);
  const loginObj = asObj(login.json);
  const token = String(loginObj.token || '');
  assert.ok(token.length > 0);
  assert.equal(asObj(loginObj.user).email, 'aditya.mehta@municipal.gov.in');

  // Simulate stateless serverless cold start
  store.sessions.clear();
  store.userProfiles.clear();

  const me = await invoke('GET', '/api/auth/me', undefined, {
    authorization: `Bearer ${token}`,
  });
  assert.equal(me.status, 200);
  assert.equal(asObj(asObj(me.json).user).email, 'aditya.mehta@municipal.gov.in');

  const prof = await invoke(
    'PUT',
    '/api/auth/profile',
    { name: 'Officer Updated' },
    { authorization: `Bearer ${token}` },
  );
  assert.equal(prof.status, 200);
  const profObj = asObj(prof.json);
  assert.equal(asObj(profObj.user).name, 'Officer Updated');
  const updatedToken = String(profObj.token || '');
  assert.ok(updatedToken.length > 0);

  store.sessions.clear();
  store.userProfiles.clear();

  const meAfterUpdate = await invoke('GET', '/api/auth/me', undefined, {
    authorization: `Bearer ${updatedToken}`,
  });
  assert.equal(meAfterUpdate.status, 200);
  assert.equal(asObj(asObj(meAfterUpdate.json).user).name, 'Officer Updated');

  const notifSave = await invoke(
    'PUT',
    '/api/auth/notifications',
    { critical: true, warning: false, success: true, info: false },
    { authorization: `Bearer ${updatedToken}` },
  );
  assert.equal(notifSave.status, 200);
  assert.equal(asObj(notifSave.json).warning, false);

  const notifs = await invoke('GET', `/api/notifications?token=${encodeURIComponent(updatedToken)}`);
  assert.equal(notifs.status, 200);
  assert.ok(Array.isArray(notifs.json));
  assert.ok(notifs.json.every((n) => asObj(n).type !== 'warning'));

  const invalid = await invoke('GET', '/api/auth/me', undefined, {
    authorization: 'Bearer tampered.token',
  });
  assert.equal(invalid.status, 401);

  const logout = await invoke('POST', '/api/auth/logout', undefined, {
    authorization: `Bearer ${updatedToken}`,
  });
  assert.equal(logout.status, 200);
  assert.equal(asObj(logout.json).status, 'ok');
});

test('complaints filtering, search, detail, and 404 handling work', async () => {
  const filtered = await invoke('GET', '/api/complaints?category=water&sort=date&dir=desc');
  assert.equal(filtered.status, 200);
  assert.ok(Array.isArray(filtered.json));
  assert.ok(filtered.json.length > 0);
  assert.ok(filtered.json.every((c) => asObj(c).category === 'water'));

  const search = await invoke('GET', '/api/search?q=GRV-1000&limit=5');
  assert.equal(search.status, 200);
  const searchObj = asObj(search.json);
  assert.ok(Array.isArray(searchObj.results));
  assert.ok(searchObj.results.length >= 1);
  assert.equal(asObj(searchObj.results[0]).id, 'GRV-1000');

  const detail = await invoke('GET', '/api/complaints/GRV-1000');
  assert.equal(detail.status, 200);
  assert.ok(Array.isArray(asObj(detail.json).history));

  const missingComplaint = await invoke('GET', '/api/complaints/GRV-DOES-NOT-EXIST');
  assert.equal(missingComplaint.status, 404);
});

test('dashboard, clusters, root-cause, hotspots, and unknown API 404 work', async () => {
  const dash = await invoke('GET', '/api/dashboard?granularity=monthly');
  assert.equal(dash.status, 200);
  const dashObj = asObj(dash.json);
  assert.ok(Array.isArray(dashObj.kpis));
  assert.ok(Array.isArray(dashObj.complaintVolumeTrend));
  assert.ok(Array.isArray(dashObj.departmentPerformance));

  const clusters = await invoke('GET', '/api/clusters');
  assert.equal(clusters.status, 200);
  assert.ok(Array.isArray(clusters.json));
  assert.ok(clusters.json.length > 0);

  const firstClusterId = String(asObj(clusters.json[0]).id);
  const clusterDetail = await invoke('GET', `/api/clusters/${firstClusterId}`);
  assert.equal(clusterDetail.status, 200);
  assert.ok(Array.isArray(asObj(clusterDetail.json).complaints));

  const rc = await invoke('GET', `/api/clusters/${firstClusterId}/root-cause`);
  assert.equal(rc.status, 200);
  assert.ok(Array.isArray(asObj(rc.json).rootCauses));

  const hotspots = await invoke('GET', '/api/hotspots?days=30');
  assert.equal(hotspots.status, 200);
  assert.ok(Array.isArray(hotspots.json));
  assert.equal(hotspots.json.length, 5);

  const unknown = await invoke('GET', '/api/nonexistent-endpoint');
  assert.equal(unknown.status, 404);
  assert.equal(asObj(unknown.json).error, 'Resource not found');
});

test('preventive actions require auth for mutations and validate inputs', async () => {
  const actions = await invoke('GET', '/api/actions');
  assert.equal(actions.status, 200);
  assert.ok(Array.isArray(actions.json) && actions.json.length > 0);
  const actionId = String(asObj(actions.json[0]).id);

  const unauth = await invoke('PUT', `/api/actions/${actionId}/status`, {
    status: 'Approved',
  });
  assert.equal(unauth.status, 401);

  const login = await invoke('POST', '/api/auth/login', {
    email: 'actions.tester@municipal.gov.in',
    password: 'password123',
  });
  const token = String(asObj(login.json).token);

  const invalidStatus = await invoke(
    'PUT',
    `/api/actions/${actionId}/status`,
    { status: 'NotAStatus' },
    { authorization: `Bearer ${token}` },
  );
  assert.equal(invalidStatus.status, 422);

  const validStatus = await invoke(
    'PUT',
    `/api/actions/${actionId}/status`,
    { status: 'Approved' },
    { authorization: `Bearer ${token}` },
  );
  assert.equal(validStatus.status, 200);
  assert.equal(asObj(validStatus.json).status, 'Approved');

  const note = await invoke(
    'POST',
    `/api/actions/${actionId}/notes`,
    { text: 'Inspection scheduled' },
    { authorization: `Bearer ${token}` },
  );
  assert.equal(note.status, 200);
  assert.equal(asObj(note.json).note, 'Inspection scheduled');
});

test('CSV validation, export, and AI chat guards handle edge cases', async () => {
  const emptyRes = await invoke('POST', '/api/import/validate', { csv: '' });
  assert.equal(emptyRes.status, 400);

  const malformed = await invoke('POST', '/api/import/validate', {
    csv: 'id,description,category,ward,date\nGRV-9990,"Unclosed quote,water,Ward 12,2026-11-28',
  });
  assert.equal(malformed.status, 422);

  const duplicate = await invoke('POST', '/api/import/validate', {
    csv: 'id,description,category,ward,date\nGRV-1000,Existing ID,water,Ward 12,2026-11-28',
  });
  assert.equal(duplicate.status, 200);
  assert.equal(asObj(duplicate.json).canImport, false);
  assert.equal(asObj(duplicate.json).duplicates, 1);

  const validRes = await invoke('POST', '/api/import/validate', {
    csv: 'id,description,category,ward,date\nGRV-9991,Water leak test,water,Ward 12,2026-11-28',
  });
  assert.equal(validRes.status, 200);
  const validObj = asObj(validRes.json);
  assert.equal(validObj.canImport, true);
  assert.equal(validObj.valid, 1);

  const exported = await invoke('GET', '/api/export/complaints?category=water');
  assert.equal(exported.status, 200);
  assert.match(exported.text, /^id,description,category/);

  const aiUnauth = await invoke('POST', '/api/ai/chat', { message: 'Summary?' });
  assert.equal(aiUnauth.status, 401);

  const login = await invoke('POST', '/api/auth/login', {
    email: 'ai.tester@municipal.gov.in',
    password: 'password123',
  });
  const token = String(asObj(login.json).token);

  const aiEmpty = await invoke(
    'POST',
    '/api/ai/chat',
    { message: '   ' },
    { authorization: `Bearer ${token}` },
  );
  assert.equal(aiEmpty.status, 422);
});

test('normalized path fallback handles stripped /api prefix', async () => {
  const stripped = await invoke('GET', '/health');
  assert.equal(stripped.status, 200);
  assert.equal(asObj(stripped.json).status, 'ok');
});
