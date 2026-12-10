import { randomUUID } from 'node:crypto';
import { getStore } from '@edgeone/pages-blob';
import { normalizeRoomMetadata } from './modes/registry.js';
import { seed } from './seed.js';

const STATE_PREFIX = 'state/';
const INITIAL_KEY = 'state/000000000001.json';
const LATEST_KEY = 'state/latest.json';
const MAX_ATTEMPTS = 5;
export const NO_COMMIT = Symbol('NO_COMMIT');

export function dataStore() {
  return getStore({ name: 'push-stone-data', consistency: 'strong' });
}

export async function readLatestState(store = dataStore()) {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const pointer = await store.get(LATEST_KEY, { type: 'json', consistency: 'strong' });
    if (isLatestPointer(pointer)) {
      // A committed state may exist just beyond a pointer whose writer was interrupted.
      // Walk the immutable version chain instead of listing every state on the hot path.
      const current = await readForwardFrom(store, pointer.version);
      if (current) {
        if (current.version !== pointer.version) await writeLatestPointer(store, current);
        return current;
      }
    }

    // A missing/corrupt pointer (or one targeting a missing blob) is the exceptional
    // recovery path. Rebuild it from the highest immutable state version.
    const listing = await store.list({ prefix: STATE_PREFIX, consistency: 'strong' });
    const latestKey = listing.blobs.map((blob) => blob.key).filter(isStateKey).sort().at(-1);
    if (latestKey) {
      const state = await store.get(latestKey, { type: 'json', consistency: 'strong' });
      if (!state) continue;
      const version = versionFromKey(latestKey);
      const current = { key: latestKey, version, state };
      await writeLatestPointer(store, current);
      return current;
    }
    try {
      await store.setJSON(INITIAL_KEY, structuredClone(seed), { onlyIfNew: true });
    } catch (error) {
      const initialized = await store.get(INITIAL_KEY, { type: 'json', consistency: 'strong' });
      if (!initialized) throw error;
    }
    const initialized = await store.get(INITIAL_KEY, { type: 'json', consistency: 'strong' });
    if (initialized) await writeLatestPointer(store, { key: INITIAL_KEY, version: 1, state: initialized });
  }
  throw new Error('无法读取或初始化云端状态');
}

export async function mutateState(mutator, store = dataStore(), initialCurrent) {
  let current = initialCurrent;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    current ||= await readLatestState(store);
    const nextState = structuredClone(current.state);
    const result = await mutator(nextState, current);
    if (result === NO_COMMIT) return { state: current.state, result, key: current.key, version: current.version, committed: false };
    for (const room of Object.values(nextState.rooms ?? {})) normalizeRoomMetadata(room);
    const nextKey = stateKey(current.version + 1);
    const commitId = randomUUID();
    nextState.commitId = commitId;
    try {
      await store.setJSON(nextKey, nextState, { onlyIfNew: true });
      const committed = await store.get(nextKey, { type: 'json', consistency: 'strong' });
      if (committed?.commitId !== commitId) {
        current = undefined;
        continue;
      }
      const next = { state: committed, result, key: nextKey, version: current.version + 1 };
      await writeLatestPointer(store, next);
      return next;
    } catch (error) {
      const winner = await store.get(nextKey, { type: 'json', consistency: 'strong' });
      if (!winner) throw error;
      // Reuse the state discovered while resolving this collision. The next retry
      // can move directly to version + 1 without another pointer read or listing.
      current = { key: nextKey, version: current.version + 1, state: winner };
    }
  }
  throw new ConflictError('状态更新冲突，请重试');
}

export async function createSession(store, tokenHash, userId, expiresAt) {
  const key = `sessions/${tokenHash}.json`;
  await store.setJSON(key, { userId, expiresAt, createdAt: Date.now() }, { onlyIfNew: true });
  const session = await store.get(key, { type: 'json', consistency: 'strong' });
  if (!session || session.userId !== userId || session.expiresAt !== expiresAt) throw new ConflictError('会话创建冲突，请重试');
}

export async function readSession(store, tokenHash) {
  return store.get(`sessions/${tokenHash}.json`, { type: 'json', consistency: 'strong' });
}

export async function deleteSession(store, tokenHash) {
  await store.delete(`sessions/${tokenHash}.json`);
}

