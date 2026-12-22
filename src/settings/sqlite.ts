import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { SettingsRecord, SettingsStore } from "../plugins/types.js";

/** Opens `sqlite:<path>`, creating the file and its folder when needed. `sqlite::memory:` works for tests. */
export async function createSqliteStore(url: string): Promise<SettingsStore> {
  // Imported here because a top-level import would load it, and print its warning, in the bundled Action too.
  const { DatabaseSync } = await import("node:sqlite");
  const path = url.replace(/^sqlite:(\/\/(?=\/))?/, "");
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`CREATE TABLE IF NOT EXISTS settings (
    scope TEXT NOT NULL,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    updated_by TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (scope, key)
  )`);
  const list = db.prepare(
    `SELECT key, value, updated_by AS "updatedBy", updated_at AS "updatedAt" FROM settings WHERE scope = ? ORDER BY key`,
  );
  const set = db.prepare(
    `INSERT INTO settings (scope, key, value, updated_by, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (scope, key) DO UPDATE SET
       value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
  );
  const remove = db.prepare("DELETE FROM settings WHERE scope = ? AND key = ?");

  return {
    list: async (scope) => list.all(scope) as unknown as SettingsRecord[],
    set: async (scope, key, value, updatedBy) => {
      set.run(scope, key, value, updatedBy, new Date().toISOString());
    },
    delete: async (scope, key) => {
      remove.run(scope, key);
    },
    close: async () => db.close(),
  };
}
