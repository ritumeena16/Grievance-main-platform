import type { Request, Response } from 'express';
import { createApiApp } from '../server/app';

const app = createApiApp();

export default function handler(req: Request, res: Response) {
  const rawUrl = req.url || '/';

  // Normalize path if Vercel's router passes segments via query or omits /api
  if (rawUrl === '/api' || rawUrl === '/' || rawUrl.startsWith('/?')) {
    const reqQuery = (req as Request & { query?: Record<string, unknown> }).query;
    const qPath = reqQuery?.path;
    const segments = Array.isArray(qPath)
      ? qPath.map(String)
      : typeof qPath === 'string' && qPath.trim()
        ? [qPath]
        : [];
    if (segments.length > 0) {
      const qsIdx = rawUrl.indexOf('?');
      const qs = qsIdx >= 0 ? rawUrl.slice(qsIdx) : '';
      req.url = `/api/${segments.join('/')}${qs}`;
    }
  } else if (!rawUrl.startsWith('/api')) {
    req.url = `/api${rawUrl.startsWith('/') ? '' : '/'}${rawUrl}`;
  }

  return app(req, res);
}
