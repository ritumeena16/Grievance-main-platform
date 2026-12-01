import crypto from 'node:crypto';
import type { Request } from 'express';
import { store, type UserProfile } from './store';

export const DEFAULT_USER = {
  name: 'Aditya Mehta',
  designation: 'Administrative Officer',
  department: 'Municipal Corporation',
};

interface TokenPayload {
  email: string;
  name: string;
  designation: string;
  department: string;
  iat: number;
}

function getAuthSecret(): string {
  return (
    process.env.AUTH_SECRET?.trim() ||
    process.env.SESSION_SECRET?.trim() ||
    process.env.GEMINI_API_KEY?.trim() ||
    'grievance-intelligence-demo-auth-secret-v1'
  );
}

function signPayload(encodedPayload: string): string {
  return crypto
    .createHmac('sha256', getAuthSecret())
    .update(encodedPayload)
    .digest('base64url');
}

export function signSessionToken(user: UserProfile): string {
  const payload: TokenPayload = {
    email: user.email,
    name: user.name,
    designation: user.designation,
    department: user.department,
    iat: Date.now(),
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = signPayload(encodedPayload);
  return `${encodedPayload}.${signature}`;
}

export function verifySessionToken(token: string): UserProfile | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;

  const [encodedPayload, signature] = parts;
  if (!encodedPayload || !signature) return null;

  const expectedSig = signPayload(encodedPayload);
  const sigBuf = Buffer.from(signature, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8')) as Partial<TokenPayload>;
    if (typeof parsed.email !== 'string' || !parsed.email.trim()) {
      return null;
    }
    return {
      email: parsed.email.trim(),
      name: typeof parsed.name === 'string' && parsed.name.trim() ? parsed.name.trim() : DEFAULT_USER.name,
      designation:
        typeof parsed.designation === 'string' && parsed.designation.trim()
          ? parsed.designation.trim()
          : DEFAULT_USER.designation,
      department:
        typeof parsed.department === 'string' && parsed.department.trim()
          ? parsed.department.trim()
          : DEFAULT_USER.department,
    };
  } catch {
    return null;
  }
}

export function extractToken(req: Request): string | null {
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim() || null;
  }
  return null;
}

export function resolveSessionUser(token: string | null): UserProfile | null {
  if (!token) return null;

  const cached = store.sessions.get(token);
  if (cached) return cached;

  const verified = verifySessionToken(token);
  if (!verified) return null;

  const savedProfile = store.userProfiles.get(verified.email);
  const user = savedProfile ? { ...savedProfile } : verified;
  store.sessions.set(token, user);
  return user;
}
