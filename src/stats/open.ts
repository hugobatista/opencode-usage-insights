import { Database } from "bun:sqlite"
import { chmodSync, mkdirSync } from "node:fs"
import { dirname } from "node:path"
import { ensureRegularFile } from "./paths"
import { migrate } from "./migrate"
import { SCHEMA, SCHEMA_VERSION } from "./schema"

/**
 * Database lifecycle. The server recorder opens the file for writing and
 * migrates it; readers never write, and maintenance gets a short-lived writer
 * that gives up quickly instead of holding the recorder up.
 */

/**
 * The file holds session titles, project directories and usage history, so it
 * is created for the user alone. Windows takes its access from the parent
 * directory's ACL, which is not something a plugin should rewrite.
 */
const POSIX = process.platform !== "win32"

function hardenDirectory(path: string): void {
  if (!POSIX) return
  try {
    chmodSync(path, 0o700)
  } catch {
    // A shared or read-only directory: the database is still usable.
  }
}

function hardenFiles(path: string): void {
  if (!POSIX || path === ":memory:") return
  for (const file of [path, `${path}-wal`, `${path}-shm`]) {
    try {
      chmodSync(file, 0o600)
    } catch {
      // The WAL and the shared-memory file are created on the first write and
      // removed on the last close, so one of them is often simply absent.
    }
  }
}

/** Directory for a database path, created private on POSIX. */
function prepareDirectory(path: string): void {
  if (path === ":memory:") return
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  hardenDirectory(dirname(path))
}

/** Open (creating when needed) the stats database and apply the schema. */
export function openStatsDb(path: string): Database {
  if (path !== ":memory:") ensureRegularFile(path)
  prepareDirectory(path)
  const db = new Database(path, { create: true })
  try {
    db.exec("PRAGMA journal_mode = WAL")
    db.exec("PRAGMA busy_timeout = 5000")
    db.exec("PRAGMA synchronous = NORMAL")
    db.exec(SCHEMA)
    migrate(db)
    db.query("INSERT INTO meta (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(
      String(SCHEMA_VERSION),
    )
    // The schema write is what creates the WAL and its shared-memory file.
    hardenFiles(path)
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

/**
 * Reader connection for the TUI: no schema, no migration, no write. It throws
 * when the database is absent or was never written by the recorder, so the
 * caller can say so instead of showing an empty panel.
 */
export function openStatsDbReadOnly(path: string): Database {
  ensureRegularFile(path)
  const db = new Database(path, { readonly: true })
  try {
    db.query("SELECT 1 FROM steps LIMIT 1").get()
  } catch (error) {
    db.close()
    throw error
  }
  return db
}

/**
 * Short-lived write connection for maintenance. The busy timeout is short on
 * purpose: a prune, wipe or vacuum that cannot take the lock must fail in front
 * of the user, not hold the recorder's response path for seconds.
 */
export function openStatsDbWrite(path: string): Database {
  if (path !== ":memory:") ensureRegularFile(path)
  prepareDirectory(path)
  const db = new Database(path, { create: true })
  db.exec("PRAGMA busy_timeout = 250")
  db.exec("PRAGMA synchronous = NORMAL")
  hardenFiles(path)
  return db
}
