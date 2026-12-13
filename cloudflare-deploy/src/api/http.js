import { HttpError } from '../_shared/auth.js';

export async function bodyJSON(request, limitBytes = 64 * 1024, optional = false) {
  const contentLengthHeader = request.headers.get('content-length');
  const contentLength = contentLengthHeader === null ? 0 : Number(contentLengthHeader);
  if (!Number.isFinite(contentLength) || contentLength < 0 || contentLength > limitBytes) throw new HttpError(413, '请求体过大');
  let text;
  try {
    text = await request.text();
  } catch {
    throw new HttpError(400, '请求体必须是 JSON');
  }
  if (Buffer.byteLength(text, 'utf8') > limitBytes) throw new HttpError(413, '请求体过大');
  if (optional && text.trim() === '') return null;
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, '请求体必须是 JSON');
  }
}

export function requestRoomId(request) {
  return validRoomId(new URL(request.url).searchParams.get('roomId') || 'friends-table');
}

export function adminRoomIdFromPath(path) {
  const prefix = '/admin/rooms/';
  let encoded = path.slice(prefix.length);
  if (encoded.endsWith('/delete')) encoded = encoded.slice(0, -'/delete'.length);
  if (!encoded || encoded.includes('/')) throw new HttpError(400, '房间 ID 无效');
  let roomId;
  try {
    roomId = decodeURIComponent(encoded);
  } catch {
    throw new HttpError(400, '房间 ID 无效');
  }
  return validRoomId(roomId);
}

export function adminUserIdFromPath(path) {
  const prefix = '/admin/users/';
  const suffix = path.endsWith('/delete') ? '/delete' : path.endsWith('/password') ? '/password' : '';
  const encoded = suffix ? path.slice(prefix.length, path.length - suffix.length) : path.slice(prefix.length);
  if (!encoded || encoded.includes('/')) throw new HttpError(400, '用户 ID 无效');
  let userId;
  try {
    userId = decodeURIComponent(encoded);
  } catch {
    throw new HttpError(400, '用户 ID 无效');
  }
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(userId)) throw new HttpError(400, '用户 ID 无效');
  return userId;
}

export function validRoomId(value) {
  if (typeof value !== 'string' || !/^[a-z0-9-]{1,64}$/i.test(value)) throw new HttpError(400, '房间 ID 无效');
  return value;
}

export function normalizePath(pathname) {
  const stripped = pathname === '/api' ? '/' : pathname.startsWith('/api/') ? pathname.slice(4) : pathname;
  const normalized = stripped || '/';
  return normalized.length > 1 && normalized.endsWith('/') ? normalized.slice(0, -1) : normalized;
}

export function allowHeaders() {
  return {
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  };
}

export function json(value, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...allowHeaders(), ...extraHeaders },
  });
}
