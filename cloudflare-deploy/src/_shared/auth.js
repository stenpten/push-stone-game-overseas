import { createHash, randomBytes, scrypt, scryptSync, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

export const SESSION_COOKIE = 'push_stone_session';
export const SESSION_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const usernamePattern = /^[\p{Script=Han}A-Za-z0-9_-]+$/u;
const derivePassword = promisify(scrypt);

export function validateUsername(rawName) {
  if (typeof rawName !== 'string') throw new HttpError(400, '请输入账号名称');
  const username = rawName.trim();
  if (username.length < 2) throw new HttpError(400, '账号名称至少 2 个字符');
  if (username.length > 20) throw new HttpError(400, '账号名称最多 20 个字符');
  if (!usernamePattern.test(username)) throw new HttpError(400, '账号名称只能包含中文、字母、数字、下划线或短横线');
  return username;
}

export function validateCredentials(body, requireInvite = false) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, '参数错误');
  const username = validateUsername(body.name ?? body.username);
  if (typeof body.password !== 'string' || body.password.length < 8) throw new HttpError(400, '密码至少 8 个字符');
  if (body.password.length > 128) throw new HttpError(400, '密码最长 128 个字符');
  if (requireInvite && body.confirmPassword !== undefined && body.confirmPassword !== body.password) {
    throw new HttpError(400, '两次输入的密码不一致');
  }
  if (requireInvite && (typeof body.inviteCode !== 'string' || !body.inviteCode.trim())) throw new HttpError(400, '请输入初始码');
  return { username, password: body.password, inviteCode: requireInvite ? body.inviteCode.trim() : undefined };
}

const PBKDF2_ITERATIONS = 100000;
const PBKDF2_KEY_BITS = 256;

async function derivePbkdf2(password, saltBytes, iterations = PBKDF2_ITERATIONS) {
  const keyMaterial = await globalThis.crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const bits = await globalThis.crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: saltBytes, iterations, hash: 'SHA-256' },
    keyMaterial,
    PBKDF2_KEY_BITS,
  );
  return Buffer.from(bits);
}

export async function hashPasswordAsync(password) {
  const salt = randomBytes(16);
  const derived = await derivePbkdf2(password, salt, PBKDF2_ITERATIONS);
  return `pbkdf2:${PBKDF2_ITERATIONS}:${salt.toString('hex')}:${derived.toString('hex')}`;
}

export function hashPassword(password) {
  const salt = randomBytes(16);
  const derived = scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `scrypt:16384:8:1:${salt.toString('hex')}:${derived.toString('hex')}`;
}

export function verifyPassword(password, stored) {
  try {
    const { expected, salt, options } = passwordParameters(stored);
    return timingSafeEqual(expected, scryptSync(password, salt, expected.length, options));
  } catch {
    return false;
  }
}

export async function verifyPasswordAsync(password, stored) {
  try {
    if (typeof stored !== 'string') return false;
    if (stored.startsWith('pbkdf2:')) {
      const [, iterText, saltHex, hashHex] = stored.split(':');
      const iterations = Number(iterText);
      if (!Number.isInteger(iterations) || iterations < 10000 || iterations > 600000) return false;
      if (!/^(?:[\da-f]{2})+$/i.test(saltHex ?? '') || !/^(?:[\da-f]{2})+$/i.test(hashHex ?? '')) return false;
      const expected = Buffer.from(hashHex, 'hex');
      const actual = await derivePbkdf2(password, Buffer.from(saltHex, 'hex'), iterations);
      return expected.length === actual.length && timingSafeEqual(expected, actual);
    }
    const { expected, salt, options } = passwordParameters(stored);
    return timingSafeEqual(expected, await derivePassword(password, salt, expected.length, options));
  } catch {
    return false;
  }
}

function passwordParameters(stored) {
  const [algorithm, nText, rText, pText, saltHex, hashHex] = stored.split(':');
  if (algorithm !== 'scrypt' || !nText || !rText || !pText || !/^(?:[\da-f]{2})+$/i.test(saltHex ?? '') ||
      !/^(?:[\da-f]{2})+$/i.test(hashHex ?? '')) throw new Error('Invalid password hash');
  return {
    expected: Buffer.from(hashHex, 'hex'), salt: Buffer.from(saltHex, 'hex'),
    options: { N: Number(nText), r: Number(rText), p: Number(pText), maxmem: 64 * 1024 * 1024 },
  };
}

export function tokenHash(token) {
  return createHash('sha256').update(token).digest('hex');
}

export function createToken() {
  return randomBytes(32).toString('base64url');
}

export function requestToken(request) {
  const authorization = request.headers.get('authorization');
  if (authorization?.startsWith('Bearer ')) return authorization.slice(7).trim() || undefined;
  const cookies = parseCookies(request.headers.get('cookie'));
  return cookies[SESSION_COOKIE];
}

export function sessionCookie(token) {
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Max-Age=${Math.floor(SESSION_MAX_AGE_MS / 1000)}; Path=/; HttpOnly; Secure; SameSite=Lax`;
}

export function clearSessionCookie() {
  return `${SESSION_COOKIE}=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax`;
}

export function publicUser(user) {
  return { id: String(user.id), name: user.username, beans: user.balance };
}

export function safeEqualText(left, right) {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function parseCookies(header) {
  const result = {};
  if (!header) return result;
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0) continue;
    const key = part.slice(0, separator).trim();
    if (!key) continue;
    const value = part.slice(separator + 1).trim();
    try { result[key] = decodeURIComponent(value); } catch { result[key] = value; }
  }
  return result;
}
