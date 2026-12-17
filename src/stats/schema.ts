import type { Database } from "bun:sqlite"

/**
 * The persisted shape. Kept separate from opening and recording so a migration
 * can read it without pulling in the recorder or the import layer.
 */

export const SCHEMA_VERSION = 15

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  session_id TEXT PRIMARY KEY,
  parent_id TEXT,
  directory TEXT,
  title TEXT,
  started_at INTEGER
);

CREATE TABLE IF NOT EXISTS prompts (
  session_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  created_at INTEGER,
  size_chars INTEGER NOT NULL DEFAULT 0,
  kind TEXT NOT NULL DEFAULT 'prompt',
  PRIMARY KEY (session_id, message_id)
);
CREATE INDEX IF NOT EXISTS prompts_created ON prompts(created_at);
CREATE INDEX IF NOT EXISTS prompts_session_at ON prompts(session_id, created_at);

CREATE TABLE IF NOT EXISTS steps (
  message_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  provider_id TEXT,
  model_id TEXT,
  variant TEXT,
  agent TEXT,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  reasoning_tokens INTEGER NOT NULL DEFAULT 0,
  cache_read INTEGER NOT NULL DEFAULT 0,
  cache_write INTEGER NOT NULL DEFAULT 0,
  cost REAL NOT NULL DEFAULT 0,
  list_cost REAL,
  created_at INTEGER,
  first_token_at INTEGER,
  streamed_at INTEGER,
  completed_at INTEGER,
  finish TEXT,
  recorded_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS steps_session ON steps(session_id, created_at);
CREATE INDEX IF NOT EXISTS steps_model ON steps(provider_id, model_id, variant);
CREATE INDEX IF NOT EXISTS steps_completed ON steps(completed_at);
-- Every range filter and every ordering compares the step's own clock, which
-- falls back to the recording time for a step that was already in flight when
-- the plugin loaded. The index has to cover that expression, or every ranged
-- view is a full table scan.
CREATE INDEX IF NOT EXISTS steps_at ON steps(COALESCE(created_at, recorded_at));
CREATE INDEX IF NOT EXISTS steps_session_at ON steps(session_id, COALESCE(created_at, recorded_at));

-- The compaction timeline: when a compaction ended, by host event ID. The
-- cost and tokens live in the usage table; the payload that used to be copied
-- here was never read. Only compactions exist in this table by construction.
CREATE TABLE IF NOT EXISTS compactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  message_id TEXT,
  at INTEGER
);
CREATE INDEX IF NOT EXISTS compactions_session ON compactions(session_id, at);
CREATE INDEX IF NOT EXISTS compactions_at ON compactions(at);
CREATE UNIQUE INDEX IF NOT EXISTS compactions_message ON compactions(message_id) WHERE message_id IS NOT NULL;

-- Usage the host reports with no assistant step of its own: the compaction
-- summarisation and the session-title generation. The host publishes it as
-- session.usage.recorded with a source other than generate, and includes it in
-- the session's own cost/token totals. Primary key is the host event ID, so a
-- replayed event never counts twice.
CREATE TABLE IF NOT EXISTS usage (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  source TEXT NOT NULL,
  at INTEGER,
  cost REAL NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  reasoning_tokens INTEGER NOT NULL DEFAULT 0,
  cache_read INTEGER NOT NULL DEFAULT 0,
  cache_write INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS usage_session_at ON usage(session_id, at);
CREATE INDEX IF NOT EXISTS usage_at ON usage(at);

-- What entered the context between steps without storing its content: tool
-- and skill outputs are kept as a name and a size in characters. Prompts and
-- synthetic notices live in the prompts table, which already carries them.
CREATE TABLE IF NOT EXISTS context_items (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  size_chars INTEGER NOT NULL DEFAULT 0,
  message_id TEXT,
  recorded_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS context_items_session_at ON context_items(session_id, at);
CREATE INDEX IF NOT EXISTS context_items_at ON context_items(at);

-- Normalised standing-context snapshots: only token counts per row, counts
-- and an opaque composition fingerprint. Never labels, paths or content.
CREATE TABLE IF NOT EXISTS standing_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent TEXT NOT NULL,
  directory TEXT NOT NULL DEFAULT '',
  session_id TEXT,
  first_at INTEGER NOT NULL,
  last_at INTEGER NOT NULL,
  fingerprint TEXT NOT NULL,
  prompt_source TEXT,
  agent_prompt INTEGER NOT NULL DEFAULT 0,
  instructions INTEGER NOT NULL DEFAULT 0,
  tools INTEGER NOT NULL DEFAULT 0,
  skills INTEGER NOT NULL DEFAULT 0,
  codemode INTEGER NOT NULL DEFAULT 0,
  other INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0,
  tools_count INTEGER NOT NULL DEFAULT 0,
  skills_count INTEGER NOT NULL DEFAULT 0,
  recorded_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS standing_snapshots_key ON standing_snapshots(agent, directory, first_at DESC);
CREATE INDEX IF NOT EXISTS standing_snapshots_time ON standing_snapshots(last_at);
`

/** Tables carried by `exportNdjson` / `importNdjson`, in import-safe order. */
export const TABLES = ["sessions", "prompts", "compactions", "steps", "usage", "context_items", "standing_snapshots"] as const

export type TableName = (typeof TABLES)[number]

/** Column shape an import has to respect: the type and the NOT NULL rules. */
export type ImportColumn = {
  name: string
  /** Declared affinity: `INTEGER`, `REAL`, `TEXT`, `BLOB` or empty. */
  type: string
  notNull: boolean
  primaryKey: boolean
  /** A column with a default may be left out of the import entirely. */
  hasDefault: boolean
}

/** True when the database carries a table, without throwing on an older file. */
export function hasTable(db: Database, name: string): boolean {
  try {
    return db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== null
  } catch {
    return false
  }
}

/** Column names of a table, or an empty set when the table does not exist. */
export function columnsOf(db: Database, table: string): Set<string> {
  if (!hasTable(db, table)) return new Set()
  return new Set((db.query(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((column) => column.name))
}

/** Full column metadata an import has to respect. */
export function tableColumns(db: Database, table: string): ImportColumn[] {
  if (!hasTable(db, table)) return []
  const info = db.query(`PRAGMA table_info(${table})`).all() as {
    name: string
    type: string
    notnull: number
    pk: number
    dflt_value: string | null
  }[]
  return info.map((column) => ({
    name: column.name,
    type: column.type,
    notNull: column.notnull === 1,
    primaryKey: column.pk > 0,
    hasDefault: column.dflt_value !== null,
  }))
}
