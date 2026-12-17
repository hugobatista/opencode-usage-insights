import type { Database } from "bun:sqlite"
import { COMPACTION_KIND } from "./constants"
import { legacyCompactionUsage } from "./legacy"
import { recordUsage } from "./records"
import { columnsOf, hasTable } from "./schema"

/**
 * Migration policy. A long-lived file has to lose what no view reads and gain
 * what a newer recorder writes. Every step is idempotent, so an interrupted
 * run can be repeated; the whole sequence is one transaction so a failure
 * cannot leave a half-migrated schema behind.
 */

/**
 * Columns the recorder used to write and no view ever read. They are dropped
 * from an existing database so a long-lived file shrinks instead of carrying
 * dead weight forever.
 *
 * `router` is here because the gateway that named the routing endpoint in a
 * response header (`x-opencode-endpoint-id`) stopped naming one: the identity a
 * step is grouped by is the provider the model ran through, and the endpoint a
 * gateway happened to route to is no longer observable at all.
 *
 * `steps.parent_id` was never filled by the recorder, and the session's parent
 * relationship is the one the views read. `sessions.updated_at` was written on
 * every rename and move but never read.
 */
const REMOVED_COLUMNS = {
  steps: ["provider_state", "upstream", "upstream_source", "upstream_model", "tps", "router", "parent_id"],
  sessions: ["updated_at"],
} as const

function dropUnused(db: Database): void {
  const objects = db.query("SELECT name, type FROM sqlite_master WHERE type IN ('table', 'index')").all() as {
    name: string
    type: string
  }[]
  const indexes = new Set(objects.filter((row) => row.type === "index").map((row) => row.name))

  if (hasTable(db, "http_responses")) db.exec("DROP TABLE http_responses")
  // Former fixed-context history table from an unreleased branch schema: the
  // old table name is only kept here so existing development databases drop it.
  if (hasTable(db, "standing_snapshots")) db.exec("DROP TABLE standing_snapshots")
  // These indexes read a column that is about to go: SQLite refuses to drop an
  // indexed column, so the index goes first.
  if (indexes.has("steps_upstream")) db.exec("DROP INDEX steps_upstream")
  if (indexes.has("steps_router")) db.exec("DROP INDEX steps_router")

  for (const [table, names] of Object.entries(REMOVED_COLUMNS)) {
    const columns = columnsOf(db, table)
    for (const name of names) {
      if (columns.has(name)) db.exec(`ALTER TABLE ${table} DROP COLUMN ${name}`)
    }
  }
}

/**
 * Add the columns a newer recorder writes. `CREATE TABLE IF NOT EXISTS` does
 * not touch a table that already exists, so a column added to the schema after
 * a database was created has to be added here too. The check is idempotent and
 * also heals a database a half-applied run left behind.
 */
function addMissing(db: Database): void {
  const columns = columnsOf(db, "steps")
  if (columns.size > 0 && !columns.has("list_cost")) {
    db.exec("ALTER TABLE steps ADD COLUMN list_cost REAL")
  }
  if (columns.size > 0 && !columns.has("first_token_at")) {
    db.exec("ALTER TABLE steps ADD COLUMN first_token_at INTEGER")
  }
  if (columns.size > 0 && !columns.has("agent")) {
    db.exec("ALTER TABLE steps ADD COLUMN agent TEXT")
  }
  if (columns.size > 0) {
    db.exec("CREATE INDEX IF NOT EXISTS steps_agent ON steps(agent, COALESCE(created_at, recorded_at))")
  }
  const promptColumns = columnsOf(db, "prompts")
  if (promptColumns.size > 0 && !promptColumns.has("size_chars")) {
    db.exec("ALTER TABLE prompts ADD COLUMN size_chars INTEGER NOT NULL DEFAULT 0")
  }
  if (promptColumns.size > 0 && !promptColumns.has("kind")) {
    db.exec("ALTER TABLE prompts ADD COLUMN kind TEXT NOT NULL DEFAULT 'prompt'")
  }
  if (promptColumns.size > 0) {
    db.exec("CREATE INDEX IF NOT EXISTS prompts_session_at ON prompts(session_id, created_at)")
  }
}

