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
