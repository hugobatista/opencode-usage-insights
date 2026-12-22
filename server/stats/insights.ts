import type { Database } from "bun:sqlite"
import { formatTokens } from "../../gui/lib/core"
import { billedTokens } from "../../gui/lib/usage"
import type { FixedContextSample } from "../../gui/lib/fixed-context"
import type {
  AgentUsage,
  ContextStats,
  ConversationUsage,
  Recommendation,
  SourceAttribution,
  StartCostRow,
} from "../../gui/lib/types"
export { billedTokens } from "../../gui/lib/usage"
export type {
  AgentUsage,
  ContextStats,
  ConversationUsage,
  Recommendation,
  SourceAttribution,
  StartCostRow,
} from "../../gui/lib/types"
export type { FixedContextSample } from "../../gui/lib/fixed-context"
import { buildWhere, STEP_TIME, type Filters, type Range, type Usage } from "./queries"

/**
 * Diagnostic reads for the tokens view: who spends, where context grows,
 * how much it costs to start, fixed-context handling and the advice rules.
 * Everything is derived from the local stats database; no OpenCode table is
 * ever read here.
 */

const usageSelect = `COUNT(*) AS steps,
       COALESCE(SUM(input_tokens), 0) AS input,
       COALESCE(SUM(cache_read), 0) AS cached,
       COALESCE(SUM(cache_write), 0) AS cacheWrite,
       COALESCE(SUM(output_tokens), 0) AS output,
       COALESCE(SUM(reasoning_tokens), 0) AS reasoning,
       COALESCE(SUM(cost), 0) AS cost,
       COALESCE(SUM(list_cost), 0) AS listCost`

type UsageRow = Usage & { steps: number }

function usageOf(row: Partial<UsageRow> | null | undefined): Usage {
  return {
    steps: row?.steps ?? 0,
    input: row?.input ?? 0,
    cached: row?.cached ?? 0,
    cacheWrite: row?.cacheWrite ?? 0,
    output: row?.output ?? 0,
    reasoning: row?.reasoning ?? 0,
    cost: row?.cost ?? 0,
    listCost: row?.listCost ?? 0,
  }
}

/** Usage grouped by the agent each step ran as. */
export function agents(db: Database, range?: Range, filters?: Filters): AgentUsage[] {
  const filter = buildWhere(range, filters)
  const rows = db
    .query(
      `SELECT COALESCE(NULLIF(agent, ''), '(unknown)') AS agent,
              ${usageSelect},
              COUNT(DISTINCT session_id) AS sessions,
              MIN(${STEP_TIME}) AS firstAt,
              MAX(COALESCE(completed_at, ${STEP_TIME})) AS lastAt
         FROM steps ${filter.where}
        GROUP BY COALESCE(NULLIF(agent, ''), '(unknown)')`,
    )
    .all(...filter.params) as Array<UsageRow & { agent: string; sessions: number; firstAt: number | null; lastAt: number | null }>
  return rows.map((row) => ({
    agent: row.agent,
    usage: usageOf(row),
    sessions: row.sessions,
    firstAt: row.firstAt ?? undefined,
    lastAt: row.lastAt ?? undefined,
  }))
}

// ---------------------------------------------------------------------------
// Conversations (root session tree)
// ---------------------------------------------------------------------------

type SessionTreeRow = { id: string; parent_id: string | null; title: string | null; directory: string | null; started_at: number | null }
type StepSessionRow = {
  session_id: string
  steps: number
  input: number
  cached: number
  cacheWrite: number
  output: number
  reasoning: number
  cost: number
  list_cost: number
  first_at: number
  last_at: number
}

function resolveRoots(sessions: readonly SessionTreeRow[]): Map<string, string> {
  const byId = new Map(sessions.map((row) => [row.id, row]))
  const roots = new Map<string, string>()
  for (const session of sessions) {
    let current = session.id
    const visited = new Set([current])
    for (;;) {
      const parent = byId.get(current)?.parent_id
      if (parent == null || !byId.has(parent)) break
      if (visited.has(parent)) {
        current = parent
        break
      }
      current = parent
      visited.add(parent)
    }
    roots.set(session.id, current)
  }
  return roots
}

/**
 * Group steps of the selection by the root of their session tree. Sub-agent
 * sessions roll into the conversation that spawned them.
 */
