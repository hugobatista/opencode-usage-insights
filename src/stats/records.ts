import type { Database } from "bun:sqlite"
import { isToken, LABEL_LIMIT, sanitizeLabel } from "../text"

/**
 * Write side of the stats engine. Every function is idempotent and sanitizes
 * whatever came from the host event stream or an imported dump.
 */

export type StepRecord = {
  messageID: string
  sessionID: string
  /** The provider the model ran through, as OpenCode configured it (`opencode-go`). */
  providerID?: string | undefined
  modelID?: string | undefined
  variant?: string | undefined
  /** The agent the step ran as, when the host reported one. */
  agent?: string | undefined
  input?: number | undefined
  output?: number | undefined
  reasoning?: number | undefined
  cacheRead?: number | undefined
  cacheWrite?: number | undefined
  cost?: number | undefined
  /**
   * List-price estimate for a step the host reported as costing nothing.
   * `0` means a known free model; `NULL` means charged money or an unknown
   * price.
   */
  listCost?: number | undefined
  createdAt?: number | undefined
  /** When the provider streamed the step's first output token. */
  firstTokenAt?: number | undefined
  streamedAt?: number | undefined
  completedAt?: number | undefined
  finish?: string | undefined
  /** Clock of the recording itself, defaults to `Date.now()`. */
  recordedAt?: number | undefined
}

export type PromptRecord = {
  sessionID: string
  messageID: string
  createdAt?: number | undefined
  /** Size of the prompt text in characters; 0 when unknown/legacy. */
  sizeChars?: number | undefined
  /** `prompt`, `notice`, `subagent` or `tool:<name>` for background results. */
  kind?: string | undefined
}

/** One item that entered the context: a tool output or a skill activation. */
export type ContextItemRecord = {
  id: string
  sessionID: string
  at?: number | undefined
  kind: string
  name?: string | undefined
  sizeChars?: number | undefined
  messageID?: string | undefined
}

/** A completed compaction. The kind is fixed by the writer, not the caller. */
export type CompactionRecord = {
  sessionID: string
  messageID?: string | undefined
  at?: number | undefined
}

/**
 * Usage with no assistant step behind it (a compaction or a title generation).
 * `id` is the host event ID: it is the primary key, so a replay is ignored
 * instead of counted again.
 */
export type UsageRecord = {
  id: string
  sessionID: string
  source: string
  at?: number | undefined
  cost?: number | undefined
  input?: number | undefined
  output?: number | undefined
  reasoning?: number | undefined
  cacheRead?: number | undefined
  cacheWrite?: number | undefined
}

export type SessionRecord = {
  sessionID: string
  parentID?: string | undefined
  directory?: string | undefined
  title?: string | undefined
  startedAt?: number | undefined
}

/**
 * Numeric fields arrive from the host event stream, which the plugin treats as
 * untrusted: a single `NaN` bound to a NOT NULL column makes SQLite reject the
 * whole statement, and the recorder's defensive catch would then silently lose
 * the step. Every number is therefore forced into a finite, non-negative value
 * before it reaches the database.
 */
function finite(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0
}

function tokenCount(value: unknown): number {
  return Math.max(0, Math.floor(finite(value)))
}

function timestamp(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null
}

