import pg from "pg";
import type { SettingsRecord, SettingsStore } from "../plugins/types.js";

/** Opens a `postgres://` URL. TLS and other options go in the URL, for example `?sslmode=require`. */
export async function createPostgresStore(url: string): Promise<SettingsStore> {
  const pool = new pg.Pool({ connectionString: url, max: 5, connectionTimeoutMillis: 10_000 });
  // An idle connection can drop at any time. The pool replaces it, but an unhandled "error" event would crash Node.
  pool.on("error", () => {});
  await pool.query(`CREATE TABLE IF NOT EXISTS settings (
    scope TEXT NOT NULL,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    updated_by TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (scope, key)
  )`);

  return {
    async list(scope) {
      const { rows } = await pool.query<SettingsRecord>(
        `SELECT key, value, updated_by AS "updatedBy", updated_at AS "updatedAt" FROM settings WHERE scope = $1 ORDER BY key`,
        [scope],
      );
      return rows;
    },
    async set(scope, key, value, updatedBy) {
      await pool.query(
        `INSERT INTO settings (scope, key, value, updated_by, updated_at) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (scope, key) DO UPDATE SET
           value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
        [scope, key, value, updatedBy, new Date().toISOString()],
      );
    },
    async delete(scope, key) {
      await pool.query("DELETE FROM settings WHERE scope = $1 AND key = $2", [scope, key]);
    },
    close: () => pool.end(),
  };
}