export function conversations(db: Database, range?: Range, filters?: Filters): ConversationUsage[] {
  const stepsFilter = buildWhere(range, filters)
  const rows = db
    .query(
      `SELECT session_id,
              COUNT(*) AS steps,
              COALESCE(SUM(input_tokens), 0) AS input,
              COALESCE(SUM(cache_read), 0) AS cached,
              COALESCE(SUM(cache_write), 0) AS cacheWrite,
              COALESCE(SUM(output_tokens), 0) AS output,
              COALESCE(SUM(reasoning_tokens), 0) AS reasoning,
              COALESCE(SUM(cost), 0) AS cost,
              COALESCE(SUM(list_cost), 0) AS list_cost,
              MIN(${STEP_TIME}) AS first_at,
              MAX(COALESCE(completed_at, ${STEP_TIME})) AS last_at
         FROM steps ${stepsFilter.where}
        GROUP BY session_id`,
    )
    .all(...stepsFilter.params) as StepSessionRow[]
  if (rows.length === 0) return []
  const agentRows = db
    .query(`SELECT DISTINCT session_id, COALESCE(NULLIF(agent, ''), '(unknown)') AS agent FROM steps ${stepsFilter.where}`)
    .all(...stepsFilter.params) as Array<{ session_id: string; agent: string }>
  const agentsBySession = new Map<string, Set<string>>()
  for (const row of agentRows) {
    const set = agentsBySession.get(row.session_id) ?? new Set<string>()
    set.add(row.agent)
    agentsBySession.set(row.session_id, set)
  }
  const sessions = db
    .query("SELECT session_id AS id, parent_id, title, directory, started_at FROM sessions")
    .all() as SessionTreeRow[]
  const roots = resolveRoots(sessions)
  const byId = new Map(sessions.map((row) => [row.id, row]))
  const groups = new Map<string, {
    sessions: Set<string>
    subagents: Set<string>
    agents: Set<string>
    usage: Usage
    firstAt: number | undefined
    lastAt: number | undefined
  }>()
  for (const row of rows) {
    const root = roots.get(row.session_id) ?? row.session_id
    const session = byId.get(row.session_id)
    const group = groups.get(root) ?? {
      sessions: new Set<string>(),
      subagents: new Set<string>(),
      agents: new Set<string>(),
      usage: { steps: 0, input: 0, cached: 0, cacheWrite: 0, output: 0, reasoning: 0, cost: 0, listCost: 0 },
      firstAt: undefined,
      lastAt: undefined,
    }
    group.sessions.add(row.session_id)
    if (session?.parent_id != null) group.subagents.add(row.session_id)
    for (const agent of agentsBySession.get(row.session_id) ?? []) group.agents.add(agent)
    group.usage.steps += row.steps
    group.usage.input += row.input
    group.usage.cached += row.cached
    group.usage.cacheWrite += row.cacheWrite
    group.usage.output += row.output
    group.usage.reasoning += row.reasoning
    group.usage.cost += row.cost
    group.usage.listCost += row.list_cost
    group.firstAt = group.firstAt === undefined ? row.first_at : Math.min(group.firstAt, row.first_at)
    group.lastAt = group.lastAt === undefined ? row.last_at : Math.max(group.lastAt, row.last_at)
    groups.set(root, group)
  }
  return [...groups.entries()]
    .map(([rootID, group]) => {
      const root = byId.get(rootID)
      return {
        rootID,
        title: root?.title ?? "",
        directory: root?.directory ?? "",
        sessions: group.sessions.size,
        subagents: group.subagents.size,
        agents: [...group.agents].sort(),
        usage: group.usage,
        firstAt: group.firstAt,
        lastAt: group.lastAt,
        spanMs:
          group.firstAt !== undefined && group.lastAt !== undefined ? Math.max(0, group.lastAt - group.firstAt) : 0,
      }
    })
    .sort((left, right) => billedTokens(right.usage) - billedTokens(left.usage))
}

// ---------------------------------------------------------------------------
// Context size, start cost, recent burn
// ---------------------------------------------------------------------------

const contextOf = `(input_tokens + cache_read + cache_write)`

export function contextStats(db: Database, range?: Range, filters?: Filters): ContextStats {
  const filter = buildWhere(range, filters)
  const row = db
    .query(
      `SELECT COUNT(*) AS steps,
              COALESCE(MAX(${contextOf}), 0) AS maxContext,
              COALESCE(AVG(${contextOf}), 0) AS meanContext,
              COALESCE(SUM(CASE WHEN ${contextOf} > 300000 THEN 1 ELSE 0 END), 0) AS stepsOver300k
         FROM steps ${filter.where}`,
    )
    .get(...filter.params) as { steps: number; maxContext: number; meanContext: number; stepsOver300k: number } | null
  return {
    steps: row?.steps ?? 0,
    maxContext: row?.maxContext ?? 0,
    meanContext: row?.meanContext ?? 0,
    stepsOver300k: row?.stepsOver300k ?? 0,
  }
}