const STEP_UPSERT = `
  INSERT INTO steps (
    message_id, session_id, provider_id, model_id, variant, agent,
    input_tokens, output_tokens, reasoning_tokens, cache_read, cache_write, cost, list_cost,
    created_at, first_token_at, streamed_at, completed_at, finish, recorded_at
  ) VALUES (
    $messageID, $sessionID, $providerID, $modelID, $variant, $agent,
    $input, $output, $reasoning, $cacheRead, $cacheWrite, $cost, $listCost,
    $createdAt, $firstTokenAt, $streamedAt, $completedAt, $finish, $recordedAt
  )
  ON CONFLICT(message_id) DO UPDATE SET
    session_id = excluded.session_id,
    provider_id = COALESCE(excluded.provider_id, steps.provider_id),
    model_id = COALESCE(excluded.model_id, steps.model_id),
    variant = COALESCE(excluded.variant, steps.variant),
    agent = COALESCE(excluded.agent, steps.agent),
    input_tokens = excluded.input_tokens,
    output_tokens = excluded.output_tokens,
    reasoning_tokens = excluded.reasoning_tokens,
    cache_read = excluded.cache_read,
    cache_write = excluded.cache_write,
    cost = excluded.cost,
    -- A step that starts being charged loses its estimate; an estimate is
    -- kept when a replayed event arrives without a price table.
    list_cost = CASE WHEN excluded.cost > 0 THEN NULL ELSE COALESCE(excluded.list_cost, steps.list_cost) END,
    created_at = COALESCE(excluded.created_at, steps.created_at),
    first_token_at = COALESCE(excluded.first_token_at, steps.first_token_at),
    streamed_at = COALESCE(excluded.streamed_at, steps.streamed_at),
    completed_at = COALESCE(excluded.completed_at, steps.completed_at),
    finish = COALESCE(excluded.finish, steps.finish),
    recorded_at = excluded.recorded_at
`

function stepCost(record: StepRecord): { cost: number; listCost: number | null } {
  const cost = Math.max(0, finite(record.cost))
  const listCost =
    cost <= 0 && typeof record.listCost === "number" && Number.isFinite(record.listCost) && record.listCost >= 0
      ? record.listCost
      : null
  return { cost, listCost }
}

function stepParams(record: StepRecord, cost: number, listCost: number | null) {
  return {
    $messageID: record.messageID,
    $sessionID: record.sessionID,
    $providerID: record.providerID !== undefined && isToken(record.providerID) ? record.providerID : null,
    $modelID: record.modelID ?? null,
    $variant: record.variant ?? null,
    $agent:
      record.agent !== undefined && record.agent !== "" ? sanitizeLabel(record.agent, 64) : null,
    $input: tokenCount(record.input),
    $output: tokenCount(record.output),
    $reasoning: tokenCount(record.reasoning),
    $cacheRead: tokenCount(record.cacheRead),
    $cacheWrite: tokenCount(record.cacheWrite),
    $cost: cost,
    $listCost: listCost,
    $createdAt: timestamp(record.createdAt),
    $firstTokenAt: timestamp(record.firstTokenAt),
    $streamedAt: timestamp(record.streamedAt),
    $completedAt: timestamp(record.completedAt),
    $finish: record.finish === undefined ? null : sanitizeLabel(record.finish, 64),
    $recordedAt: timestamp(record.recordedAt) ?? Date.now(),
  }
}

/**
 * Insert or refresh an assistant step. Idempotent by message ID so replayed
 * events, restarts and NDJSON imports never duplicate usage. A non-null field
 * (the provider, the model, the finish reason) survives a re-record with `NULL`
 * through COALESCE. `list_cost` follows the opposite rule: a step that becomes
 * charged loses its estimate, and an estimate survives a replay that carries
 * no price table.
 *
 * The provider is the identity every view groups by, so it is validated as a
 * token before it is stored: a value that is not a provider id is recorded as
 * absent instead of becoming a grouping key.
 */
export function recordStep(db: Database, record: StepRecord): void {
  const { cost, listCost } = stepCost(record)
  db.query(STEP_UPSERT).run(stepParams(record, cost, listCost))
}

/**
 * Insert usage that has no assistant step of its own. The host event ID is the
 * primary key: a replayed event is ignored, so the totals never double count a
 * compaction or a title generation delivered more than once.
 */
