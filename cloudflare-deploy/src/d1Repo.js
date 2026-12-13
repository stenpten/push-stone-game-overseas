import { createD1Store } from './d1Store.js';
import { readLatestState } from './_shared/storage.js';
import { createBlankState } from './_shared/seed.js';
import { ensureRooms, listRooms } from './_shared/roomManager.js';
import { publicAdminRooms } from './_shared/adminRooms.js';

// Kept in sync with schema.sql (checked by the SQLite integration tests).
export const schema = `
CREATE TABLE IF NOT EXISTS kv_store (
  key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS app_meta (
  key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL, password_plain TEXT, balance INTEGER NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expire ON sessions(expires_at);
CREATE TABLE IF NOT EXISTS admin_sessions (
  token_hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS admin_login_attempts (
  identifier_hash TEXT PRIMARY KEY, failures INTEGER NOT NULL, window_started_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS admin_audit (
  id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, action TEXT NOT NULL, room_id TEXT, metadata_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS room_index (
  room_id TEXT PRIMARY KEY, name TEXT NOT NULL, game_type TEXT NOT NULL, owner_id INTEGER,
  status TEXT NOT NULL, config_json TEXT NOT NULL, summary_json TEXT NOT NULL,
  created_at INTEGER NOT NULL, last_online_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_room_idle ON room_index(last_online_at);
CREATE INDEX IF NOT EXISTS idx_room_owner ON room_index(owner_id, status);
CREATE TABLE IF NOT EXISTS settlement_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT, dedup_key TEXT NOT NULL UNIQUE, room_id TEXT NOT NULL,
  game_id INTEGER NOT NULL, round INTEGER NOT NULL, user_id INTEGER NOT NULL, game_type TEXT NOT NULL,
  type TEXT NOT NULL, amount INTEGER NOT NULL, balance_after INTEGER, detail_json TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ledger_room ON settlement_ledger(room_id, game_id, round);
`;

export const sql = (db, query, ...values) => db.prepare(query).bind(...values);
export const first = (db, query, ...values) => sql(db, query, ...values).first();
export const all = async (db, query, ...values) => (await sql(db, query, ...values).all()).results;
export const run = (db, query, ...values) => sql(db, query, ...values).run();

export async function meta(db, key) {
  return (await first(db, 'SELECT value FROM app_meta WHERE key=?', key))?.value;
}

export function setMeta(db, key, value) {
  return sql(db, 'INSERT OR REPLACE INTO app_meta(key,value,updated_at) VALUES(?,?,?)', key, String(value), Date.now());
}

export async function allocate(db, ...keys) {
  const result = await db.batch(keys.map(key => sql(db,
    'UPDATE app_meta SET value=value+1, updated_at=? WHERE key=? RETURNING value-1 AS id', Date.now(), key)));
  return result.map(row => row.results[0].id);
}

export function summaryFor(game, legacyKey) {
  const root = { schemaVersion: 2, rooms: { [game.roomId]: structuredClone(game) }, users: [] };
  const members = Object.values(game.players).filter(p => !p.left)
    .map(({ userId, connected, lastSeen }) => ({ userId, connected, lastSeen }));
  return {
    lobby: listRooms(root)[0], admin: publicAdminRooms(root)[0], members,
    version: game.roomVersion ?? 0, legacyKey,
  };
}

const columns = 'room_id,name,game_type,owner_id,status,config_json,summary_json,created_at,last_online_at,updated_at';
function indexValues(game, legacyKey) {
  const created = game.createdAt ?? Date.now();
  const last = game.lastOnlineAt ?? Math.max(created, ...Object.values(game.players).map(p => p.lastSeen ?? 0));
  return [game.roomId, game.name, game.gameType, game.ownerId ?? null, 'open', JSON.stringify(game.config),
    JSON.stringify(summaryFor(game, legacyKey)), created, last, Date.now()];
}

export function reserveRoom(db, game) {
  // Check and claim in one SQLite statement, including simultaneous creates from two tabs.
  return run(db, `INSERT INTO room_index(${columns}) SELECT ?,?,?,?,?,?,?,?,?,?
    WHERE NOT EXISTS(SELECT 1 FROM room_index WHERE owner_id=? AND status='open')`,
    ...indexValues(game), game.ownerId);
}

