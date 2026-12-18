import type { Database } from "bun:sqlite"
import { formatCost, formatMoney, formatTokens } from "../gui/lib/core"
import { textOf, truncateRich } from "../gui/lib/graph"
import { clampPanelWidth } from "../gui/lib/limits"
import {
  cacheDropsOf,
  cachePairs,
  cacheStatsByModel,
  cacheStatsOf,
  coverageOf,
  providerBreakdownOf,
  providerSummaryOf,
  gapReportOf,
  latencyGroupsOf,
  latencyOf,
  periodEnd,
  periodsOf,
  stepRows,
  switchesOf,
  timingRows,
  ttlEvidenceOf,
  type CacheStats,
  type PairRow,
  type ProviderSummary,
  type Dimension,
  type LatencyGroupRow,
  type SwitchRow,
} from "./stats/aggregates"
import {
  agents,
  billedTokens,
  contextStats,
  conversations,
  last5hTokens,
  recommend,
  sourceAttribution,
  startCost,
} from "./stats/insights"
import {
  cacheHitRatio,
  buildWhere,
  childSessionIDs,
  modelKey,
  models,
  otherUsageRows,
  overview,
  sessionUsageOf,
  sessions,
  spend,
  STEP_TIME,
  turns,
  type Filters,
} from "./stats/queries"
import type { DbInfo } from "./stats/maintenance"
import {
  agentsLines,
  contextRowNote,
  conversationLines,
  recommendationsLines,
  sourceLines,
  fixedContextSlotLine,
  startCostLines,
  tokensSummaryLines,
} from "../gui/lib/insights-lines"
import {
  cacheChartLines,
  cacheLines,
  dbLines,
  formatCount,
  formatGap,
  formatPercent,
  kvGrid,
  latencyLines,
  modelsLines,
  overviewLines,
  periodLines,
  providerSummaryLines,
  providerLines,
  sessionsLines,
  truncate,
  turnsLines,
  turnsViewLines,
  type ActivityPoint,
  type CacheSeriesPoint,
  type CacheModelRow,
  type DimensionKey,
  type Granularity,
  type LineFormatOptions,
  type PanelLine,
  type PanelRow,
  type PanelView,
  type RangeKey,
} from "../gui/lib/panel-data"

/**
 * The panel's data assembly: read the database, run the queries the active view
 * needs and hand plain lines to the renderer. Kept out of the component so
 * every view can be asserted from an in-memory database, exactly as the CLI
 * report renders it.
 */

export type TurnsScope = "session" | "all"

/** Everything the panel shows, in one request object. */
export type PanelRequest = {
  db: Database
  view: PanelView
  range: RangeKey
  filters: Filters
  granularity: Granularity
  turnsScope: TurnsScope
  sort: string
  sortDesc: boolean
  sessionID: string
  sessionStart: number | undefined
  now: number
  format?: LineFormatOptions | undefined
  /** Drill-down target: when set, the panel shows this detail instead. */
  detail?: PanelRow | undefined
  /** The database view's own state: where the file is and what it holds. */
  database?: DbInfo | undefined
  /** Set when the last vacuum could not take the write lock. */
  busy?: boolean | undefined
  /** `false` hides list-price estimates in every view. */
  estimates?: boolean | undefined
  /** What the models view breaks down by. */
  dimension?: DimensionKey | undefined
  width: number
}

/** Sorting options per view; the first is the default. */
export function detailLabel(row: PanelRow): string {
  switch (row.kind) {
    case "model":
      return `model ${row.variant !== undefined ? `${row.value} ${row.variant}` : row.value}`
    case "session":
    case "conversation":
    case "turn":
      return `session ${row.value}`
    case "period":
      return `period ${row.value}`
    case "provider":
      return `provider ${row.value}`
    case "fixedContextRow":
      return `fixed context · ${row.value}`
    case "recommendation":
      return `recommendation · ${row.value}`
    case "backfill":
      return "backfill list-price estimates"
    case "vacuum":
      return "compact database"
    case "backfillHost":
      return "backfill from the OpenCode database (metadata and sizes only)"
    case "prune":
      return `prune older than ${row.value} days`
    case "wipe":
      return "wipe all recorded usage"
  }
}