export function recordUsage(db: Database, record: UsageRecord): void {
  if (typeof record.id !== "string" || record.id === "") return
  if (typeof record.sessionID !== "string" || record.sessionID === "") return
  db.query(
    `INSERT INTO usage (
       id, session_id, source, at, cost, input_tokens, output_tokens, reasoning_tokens, cache_read, cache_write
     ) VALUES (
       $id, $sessionID, $source, $at, $cost, $input, $output, $reasoning, $cacheRead, $cacheWrite
     ) ON CONFLICT(id) DO NOTHING`,
  ).run({
    $id: record.id,
    $sessionID: record.sessionID,
    $source: sanitizeLabel(record.source, 64),
    $at: timestamp(record.at) ?? Date.now(),
    $cost: Math.max(0, finite(record.cost)),
    $input: tokenCount(record.input),
    $output: tokenCount(record.output),
    $reasoning: tokenCount(record.reasoning),
    $cacheRead: tokenCount(record.cacheRead),
    $cacheWrite: tokenCount(record.cacheWrite),
  })
}

export function recordPrompt(db: Database, record: PromptRecord): void {
  const kind = record.kind === undefined ? null : sanitizeLabel(record.kind, 64)
  const size = record.sizeChars === undefined ? null : tokenCount(record.sizeChars)
  db.query(
    `INSERT INTO prompts (session_id, message_id, created_at, size_chars, kind)
     VALUES ($sessionID, $messageID, $createdAt, COALESCE($size, 0), COALESCE($kind, 'prompt'))
     ON CONFLICT(session_id, message_id) DO UPDATE SET
       created_at = COALESCE(excluded.created_at, prompts.created_at),
       size_chars = CASE WHEN $size IS NOT NULL THEN excluded.size_chars ELSE prompts.size_chars END,
       kind = CASE WHEN $kind IS NOT NULL THEN excluded.kind ELSE prompts.kind END`,
  ).run({
    $sessionID: record.sessionID,
    $messageID: record.messageID,
    $createdAt: timestamp(record.createdAt),
    $size: size,
    $kind: kind,
  })
}

/** Record one tool/skill item that entered the context. Idempotent by event ID. */
export function recordContextItem(db: Database, record: ContextItemRecord): void {
  if (typeof record.id !== "string" || record.id === "") return
  if (typeof record.sessionID !== "string" || record.sessionID === "") return
  db.query(
    `INSERT INTO context_items (id, session_id, at, kind, name, size_chars, message_id, recorded_at)
     VALUES ($id, $sessionID, $at, $kind, $name, $sizeChars, $messageID, $recordedAt)
     ON CONFLICT(id) DO UPDATE SET
       at = excluded.at,
       kind = excluded.kind,
       name = CASE WHEN excluded.name <> '' AND excluded.name <> '?' THEN excluded.name ELSE context_items.name END,
       size_chars = excluded.size_chars,
       message_id = COALESCE(excluded.message_id, context_items.message_id)`,
  ).run({
    $id: record.id,
    $sessionID: record.sessionID,
    $at: timestamp(record.at) ?? Date.now(),
    $kind: sanitizeLabel(record.kind, 64),
    $name: record.name === undefined ? "" : sanitizeLabel(record.name, 128),
    $sizeChars: tokenCount(record.sizeChars),
    $messageID: record.messageID ?? null,
    $recordedAt: Date.now(),
  })
}

export type StandingRows = {
  agentPrompt: number
  instructions: number
  tools: number
  skills: number
  codemode: number
  other: number
}

export type StandingSnapshotRecord = {
  agent: string
  directory?: string | undefined
  sessionID?: string | undefined
  fingerprint: string
  promptSource?: string | undefined
  rows: StandingRows
  toolsCount?: number | undefined
  skillsCount?: number | undefined
  /** Clock override for tests; defaults to now. */
  at?: number | undefined
}

export type StandingSnapshotResult = { changed: boolean }

const SNAPSHOT_TOUCH_MS = 60 * 60 * 1000

/**
 * Record a normalised standing snapshot. The latest snapshot of the same
 * agent+directory is compared by fingerprint: the same composition only
 * refreshes `last_at` (throttled to one write per hour), a different one
 * appends a row so the history shows every change.
 */
