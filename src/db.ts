import Database from 'better-sqlite3';
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export interface UserRow {
  id: number;
  username: string;
  password_hash: string;
  balance: number;
  created_at: string;
}

export interface SessionUser {
  id: number;
  username: string;
  balance: number;
}

export interface InviteCodeInfo {
  code: string;
  generated: boolean;
  source: 'environment' | 'database' | 'generated';
}

const inviteCodeInfo = new WeakMap<Database.Database, InviteCodeInfo>();
const databasePaths = new WeakMap<Database.Database, string>();

function generateInviteCode(): string {
  // 去掉容易混淆的 0/O/1/I；邀请码仅保存在服务端和本机数据库中。
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = randomBytes(10);
  let body = '';
  for (let index = 0; index < bytes.length; index += 1) body += alphabet[bytes[index]! % alphabet.length];
  return `PS-${body.slice(0, 5)}-${body.slice(5)}`;
}

function initialiseInviteCode(db: Database.Database): InviteCodeInfo {
  const configured = process.env.INVITE_CODE?.trim();
  const existing = db.prepare("SELECT value FROM app_config WHERE key='invite_code'").get() as { value: string } | undefined;

  if (configured) {
    db.prepare("INSERT INTO app_config(key,value) VALUES ('invite_code',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(configured);
    return { code: configured, generated: false, source: 'environment' };
  }
  if (existing?.value) return { code: existing.value, generated: false, source: 'database' };

  const code = generateInviteCode();
  db.prepare("INSERT INTO app_config(key,value) VALUES ('invite_code',?)").run(code);
  return { code, generated: true, source: 'generated' };
}

export function createDatabase(path = process.env.DB_PATH ?? './data/push-stone.sqlite') {
  const fullPath = path === ':memory:' ? path : resolve(path);
  if (fullPath !== ':memory:') mkdirSync(dirname(fullPath), { recursive: true });
  const db = new Database(fullPath);
  databasePaths.set(db, fullPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.exec(`
    CREATE TABLE IF NOT EXISTS app_config (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      balance INTEGER NOT NULL CHECK(balance >= 0),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS sessions_user_id_idx ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS sessions_expiry_idx ON sessions(expires_at);
    CREATE TABLE IF NOT EXISTS rooms (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'active',
      owner_user_id INTEGER REFERENCES users(id),
      name TEXT NOT NULL DEFAULT '推大十好友局',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    INSERT OR IGNORE INTO rooms(id,slug,status) VALUES (1,'friends-table','active');
    CREATE TABLE IF NOT EXISTS games (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      room_id INTEGER NOT NULL DEFAULT 1 REFERENCES rooms(id),
      round_no INTEGER NOT NULL DEFAULT 1,
      state_json TEXT NOT NULL,
      status TEXT NOT NULL,
      banker_user_id INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS games_active_idx ON games(room_id,status,id);
    CREATE TABLE IF NOT EXISTS room_requests (
      id INTEGER PRIMARY KEY,
      room_id INTEGER NOT NULL REFERENCES rooms(id),
      request_key TEXT NOT NULL,
      UNIQUE(room_id,request_key)
    );
    CREATE INDEX IF NOT EXISTS room_requests_recent_idx ON room_requests(room_id,id);
    CREATE TABLE IF NOT EXISTS bets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      game_id INTEGER NOT NULL REFERENCES games(id),
      user_id INTEGER NOT NULL REFERENCES users(id),
      gate TEXT NOT NULL CHECK(gate IN ('tian','chu','mo')),
      amount INTEGER NOT NULL CHECK(amount > 0),
      settled INTEGER NOT NULL DEFAULT 0 CHECK(settled IN (0,1)),
      result TEXT,
      net INTEGER,
      UNIQUE(game_id, user_id, gate)
    );
    CREATE TABLE IF NOT EXISTS ledger (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      game_id INTEGER REFERENCES games(id),
      type TEXT NOT NULL,
      amount INTEGER NOT NULL,
      balance_after INTEGER NOT NULL,
      detail_json TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS ledger_user_idx ON ledger(user_id,id);
    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      game_id INTEGER REFERENCES games(id),
      user_id INTEGER REFERENCES users(id),
      event TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS audit_game_idx ON audit_logs(game_id,id);
  `);

  ensureColumn(db, 'rooms', 'owner_user_id', 'INTEGER REFERENCES users(id)');
  ensureColumn(db, 'rooms', 'name', "TEXT NOT NULL DEFAULT '推大十好友局'");
  ensureColumn(db, 'rooms', 'game_type', "TEXT NOT NULL DEFAULT 'push_stone'");
  ensureColumn(db, 'rooms', 'config_json', "TEXT NOT NULL DEFAULT '{}'");
  ensureColumn(db, 'rooms', 'last_online_at', 'INTEGER');
  db.prepare("UPDATE rooms SET name='推大十好友局' WHERE name='朋友牌桌'").run();

  inviteCodeInfo.set(db, initialiseInviteCode(db));
  return db;
}

function ensureColumn(db: Database.Database, table: string, column: string, definition: string): void {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!columns.some((candidate) => candidate.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}

export type GameDatabase = ReturnType<typeof createDatabase>;

export function getInviteCodeInfo(db: GameDatabase): InviteCodeInfo {
  const info = inviteCodeInfo.get(db);
  if (!info) throw new Error('数据库尚未初始化邀请码');
  return info;
}

export function getDatabasePath(db: GameDatabase): string {
  return databasePaths.get(db) ?? ':unknown:';
}

export function audit(db: GameDatabase, event: string, payload: unknown, gameId?: number, userId?: number): void {
  db.prepare('INSERT INTO audit_logs(game_id,user_id,event,payload_json) VALUES (?,?,?,?)')
    .run(gameId ?? null, userId ?? null, event, JSON.stringify(payload));
}