function median(values: number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = sorted.length >> 1
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
}

/** Median size of the first step's context, per agent, for sessions started in the range. */
export function startCost(db: Database, range?: Range, filters?: Pick<Filters, "sessionID">): StartCostRow[] {
  const clauses: string[] = ["st.agent IS NOT NULL"]
  const params: (number | string)[] = []
  if (range?.from !== undefined) {
    clauses.push("COALESCE(s.started_at, f.at) >= ?")
    params.push(range.from)
  }
  if (range?.to !== undefined) {
    clauses.push("COALESCE(s.started_at, f.at) < ?")
    params.push(range.to)
  }
  if (filters?.sessionID !== undefined && filters.sessionID !== "") {
    clauses.push("st.session_id = ?")
    params.push(filters.sessionID)
  }
  const rows = db
    .query(
      `WITH first AS (
         SELECT session_id, MIN(${STEP_TIME}) AS at FROM steps GROUP BY session_id
       )
       SELECT COALESCE(NULLIF(st.agent, ''), '(unknown)') AS agent,
              st.input_tokens + st.cache_read + st.cache_write AS context
         FROM first f
         JOIN steps st ON st.session_id = f.session_id AND ${STEP_TIME} = f.at
         LEFT JOIN sessions s ON s.session_id = st.session_id
        WHERE ${clauses.join(" AND ")}
        GROUP BY st.session_id`,
    )
    .all(...params) as Array<{ agent: string; context: number }>
  const byAgent = new Map<string, number[]>()
  for (const row of rows) {
    const list = byAgent.get(row.agent) ?? []
    list.push(Math.max(0, row.context ?? 0))
    byAgent.set(row.agent, list)
  }
  return [...byAgent.entries()]
    .map(([agent, list]) => ({ agent, median: median(list), samples: list.length }))
    .sort((left, right) => right.median - left.median || left.agent.localeCompare(right.agent))
}

export type BurnRate = { tokens: number; perHour: number }

/** Tokens carried or generated in the last five hours, and the hourly pace. */
export function last5hTokens(db: Database, now: number, filters?: Filters): BurnRate {
  const since = now - 5 * 60 * 60 * 1000
  const filter = buildWhere({ from: since, to: now + 1 }, filters)
  const row = db
    .query(
      `SELECT COALESCE(SUM(input_tokens + cache_read + cache_write + output_tokens + reasoning_tokens), 0) AS tokens
         FROM steps ${filter.where}`,
    )
    .get(...filter.params) as { tokens: number } | null
  const tokens = row?.tokens ?? 0
  return { tokens, perHour: tokens / 5 }
}

// ---------------------------------------------------------------------------
// Source attribution
// ---------------------------------------------------------------------------

type StepRow = {
  session_id: string
  time: number
  context: number
  output: number
  reasoning: number
}

type ItemRow = { session_id: string; at: number; key: string; size: number }

const SOURCE_LIMIT = 250_000

function keyOfPrompt(kind: string): string {
  if (kind === "subagent") return "subagent result"
  if (kind === "notice") return "notice"
  if (kind.startsWith("tool:")) return kind.slice(5) || "background"
  if (kind === "prompt") return "prompt"
  return kind || "prompt"
}

function sourceKeyOfItem(kind: string, name: string): string {
  if (kind === "tool") return name || "?"
  if (kind === "skill") return `skill:${name || "unknown"}`
  if (kind === "notice") return "notice"
  return kind || "?"
}

/**
 * Attribute the growth of context between consecutive steps to the items
 * inserted in the window, and count how many later steps re-read each share.
 * Computed in linear time per session: items and steps are sorted once and a
 * two-pointer window separates the pair scan of the reference implementation.
 */
