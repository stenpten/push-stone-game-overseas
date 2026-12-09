import { createHash, randomBytes } from 'node:crypto';
import { safeEqualText, verifyPassword } from './auth.js';

export const ADMIN_SESSION_MAX_AGE_MS = 2 * 60 * 60 * 1000;
export const ADMIN_LOGIN_BODY_LIMIT_BYTES = 4 * 1024;
const ADMIN_USERNAME = process.env.ADMIN_USERNAME || 'admin';
const ADMIN_PASSWORD_HASH = process.env.ADMIN_PASSWORD_HASH || '';

export function validateAdminCredentials(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  const username = input.username ?? input.name;
  if (typeof username !== 'string' || typeof input.password !== 'string') return false;
  if (username.length > 128 || input.password.length > 256) return false;
  if (!ADMIN_PASSWORD_HASH) return false;
  return safeEqualText(username, ADMIN_USERNAME) && verifyPassword(input.password, ADMIN_PASSWORD_HASH);
}

export function createAdminToken() {
  return randomBytes(32).toString('base64url');
}

export function adminTokenHash(token) {
  return createHash('sha256').update(token).digest('hex');
}

export function requestAdminToken(request) {
  const authorization = request.headers.get('authorization') || '';
  const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(authorization);
  return match?.[1];
}

export function publicAdminUsers(users) {
  if (!Array.isArray(users)) return [];
  return users.map((user) => ({
    id: String(user.id),
    username: String(user.username ?? ''),
    password: typeof user.password_plain === 'string' ? user.password_plain : null,
    createdAt: typeof user.created_at === 'string' ? user.created_at : null,
  }));
}
