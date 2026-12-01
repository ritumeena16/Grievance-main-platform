import test from 'node:test';
import assert from 'node:assert/strict';
import type { Request } from 'express';
import {
  DEFAULT_USER,
  extractToken,
  resolveSessionUser,
  signSessionToken,
  verifySessionToken,
} from '../server/auth';
import { store } from '../server/store';

test('signSessionToken and verifySessionToken round-trip user claims', () => {
  const user = {
    email: 'commissioner@municipal.gov.in',
    name: 'Ritu Meena',
    designation: 'Municipal Commissioner',
    department: 'Administration',
  };

  const token = signSessionToken(user);
  assert.equal(token.split('.').length, 2);

  const verified = verifySessionToken(token);
  assert.deepEqual(verified, user);
});

test('verifySessionToken rejects tampered, malformed, or empty tokens', () => {
  const token = signSessionToken({
    ...DEFAULT_USER,
    email: 'officer@municipal.gov.in',
  });
  const [payload, sig] = token.split('.');
  const tamperedPayload = Buffer.from(
    JSON.stringify({ email: 'hacker@municipal.gov.in', name: 'Evil' }),
    'utf8',
  ).toString('base64url');

  assert.equal(verifySessionToken(''), null);
  assert.equal(verifySessionToken('not-a-valid-token'), null);
  assert.equal(verifySessionToken(`${tamperedPayload}.${sig}`), null);
  assert.equal(verifySessionToken(`${payload}.invalid-sig`), null);
});

test('extractToken parses Bearer authorization headers safely', () => {
  const makeReq = (authorization?: string) =>
    ({ headers: authorization ? { authorization } : {} }) as unknown as Request;

  assert.equal(extractToken(makeReq()), null);
  assert.equal(extractToken(makeReq('Basic abc123')), null);
  assert.equal(extractToken(makeReq('Bearer   ')), null);
  assert.equal(extractToken(makeReq('Bearer my.jwt.token')), 'my.jwt.token');
});

test('resolveSessionUser restores session from signed token and prefers saved profile', () => {
  const email = 'unit.test.officer@municipal.gov.in';
  const token = signSessionToken({
    email,
    name: 'Initial Name',
    designation: 'Inspector',
    department: 'Water Supply Dept',
  });

  store.sessions.clear();
  store.userProfiles.delete(email);

  const restored = resolveSessionUser(token);
  assert.equal(restored?.email, email);
  assert.equal(restored?.name, 'Initial Name');

  // If profile was updated later, cold-start resolution uses saved profile
  store.sessions.clear();
  store.userProfiles.set(email, {
    email,
    name: 'Updated Name',
    designation: 'Chief Engineer',
    department: 'Water Supply Dept',
  });

  const restoredUpdated = resolveSessionUser(token);
  assert.equal(restoredUpdated?.name, 'Updated Name');
  assert.equal(restoredUpdated?.designation, 'Chief Engineer');

  store.sessions.clear();
  store.userProfiles.delete(email);
});
