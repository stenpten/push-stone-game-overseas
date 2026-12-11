function escapeLike(prefix) {
  return prefix.replace(/[\\%_]/g, (char) => `\\${char}`);
}

export function createD1Store(db) {
  if (!db) throw new Error('Cloudflare D1 binding DB 未配置');

  return {
    async get(key) {
      const row = await db.prepare('SELECT value FROM kv_store WHERE key = ?').bind(key).first();
      if (!row || typeof row.value !== 'string') return null;
      return JSON.parse(row.value);
    },

    async setJSON(key, value, options = {}) {
      const serialized = JSON.stringify(value);
      const now = Date.now();
      if (options?.onlyIfNew) {
        const result = await db
          .prepare('INSERT OR IGNORE INTO kv_store (key, value, updated_at) VALUES (?, ?, ?)')
          .bind(key, serialized, now)
          .run();
        if (!result?.meta?.changes) {
          const error = new Error(`Key already exists: ${key}`);
          error.code = 'PRECONDITION_FAILED';
          throw error;
        }
        return;
      }
      await db
        .prepare(
          'INSERT INTO kv_store (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
        )
        .bind(key, serialized, now)
        .run();
    },

    async list({ prefix = '' } = {}) {
      const pattern = `${escapeLike(prefix)}%`;
      const result = await db
        .prepare("SELECT key FROM kv_store WHERE key LIKE ? ESCAPE '\\' ORDER BY key ASC")
        .bind(pattern)
        .all();
      const rows = Array.isArray(result?.results) ? result.results : [];
      return { blobs: rows.map((row) => ({ key: row.key })) };
    },

    async delete(key) {
      await db.prepare('DELETE FROM kv_store WHERE key = ?').bind(key).run();
    },

    async pruneOldStates(minKeyToKeep) {
      await db
        .prepare("DELETE FROM kv_store WHERE key >= 'state/0' AND key < ? AND key != 'state/latest.json'")
        .bind(minKeyToKeep)
        .run();
    },
  };
}
