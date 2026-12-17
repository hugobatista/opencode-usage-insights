import type { Database } from "bun:sqlite"
import { statSync } from "node:fs"
import type { PriceRef, PriceTokens } from "../pricing"
import { hasTable, TABLES, type TableName } from "./db"

/**
 * Database maintenance: what the file holds, how much of it is worth keeping,
 * and the two operations that give the space back.
 *
 * Everything is explicit — nothing here runs on its own. The panel's `db` view
 * and `bun run report` are the only callers.
 */

export type TableSize = {
  name: string
  rows: number
}

export type DbInfo = {
  path: string
  /** Size of the database file, in bytes. */
  bytes: number
  /** Size of its write-ahead log, when one exists. */
  walBytes: number | undefined
  schemaVersion: number
  tables: TableSize[]
  /** Oldest and newest recorded step, the window the views can answer for. */
  firstAt: number | undefined
  lastAt: number | undefined
  /** Steps a prune at each cutoff would remove, for the panel to offer choices. */
  removable: Array<{ days: number; steps: number }>
  /** Steps at $0 with a model identity and no list-price estimate yet. */
  unpriced: number
}

const STEP_TIME = "COALESCE(created_at, recorded_at)"
const DAY = 24 * 60 * 60 * 1000

function size(path: string): number {
  try {
    return statSync(path).size
  } catch {
    return 0
  }
}