export function sourceAttribution(db: Database, range?: Range, filters?: Filters): SourceAttribution {
  const filter = buildWhere(range, filters)
  const steps = db
    .query(
      `SELECT session_id,
              ${STEP_TIME} AS time,
              input_tokens + cache_read + cache_write AS context,
              output_tokens AS output,
              reasoning_tokens AS reasoning
         FROM steps ${filter.where}
        ORDER BY session_id, time, message_id`,
    )
    .all(...filter.params) as StepRow[]
  const bounded = (column: string): { where: string; params: (number | string)[] } => {
    const clauses = ["size_chars > 0"]
    const params: (number | string)[] = []
    if (range?.from !== undefined) {
      clauses.push(`${column} >= ?`)
      params.push(range.from)
    }
    if (range?.to !== undefined) {
      clauses.push(`${column} < ?`)
      params.push(range.to)
    }
    return { where: `WHERE ${clauses.join(" AND ")}`, params }
  }
  const promptBounds = bounded("created_at")
  const promptRows = db
    .query(`SELECT session_id, created_at AS at, kind, size_chars AS size FROM prompts ${promptBounds.where}`)
    .all(...promptBounds.params) as Array<{ session_id: string; at: number; kind: string; size: number }>
  const itemBounds = bounded("at")
  const itemRows = db
    .query(`SELECT session_id, at, kind, name, size_chars AS size FROM context_items ${itemBounds.where}`)
    .all(...itemBounds.params) as Array<{ session_id: string; at: number; kind: string; name: string; size: number }>
  if (steps.length + promptRows.length + itemRows.length > SOURCE_LIMIT) return { rows: [], truncated: true }
  const compClauses = ["at IS NOT NULL"]
  const compParams: (number | string)[] = []
  if (range?.from !== undefined) {
    compClauses.push("at >= ?")
    compParams.push(range.from)
  }
  if (range?.to !== undefined) {
    compClauses.push("at < ?")
    compParams.push(range.to)
  }
  const compactions = db
    .query(`SELECT session_id, at FROM compactions WHERE ${compClauses.join(" AND ")} ORDER BY session_id, at`)
    .all(...compParams) as Array<{ session_id: string; at: number }>

  const itemsBySession = new Map<string, ItemRow[]>()
  for (const row of promptRows) {
    const list = itemsBySession.get(row.session_id) ?? []
    list.push({ session_id: row.session_id, at: row.at, key: keyOfPrompt(row.kind), size: row.size })
    itemsBySession.set(row.session_id, list)
  }
  for (const row of itemRows) {
    const list = itemsBySession.get(row.session_id) ?? []
    list.push({ session_id: row.session_id, at: row.at, key: sourceKeyOfItem(row.kind, row.name), size: row.size })
    itemsBySession.set(row.session_id, list)
  }
  for (const list of itemsBySession.values()) list.sort((a, b) => a.at - b.at)
  const compsBySession = new Map<string, number[]>()
  for (const row of compactions) {
    const list = compsBySession.get(row.session_id) ?? []
    list.push(row.at)
    compsBySession.set(row.session_id, list)
  }
  const stepsBySession = new Map<string, StepRow[]>()
  for (const row of steps) {
    const list = stepsBySession.get(row.session_id) ?? []
    list.push(row)
    stepsBySession.set(row.session_id, list)
  }

  const acc = new Map<string, { count: number; growth: number; downstream: number }>()
  for (const [sessionID, sessionSteps] of stepsBySession) {
    const items = itemsBySession.get(sessionID) ?? []
    const comps = compsBySession.get(sessionID) ?? []
    const length = sessionSteps.length
    // A compaction in (step[n-1], step[n]] breaks the chain at boundary n.
    const breakAt = new Uint8Array(length)
    let compCursor = 0
    for (let n = 1; n < length; n += 1) {
      const from = sessionSteps[n - 1]!.time
      const to = sessionSteps[n]!.time
      while (compCursor < comps.length && comps[compCursor]! <= from) compCursor += 1
      if (compCursor < comps.length && comps[compCursor]! <= to) breakAt[n] = 1
    }
    // nextBreakAfter[n] is the smallest boundary index > n with a compaction.
    const nextBreakAfter = new Int32Array(length)
    let nextBreak = length
    for (let n = length - 1; n >= 0; n -= 1) {
      nextBreakAfter[n] = nextBreak
      if (breakAt[n] === 1) nextBreak = n
    }
    let itemStart = 0
    let itemEnd = 0
    for (let n = 1; n < length; n += 1) {
      const prev = sessionSteps[n - 1]!
      const cur = sessionSteps[n]!
      if (breakAt[n] === 1) continue
      const growth = cur.context - prev.context - prev.output - prev.reasoning
      if (!(growth > 0)) continue
      while (itemStart < items.length && items[itemStart]!.at <= prev.time) itemStart += 1
      if (itemEnd < itemStart) itemEnd = itemStart
      while (itemEnd < items.length && items[itemEnd]!.at <= cur.time) itemEnd += 1
      if (itemEnd === itemStart) continue
      let totalSize = 0
      for (let i = itemStart; i < itemEnd; i += 1) totalSize += items[i]!.size
      if (totalSize <= 0) continue
      const later = nextBreakAfter[n]! - n - 1
      for (let i = itemStart; i < itemEnd; i += 1) {
        const item = items[i]!
        const share = (growth * item.size) / totalSize
        const entry = acc.get(item.key) ?? { count: 0, growth: 0, downstream: 0 }
        entry.count += 1
        entry.growth += share
        entry.downstream += share * later
        acc.set(item.key, entry)
      }
    }
  }
  const rows = [...acc.entries()]
    .map(([key, row]) => ({ key, count: row.count, growth: row.growth, downstream: row.downstream }))
    .sort((a, b) => b.downstream - a.downstream || a.key.localeCompare(b.key))
  return { rows, truncated: false }
}

