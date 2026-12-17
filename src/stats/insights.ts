import type { Database } from "bun:sqlite"
import { formatTokens } from "../core"
import { buildWhere, STEP_TIME, type Filters, type Range, type Usage } from "./queries"

/**
 * Diagnostic reads for the tokens view: who spends, where context grows,
 * how much it costs to start, standing-context history and the advice rules.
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

export function billedTokens(usage: Pick<Usage, "input" | "cached" | "cacheWrite" | "output" | "reasoning">): number {
  return usage.input + usage.cached + usage.cacheWrite + usage.output + usage.reasoning
}

export type AgentUsage = {
  agent: string
  usage: Usage
  sessions: number
  firstAt: number | undefined
  lastAt: number | undefined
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

export type ConversationUsage = {
  rootID: string
  title: string
  directory: string
  sessions: number
  subagents: number
  agents: string[]
  usage: Usage
  firstAt: number | undefined
  lastAt: number | undefined
  spanMs: number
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

export type ContextStats = {
  steps: number
  maxContext: number
  meanContext: number
  stepsOver300k: number
}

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

export type StartCostRow = { agent: string; median: number; samples: number }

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

export type SourceRow = { key: string; count: number; growth: number; downstream: number }
export type SourceAttribution = { rows: SourceRow[]; truncated: boolean }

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
  if (kind === "skill") return "skill"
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

export type Recommendation = {
  rule: string
  percent: number
  figure: string
  advice: string
  setting?: string | undefined
}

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
        figure: `context reaches ${formatTokens(context.maxContext)} tokens`,
        advice: `Compact earlier: the mean context is about ${q} times 150k`,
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
          advice: "Trim the output of tools",
          setting: "tool_output.max_bytes or tool_output.max_lines",
        })
      }
      const subagent = shareOf("subagent result")
      if (subagent > 0.2) {
        out.push({
          rule: "subagent-reports",
          percent: subagent * 100,
          figure: `${(subagent * 100).toFixed(1)}% of the re-read cost of new content comes from sub-agent results`,
          advice: "Ask the sub-agents for shorter reports",
        })
      }
      const skill = sources.rows.find((row) => row.key === "skill")
      const skillShare = shareOf("skill")
      if (skill !== undefined && skill.count >= 3 && skillShare < 0.01) {
        out.push({
          rule: "unused-skill",
          percent: skillShare * 100,
          figure: `a skill loaded ${skill.count} times for ${(skillShare * 100).toFixed(1)}% of the cost`,
          advice: "Take it out of the list",
        })
      }
    }
  }
  const heavy = startCost.filter((row) => row.median > 40_000)
  const samples = startCost.reduce((sum, row) => sum + row.samples, 0)
  if (heavy.length > 0 && samples > 0) {
    const first = [...heavy].sort((a, b) => b.median - a.median)[0]!
    out.push({
      rule: "heavy-start",
      percent: (100 * heavy.reduce((sum, row) => sum + row.samples, 0)) / samples,
      figure: `${first.agent}: ${formatTokens(first.median)} tokens to start a session`,
      advice: "Review the tools and the instructions that agent inherits",
    })
  }
  const long = conversations.filter((row) => row.spanMs > 86_400_000)
  if (long.length > 0 && input.totalTokens > 0) {
    const longTokens = long.reduce((sum, row) => sum + billedTokens(row.usage), 0)
    out.push({
      rule: "long-conversation",
      percent: (100 * longTokens) / input.totalTokens,
      figure: `${long.length} conversations over 24 hours`,
      advice: "One conversation per task",
    })
  }
  return out.sort((a, b) => b.percent - a.percent).slice(0, 5)
}

// ---------------------------------------------------------------------------
// Standing context samples and history
// ---------------------------------------------------------------------------

export type StandingSample = { agent: string; directory: string; sessionID: string; steps: number }

/**
 * Up to six agent+directory groups with the most steps, each with a recent
 * sample session. A `preferSessionID` (the session the panel was opened in) is
 * used for its own group when it belongs to it.
 */