/** Build the panel lines for the request. Never throws: a failure is a line. */
export function buildPanel(request: PanelRequest): PanelLine[] {
  // The service clamps before it asks, but this function is also the report's
  // and the tests' entry point: keep the formatters and the final guard on one
  // width whatever the caller used.
  const width = clampPanelWidth(request.width)
  try {
    // The view formatters fit their tables, but a note or a detail line can
    // still be wider than a very narrow panel. This is the last line of
    // defence: nothing reaches a renderer wider than the width it asked for.
    return build({ ...request, width }).map((line) => {
      if (line.text.length <= width) return line
      if (line.parts !== undefined) {
        const parts = truncateRich(line.parts, width)
        return { ...line, text: textOf(parts), parts }
      }
      return { ...line, text: truncate(line.text, width) }
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return [{ text: truncate(`stats query failed: ${message}`, width), tone: "warning" }]
  }
}

function build(request: PanelRequest): PanelLine[] {
  const { db, view, now, sessionStart, width } = request
  const estimates = request.estimates !== false
  // The `session` range is the session itself, not "everything recorded after it
  // started": siblings and subagents run in that window too.
  const scoped = request.range === "session" && request.sessionID !== ""
  const range = scoped ? undefined : request.range === "session" ? (sessionStart === undefined ? undefined : { from: sessionStart }) : rangeForRequest(request.range, now)
  const filters: Filters = scoped ? { ...request.filters, sessionID: request.sessionID } : request.filters
  if (request.detail !== undefined) return buildDetail(request, range, filters, estimates)

  switch (view) {
    case "overview": {
      const usage = overview(db, range, filters)
      const sessionUsage =
        request.sessionID === "" ? undefined : overview(db, undefined, { ...request.filters, sessionID: request.sessionID })
      // Subagents are their own sessions; showing them apart explains why the
      // line's `sess` segment (one session) is smaller than the whole family.
      // The model/provider filters apply to them too, or the rollup would
      // disagree with the session block above it. The session filter does not:
      // these are other sessions.
      const childIDs = request.sessionID === "" ? [] : childSessionIDs(db, request.sessionID)
      const childFilters: Filters = { ...request.filters, sessionID: undefined }
      const children = childIDs.length === 0 ? [] : sessionUsageOf(db, childIDs, childFilters)
      return overviewLines(
        {
          usage,
          session: sessionUsage,
          ...(children.length > 0 ? { subagents: children } : {}),
          range: request.range,
          activity: activityOf(db, range, filters, now),
          coverage: coverageOf(db, { range, filters }),
          estimates,
        },
        width,
      )
    }
    case "models": {
      const dimension = request.dimension ?? "model"
      if (dimension === "provider") {
        return providerSummaryLines(
          sortProviders(providerSummaryOf(stepRows(db, { range, filters })), request.sort, request.sortDesc, estimates),
          width,
          40,
          estimates,
        )
      }
      if (dimension === "agent") {
        return agentsLines(
          sortAgents(agents(db, range, filters), request.sort, request.sortDesc, estimates),
          width,
          40,
          estimates,
        )
      }
      const rows = sortModels(models(db, range, filters), request.sort, request.sortDesc, estimates)
      // One read of the pairs serves the reuse table and the switch counts.
      const pairs = cachePairs(db, { range, filters })
      const switches = switchesOf(pairs)
      return modelsLines(
        rows,
        width,
        {
          cache: cacheByModel(pairs),
          switches: switchesByModel(switches.rows),
        },
        40,
        estimates,
      )
    }
    case "tokens": {
      // The tokens view ignores model/provider filters: fixed-context and
      // snapshots are properties of an agent and its project, not of a model.
      const tokensFilters: Filters | undefined =
        scoped && request.sessionID !== "" ? { sessionID: request.sessionID } : undefined
      const usage = overview(db, range, tokensFilters)
      const convs = conversations(db, range, tokensFilters)
      const context = contextStats(db, range, tokensFilters)
      const sources = sourceAttribution(db, range, tokensFilters)
      const start = startCost(db, range, tokensFilters)
      const burn = last5hTokens(db, now, tokensFilters)
      const totalTokens = billedTokens(usage)
      const recommendations = recommend({
        context,
        sources,
        startCost: start,
        conversations: convs,
        totalTokens,
      })
      const subagents = convs.reduce((sum, row) => sum + row.subagents, 0)
      return [
        ...tokensSummaryLines({
          tokens: totalTokens,
          steps: usage.steps,
          conversations: convs.length,
          subagents,
          cacheHit: cacheHitRatio(usage),
          burn,
          width,
        }),
        contextRowNote(context, width),
        { text: "", tone: "muted" },
        ...sourceLines(sources, width).map((line) => ({ ...line, slot: "contextGrowth" as const })),
        { text: "", tone: "muted" },
        fixedContextSlotLine(),
        { text: "", tone: "muted" },
        ...startCostLines(start, width),
        { text: "", tone: "muted" },
        ...recommendationsLines(recommendations, width),
      ]
    }
    case "cache": {
      // One read of the pairs serves the losses, the TTL bounds and the
      // survival buckets: they are three views of the same comparison.
      const pairs = cachePairs(db, { range, filters })
      const drops = cacheDropsOf(db, pairs)
      const steps = stepRows(db, { range, filters })
      const lossKeys = new Set(drops.map((drop) => `${drop.sessionID}:${drop.messageID}`))
      const series: CacheSeriesPoint[] = [...steps]
        .sort((left, right) => left.at - right.at)
        .map((step) => {
          const prompt = step.input + step.cached + step.cacheWrite
          return {
            at: step.at,
            prompt,
            cached: step.cached,
            fresh: step.input,
            write: step.cacheWrite,
            hit: prompt > 0 ? step.cached / prompt : undefined,
            loss: lossKeys.has(`${step.sessionID}:${step.messageID}`),
          }
        })
      return cacheLines(
        {
          drops,
          evidence: ttlEvidenceOf(pairs),
          gap: gapReportOf(pairs),
          models: topCacheModels(pairs),
          summary: cacheStatsOf(db, { range, filters }),
          series,
        },
        width,
      )
    }
    case "periods": {
      const rows = periodsOf(stepRows(db, { range, filters }), request.granularity, otherUsageRows(db, range, filters))
      // Summing the per-period distinct session counts counts a session once
      // per period; the total row uses the range's own distinct count.
      const sessions = overview(db, range, filters).sessions
      return periodLines(rows, width, request.granularity, 40, estimates, sessions)
    }
    case "latency": {
      // One read of the timings serves the overall block and the group table.
      const timings = timingRows(db, { range, filters })
      const by: Dimension = filters.modelID !== undefined ? "provider" : "model"
      return latencyLines(
        latencyOf(timings),
        width,
        sortLatency(latencyGroupsOf(timings, by), request.sort, request.sortDesc),
        14,
        estimates,
      )
    }
    case "sessions": {
      const rows = sortSessions(sessions(db, { range, filters, limit: 200 }), request.sort, request.sortDesc, estimates)
      const child = rows.filter((row) => row.parentID !== undefined && rows.some((parent) => parent.sessionID === row.parentID))
      const convs = conversations(db, range, filters)
      const totalTokens = billedTokens(overview(db, range, filters))
      return [
        ...sessionsLines(rows, width, {
          limit: 20,
          estimates,
          rollup: {
            subagentSteps: child.reduce((sum, row) => sum + row.steps, 0),
            subagentCost: child.reduce((sum, row) => sum + row.cost, 0),
            subagentListCost: child.reduce((sum, row) => sum + row.listCost, 0),
          },
        }),
        { text: "", tone: "muted" },
        ...conversationLines(convs, width, {
          estimates,
          totalTokens,
        }),
      ]
    }
    case "db":
      // The path and the file's size are the panel's, not the database's: a
      // builder without them says so instead of inventing a location.
      return request.database === undefined
        ? [{ text: "the database location is unavailable to this panel", tone: "warning" }]
        : dbLines({ info: request.database, busy: request.busy, now, estimates }, width)
    case "go":
      // Quotas are live host state, not database rows. The TUI and Desktop
      // render this view from their own client; a direct RPC caller gets an
      // explanation instead of an empty table.
      return [
        {
          text: "OpenCode Go quota is read by the TUI and Desktop from the host; it is not stored in this database.",
          tone: "muted",
        },
      ]
    case "turns": {
      // The this-session range is one session; the scope control cannot widen
      // it, even when a persisted setting still says "all sessions".
      const scope: TurnsScope = scoped ? "session" : request.turnsScope
      const sessionID = scope === "session" ? request.sessionID : undefined
      const rows = sortTurns(turns(db, { sessionID, range, filters, limit: 300 }), request.sort, request.sortDesc, estimates)
      const titles =
        scope === "all"
          ? new Map(sessions(db, { range, filters, limit: 200 }).map((row) => [row.sessionID, row.title ?? row.sessionID]))
          : undefined
      return turnsViewLines(rows, width, { ...request.format, estimates, sessionTitles: titles })
    }
  }
}

function rangeForRequest(key: RangeKey, now: number): { from?: number | undefined; to?: number | undefined } | undefined {
  switch (key) {
    case "today": {
      const start = new Date(now)
      start.setHours(0, 0, 0, 0)
      return { from: start.getTime() }
    }
    case "7d":
      return { from: now - 7 * 24 * 60 * 60 * 1000 }
    case "30d":
      return { from: now - 30 * 24 * 60 * 60 * 1000 }
    default:
      return undefined
  }
}

// ---------------------------------------------------------------------------
// Detail screens
// ---------------------------------------------------------------------------

function buildDetail(
  request: PanelRequest,
  range: { from?: number | undefined; to?: number | undefined } | undefined,
  filters: Filters,
  estimates: boolean,
): PanelLine[] {
  const row = request.detail!
  const db = request.db
  const width = request.width
  const head: PanelLine = { text: detailLabel(row), tone: "accent" }
  // TUI-only key hint: the desktop detail header has its own Back button and
  // filters `hint` lines out.
  const back: PanelLine = { text: "backspace returns · the header shows where you came from", tone: "muted", hint: true }

  if (row.kind === "model") {
    // The identity is the model *and* its variant: the variant is a different
    // model for the provider, so it gets its own detail.
    const scoped: Filters = { ...filters, modelKey: modelKey(row.value, row.variant) }
    const stats = cacheStatsOf(db, { range, filters: scoped })
    // One read of the steps serves the provider breakdown and the latency.
    const steps = stepRows(db, { range, filters: scoped })
    return [
      head,
      // One pair per line at a narrow width, two when they fit: the stats head
      // used to be a single 87-column line that a 68-column panel cut.
      ...kvGrid(
        [
          ["steps", formatCount(stats.steps)],
          ["in", formatTokens(stats.prompt - stats.cached)],
          ["prompt", formatTokens(stats.prompt)],
          ["cached", formatTokens(stats.cached)],
          ["write", formatTokens(stats.cacheWrite)],
          ["hit", percent(stats.hit)],
          ["p50", percent(stats.hitP50)],
        ],
        width,
      ),
      { text: "", tone: "muted" },
      ...providerLines(providerBreakdownOf(steps), width, 40, estimates),
      { text: "", tone: "muted" },
      // One model, so its latency is worth reading per provider: that is what
      // the model's own identity no longer separates.
      ...latencyLines(latencyOf(steps), width, latencyGroupsOf(steps, "provider"), 14, estimates),
      { text: "", tone: "muted" },
      back,
    ]
  }
  if (row.kind === "session" || row.kind === "conversation" || row.kind === "turn") {
    const rows = turns(db, { sessionID: row.value, limit: 80 })
    return [head, { text: "", tone: "muted" }, ...turnsLines(rows, width, { ...request.format, estimates }), { text: "", tone: "muted" }, back]
  }
  if (row.kind === "provider") {
    // A provider detail: every model it served, then its latency.
    const scoped: Filters = { ...filters, provider: row.value }
    // One read of the steps serves the reuse line and the latency block.
    const steps = stepRows(db, { range, filters: scoped })
    const stats = cacheStatsOf(db, { range, filters: scoped })
    return [
      head,
      ...kvGrid(
        [
          ["steps", formatCount(stats.steps)],
          ["in", formatTokens(stats.prompt - stats.cached)],
          ["prompt", formatTokens(stats.prompt)],
          ["cached", formatTokens(stats.cached)],
          ["hit", percent(stats.hit)],
          ["p50", percent(stats.hitP50)],
        ],
        width,
      ),
      { text: "", tone: "muted" },
      ...providerLines(providerBreakdownOf(steps), width, 40, estimates),
      { text: "", tone: "muted" },
      ...latencyLines(latencyOf(steps), width, latencyGroupsOf(steps, "model"), 14, estimates),
      { text: "", tone: "muted" },
      back,
    ]
  }
  if (row.kind === "recommendation") {
    return recommendationDetail(request, range, filters, estimates, row.value, head, back)
  }
  if (row.kind === "period") {
    // The bucket is one row of the period report: the providers must be the
    // ones of this bucket, not of the whole range the report was built from.
    const periods = periodsOf(stepRows(db, { range, filters }), request.granularity)
    const period = periods.find((entry) => entry.key === row.value)
    // The detail is the intersection of the bucket and the range the report
    // was built for; a period at the edge of a bounded range must not pull in
    // the steps that the range excluded.
    const from = period === undefined ? 0 : Math.max(period.at, range?.from ?? period.at)
    const to =
      period === undefined ? 0 : Math.min(periodEnd(period.at, request.granularity), range?.to ?? Number.POSITIVE_INFINITY)
    const steps = period === undefined ? [] : stepRows(db, { range: { from, to }, filters })
    const periodPairs = cachePairs(db, { range: { from, to }, filters })
    const periodDrops = cacheDropsOf(db, periodPairs)
    const lossKeys = new Set(periodDrops.map((drop) => `${drop.sessionID}:${drop.messageID}`))
    const series = [...steps]
      .sort((left, right) => left.at - right.at)
      .map((step) => {
        const prompt = step.input + step.cached + step.cacheWrite
        return {
          at: step.at,
          prompt,
          cached: step.cached,
          fresh: step.input,
          write: step.cacheWrite,
          hit: prompt > 0 ? step.cached / prompt : undefined,
          loss: lossKeys.has(`${step.sessionID}:${step.messageID}`),
        }
      })
    const hitChart = cacheChartLines(series, width)
    return [
      head,
      { text: `${formatCount(period?.steps ?? 0)} steps`, tone: "muted" },
      ...(hitChart.length > 0 ? [{ text: "", tone: "muted" } as PanelLine, ...hitChart] : []),
      { text: "", tone: "muted" },
      ...providerSummaryLines(providerSummaryOf(steps), width, 40, estimates),
      { text: "", tone: "muted" },
      back,
    ]
  }
  return [head, back]
}

function percent(value: number | undefined): string {
  return value === undefined ? "–" : `${(value * 100).toFixed(1)}%`
}

const RULE_DETAIL: Record<string, { why: string; action: string; setting?: string | undefined }> = {
  "long-context": {
    why: "the context sits above 300k tokens on a meaningful share of steps, so every request re-sends a large prompt and compaction is happening late.",
    action: "Set compaction.buffer lower so compaction triggers earlier.",
    setting: "compaction.buffer",
  },
  "shell-output": {
    why: "shell output is imported into the context and then re-read by later steps; trimming it reduces every subsequent prompt.",
    action: "Trim the output of tools with tool_output.max_bytes or tool_output.max_lines.",
    setting: "tool_output.max_bytes or tool_output.max_lines",
  },
  "subagent-reports": {
    why: "sub-agent final reports enter the parent context and are re-read by the steps that follow.",
    action: "Ask sub-agents for shorter final reports.",
  },
  "unused-skill": {
    why: "a skill catalog entry or activation is loaded repeatedly but accounts for very little of the re-read cost; the catalog itself is part of every request.",
    action: "Remove unused skills from the catalog or disable their auto-invocation.",
  },
  "heavy-start": {
    why: "new sessions of an agent start with a large fixed prompt because of the tools, instructions and skills it inherits.",
    action: "Review the tools and instructions that the agent inherits.",
  },
  "long-conversation": {
    why: "conversations kept open for more than 24 hours accumulate turns and re-read older context; a fresh conversation per task keeps each context smaller and the cache healthier.",
    action: "Start a new conversation for each task.",
  },
}

function wrapTone(text: string, width: number, tone: PanelLine["tone"] = "muted"): PanelLine[] {
  const words = text.split(/\s+/).filter((word) => word !== "")
  const lines: PanelLine[] = []
  let line = ""
  for (const word of words) {
    const next = line === "" ? word : `${line} ${word}`
    if (next.length > width && line !== "") {
      lines.push({ text: line, tone })
      line = word
    } else {
      line = next
    }
  }
  if (line !== "") lines.push({ text: truncate(line, width), tone })
  return lines
}

function recommendationDetail(
  request: PanelRequest,
  range: { from?: number | undefined; to?: number | undefined } | undefined,
  filters: Filters,
  estimates: boolean,
  rule: string,
  head: PanelLine,
  back: PanelLine,
): PanelLine[] {
  const db = request.db
  const width = request.width
  const info = RULE_DETAIL[rule]
  const lines: PanelLine[] = [head]
  if (info === undefined) return [...lines, { text: "no detail is available for this rule", tone: "muted" }, { text: "", tone: "muted" }, back]
  lines.push(...wrapTone(info.why, width))
  lines.push(...wrapTone(info.action, width, "base"))
  if (info.setting !== undefined) lines.push({ text: truncate(`setting: ${info.setting}`, width), tone: "muted" })
  lines.push({ text: "", tone: "muted" })
  // The tokens view ignores model/provider filters; the detail must match it.
  const scoped: Filters | undefined = filters.sessionID !== undefined && filters.sessionID !== "" ? { sessionID: filters.sessionID } : undefined
  const money = (cost: number, listCost: number): string =>
    (estimates ? formatMoney(cost, listCost) : undefined) ?? formatCost(cost)

  if (rule === "long-context") {
    const stats = contextStats(db, range, scoped)
    lines.push({ text: truncate(`mean context ${formatTokens(stats.meanContext)} · max ${formatTokens(stats.maxContext)} · ${formatCount(stats.stepsOver300k)} of ${formatCount(stats.steps)} steps over 300k`, width), tone: "base" })
    lines.push({ text: truncate("threshold: max context > 300k and mean context at least ~300k (2 × 150k)", width), tone: "muted" })
  } else if (rule === "shell-output" || rule === "subagent-reports" || rule === "unused-skill") {
    const sources = sourceAttribution(db, range, scoped)
    if (sources.truncated) {
      lines.push({ text: "the period is too large to attribute sources without truncation", tone: "warning" })
    } else {
      const totalDown = sources.rows.reduce((sum, row) => sum + row.downstream, 0)
      const shareOf = (row: { downstream: number }) => (totalDown > 0 ? row.downstream / totalDown : 0)
      if (rule === "shell-output") {
        const row = sources.rows.find((entry) => entry.key === "shell")
        if (row !== undefined) {
          lines.push({
            text: truncate(`shell · ${formatCount(row.count)} items · entered ≈${formatTokens(row.growth)} · re-read ≈${formatTokens(row.downstream)} · ${formatPercent(shareOf(row), 0)} of re-read cost`, width),
            tone: "base",
          })
        } else {
          lines.push({ text: "no shell output attributed in this range", tone: "muted" })
        }
        lines.push({ text: truncate("threshold: shell accounts for more than 25% of re-read cost", width), tone: "muted" })
      } else if (rule === "subagent-reports") {
        const row = sources.rows.find((entry) => entry.key === "subagent result")
        if (row !== undefined) {
          lines.push({
            text: truncate(`sub-agent results · ${formatCount(row.count)} items · entered ≈${formatTokens(row.growth)} · re-read ≈${formatTokens(row.downstream)} · ${formatPercent(shareOf(row), 0)} of re-read cost`, width),
            tone: "base",
          })
        } else {
          lines.push({ text: "no sub-agent results attributed in this range", tone: "muted" })
        }
        lines.push({ text: truncate("threshold: sub-agent results account for more than 20% of re-read cost", width), tone: "muted" })
      } else {
        const skills = sources.rows
          .filter((entry) => entry.key === "skill" || entry.key.startsWith("skill:"))
          .sort((a, b) => b.count - a.count || a.downstream - b.downstream)
        if (skills.length === 0) {
          lines.push({ text: "no skill loads were attributed in this range", tone: "muted" })
        }
        for (const entry of skills.slice(0, 20)) {
          const name = entry.key.startsWith("skill:") ? entry.key.slice(6) : "unnamed skill"
          lines.push({
            text: truncate(`  ${name} · loaded ${formatCount(entry.count)}× · entered ≈${formatTokens(entry.growth)} · re-read ≈${formatTokens(entry.downstream)} · ${formatPercent(shareOf(entry), 1)} of re-read cost`, width),
            tone: "base",
          })
        }
        lines.push({ text: truncate("threshold: loaded at least 3 times and under 1% of re-read cost", width), tone: "muted" })
        if (skills.some((entry) => entry.key === "skill")) {
          lines.push(...wrapTone("Historical host data exposes only the generic skill tool, so those loads cannot be attributed to a specific skill; live skill activations record the skill name.", width))
        }
      }
    }
  } else if (rule === "heavy-start") {
    const rows = startCost(db, range, scoped?.sessionID !== undefined ? { sessionID: scoped.sessionID } : undefined)
    for (const entry of rows.slice(0, 20)) {
      const heavy = entry.median > 40_000 ? " · above 40k" : ""
      lines.push({
        text: truncate(`  ${entry.agent} · first request median ${formatTokens(entry.median)} tokens · ${formatCount(entry.samples)} new sessions${heavy}`, width),
        tone: entry.median > 40_000 ? "base" : "muted",
      })
    }
    if (rows.length === 0) lines.push({ text: "no new sessions started in this range", tone: "muted" })
    lines.push({ text: truncate("threshold: median first request above 40k tokens", width), tone: "muted" })
  } else if (rule === "long-conversation") {
    const convs = conversations(db, range, scoped)
    const total = convs.reduce((sum, entry) => sum + billedTokens(entry.usage), 0)
    const long = convs.filter((entry) => entry.spanMs > 86_400_000).sort((a, b) => billedTokens(b.usage) - billedTokens(a.usage))
    if (long.length === 0) {
      lines.push({ text: "no conversation over 24 hours in this range", tone: "muted" })
    }
    for (const entry of long.slice(0, 15)) {
      const tokens = billedTokens(entry.usage)
      const share = total > 0 ? tokens / total : undefined
      lines.push({
        text: truncate(`  ${entry.title.trim() || "Untitled"} · ${formatGap(entry.spanMs)} · ${formatTokens(tokens)} tokens (${formatPercent(share, 0)}) · ${money(entry.usage.cost, entry.usage.listCost)}${entry.agents.length > 0 ? ` · ${entry.agents.join(", ")}` : ""}`, width),
        tone: "base",
      })
    }
    if (long.length > 15) lines.push({ text: truncate(`  … ${formatCount(long.length - 15)} more conversations`, width), tone: "muted" })
    lines.push({ text: truncate("threshold: span between the first and last step above 24 h", width), tone: "muted" })
  }
  lines.push({ text: "", tone: "muted" })
  lines.push(back)
  return lines
}

// ---------------------------------------------------------------------------
// Sorting
// ---------------------------------------------------------------------------

function sortModels(rows: ReturnType<typeof models>, sort: string, desc: boolean, estimates = true): ReturnType<typeof models> {
  // `desc` is the user-facing direction: descending means the larger value
  // comes first. The comparator reads `pick(right) - pick(left)`, so the
  // multiplier must be +1 for descending, not -1.
  const sign = desc ? 1 : -1
  const pick = (model: (typeof rows)[number]): number => {
    if (sort === "cached") return model.totals.cached
    if (sort === "hit") {
      const prompt = model.totals.input + model.totals.cached + model.totals.cacheWrite
      return prompt > 0 ? model.totals.cached / prompt : -1
    }
    if (sort === "out") return model.totals.output + model.totals.reasoning
    if (sort === "cost") return estimates ? spend(model.totals) : model.totals.cost
    return model.totals.steps
  }
  return [...rows].sort((left, right) => sign * (pick(right) - pick(left)))
}

function sortAgents(rows: ReturnType<typeof agents>, sort: string, desc: boolean, estimates = true): ReturnType<typeof agents> {
  const sign = desc ? 1 : -1
  const pick = (row: (typeof rows)[number]): number => {
    if (sort === "cached") return row.usage.cached
    if (sort === "hit") {
      const prompt = row.usage.input + row.usage.cached + row.usage.cacheWrite
      return prompt > 0 ? row.usage.cached / prompt : -1
    }
    if (sort === "out") return row.usage.output + row.usage.reasoning
    if (sort === "cost") return estimates ? spend(row.usage) : row.usage.cost
    return row.usage.steps
  }
  return [...rows].sort((left, right) => sign * (pick(right) - pick(left)))
}

function sortProviders(rows: readonly ProviderSummary[], sort: string, desc: boolean, estimates = true): ProviderSummary[] {
  // `desc` is the user-facing direction: descending means the larger value
  // comes first. The comparator reads `pick(right) - pick(left)`, so the
  // multiplier must be +1 for descending, not -1.
  const sign = desc ? 1 : -1
  const pick = (row: (typeof rows)[number]): number => {
    if (sort === "cached") return row.cache.cached
    if (sort === "hit") return row.cache.hit ?? -1
    if (sort === "cost") return estimates ? spend(row.usage) : row.usage.cost
    if (sort === "share") return row.share
    if (sort === "tps") return row.tps ?? -1
    if (sort === "ttft") return row.ttft ?? -1
    return row.usage.steps
  }
  return [...rows].sort((left, right) => sign * (pick(right) - pick(left)))
}

function sortLatency(rows: readonly LatencyGroupRow[], sort: string, desc: boolean): LatencyGroupRow[] {
  // `desc` is the user-facing direction: descending means the larger value
  // comes first. The comparator reads `pick(right) - pick(left)`, so the
  // multiplier must be +1 for descending, not -1.
  const sign = desc ? 1 : -1
  const pick = (row: (typeof rows)[number]): number => {
    if (sort === "tps") return row.tps.p50 ?? -1
    if (sort === "ttft") return row.ttft.p50 ?? -1
    if (sort === "wall") return row.wall.p50 ?? -1
    return row.count
  }
  return [...rows].sort((left, right) => sign * (pick(right) - pick(left)))
}

function sortSessions(rows: ReturnType<typeof sessions>, sort: string, desc: boolean, estimates = true): ReturnType<typeof sessions> {
  // `desc` is the user-facing direction: descending means the larger value
  // comes first. The comparator reads `pick(right) - pick(left)`, so the
  // multiplier must be +1 for descending, not -1.
  const sign = desc ? 1 : -1
  const pick = (row: (typeof rows)[number]): number => {
    if (sort === "steps") return row.steps
    if (sort === "cached") return row.cached
    if (sort === "cost") return estimates ? spend(row) : row.cost
    return row.lastAt ?? 0
  }
  return [...rows].sort((left, right) => sign * (pick(right) - pick(left)))
}

function sortTurns(rows: ReturnType<typeof turns>, sort: string, desc: boolean, estimates = true): ReturnType<typeof turns> {
  // `desc` is the user-facing direction: descending means the larger value
  // comes first. The comparator reads `pick(right) - pick(left)`, so the
  // multiplier must be +1 for descending, not -1.
  const sign = desc ? 1 : -1
  const pick = (row: (typeof rows)[number]): number => {
    if (sort === "cost") return estimates ? spend(row.totals) : row.totals.cost
    if (sort === "tokens") return row.totals.cached + row.totals.input + row.totals.cacheWrite + row.totals.output + row.totals.reasoning
    return row.endAt ?? 0
  }
  return [...rows].sort((left, right) => sign * (pick(right) - pick(left)))
}

// ---------------------------------------------------------------------------
// Small derived series
// ---------------------------------------------------------------------------

/** Token reuse per model, for the models view and the cache view. */
export function cacheByModel(pairs: readonly PairRow[]): Map<string, CacheStats> {
  const map = new Map<string, CacheStats>()
  for (const row of cacheStatsByModel(pairs)) {
    map.set(modelKey(row.modelID, row.variant), row.cache)
  }
  return map
}

/** The switch summary per `modelKey`, as the models view reads it. */
export function switchesByModel(rows: readonly SwitchRow[]): Map<string, SwitchRow> {
  return new Map(rows.map((row) => [modelKey(row.modelID, row.variant), row]))
}

/** The cache table of the cache view: the models holding the most cache. */
function topCacheModels(pairs: readonly PairRow[]): CacheModelRow[] {
  return cacheStatsByModel(pairs)
    .slice(0, 10)
    .map((row) => ({ usage: { modelID: row.modelID, variant: row.variant }, cache: row.cache }))
}

/**
 * Steps per bucket for the overview sparkline. The bucket size is chosen so a
 * range reads as roughly 48 bars, and always from a fixed ladder so the axis is
 * stable between refreshes.
 */
function activityOf(
  db: Database,
  range: { from?: number | undefined; to?: number | undefined } | undefined,
  filters: Filters | undefined,
  now: number,
): ActivityPoint[] {
  // The sparkline is part of the filtered overview: a session or model view
  // must not draw the activity of every other session. The range and filters
  // are the same ones the step aggregates use.
  const filter = buildWhere(range, filters, STEP_TIME)
  // All time has no lower bound: span the filtered window instead of starting
  // at the epoch, or the sparkline would be one bar of data and 46 of nothing.
  const earliest = db.query(`SELECT MIN(${STEP_TIME}) AS at FROM steps ${filter.where}`).get(...filter.params) as {
    at: number | null
  } | null
  const from = range?.from ?? earliest?.at ?? 0
  const to = range?.to ?? now
  const span = Math.max(1, to - from)
  const ladder = [3_600_000, 3 * 3_600_000, 6 * 3_600_000, 12 * 3_600_000, 86_400_000, 3 * 86_400_000, 7 * 86_400_000, 30 * 86_400_000]
  const bucket = ladder.find((size) => span / size <= 48) ?? ladder[ladder.length - 1]!
  const rows = db
    .query(
      `SELECT CAST(${STEP_TIME} / ? AS INTEGER) AS bucket,
              COUNT(*) AS steps,
              COALESCE(SUM(input_tokens), 0) AS fresh,
              COALESCE(SUM(cache_read), 0) AS cached,
              COALESCE(SUM(cache_write), 0) AS write
         FROM steps ${filter.where}
        GROUP BY bucket ORDER BY bucket`,
    )
    .all(bucket, ...filter.params) as Array<{ bucket: number; steps: number; fresh: number; cached: number; write: number }>
  if (rows.length === 0) return []
  const first = Math.floor(from / bucket)
  const last = rows[rows.length - 1]!.bucket
  const series: ActivityPoint[] = []
  for (let index = first; index <= last; index += 1) {
    const row = rows.find((entry) => entry.bucket === index)
    series.push({
      at: index * bucket,
      bucketMs: bucket,
      steps: row?.steps ?? 0,
      fresh: row?.fresh ?? 0,
      cached: row?.cached ?? 0,
      write: row?.write ?? 0,
    })
  }
  return series
}
