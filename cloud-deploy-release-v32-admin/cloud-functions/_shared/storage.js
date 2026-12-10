import { randomUUID } from 'node:crypto';
import { getStore } from '@edgeone/pages-blob';
import { normalizeRoomMetadata } from './modes/registry.js';
import { seed } from './seed.js';

const STATE_PREFIX = 'state/';
const INITIAL_KEY = 'state/000000000001.json';
const LATEST_KEY = 'state/latest.json';
const MAX_ATTEMPTS = 5;
const MAX_CACHED_VERSIONS = 4;
const STRONG_JSON = { type: 'json', consistency: 'strong' };
const versionCaches = new WeakMap();
let defaultStore;
export const NO_COMMIT = Symbol('NO_COMMIT');

export function dataStore(store) {
  return store ?? (defaultStore ??= createManagedStore());
}

function createManagedStore() {
  const connect = () => ({ store: getStore({ name: 'push-stone-data', consistency: 'strong' }) });
  let active = connect();
  const managed = Object.fromEntries(['get', 'list', 'setJSON', 'delete'].map((method) => [method, (...args) => call(method, args)]));

  async function call(method, args, retry = true) {
    const connection = active;
    if (connection.warming) {
      await connection.warming;
      return call(method, args, retry);
    }

    const operation = (async () => {
      try {
        const value = await connection.store[method](...args);
        connection.ready = true;
        return value;
      } catch (error) {
        if (!retry || !isCredentialError(error)) throw error;
        if (active === connection) {
          active = connect();
          versionCaches.delete(managed);
        }
        return call(method, args, false);
      }
    })();
    // The SDK caches STS credentials but can request them twice during a cold parallel read.
    if (!connection.ready) {
      connection.warming = operation.then(() => {}, () => {}).finally(() => { connection.warming = undefined; });
    }
    return operation;
  }

  return managed;
}

function isCredentialError(error) {
  return error?.code === 'CREDENTIAL_ERROR' || (error?.code === 'COS_ERROR' &&
    /COS returned 401\b|ExpiredToken|InvalidToken|InvalidAccessKeyId|Token[ _-]?(?:is[ _-]?)?expired/i.test(error.message));
}

export async function readLatestState(store = dataStore(), { readOnly = false } = {}) {
  const current = await readLatestSnapshot(store, readOnly);
  return readOnly ? current : { ...current, state: structuredClone(current.state) };
}

async function readLatestSnapshot(store, readOnly = false) {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const pointer = await store.get(LATEST_KEY, STRONG_JSON);
    if (isLatestPointer(pointer)) {
      // A committed state may exist just beyond a pointer whose writer was interrupted.
      const [pointed, successor] = await Promise.all([
        readVersion(store, pointer.version), readVersion(store, pointer.version + 1),
      ]);
      if (pointed) {
        const current = successor ? await readForwardFrom(store, successor) : pointed;
        if (!readOnly && successor) await writeLatestPointer(store, current, pointer);
        return current;
      }
    }

    // A missing/corrupt pointer (or one targeting a missing blob) is the exceptional
    // recovery path. Rebuild it from the highest immutable state version.
    const latestKey = await findLatestVersionKey(store);
    if (latestKey) {
      const current = await readVersion(store, versionFromKey(latestKey));
      if (!current) continue;
      if (!readOnly) await writeLatestPointer(store, current, pointer);
      return current;
    }
    // Authentication can read in parallel without initializing Blob for invalid sessions.
    if (readOnly) return emptySnapshot;
    try {
      await store.setJSON(INITIAL_KEY, seed, { onlyIfNew: true });
    } catch (error) {
      if (!await readVersion(store, 1)) throw error;
    }
    const initialized = await readVersion(store, 1);
    if (initialized) await writeLatestPointer(store, initialized, pointer);
  }
  throw new Error('无法读取或初始化云端状态');
}