export function dbInfo(db: Database, path: string, now = Date.now()): DbInfo {
  const tables: TableSize[] = TABLES.map((table) => ({
    name: table,
    // A reader can meet a database the recorder has not upgraded yet; a missing
    // table is zero rows, not a panel that cannot open.
    rows: hasTable(db, table) ? (db.query(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n : 0,
  }))
  const window = db.query(`SELECT MIN(${STEP_TIME}) AS first, MAX(${STEP_TIME}) AS last FROM steps`).get() as {
    first: number | null
    last: number | null
  }
  const version = db.query("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string } | null
  return {
    path,
    unpriced: hasListCost(db)
      ? (db.query(
          `SELECT COUNT(*) AS n FROM steps
            WHERE cost = 0 AND list_cost IS NULL
              AND provider_id IS NOT NULL AND provider_id <> ''
              AND model_id IS NOT NULL AND model_id <> ''
              AND input_tokens + output_tokens + reasoning_tokens + cache_read + cache_write > 0`,
        ).get() as { n: number }).n
      : 0,
    bytes: size(path),
    walBytes: path === ":memory:" ? undefined : size(`${path}-wal`) || undefined,
    schemaVersion: version === null ? 0 : Number.parseInt(version.value, 10),
    tables,
    firstAt: window.first ?? undefined,
    lastAt: window.last ?? undefined,
    removable: [30, 90, 365].map((days) => ({
      days,
      steps: (db.query(`SELECT COUNT(*) AS n FROM steps WHERE ${STEP_TIME} < ?`).get(now - days * DAY) as { n: number }).n,
    })),
  }
}

export type PruneResult = {
  steps: number
  prompts: number
  compactions: number
  /** Compaction/title usage records deleted with the steps they belong to. */
  usage: number
  /** Context items and standing snapshots deleted with the period. */
  contextItems: number
  standingSnapshots: number
}

export type WipeResult = PruneResult & {
  /** Session headings, which a wipe removes with the history they describe. */
  sessions: number
}

/**
 * Rows deleted per transaction. A single delete of a long history holds the
 * write lock for the whole scan — measured at 1.3 s for 123k steps — and the
 * recorder writes on the agent's event path, so it would wait that long. In
 * batches the lock is taken and released per batch and the recorder
 * interleaves. Each batch is atomic; the prune as a whole is not, which is
 * fine for "delete what is older than this": a prune that is interrupted
 * leaves fewer rows deleted, and the next one finishes the job.
 */
const PRUNE_BATCH = 5_000

function deleteBatched(db: Database, table: TableName, where: string, cutoff: number): number {
  // Table names and the WHERE clause are constants of this module: no value
  // from outside is ever interpolated into the statement.
  const statement = db.query(`DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE ${where} LIMIT ${PRUNE_BATCH})`)
  let removed = 0
  for (;;) {
    const changes = statement.run(cutoff).changes
    removed += changes
    if (changes < PRUNE_BATCH) break
  }
  return removed
}

/** Delete every row of `table`, one bounded batch at a time. */
function deleteAllBatched(db: Database, table: TableName): number {
  const statement = db.query(`DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} LIMIT ${PRUNE_BATCH})`)
  let removed = 0
  for (;;) {
    const changes = statement.run().changes
    removed += changes
    if (changes < PRUNE_BATCH) break
  }
  return removed
}

/**
 * Delete recorded usage older than `cutoff`. Steps, their prompts and the
 * compaction events that explain their cache losses go together: a compaction
 * that no step references answers nothing.
 */
export function pruneOlderThan(db: Database, cutoff: number): PruneResult {
  return {
    steps: deleteBatched(db, "steps", `${STEP_TIME} < ?`, cutoff),
    prompts: deleteBatched(db, "prompts", "created_at IS NOT NULL AND created_at < ?", cutoff),
    compactions: deleteBatched(db, "compactions", "at IS NOT NULL AND at < ?", cutoff),
    usage: hasTable(db, "usage") ? deleteBatched(db, "usage", "at IS NOT NULL AND at < ?", cutoff) : 0,
    contextItems: hasTable(db, "context_items") ? deleteBatched(db, "context_items", "at < ?", cutoff) : 0,
    standingSnapshots: hasTable(db, "standing_snapshots")
      ? deleteBatched(db, "standing_snapshots", "last_at < ?", cutoff)
      : 0,
  }
}

/**
 * Delete every recorded row, keeping only the schema metadata. Sessions go
 * with the history they describe: a session with no step is a heading no view
 * can explain. Batched like a prune, so the recorder can interleave.
 */
export function wipeAll(db: Database): WipeResult {
  return {
    steps: deleteAllBatched(db, "steps"),
    prompts: deleteAllBatched(db, "prompts"),
    compactions: deleteAllBatched(db, "compactions"),
    usage: hasTable(db, "usage") ? deleteAllBatched(db, "usage") : 0,
    contextItems: hasTable(db, "context_items") ? deleteAllBatched(db, "context_items") : 0,
    standingSnapshots: hasTable(db, "standing_snapshots") ? deleteAllBatched(db, "standing_snapshots") : 0,
    sessions: hasTable(db, "sessions") ? deleteAllBatched(db, "sessions") : 0,
  }
}

/** Everything the database occupies: the main file plus its write-ahead log. */
function footprint(path: string): number {
  return size(path) + size(`${path}-wal`)
}

/** Reclaim the space a prune freed. Returns the bytes the database lost. */
export function vacuum(db: Database, path: string): { before: number; after: number; freed: number } {
  const before = footprint(path)
  // A checkpoint first: with WAL the freed pages live in the log until the
  // database is written back into the main file.
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)")
  db.exec("VACUUM")
  const after = footprint(path)
  return { before, after, freed: Math.max(0, before - after) }
}

/** True when the database carries the list-price column. */
export function hasListCost(db: Database): boolean {
  try {
    return (db.query("PRAGMA table_info(steps)").all() as { name: string }[]).some((column) => column.name === "list_cost")
  } catch {
    return false
  }
}

export type BackfillResult = {
  /** Steps that matched the `cost = 0 AND list_cost IS NULL` condition. */
  candidates: number
  /** Steps a price was known for and written. */
  updated: number
}

/** Rows per write transaction: a long backfill must not hold the recorder up. */
const BACKFILL_BATCH = 1_000

/** The rows a list-price backfill can price: $0, no estimate, real usage. */
const UNPRICED_WHERE = `cost = 0 AND list_cost IS NULL
  AND provider_id IS NOT NULL AND provider_id <> ''
  AND model_id IS NOT NULL AND model_id <> ''
  AND input_tokens + output_tokens + reasoning_tokens + cache_read + cache_write > 0`

type BackfillStep = {
  rowid: number
  provider_id: string | null
  model_id: string | null
  input_tokens: number | null
  output_tokens: number | null
  reasoning_tokens: number | null
  cache_read: number | null
  cache_write: number | null
}

function priceStep(step: BackfillStep, price: (ref: PriceRef, tokens: PriceTokens) => number | undefined): number | undefined {
  const estimate = price(
    { providerID: step.provider_id ?? undefined, modelID: step.model_id ?? undefined },
    {
      input: step.input_tokens ?? 0,
      output: step.output_tokens ?? 0,
      reasoning: step.reasoning_tokens ?? 0,
      cacheRead: step.cache_read ?? 0,
      cacheWrite: step.cache_write ?? 0,
    },
  )
  return estimate !== undefined && Number.isFinite(estimate) && estimate >= 0 ? estimate : undefined
}

/** Price one batch inside its own transaction and return how many rows changed. */
function backfillBatch(
  db: Database,
  rows: readonly BackfillStep[],
  price: (ref: PriceRef, tokens: PriceTokens) => number | undefined,
  update: (estimate: number, rowid: number) => number,
): number {
  let updated = 0
  db.transaction(() => {
    for (const row of rows) {
      const estimate = priceStep(row, price)
      if (estimate !== undefined && update(estimate, row.rowid) > 0) updated += 1
    }
  })()
  return updated
}

/**
 * Price historical steps the host recorded at $0. The price is today's catalog,
 * not the one in force when the step ran, so this is explicitly user-triggered.
 * A step whose model has no price is left NULL for a later run.
 */
export function backfillListCost(
  db: Database,
  price: (ref: PriceRef, tokens: PriceTokens) => number | undefined,
): BackfillResult {
  if (!hasListCost(db)) return { candidates: 0, updated: 0 }
  const candidates = (db.query(`SELECT COUNT(*) AS n FROM steps WHERE ${UNPRICED_WHERE}`).get() as { n: number }).n
  if (candidates === 0) return { candidates: 0, updated: 0 }

  const select = db.query(
    `SELECT rowid, provider_id, model_id,
            input_tokens, output_tokens, reasoning_tokens, cache_read, cache_write
       FROM steps
      WHERE ${UNPRICED_WHERE} AND rowid > ?
      ORDER BY rowid
      LIMIT ?`,
  )
  const update = db.query("UPDATE steps SET list_cost = ? WHERE rowid = ? AND cost = 0 AND list_cost IS NULL")
  let cursor = 0
  let updated = 0

  for (;;) {
    const rows = select.all(cursor, BACKFILL_BATCH) as BackfillStep[]
    if (rows.length === 0) break
    updated += backfillBatch(db, rows, price, (estimate, rowid) => update.run(estimate, rowid).changes)
    cursor = rows[rows.length - 1]!.rowid
    if (rows.length < BACKFILL_BATCH) break
  }

  return { candidates, updated }
}

export type { TableName }
