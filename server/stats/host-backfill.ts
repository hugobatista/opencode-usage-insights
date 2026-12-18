import { Database } from "bun:sqlite"
import { existsSync, readdirSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { isAbsolute, join, resolve } from "node:path"
import { expandHome } from "./paths"
import { recordContextItem, recordPrompt } from "./records"

/**
 * Optional, explicit backfill from OpenCode's own database. Only metadata and
 * sizes are copied into our database: the agent of known steps, prompt/notice
 * sizes and tool-output sizes. No prompt, response, tool content or file path
 * is stored. Runs as a maintenance action, never on the read path.
 */

export type HostBackfillResult = {
  agentSteps: number
  prompts: number
  contextItems: number
}

export type HostFs = {
  exists: (path: string) => boolean
  newest: (dir: string) => string | null
}

const fsIo: HostFs = {
  exists: (path) => existsSync(path),
  newest: (dir) => {
    let names: string[]
    try {
      names = readdirSync(dir)
    } catch {
      return null
    }
    let best: string | null = null
    let bestTime = -1
    for (const name of names) {
      if (!/^opencode.*\.db$/.test(name)) continue
      let time: number
      try {
        const stats = statSync(join(dir, name))
        if (!stats.isFile()) continue
        time = stats.mtimeMs
      } catch {
        continue
      }
      if (time > bestTime) {
        bestTime = time
        best = join(dir, name)
      }
    }
    return best
  },
}

export function hostDataDir(
  env: Record<string, string | undefined> = process.env,
  platform: string = process.platform,
  home: string = env.HOME ?? env.USERPROFILE ?? homedir(),
): string {
  if (platform === "win32") return join(env.LOCALAPPDATA ?? join(home, "AppData", "Local"), "opencode")
  if (platform === "darwin") return join(home, "Library", "Application Support", "opencode")
  return join(env.XDG_DATA_HOME ?? join(home, ".local", "share"), "opencode")
}

/** Resolve OpenCode's database path for the current OS, or undefined when absent. */
export function resolveHostDbPath(
  env: Record<string, string | undefined> = process.env,
  platform: string = process.platform,
  io: HostFs = fsIo,
  home?: string,
): string | undefined {
  const base = hostDataDir(env, platform, home)
  if (env.OPENCODE_DB) {
    const raw = expandHome(env.OPENCODE_DB, home ?? env.HOME ?? env.USERPROFILE ?? homedir())
    const candidate = isAbsolute(raw) ? raw : resolve(base, raw)
    return io.exists(candidate) ? candidate : undefined
  }
  const standard = join(base, "opencode.db")
  if (io.exists(standard)) return standard
  return io.newest(base) ?? undefined
}

const REQUIRED: [string, string[]][] = [
  ["session_v2", ["id", "fork_session_id", "time_created"]],
  ["session_message", ["id", "session_id", "type", "time_created", "data"]],
  ["session_part", ["message_id", "session_id", "type", "time_created", "data"]],
]

function checkHostSchema(host: Database): Set<string> {
  const present = new Set<string>()
  for (const [table, columns] of REQUIRED) {
    const found = new Set((host.query(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((row) => row.name))
    const missing = columns.find((column) => !found.has(column))
    if (missing !== undefined) throw new Error(`OpenCode database schema changed: ${table}.${missing} is missing`)
    for (const name of found) present.add(`${table}.${name}`)
  }
  return present
}

function parseData(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== "string") return null
  try {
    const parsed = JSON.parse(raw)
    return parsed !== null && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}

function backgroundKind(text: string): string | undefined {
  if (!text.includes("<background-result")) return undefined
  const match = /<background-result\s[^>]*?kind="([^"]*)"/.exec(text)?.[1]
  if (match === undefined) return "tool:background"
  return match === "subagent" ? "subagent" : `tool:${match}`
}

function toolSize(data: Record<string, unknown>): number {
  const state = data.state !== null && typeof data.state === "object" ? (data.state as Record<string, unknown>) : undefined
  let total = 0
  if (Array.isArray(state?.content)) {
    for (const block of state.content) {
      if (block !== null && typeof block === "object") {
        const entry = block as { type?: unknown; text?: unknown }
        if (entry.type === "text" && typeof entry.text === "string") total += entry.text.length
      }
    }
  }
  if (typeof state?.output === "string") total += state.output.length
  return total
}

function batches<T>(items: readonly T[], size: number): T[][] {
  const result: T[][] = []
  for (let i = 0; i < items.length; i += size) result.push(items.slice(i, i + size))
  return result
}

/** Import only derived metadata (agent, sizes, names) from the host database into ours. */
export function backfillFromHost(db: Database, hostPath: string): HostBackfillResult {
  const host = new Database(hostPath, { readonly: true })
  try {
    host.exec("PRAGMA busy_timeout = 1000")
    const present = checkHostSchema(host)
    const sessionAgent = present.has("session_v2.agent") ? "s.agent" : "NULL"
    const callColumn = present.has("session_part.call_id") ? "p.call_id" : "NULL"
    const ordinalColumn = present.has("session_part.ordinal") ? "p.ordinal" : "NULL"
    let agentSteps = 0
    let prompts = 0
    let contextItems = 0
    const forkGuard = (row: string) => `(s.fork_session_id IS NULL OR s.time_created IS NULL OR ${row}.time_created >= s.time_created)`

    // 1. Agent of the steps we already recorded, matched by message ID.
    const pendingSteps = db
      .query("SELECT message_id, session_id FROM steps WHERE agent IS NULL OR agent = ''")
      .all() as { message_id: string; session_id: string }[]
    for (const batch of batches(pendingSteps, 300)) {
      const placeholders = batch.map(() => "?").join(", ")
      const rows = host
        .query(
          `SELECT m.id, m.session_id, m.time_created, m.data, ${sessionAgent} AS session_agent
             FROM session_message m LEFT JOIN session_v2 s ON s.id = m.session_id
            WHERE m.id IN (${placeholders}) AND m.type = 'assistant' AND ${forkGuard("m")}`,
        )
        .all(...batch.map((row) => row.message_id)) as Array<{
        id: string
        session_id: string
        time_created: number
        data: string
        session_agent: string | null
      }>
      for (const row of rows) {
        const data = parseData(row.data)
        const agent =
          data !== null && typeof data.agent === "string" && data.agent !== ""
            ? data.agent
            : row.session_agent !== null && row.session_agent !== ""
              ? row.session_agent
              : undefined
        if (agent === undefined) continue
        const result = db
          .query(
            "UPDATE steps SET agent = ? WHERE message_id = ? AND session_id = ? AND (agent IS NULL OR agent = '')",
          )
          .run(agent, row.id, row.session_id)
        agentSteps += result.changes
      }
    }

    // 2. Prompts/notices and tool outputs for the sessions that hold our steps.
    const sessionIDs = (
      db.query("SELECT DISTINCT session_id FROM steps").all() as { session_id: string }[]
    ).map((row) => row.session_id)
    for (const batch of batches(sessionIDs, 250)) {
      const placeholders = batch.map(() => "?").join(", ")
      const messageRows = host
        .query(
          `SELECT m.id, m.session_id, m.type, m.time_created, m.data
             FROM session_message m LEFT JOIN session_v2 s ON s.id = m.session_id
            WHERE m.session_id IN (${placeholders}) AND m.type IN ('user', 'synthetic', 'system') AND ${forkGuard("m")}`,
        )
        .all(...batch) as Array<{ id: string; session_id: string; type: string; time_created: number; data: string }>
      for (const row of messageRows) {
        const data = parseData(row.data)
        if (data === null) continue
        const text = typeof data.text === "string" ? data.text : ""
        const background = backgroundKind(text)
        const kind = background ?? (row.type === "user" ? "prompt" : "notice")
        recordPrompt(db, {
          sessionID: row.session_id,
          messageID: row.id,
          createdAt: row.time_created,
          sizeChars: text.length,
          kind,
        })
        prompts += 1
      }
      const partRows = host
        .query(
          `SELECT p.message_id, p.session_id, ${ordinalColumn} AS ordinal, ${callColumn} AS call_id, p.time_created, p.data
             FROM session_part p LEFT JOIN session_v2 s ON s.id = p.session_id
            WHERE p.session_id IN (${placeholders}) AND p.type = 'tool' AND ${forkGuard("p")}`,
        )
        .all(...batch) as Array<{
        message_id: string
        session_id: string
        ordinal: number | null
        call_id: string | null
        time_created: number
        data: string
      }>
      for (const row of partRows) {
        const data = parseData(row.data)
        if (data === null) continue
        const name = typeof data.name === "string" && data.name !== "" ? data.name : "?"
        const id = `tool:${row.session_id}:${row.call_id ?? `${row.message_id}:${row.ordinal}`}`
        recordContextItem(db, {
          id,
          sessionID: row.session_id,
          at: row.time_created,
          kind: "tool",
          name,
          sizeChars: toolSize(data),
          messageID: row.message_id,
        })
        contextItems += 1
      }
    }
    return { agentSteps, prompts, contextItems }
  } finally {
    host.close()
  }
}