export function updateIndex(db, game) {
  if (game.status === 'dissolved') return run(db, 'DELETE FROM room_index WHERE room_id=?', game.roomId);
  // UPDATE only. A delayed archive must never recreate a deleted room.
  return run(db, `UPDATE room_index SET owner_id=?,summary_json=?,last_online_at=?,updated_at=?
    WHERE room_id=? AND coalesce(json_extract(summary_json,'$.version'),0) <= ?`,
    game.ownerId ?? null, JSON.stringify(summaryFor(game)), game.lastOnlineAt, Date.now(), game.roomId, game.roomVersion);
}

export async function legacyRoom(db, roomId) {
  const row = await first(db, `SELECT k.value FROM room_index r JOIN kv_store k
    ON k.key=json_extract(r.summary_json,'$.legacyKey') WHERE r.room_id=? AND r.status='open'`, roomId);
  if (!row) return;
  const root = JSON.parse(row.value);
  ensureRooms(root);
  const game = root.rooms[roomId];
  if (!game || game.status === 'dissolved' || game.phase === 'dissolved') return;
  game.processedRequests = Object.fromEntries(Object.entries(root.processedRequests ?? {})
    .filter(([key]) => key.startsWith('room:' + roomId + ':') || !key.startsWith('room:')).slice(-200));
  if (game.gameType === 'push_stone') {
    game.stats = root.ledgerSummary?.[roomId] ?? {};
    const entries = root.ledger.filter(e => (e.roomId ?? 'friends-table') === roomId);
    accumulate(game, entries);
    if (game.balanceMode === 'global-v1') {
      game.globalBalances = Object.fromEntries(root.users.filter(u => game.players[u.id]).map(u => [u.id, u.balance]));
    }
    if (!game.phaseDeadline && game.phase === 'betting' && game.bets.length) game.phaseDeadline = Date.now() + 60000;
    if (!game.phaseDeadline && ['cutting', 'gate_selection', 'banker_play'].includes(game.phase)) {
      game.phaseDeadline = Date.now() + (game.phase === 'cutting' ? 15000 : 30000);
    }
  }
  if (game.gameType === 'niuniu' && game.lastRound && game.bankerId) game.lastRound.bankerId ??= game.bankerId;
  if (game.gameType === 'zhajinhua' && game.lastRound) {
    const round = game.lastRound;
    round.actions.forEach((event, i) => event.actionId ??= i + 1);
    round.actionSeq ??= round.actions.at(-1)?.actionId ?? 0;
  }
  return game;
}

// Compact push-stone totals are enough to render the table without retaining transactions.
export function accumulate(game, entries) {
  const stats = game.stats ??= {};
  const users = stats.users ??= {};
  function count(target, gameId) {
    if (target.gameIds) {
      target.roundCount = new Set(target.gameIds).size;
      target.lastGame = target.gameIds.at(-1);
      delete target.gameIds;
    }
    if (target.lastGame !== gameId) {
      target.roundCount = (target.roundCount ?? 0) + 1;
      target.lastGame = gameId;
    }
  }
  for (const entry of entries) {
    const user = users[entry.userId] ??= { net: 0, totalBet: 0 };
    if (entry.type !== 'refill_principal') user.net += entry.amount;
    if (entry.type === 'bet_locked') user.totalBet += Math.abs(entry.amount);
    count(user, entry.gameId);
    if (entry.type !== 'bet_locked' && entry.type !== 'refill_principal') count(stats, entry.gameId);
  }
}

export async function archiveLedger(db, entries) {
  if (!entries.length) return;
  const statements = [sql(db, `INSERT OR IGNORE INTO settlement_ledger
    (dedup_key,room_id,game_id,round,user_id,game_type,type,amount,balance_after,detail_json,created_at)
    SELECT value->>'$.key',value->>'$.roomId',value->>'$.gameId',value->>'$.round',value->>'$.userId',
      value->>'$.gameType',value->>'$.type',value->>'$.amount',value->>'$.balanceAfter',value->'$.detail',value->>'$.createdAt'
    FROM json_each(?)`, JSON.stringify(entries))];
  // The legacy friends-table is the only mode that still uses account balances.
  for (const e of entries.filter(e => e.balanceScope === 'global-v1')) {
    statements.unshift(sql(db, `UPDATE users SET balance=balance+? WHERE id=?
      AND NOT EXISTS(SELECT 1 FROM settlement_ledger WHERE dedup_key=?)`, e.amount, e.userId, e.key));
  }
  await db.batch(statements);
}