export function recordStandingSnapshot(db: Database, record: StandingSnapshotRecord): StandingSnapshotResult {
  const agent = sanitizeLabel(record.agent ?? "", 128)
  const directory = sanitizeLabel(record.directory ?? "", LABEL_LIMIT)
  const fingerprint = sanitizeLabel(record.fingerprint ?? "", 128)
  if (agent === "" || fingerprint === "") return { changed: false }
  const rows = record.rows

  return db.transaction(() => {
    const now = timestamp(record.at) ?? Date.now()
    const latest = db
      .query(
        `SELECT id, fingerprint, last_at FROM standing_snapshots
          WHERE agent = ? AND directory = ?
          ORDER BY first_at DESC, id DESC LIMIT 1`,
      )
      .get(agent, directory) as { id: number; fingerprint: string; last_at: number } | null
    if (latest !== null && latest.fingerprint === fingerprint) {
      if (now - latest.last_at >= SNAPSHOT_TOUCH_MS) {
        db.query(
          `UPDATE standing_snapshots
              SET last_at = ?, session_id = COALESCE(?, session_id), prompt_source = COALESCE(?, prompt_source)
            WHERE id = ?`,
        ).run(now, record.sessionID ?? null, record.promptSource ?? null, latest.id)
      }
      return { changed: false }
    }
    const values = {
      agentPrompt: tokenCount(rows.agentPrompt),
      instructions: tokenCount(rows.instructions),
      tools: tokenCount(rows.tools),
      skills: tokenCount(rows.skills),
      codemode: tokenCount(rows.codemode),
      other: tokenCount(rows.other),
    }
    const total =
      values.agentPrompt + values.instructions + values.tools + values.skills + values.codemode + values.other
    db.query(
      `INSERT INTO standing_snapshots (
         agent, directory, session_id, first_at, last_at, fingerprint, prompt_source,
         agent_prompt, instructions, tools, skills, codemode, other, total,
         tools_count, skills_count, recorded_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      agent,
      directory,
      record.sessionID ?? null,
      now,
      now,
      fingerprint,
      record.promptSource === undefined ? null : sanitizeLabel(record.promptSource, 32),
      values.agentPrompt,
      values.instructions,
      values.tools,
      values.skills,
      values.codemode,
      values.other,
      total,
      tokenCount(record.toolsCount),
      tokenCount(record.skillsCount),
      now,
    )
    return { changed: true }
  })()
}

/**
 * Insert the compaction timeline row. The host event ID is the idempotency
 * key; the table holds compactions only, so there is no kind to choose.
 */
export function recordCompaction(db: Database, record: CompactionRecord): void {
  db.query(
    `INSERT OR IGNORE INTO compactions (session_id, message_id, at)
     VALUES ($sessionID, $messageID, $at)`,
  ).run({
    $sessionID: record.sessionID,
    $messageID: record.messageID ?? null,
    $at: timestamp(record.at) ?? Date.now(),
  })
}

export function upsertSession(db: Database, record: SessionRecord): void {
  db.query(
    `INSERT INTO sessions (session_id, parent_id, directory, title, started_at)
     VALUES ($sessionID, $parentID, $directory, $title, $startedAt)
     ON CONFLICT(session_id) DO UPDATE SET
       parent_id = COALESCE(excluded.parent_id, sessions.parent_id),
       directory = COALESCE(excluded.directory, sessions.directory),
       title = COALESCE(excluded.title, sessions.title),
       started_at = COALESCE(sessions.started_at, excluded.started_at)`,
  ).run({
    $sessionID: record.sessionID,
    $parentID: record.parentID ?? null,
    // Titles are written by a model and directories come from the host: both
    // are displayed, so neither may carry control characters into a terminal.
    $directory: record.directory === undefined ? null : sanitizeLabel(record.directory, LABEL_LIMIT),
    $title: record.title === undefined ? null : sanitizeLabel(record.title, LABEL_LIMIT),
    $startedAt: timestamp(record.startedAt),
  })
}