/**
 * The pre-v14 `events` table had a `kind` column and older recorders inserted
 * a compaction on every delivery. Keep one row per exact duplicate before the
 * copy, so the compaction count and the recovered usage stay honest.
 *
 * Once the payload has been dropped there is nothing left to tell two rows
 * apart but the session and the time. Rows without a time are deliberately left
 * alone: grouping them by (session, NULL) would collapse unrelated malformed
 * records instead of deduplicating a replay.
 */
function dedupeLegacyCompactions(db: Database): void {
  if (!hasTable(db, "events")) return
  const columns = columnsOf(db, "events")
  if (!["session_id", "kind", "message_id", "at"].every((name) => columns.has(name))) return
  if (columns.has("data")) {
    db.query(`DELETE FROM events
               WHERE kind = ? AND message_id IS NULL
                 AND rowid NOT IN (
                   SELECT MIN(rowid) FROM events
                    WHERE kind = ? AND message_id IS NULL
                    GROUP BY session_id, at, data
                 )`).run(COMPACTION_KIND, COMPACTION_KIND)
  } else {
    db.query(`DELETE FROM events
               WHERE kind = ? AND message_id IS NULL AND at IS NOT NULL
                 AND rowid NOT IN (
                   SELECT MIN(rowid) FROM events
                    WHERE kind = ? AND message_id IS NULL AND at IS NOT NULL
                    GROUP BY session_id, at
                 )`).run(COMPACTION_KIND, COMPACTION_KIND)
  }
  db.exec(`DELETE FROM events
            WHERE message_id IS NOT NULL
              AND rowid NOT IN (
                SELECT MIN(rowid) FROM events
                 WHERE message_id IS NOT NULL
                 GROUP BY message_id
              )`)
}

/**
 * Older recorders kept only the compaction event, never `session.usage.recorded`.
 * The event payload already carries the cost and tokens, so recovering it makes
 * the fix retroactive for compactions. A row gets a stable synthetic ID;
 * `recordUsage` ignores a replay. Only historical rows (`message_id IS NULL`)
 * are considered: from the recorder version that wrote `usage`, re-backfilling
 * would count it twice.
 *
 * The parser is shared with the NDJSON importer so both paths read the same
 * payload the same way.
 */
function backfillCompactionUsage(db: Database): void {
  if (!hasTable(db, "events") || !hasTable(db, "usage")) return
  const columns = columnsOf(db, "events")
  if (!["session_id", "kind", "message_id", "at", "data"].every((name) => columns.has(name))) return
  const rows = db
    .query(
      `SELECT rowid AS id, session_id, kind, message_id, at, data
         FROM events
        WHERE kind = ? AND message_id IS NULL AND at IS NOT NULL AND data IS NOT NULL`,
    )
    .all(COMPACTION_KIND) as Record<string, unknown>[]
  for (const row of rows) {
    const legacy = legacyCompactionUsage(row)
    if (legacy === undefined) continue
    recordUsage(db, {
      id: `compaction:${String(row.id)}`,
      sessionID: legacy.sessionID,
      source: COMPACTION_KIND,
      at: legacy.at,
      cost: legacy.cost,
      input: legacy.input,
      output: legacy.output,
      reasoning: legacy.reasoning,
      cacheRead: legacy.cacheRead,
      cacheWrite: legacy.cacheWrite,
    })
  }
}

/**
 * Move the old event log into the compaction timeline and drop it. The copy
 * does not keep the old rowid: the only identity a view reads is the host
 * event ID on `message_id`, and the unique index ignores a repeated one.
 */
function migrateLegacyCompactions(db: Database): void {
  if (!hasTable(db, "events")) return
  const columns = columnsOf(db, "events")
  if (!["session_id", "kind", "message_id", "at"].every((name) => columns.has(name))) return
  db.query(
    `INSERT OR IGNORE INTO compactions (session_id, message_id, at)
     SELECT session_id, message_id, at FROM events WHERE kind = ?`,
  ).run(COMPACTION_KIND)
  db.exec("DROP TABLE events")
}

/**
 * Bring an existing file up to date. The transaction keeps a failed run from
 * leaving a file that is neither the old schema nor the new one; every step is
 * idempotent for the retry.
 */
export function migrate(db: Database): void {
  db.transaction(() => {
    dropUnused(db)
    addMissing(db)
    dedupeLegacyCompactions(db)
    backfillCompactionUsage(db)
    migrateLegacyCompactions(db)
  })()
}