const initialized = new WeakMap();
export function ensureMigratedFromKv(db, env = {}) {
  if (!initialized.has(db)) initialized.set(db, migrate(db, env).catch(error => {
    initialized.delete(db);
    throw error;
  }));
  return initialized.get(db);
}

async function migrate(db, env) {
  const exists = await first(db, "SELECT 1 FROM sqlite_master WHERE type='table' AND name='app_meta'");
  if (exists && await meta(db, 'migrated_from_kv_v1') === '1') return;
  await db.batch(schema.split(';').filter(s => s.trim()).map(s => sql(db, s.trim())));
  const store = createD1Store(db);
  const snapshot = await readLatestState(store, { readOnly: true });
  const present = await first(db, 'SELECT 1 FROM kv_store WHERE key=?', snapshot.key);
  const state = present ? structuredClone(snapshot.state) : createBlankState(env.INVITE_CODE || '520saima');
  const now = Date.now();
  const next = {
    invite_code: state.inviteCode ?? env.INVITE_CODE ?? '520saima',
    next_user_id: state.nextUserId ?? Math.max(0, ...state.users.map(u => u.id)) + 1,
    next_room_id: state.nextRoomId ?? 1, next_game_id: state.nextGameId ?? (state.game?.id ?? 0) + 1,
  };
  ensureRooms(state);
  // Every statement is guarded inside the same D1 batch. A second cold isolate
  // cannot replay a deleted account/session even if it read the old marker.
  const guard = "NOT EXISTS(SELECT 1 FROM app_meta WHERE key='migrated_from_kv_v1' AND value='1')";
  const batch = [];
  const insert = (query, ...args) => batch.push(sql(db, query + ' AND ' + guard, ...args));
  insert(`INSERT INTO users(id,username,password_hash,password_plain,balance,created_at)
    SELECT u.value->>'$.id',u.value->>'$.username',u.value->>'$.password_hash',u.value->>'$.password_plain',
      u.value->>'$.balance',u.value->>'$.created_at'
    FROM kv_store k,json_each(k.value,'$.users') u WHERE k.key=?`, snapshot.key);
  for (const [key, value] of Object.entries(next)) {
    insert('INSERT OR REPLACE INTO app_meta SELECT ?,?,? WHERE 1', key, String(value), now);
  }
  insert(`INSERT INTO sessions SELECT substr(key,10,length(key)-14),value->>'$.userId',value->>'$.expiresAt',
    coalesce(value->>'$.createdAt',updated_at) FROM kv_store WHERE key GLOB 'sessions/*.json' AND value->>'$.expiresAt'>?`, now);
  insert(`INSERT INTO admin_sessions SELECT substr(key,16,length(key)-20),value->>'$.expiresAt',
    coalesce(value->>'$.createdAt',updated_at) FROM kv_store WHERE key GLOB 'admin-sessions/*.json'
    AND value->>'$.role'='admin' AND value->>'$.expiresAt'>?`, now);
  insert(`INSERT INTO settlement_ledger
    (dedup_key,room_id,game_id,round,user_id,game_type,type,amount,balance_after,detail_json,created_at)
    SELECT 'legacy:'||l.key,coalesce(l.value->>'$.roomId','friends-table'),l.value->>'$.gameId',
      coalesce(l.value->>'$.detail.round',1),l.value->>'$.userId',
      CASE WHEN l.value->>'$.type'='zhajinhua_settlement' THEN 'zhajinhua' ELSE 'push_stone' END,
      l.value->>'$.type',l.value->>'$.amount',l.value->>'$.balanceAfter',coalesce(l.value->'$.detail','{}'),l.value->>'$.createdAt'
    FROM kv_store k,json_each(k.value,'$.ledger') l WHERE k.key=?`, snapshot.key);
  const rows = Object.values(state.rooms).filter(g => g.status !== 'dissolved' && g.phase !== 'dissolved')
    .map(game => indexValues(game, snapshot.key));
  if (rows.length) insert(`INSERT INTO room_index(${columns})
    SELECT ${Array.from({ length: 10 }, (_, i) => "value->>'$[" + i + "]'").join(',')} FROM json_each(?) WHERE 1`, JSON.stringify(rows));
  batch.push(setMeta(db, 'migrated_from_kv_v1', '1'));
  await db.batch(batch);
}
