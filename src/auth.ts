import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import type { GameDatabase, SessionUser, UserRow } from './db.js';

export const SESSION_COOKIE = 'push_stone_session';
const SESSION_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

declare global {
  namespace Express {
    interface Request { user?: SessionUser; sessionToken?: string }
  }
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  // scrypt 是内存硬密码 KDF；服务端从不保存或记录明文密码。
  const derived = scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt:16384:8:1:${salt.toString('hex')}:${derived.toString('hex')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  try {
    const [algorithm, nText, rText, pText, saltHex, hashHex] = stored.split(':');
    if (algorithm !== 'scrypt' || !nText || !rText || !pText || !saltHex || !hashHex) return false;
    const expected = Buffer.from(hashHex, 'hex');
    const actual = scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length, {
      N: Number(nText), r: Number(rText), p: Number(pText), maxmem: 64 * 1024 * 1024,
    });
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

export function tokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function createSession(db: GameDatabase, userId: number): string {
  const token = randomBytes(32).toString('base64url');
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now());
  db.prepare('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES (?,?,?)')
    .run(tokenHash(token), userId, Date.now() + SESSION_MAX_AGE_MS);
  return token;
}

export function revokeSession(db: GameDatabase, token: string): void {
  db.prepare('DELETE FROM sessions WHERE token_hash=?').run(tokenHash(token));
}

export function findSessionUser(db: GameDatabase, token: string): SessionUser | undefined {
  return db.prepare(`SELECT u.id,u.username,u.balance FROM sessions s JOIN users u ON u.id=s.user_id
    WHERE s.token_hash=? AND s.expires_at>?`).get(tokenHash(token), Date.now()) as SessionUser | undefined;
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  if (!cookieHeader) return {};
  const result: Record<string, string> = {};
  for (const part of cookieHeader.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0) continue;
    const key = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (!key) continue;
    try { result[key] = decodeURIComponent(value); } catch { result[key] = value; }
  }
  return result;
}

export function getRequestToken(request: Pick<Request, 'headers'>): string | undefined {
  const cookieToken = parseCookies(request.headers.cookie)[SESSION_COOKIE];
  if (cookieToken) return cookieToken;
  const header = request.headers.authorization;
  return header?.startsWith('Bearer ') ? header.slice(7).trim() || undefined : undefined;
}

export function sessionCookieOptions(request?: Request) {
  const secure = process.env.COOKIE_SECURE === 'true' || (process.env.COOKIE_SECURE !== 'false' && (process.env.NODE_ENV === 'production' || request?.secure));
  return { httpOnly: true, secure, sameSite: 'lax' as const, path: '/', maxAge: SESSION_MAX_AGE_MS };
}

export function authMiddleware(db: GameDatabase) {
  return (req: Request, res: Response, next: NextFunction) => {
    const token = getRequestToken(req);
    if (!token) return res.status(401).json({ error: '请先登录' });
    const user = findSessionUser(db, token);
    if (!user) return res.status(401).json({ error: '登录已失效，请重新登录' });
    req.user = user;
    req.sessionToken = token;
    next();
  };
}

export function publicUser(user: UserRow | SessionUser) {
  return { id: String(user.id), name: user.username, beans: user.balance };
}