export async function mutateState(mutator, store = dataStore(), initialCurrent) {
  let current = initialCurrent;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    current ||= await readLatestSnapshot(store);
    const nextState = structuredClone(current.state);
    const result = await mutator(nextState, current);
    if (result === NO_COMMIT) return { ...current, state: structuredClone(current.state), result, committed: false };
    for (const room of Object.values(nextState.rooms ?? {})) normalizeRoomMetadata(room);
    const version = current.version + 1;
    const nextKey = stateKey(version);
    const commitId = randomUUID();
    nextState.commitId = commitId;
    let writeError;
    try {
      await store.setJSON(nextKey, nextState, { onlyIfNew: true });
    } catch (error) {
      writeError = error;
    }

    const committedRead = readVersion(store, version);
    // A fresh pointer check protects against racing publishers. Run it alongside
    // commit confirmation, and skip it on ordinary conditional-write collisions.
    const pointerRead = writeError?.code === 'PRECONDITION_FAILED' ? null : store.get(LATEST_KEY, STRONG_JSON)
      .then((pointer) => ({ pointer }), (error) => ({ error }));
    const committed = await committedRead;
    if (!committed && writeError) throw writeError;
    if (committed?.state.commitId !== commitId) {
      current = committed;
      continue;
    }

    try {
      const publication = await (pointerRead ?? store.get(LATEST_KEY, STRONG_JSON).then((pointer) => ({ pointer })));
      if (publication.error) throw publication.error;
      await writeLatestPointer(store, committed, publication.pointer);
    } catch (error) {
      // The immutable write is already confirmed. Readers can recover a stale pointer.
      console.error('Unable to publish Blob state pointer', error);
    }
    return { ...committed, state: structuredClone(committed.state), result };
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

function freezeJSON(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freezeJSON(child);
  }
  return value;
}

const emptySnapshot = Object.freeze({ key: INITIAL_KEY, version: 1, state: freezeJSON(structuredClone(seed)) });

async function readVersion(store, version) {
  let cache = versionCaches.get(store);
  if (!cache) versionCaches.set(store, cache = new Map());
  const cached = cache.get(version);
  if (cached) return cached;

  const key = stateKey(version);
  const state = await store.get(key, STRONG_JSON);
  if (!state) return null;
  const current = Object.freeze({ key, version, state: freezeJSON(state) });
  cache.set(version, current);
  if (cache.size > MAX_CACHED_VERSIONS) cache.delete(Math.min(...cache.keys()));
  return current;
}

async function readForwardFrom(store, current) {
  for (let step = 0; step < MAX_ATTEMPTS; step += 1) {
    const next = await readVersion(store, current.version + 1);
    if (!next) return current;
    current = next;
  }
  // A reader may encounter many successful commits whose pointer writes failed.
  // Keep the normal probe bounded without returning a permanently stale snapshot.
  const latestKey = await findLatestVersionKey(store);
  if (latestKey && latestKey > current.key) return await readVersion(store, versionFromKey(latestKey)) ?? current;
  return current;
}

async function findLatestVersionKey(store) {
  const { blobs } = await store.list({ prefix: STATE_PREFIX, consistency: 'strong' });
  return blobs.reduce((latest, { key }) => isStateKey(key) && (!latest || key > latest) ? key : latest, null);
}

async function writeLatestPointer(store, current, existing) {
  if (isLatestPointer(existing) && existing.version >= current.version) return;
  // Blob has no compare-and-swap for pointer replacement. Detect a newer state that
  // raced this write and repair forward. Readers can always follow the immutable chain.
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    await store.setJSON(LATEST_KEY, { key: current.key, version: current.version, commitId: current.state.commitId });
    const successor = await readVersion(store, current.version + 1);
    if (!successor) return;
    current = await readForwardFrom(store, successor);
  }
}

function versionFromKey(key) {
  return Number(key.slice(STATE_PREFIX.length, -'.json'.length));
}
