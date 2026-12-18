import type { Database } from "bun:sqlite"
import { LABEL_LIMIT, sanitizeLabel } from "../../gui/lib/text"
import { COMPACTION_KIND } from "./constants"
import { legacyCompactionUsage, usageKey } from "./legacy"
import { recordUsage } from "./records"
import { columnsOf, TABLES, tableColumns, type ImportColumn, type TableName } from "./schema"

/** Dump every table as NDJSON (`{"table": "...", "row": {...}}` per line). */
export function exportNdjson(db: Database): string {
  const lines: string[] = []
  for (const table of TABLES) {
    const rows = db.query(`SELECT * FROM ${table}`).all() as Record<string, unknown>[]
    for (const row of rows) lines.push(JSON.stringify({ table, row }))
  }
  return lines.length > 0 ? `${lines.join("\n")}\n` : ""
}

function numericAffinity(type: string): boolean {
  const upper = type.toUpperCase()
  return upper.includes("INT") || upper.includes("REAL") || upper.includes("NUM") || upper.includes("DEC") || upper.includes("DOUB")
}

/**
 * One imported value, forced into the shape of its column. Text is sanitized
 * and capped like everything else that is displayed; a number that is not a
 * finite number becomes NULL, so a crafted dump cannot store `NaN` or a
 * string where a view does arithmetic.
 */
function importValue(value: unknown, column: ImportColumn): string | number | null {
  if (value === null || value === undefined) return null
  if (numericAffinity(column.type)) {
    const parsed = typeof value === "number" ? value : Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  if (typeof value === "number") return Number.isFinite(value) ? value : null
  if (typeof value === "boolean") return value ? 1 : 0
  if (typeof value === "object") return sanitizeLabel(JSON.stringify(value) ?? "", LABEL_LIMIT)
  return sanitizeLabel(String(value), LABEL_LIMIT)
}

type ImportResult = {
  /** The row filled every required column and reached SQLite. */
  imported: boolean
  /** Rows actually inserted; zero for a replay the unique key ignored. */
  changes: number
}

/** Insert one parsed row after forcing every value into its column shape. */
function importRow(
  db: Database,
  table: TableName,
  row: Record<string, unknown>,
  columns: ReadonlyMap<TableName, ImportColumn[]>,
): ImportResult {
  const shape = columns.get(table) ?? []
  if (shape.length === 0) return { imported: false, changes: 0 }
  const names: string[] = []
  const values: (string | number)[] = []
  for (const column of shape) {
    const value = importValue(row[column.name], column)
    if (value !== null) {
      names.push(column.name)
      values.push(value)
      continue
    }
    // NULL for a column that cannot hold one has no default to fall back on,
    // and a NULL in a text primary key is a key the database cannot use; an
    // INTEGER PRIMARY KEY is a rowid, so leaving it out assigns one.
    const required = (column.notNull || (column.primaryKey && !numericAffinity(column.type))) && !column.hasDefault
    if (required) return { imported: false, changes: 0 }
  }
  // The database's money rule is an invariant, not a convention: a step that
  // was charged has no list estimate. A hand-written or foreign dump may
  // carry both, which every cost total would then add twice. Negative token
  // counts and costs are nonsense and would poison the sums.
  const tokenNames = ["input_tokens", "output_tokens", "reasoning_tokens", "cache_read", "cache_write"]
  for (const name of tokenNames) {
    const index = names.indexOf(name)
    if (index !== -1 && typeof values[index] === "number") values[index] = Math.max(0, Math.floor(values[index] as number))
  }
  const costIndex = names.indexOf("cost")
  if (costIndex !== -1 && typeof values[costIndex] === "number") {
    const cost = Math.max(0, values[costIndex] as number)
    values[costIndex] = cost
    const listIndex = names.indexOf("list_cost")
    if (table === "steps" && cost > 0 && listIndex !== -1) {
      names.splice(listIndex, 1)
      values.splice(listIndex, 1)
    }
  }
  const placeholders = names.map(() => "?").join(", ")
  const result = db.query(`INSERT OR IGNORE INTO ${table} (${names.join(", ")}) VALUES (${placeholders})`).run(...values)
  return { imported: true, changes: result.changes }
}

/** A legacy event row that carried its compaction price in the payload. */
function isLegacyCompactionRow(row: Record<string, unknown>): boolean {
  if (row.kind !== COMPACTION_KIND) return false
  if (row.message_id !== undefined && row.message_id !== null && row.message_id !== "") return false
  return row.data !== undefined && row.data !== null
}

/**
 * Recover the compaction usage a dump kept in `events.data`. This runs after
 * every row has been imported, so a `usage` row later in the dump is already
 * present and a legacy event cannot add a second copy.
 */
function recoverLegacyUsage(db: Database, rows: readonly Record<string, unknown>[]): void {
  if (rows.length === 0) return
  const usageColumns = columnsOf(db, "usage")
  if (!usageColumns.has("session_id") || !usageColumns.has("at")) return
  const keys = new Set<string>()
  for (const row of db.query("SELECT session_id, at FROM usage WHERE at IS NOT NULL").all() as {
    session_id: string
    at: number
  }[]) {
    const key = usageKey(row.session_id, row.at)
    if (key !== undefined) keys.add(key)
  }
  for (const row of rows) {
    const legacy = legacyCompactionUsage(row)
    if (legacy === undefined) continue
    const key = usageKey(legacy.sessionID, legacy.at)
    if (key === undefined || keys.has(key)) continue
    const source = typeof row.id === "string" || typeof row.id === "number" ? String(row.id) : `${legacy.sessionID}:${legacy.at}`
    recordUsage(db, {
      id: `compaction:import:${source}`,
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
    keys.add(key)
  }
}

/**
 * Load an `exportNdjson` dump back in. Rows are inserted with `OR IGNORE`, so
 * importing the same dump twice is harmless. Unknown tables and rows that are
 * not objects are rejected; a row that cannot fill a required column is
 * skipped rather than aborting the rest of the import. A column the row does
 * not carry is left to its default, the same way a hand-written insert is.
 *
 * Dumps written before the event payload was dropped still carry the
 * compaction cost and tokens there: a legacy event that imports successfully
 * gets the equivalent `usage` row, unless the dump or the database already has
 * one for the same session and time.
 */
export function importNdjson(db: Database, text: string): number {
  const columns = new Map<TableName, ImportColumn[]>(TABLES.map((table) => [table, tableColumns(db, table)]))
  const legacy: Record<string, unknown>[] = []
  let imported = 0
  for (const line of text.split("\n")) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let parsed: { table?: string; row?: Record<string, unknown> }
    try {
      parsed = JSON.parse(trimmed) as { table?: string; row?: Record<string, unknown> }
    } catch {
      continue
    }
    const source = parsed.table
    // A dump written before the rename carries the old table name; only its
    // compaction rows belong in the new table.
    const table = (source === "events" ? "compactions" : source) as TableName | undefined
    const row = parsed.row
    if (!table || !row || !(TABLES as readonly string[]).includes(table)) continue
    if (source === "events" && row.kind !== undefined && row.kind !== COMPACTION_KIND) continue
    const result = importRow(db, table, row, columns)
    if (!result.imported) continue
    imported += 1
    if (result.changes > 0 && source === "events" && isLegacyCompactionRow(row)) legacy.push(row)
  }
  recoverLegacyUsage(db, legacy)
  return imported
}