export async function clearPlayerSessions(store) {
  const listing = await store.list({ prefix: 'sessions/', consistency: 'strong' });
  await Promise.all(listing.blobs.map((blob) => store.delete(blob.key)));
}

export async function clearUserSessions(store, userId) {
  const listing = await store.list({ prefix: 'sessions/', consistency: 'strong' });
  const target = String(userId);
  const sessions = await Promise.all(listing.blobs.map(async (blob) => ({
    key: blob.key,
    session: await store.get(blob.key, { type: 'json', consistency: 'strong' }),
  })));
  await Promise.all(sessions
    .filter(({ session }) => session && String(session.userId) === target)
    .map(({ key }) => store.delete(key)));
}

export async function createAdminSession(store, tokenHash, expiresAt) {
  const key = `admin-sessions/${tokenHash}.json`;
  const session = { role: 'admin', expiresAt, createdAt: Date.now() };
  await store.setJSON(key, session, { onlyIfNew: true });
  const saved = await store.get(key, { type: 'json', consistency: 'strong' });
  if (saved?.role !== session.role || saved?.expiresAt !== expiresAt) throw new ConflictError('管理员会话创建冲突，请重试');
}

export async function readAdminSession(store, tokenHash) {
  return store.get(`admin-sessions/${tokenHash}.json`, { type: 'json', consistency: 'strong' });
}

export async function deleteAdminSession(store, tokenHash) {
  await store.delete(`admin-sessions/${tokenHash}.json`);
}

export async function readAdminLoginAttempt(store, identifierHash) {
  return store.get(`admin-login-attempts/${identifierHash}.json`, { type: 'json', consistency: 'strong' });
}

export async function writeAdminLoginAttempt(store, identifierHash, attempt) {
  await store.setJSON(`admin-login-attempts/${identifierHash}.json`, attempt);
}

export async function deleteAdminLoginAttempt(store, identifierHash) {
  await store.delete(`admin-login-attempts/${identifierHash}.json`);
}

export async function writeAdminAuditLog(store, entry) {
  const createdAt = Number.isSafeInteger(entry?.createdAt) ? entry.createdAt : Date.now();
  const id = randomUUID();
  await store.setJSON(`admin-audit/${createdAt}-${id}.json`, {
    id,
    createdAt,
    action: String(entry?.action ?? 'unknown'),
    roomId: entry?.roomId === undefined ? null : String(entry.roomId),
    metadata: entry?.metadata && typeof entry.metadata === 'object' && !Array.isArray(entry.metadata) ? entry.metadata : {},
  }, { onlyIfNew: true });
}

export class ConflictError extends Error {
  constructor(message) {
    super(message);
    this.status = 409;
  }
}

function stateKey(version) {
  return `${STATE_PREFIX}${String(version).padStart(12, '0')}.json`;
}

function isStateKey(key) {
  return /^state\/\d{12}\.json$/.test(key);
}

function isLatestPointer(value) {
  return value && Number.isSafeInteger(value.version) && value.version > 0 && value.key === stateKey(value.version);
}

async function readForwardFrom(store, version) {
  let current = null;
  let nextVersion = version;
  for (let step = 0; step <= MAX_ATTEMPTS; step += 1) {
    const key = stateKey(nextVersion);
    const state = await store.get(key, { type: 'json', consistency: 'strong' });
    if (!state) break;
    current = { key, version: nextVersion, state };
    nextVersion += 1;
  }
  return current;
}

async function writeLatestPointer(store, current) {
  const existing = await store.get(LATEST_KEY, { type: 'json', consistency: 'strong' });
  if (isLatestPointer(existing) && existing.version >= current.version) return;

  await store.setJSON(LATEST_KEY, { key: current.key, version: current.version, commitId: current.state?.commitId });

  // Blob has no compare-and-swap for pointer replacement. Detect a newer state that
  // raced this write and repair forward; never intentionally replace it with an
  // older pointer. Concurrent writers may still momentarily race, but every reader
  // follows immutable state versions and repairs the pointer to the newest observed.
  const newest = await readForwardFrom(store, current.version + 1);
  if (newest) await store.setJSON(LATEST_KEY, { key: newest.key, version: newest.version, commitId: newest.state?.commitId });
}

function versionFromKey(key) {
  return Number(key.slice(STATE_PREFIX.length, -'.json'.length));
}