// ---------------------------------------------------------------------------
// Recommendations
// ---------------------------------------------------------------------------

/** The advice rules, ordered by impact and capped at five. */
export function recommend(input: {
  context: ContextStats
  sources: SourceAttribution
  startCost: readonly StartCostRow[]
  conversations: readonly ConversationUsage[]
  totalTokens: number
}): Recommendation[] {
  const out: Recommendation[] = []
  const { context, sources, startCost, conversations } = input

  if (context.steps > 0 && context.maxContext > 300_000) {
    const q = Math.round(context.meanContext / 150_000)
    if (q >= 2) {
      out.push({
        rule: "long-context",
        percent: (100 * context.stepsOver300k) / context.steps,
        figure: `context reaches ${formatTokens(context.maxContext)} tokens (${context.stepsOver300k} of ${context.steps} steps over 300k)`,
        advice: `Compact earlier: set compaction.buffer lower (mean context is about ${q}× 150k)`,
        setting: "compaction.buffer",
      })
    }
  }
  if (!sources.truncated) {
    const downstreamTotal = sources.rows.reduce((sum, row) => sum + row.downstream, 0)
    if (downstreamTotal > 0) {
      const shareOf = (key: string) => (sources.rows.find((row) => row.key === key)?.downstream ?? 0) / downstreamTotal
      const shell = shareOf("shell")
      if (shell > 0.25) {
        out.push({
          rule: "shell-output",
          percent: shell * 100,
          figure: `${(shell * 100).toFixed(1)}% of the re-read cost of new content comes from shell output`,
          advice: "Trim shell output with tool_output.max_bytes or tool_output.max_lines",
          setting: "tool_output.max_bytes or tool_output.max_lines",
        })
      }
      const subagent = shareOf("subagent result")
      if (subagent > 0.2) {
        out.push({
          rule: "subagent-reports",
          percent: subagent * 100,
          figure: `${(subagent * 100).toFixed(1)}% of the re-read cost of new content comes from sub-agent results`,
          advice: "Ask sub-agents for shorter final reports",
        })
      }
      const skillRows = sources.rows.filter((row) => row.key === "skill" || row.key.startsWith("skill:"))
      const candidates = skillRows.filter((row) => row.count >= 3 && (row.downstream / downstreamTotal) < 0.01)
      if (candidates.length > 0) {
        const chosen = [...candidates].sort((a, b) => b.count - a.count || a.downstream - b.downstream)[0]!
        const share = chosen.downstream / downstreamTotal
        const name = chosen.key.startsWith("skill:") ? chosen.key.slice("skill:".length) : ""
        const label = name !== "" && name !== "unknown" ? `skill "${name}"` : "a skill (name unavailable in host history)"
        out.push({
          rule: "unused-skill",
          percent: share * 100,
          figure: `${label} loaded ${chosen.count} times for ${(share * 100).toFixed(1)}% of the re-read cost`,
          advice:
            name !== "" && name !== "unknown"
              ? `Remove "${name}" from the skills catalog if it is not needed`
              : "Remove unused skills from the catalog or disable their auto-invocation",
        })
      }
    }
  }
  const heavy = startCost.filter((row) => row.median > 40_000)
  const samples = startCost.reduce((sum, row) => sum + row.samples, 0)
  if (heavy.length > 0 && samples > 0) {
    const first = [...heavy].sort((a, b) => b.median - a.median || b.samples - a.samples)[0]!
    const heavySamples = heavy.reduce((sum, row) => sum + row.samples, 0)
    out.push({
      rule: "heavy-start",
      percent: (100 * heavySamples) / samples,
      figure: `${first.agent}: median first request is ${formatTokens(first.median)} tokens across ${first.samples} new sessions`,
      advice: `Review the tools and instructions that ${first.agent} inherits`,
    })
  }
  const long = conversations.filter((row) => row.spanMs > 86_400_000)
  if (long.length > 0 && input.totalTokens > 0) {
    const longTokens = long.reduce((sum, row) => sum + billedTokens(row.usage), 0)
    out.push({
      rule: "long-conversation",
      percent: (100 * longTokens) / input.totalTokens,
      figure: `${long.length} conversations ran longer than 24 h (${((100 * longTokens) / input.totalTokens).toFixed(0)}% of tokens)`,
      advice: "Start a new conversation for each task: long sessions re-send context and lose cache",
    })
  }
  return out.sort((a, b) => b.percent - a.percent).slice(0, 5)
}