export function standingSamples(
  db: Database,
  range?: Range,
  sessionID?: string,
  preferSessionID?: string,
): StandingSample[] {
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
  const samples: StandingSample[] = []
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

export type StandingSnapshot = {
  id: number
  agent: string
  directory: string
  sessionID: string | null
  firstAt: number
  lastAt: number
  fingerprint: string
  promptSource: string | null
  rows: { agentPrompt: number; instructions: number; tools: number; skills: number; codemode: number; other: number }
  total: number
  toolsCount: number
  skillsCount: number
}

export type StandingGroupHistory = {
  agent: string
  directory: string
  baseline: StandingSnapshot | undefined
  latest: StandingSnapshot
  snapshots: StandingSnapshot[]
  changed: boolean
  deltas: Array<{ key: keyof StandingSnapshot["rows"]; from: number; to: number; delta: number }>
  totalDelta: number
}

type SnapshotDbRow = {
  id: number
  agent: string
  directory: string
  session_id: string | null
  first_at: number
  last_at: number
  fingerprint: string
  prompt_source: string | null
  agent_prompt: number
  instructions: number
  tools: number
  skills: number
  codemode: number
  other: number
  total: number
  tools_count: number
  skills_count: number
}

function snapshotOf(row: SnapshotDbRow): StandingSnapshot {
  return {
    id: row.id,
    agent: row.agent,
    directory: row.directory,
    sessionID: row.session_id,
    firstAt: row.first_at,
    lastAt: row.last_at,
    fingerprint: row.fingerprint,
    promptSource: row.prompt_source,
    rows: {
      agentPrompt: row.agent_prompt,
      instructions: row.instructions,
      tools: row.tools,
      skills: row.skills,
      codemode: row.codemode,
      other: row.other,
    },
    total: row.total,
    toolsCount: row.tools_count,
    skillsCount: row.skills_count,
  }
}

/** Standing-context history per agent+directory within a range, with the baseline before it. */
export function standingHistory(db: Database, range?: Range): StandingGroupHistory[] {
  const rows = db
    .query(
      `SELECT id, agent, directory, session_id, first_at, last_at, fingerprint, prompt_source,
              agent_prompt, instructions, tools, skills, codemode, other, total, tools_count, skills_count
         FROM standing_snapshots ORDER BY agent, directory, first_at, id`,
    )
    .all() as SnapshotDbRow[]
  const groups = new Map<string, StandingSnapshot[]>()
  for (const row of rows) {
    const snapshot = snapshotOf(row)
    const key = `${snapshot.agent}\u0000${snapshot.directory}`
    const list = groups.get(key) ?? []
    list.push(snapshot)
    groups.set(key, list)
  }
  const to = range?.to
  const from = range?.from
  const result: StandingGroupHistory[] = []
  for (const list of groups.values()) {
    const visible = to === undefined ? list : list.filter((snapshot) => snapshot.firstAt < to)
    if (visible.length === 0) continue
    const latest = visible[visible.length - 1]!
    let baselineIndex = -1
    if (from === undefined) {
      baselineIndex = visible.length > 1 ? 0 : -1
    } else {
      for (let i = visible.length - 1; i >= 0; i -= 1) {
        if (visible[i]!.firstAt < from) {
          baselineIndex = i
          break
        }
      }
    }
    const inRange = from === undefined ? visible : visible.filter((snapshot) => snapshot.firstAt >= from)
    let baseline = baselineIndex >= 0 ? visible[baselineIndex] : undefined
    if (baseline === undefined && inRange.length > 1) baseline = inRange[0]
    const snapshots =
      baseline !== undefined && inRange.length > 0 && inRange[0]!.id !== baseline.id
        ? [baseline, ...inRange]
        : inRange.length > 0
          ? inRange
          : baseline !== undefined
            ? [baseline]
            : [...visible]
    const changed =
      (baseline !== undefined && baseline.fingerprint !== latest.fingerprint) ||
      snapshots.some((snapshot) => snapshot.fingerprint !== latest.fingerprint)
    const deltas: StandingGroupHistory["deltas"] = []
    if (baseline !== undefined) {
      for (const key of ["agentPrompt", "instructions", "tools", "skills", "codemode", "other"] as const) {
        const before = baseline.rows[key]
        const after = latest.rows[key]
        if (before !== after) deltas.push({ key, from: before, to: after, delta: after - before })
      }
    }
    result.push({
      agent: latest.agent,
      directory: latest.directory,
      baseline,
      latest,
      snapshots,
      changed,
      deltas,
      totalDelta: baseline === undefined ? 0 : latest.total - baseline.total,
    })
  }
  return result.sort((left, right) => Math.abs(right.totalDelta) - Math.abs(left.totalDelta) || left.agent.localeCompare(right.agent))
}