// ---------------------------------------------------------------------------
// Fixed-context samples
// ---------------------------------------------------------------------------

/**
 * Up to six agent+directory groups with the most steps, each with a recent
 * sample session. A `preferSessionID` (the session the panel was opened in) is
 * used for its own group when it belongs to it.
 */
/** The open session as a measurement sample, independent of the selected range. */
export function fixedContextSessionSample(db: Database, sessionID: string): FixedContextSample | undefined {
  if (sessionID === "") return undefined
  const session = db.query(`SELECT directory FROM sessions WHERE session_id = ?`).get(sessionID) as { directory: string | null } | null
  const agentRow = db
    .query(
      `SELECT COALESCE(NULLIF(agent, ''), '(unknown)') AS agent, COUNT(*) AS steps
         FROM steps WHERE session_id = ?
        GROUP BY agent ORDER BY steps DESC LIMIT 1`,
    )
    .get(sessionID) as { agent: string; steps: number } | null
  if (session === null && agentRow === null) return undefined
  return {
    agent: agentRow?.agent ?? "(unknown)",
    directory: session?.directory ?? "",
    sessionID,
    steps: agentRow?.steps ?? 0,
  }
}

export function fixedContextSamples(
  db: Database,
  range?: Range,
  sessionID?: string,
  preferSessionID?: string,
): FixedContextSample[] {
  const clauses: string[] = []
  const params: (number | string)[] = []
  if (range?.from !== undefined) {
    clauses.push("COALESCE(st.created_at, st.recorded_at) >= ?")
    params.push(range.from)
  }
  if (range?.to !== undefined) {
    clauses.push("COALESCE(st.created_at, st.recorded_at) < ?")
    params.push(range.to)
  }
  if (sessionID !== undefined && sessionID !== "") {
    clauses.push("st.session_id = ?")
    params.push(sessionID)
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : ""
  const groups = db
    .query(
      `SELECT COALESCE(NULLIF(st.agent, ''), '(unknown)') AS agent,
              COALESCE(s.directory, '') AS directory,
              COUNT(*) AS steps
         FROM steps st LEFT JOIN sessions s ON s.session_id = st.session_id
         ${where}
        GROUP BY agent, directory
        ORDER BY steps DESC, agent
        LIMIT 6`,
    )
    .all(...params) as Array<{ agent: string; directory: string; steps: number }>
  const samples: FixedContextSample[] = []
  for (const group of groups) {
    const clauses2 = [...clauses, "COALESCE(NULLIF(st.agent, ''), '(unknown)') = ?", "COALESCE(s.directory, '') = ?"]
    const params2 = [...params, group.agent, group.directory]
    const preferred = preferSessionID !== undefined && preferSessionID !== "" ? preferSessionID : ""
    const sample = db
      .query(
        `SELECT st.session_id AS sessionID
           FROM steps st LEFT JOIN sessions s ON s.session_id = st.session_id
          WHERE ${clauses2.join(" AND ")}
          GROUP BY st.session_id
          ORDER BY CASE WHEN st.session_id = ? THEN 0 ELSE 1 END,
                   MAX(COALESCE(st.completed_at, st.created_at, st.recorded_at)) DESC
          LIMIT 1`,
      )
      .get(...params2, preferred) as { sessionID: string } | null
    if (sample !== null) samples.push({ ...group, sessionID: sample.sessionID })
  }
  return samples
}

