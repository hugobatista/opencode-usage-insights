/**
 * Pure builders from query results to the native Desktop view model.
 *
 * Every view is built from the same inputs the monospace formatter uses, so
 * the TUI and Desktop keep the same numbers while the Desktop draws cards,
 * rounded meters and native charts.
 */
import {
  DEFAULT_FIELDS,
  DEFAULT_LABELS,
  displayTotals,
  formatClock,
  formatCost,
  formatDuration,
  formatMoney,
  formatSpend,
  formatTokens,
  type LineFields,
  type LineLabels,
  type TurnTotalsView,
} from "./core"
import { hitTone } from "./graph"
import {
  count,
  formatCount,
  formatGap,
  formatMs,
  formatPercent,
  formatRateValue,
  formatTps,
  granularityLabel,
  turnStats,
  usageBuckets,
  type ActivityPoint,
  type CacheModelRow,
  type CacheSeriesPoint,
  type Granularity,
  type LineFormatOptions,
  type PanelRow,
  type PanelTone,
  type UsageBuckets,
} from "./panel-data"
import { billedTokens, modelKey } from "./usage"
import {
  LOSS_BADGE,
  lossBadge,
  lossLegend,
  nativeTone,
  type NativeAxisLabel,
  type NativeBlock,
  type NativeChartColumn,
  type NativeLegend,
  type NativeMetric,
  type NativeRow,
  type NativeStat,
  type NativeTone,
  type NativeView,
} from "./view-model"
import type {
  AgentUsage,
  CacheDropRow,
  CacheStats,
  ContextStats,
  ConversationUsage,
  CoverageReport,
  DbInfo,
  GapReport,
  LatencyGroupRow,
  LatencyReport,
  LatencyStats,
  ModelUsage,
  Overview,
  PeriodGranularity,
  PeriodRow,
  ProviderRow,
  ProviderSummary,
  Recommendation,
  SessionUsage,
  SourceAttribution,
  StartCostRow,
  TtlEvidenceRow,
  TurnUsage,
} from "./types"

type ScopeUsage = {
  steps: number
  input: number
  cached: number
  cacheWrite: number
  output: number
  reasoning: number
  cost: number
  listCost?: number | undefined
  sessions?: number | undefined
  prompts?: number | undefined
  otherCost?: number | undefined
  firstAt?: number | undefined
  lastAt?: number | undefined
  tps?: number | undefined
  requestTps?: number | undefined
  ttft?: number | undefined
}

const HEADING_TONE: NativeTone = "accent"

function spendText(usage: { cost: number; listCost: number }, estimates: boolean): string {
  return (estimates ? formatMoney(usage.cost, usage.listCost) : undefined) ?? formatCost(usage.cost)
}

function spendCell(usage: { cost: number; listCost: number }, estimates: boolean): string {
  return formatSpend(usage.cost, estimates ? usage.listCost : 0)
}

function promptOf(usage: { input: number; cached: number; cacheWrite: number }): number {
  return usage.input + usage.cached + usage.cacheWrite
}

function modelLabel(modelID: string, variant: string | undefined): string {
  return `${modelID}${variant === undefined ? "" : ` ${variant}`}`
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)]
}

function basename(path: string): string {
  if (path === "") return ""
  const parts = path.replace(/[\\/]+$/, "").split(/[\\/]/)
  return parts[parts.length - 1] || path
}

function titleOf(title: string): string {
  return title.trim() || "Untitled"
}

function bucketLabel(at: number, bucketMs: number): string {
  const date = new Date(at)
  return bucketMs >= 86_400_000
    ? date.toLocaleDateString("en-GB", { day: "numeric", month: "short" })
    : date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })
}

function hitViewTone(hit: number | undefined): NativeTone {
  return nativeTone(hitTone(hit))
}

function meterTone(tone: PanelTone | undefined): NativeTone {
  const mapped = nativeTone(tone)
  return mapped === "base" ? "accent" : mapped
}

function hitStat(hit: number | undefined): NativeStat {
  return {
    label: "hit",
    text: formatPercent(hit),
    tone: hitViewTone(hit),
    ...(hit !== undefined ? { meter: Math.max(0, Math.min(1, hit)), meterTone: hitViewTone(hit) } : {}),
  }
}

function shareStat(ratio: number | undefined, label = "share"): NativeStat {
  return {
    label,
    text: formatPercent(ratio, 0),
    tone: "accent",
    ...(ratio !== undefined ? { meter: Math.max(0, Math.min(1, ratio)), meterTone: "accent" } : {}),
  }
}

function keptStat(ratio: number | undefined): NativeStat {
  const tone: NativeTone =
    ratio === undefined ? "muted" : ratio >= 0.99 ? "success" : ratio <= 0 ? "warning" : "accent"
  return {
    label: "kept",
    text: formatPercent(ratio, 0),
    tone,
    ...(ratio !== undefined ? { meter: Math.max(0, Math.min(1, ratio)), meterTone: tone } : {}),
  }
}

function bandStat(
  stats: LatencyStats,
  max: number,
  format: (value: number | undefined) => string,
  tone: NativeTone,
  extraLabel?: string,
): NativeStat[] {
  const out: NativeStat[] = [
    { label: "p50", text: format(stats.p50) },
    { label: "p90", text: format(stats.p90) },
    { label: "p99", text: format(stats.p99) },
  ]
  if (extraLabel !== undefined) out.push({ label: "n", text: formatCount(stats.count) })
  out.push({
    label: "range",
    text: "",
    band: { p50: stats.p50, p90: stats.p90, p99: stats.p99, max, tone },
    help: "bar = p50 → p90 · tail = p90 → p99",
  })
  return out
}

function scopeBlocks(usage: ScopeUsage, scope: "all" | "session", estimates: boolean): [NativeBlock, NativeBlock] {
  const buckets = usageBuckets(usage)
  const fresh = Math.max(0, buckets.prompt - buckets.cached - buckets.cacheWrite)
  const segments = [
    { value: buckets.cached, tone: "success" as NativeTone },
    { value: fresh, tone: "accent" as NativeTone },
    { value: buckets.cacheWrite, tone: "muted" as NativeTone },
  ].filter((segment) => segment.value > 0)
  const composition: NativeBlock = {
    kind: "composition",
    ratio: buckets.hit,
    ratioText: `${formatPercent(buckets.hit, 1)} cache hit`,
    ratioTone: hitViewTone(buckets.hit),
    segments,
    legend: [
      { label: `cached ${formatTokens(buckets.cached)}`, tone: "success" },
      { label: `fresh ${formatTokens(fresh)}`, tone: "accent" },
      { label: `write ${formatTokens(buckets.cacheWrite)}`, tone: "muted" },
    ],
  }
  const metrics: NativeMetric[] = [
    { label: "prompt", text: formatTokens(buckets.prompt), value: buckets.prompt },
    { label: "in", text: formatTokens(buckets.input), value: buckets.input },
    { label: "out", text: formatTokens(buckets.output), value: buckets.output },
  ]
  if (buckets.reasoning > 0) {
    metrics.push({ label: "reasoning", text: formatTokens(buckets.reasoning), value: buckets.reasoning })
  }
  metrics.push({ label: "cost", text: spendText(buckets, estimates), value: buckets.cost })
  if (usage.tps !== undefined) metrics.push({ label: "tps", text: formatTps(usage.tps), value: usage.tps })
  if (usage.requestTps !== undefined) metrics.push({ label: "rtps", text: formatTps(usage.requestTps), value: usage.requestTps })
  if (usage.ttft !== undefined) metrics.push({ label: "ttft p50", text: formatMs(usage.ttft), value: usage.ttft })
  metrics.push({ label: "steps", text: formatCount(buckets.steps), value: buckets.steps })
  if (scope === "all" && usage.sessions !== undefined) {
    metrics.push({ label: "sessions", text: formatCount(usage.sessions), value: usage.sessions })
  }
  if (scope === "all" && usage.prompts !== undefined) {
    metrics.push({ label: "prompts", text: formatCount(usage.prompts), value: usage.prompts })
  }
  if ((usage.otherCost ?? 0) > 0) {
    metrics.push({ label: "other", text: `${formatCost(usage.otherCost ?? 0)} comp/title`, value: usage.otherCost })
  }
  if (scope === "all") {
    metrics.push({
      label: "first",
      text: usage.firstAt === undefined ? "–" : new Date(usage.firstAt).toLocaleString("en-GB"),
    })
    metrics.push({
      label: "last",
      text: usage.lastAt === undefined ? "–" : new Date(usage.lastAt).toLocaleString("en-GB"),
    })
  }
  return [composition, { kind: "metrics", metrics }]
}

function activityBlock(activity: readonly ActivityPoint[]): NativeBlock | undefined {
  if (activity.length <= 1) return undefined
  const columns: NativeChartColumn[] = activity.map((point) => ({
    label: bucketLabel(point.at, point.bucketMs),
    segments: [
      { value: point.cached, tone: "success" },
      { value: point.fresh, tone: "accent" },
      { value: point.write, tone: "muted" },
    ],
  }))
  const middle = Math.floor(activity.length / 2)
  const axis: NativeAxisLabel[] = [
    { index: 0, text: bucketLabel(activity[0]!.at, activity[0]!.bucketMs) },
    ...(activity.length > 2
      ? [{ index: middle, text: bucketLabel(activity[middle]!.at, activity[middle]!.bucketMs) }]
      : []),
    { index: activity.length - 1, text: bucketLabel(activity[activity.length - 1]!.at, activity[activity.length - 1]!.bucketMs) },
  ]
  return {
    kind: "chart",
    title: "Activity",
    caption: `${count(activity.length, "bucket")} · prompt tokens`,
    columns,
    axis,
    legend: [
      { label: "cached", tone: "success" },
      { label: "fresh", tone: "accent" },
      { label: "write", tone: "muted" },
    ],
  }
}

function coverageBlock(coverage: CoverageReport): NativeBlock {
  const share = (missing: number): string =>
    coverage.steps === 0 ? "–" : `${((missing / coverage.steps) * 100).toFixed(1)}%`
  const ratioOf = (missing: number): number => (coverage.steps === 0 ? 1 : 1 - missing / coverage.steps)
  const items: NativeRow[] = [
    {
      key: "models",
      title: "Models",
      stats: [
        { label: "known", text: formatPercent(ratioOf(coverage.missingModel), 1), meter: ratioOf(coverage.missingModel), meterTone: "accent" },
        { label: "count", text: formatCount(coverage.models) },
        { label: "unknown", text: share(coverage.missingModel) },
      ],
    },
    {
      key: "providers",
      title: "Providers",
      stats: [
        { label: "known", text: "100%", meter: 1, meterTone: "accent" },
        { label: "count", text: formatCount(coverage.providers) },
      ],
    },
    {
      key: "unsettled",
      title: "Unsettled",
      stats: [
        { label: "settled", text: formatPercent(ratioOf(coverage.missingTps), 1), meter: ratioOf(coverage.missingTps), meterTone: "accent" },
        { label: "count", text: formatCount(coverage.unsettled) },
        { label: "no tps", text: share(coverage.missingTps) },
      ],
    },
    {
      key: "no-ttft",
      title: "No TTFT",
      stats: [
        { label: "measured", text: formatPercent(ratioOf(coverage.missingFirstToken), 1), meter: ratioOf(coverage.missingFirstToken), meterTone: "accent" },
        { label: "missing", text: share(coverage.missingFirstToken) },
      ],
    },
    {
      key: "window",
      title: "Window",
      subtitle: `${coverage.firstAt === undefined ? "–" : new Date(coverage.firstAt).toLocaleString("en-GB")} → ${
        coverage.lastAt === undefined ? "–" : new Date(coverage.lastAt).toLocaleString("en-GB")
      }`,
    },
  ]
  return { kind: "rows", title: "Data coverage", items }
}

export function overviewView(
  data: {
    usage: Overview
    session?: Overview | undefined
    subagents?: readonly SessionUsage[] | undefined
    range: string
    activity?: readonly ActivityPoint[] | undefined
    coverage?: CoverageReport | undefined
    estimates?: boolean | undefined
  },
): NativeView {
  const estimates = data.estimates !== false
  const blocks: NativeBlock[] = [...scopeBlocks(data.usage, "all", estimates)]
  const activity = data.activity === undefined ? undefined : activityBlock(data.activity)
  if (activity !== undefined) blocks.push(activity)
  if (data.session !== undefined) {
    blocks.push({ kind: "heading", title: "This session" })
    blocks.push(...scopeBlocks(data.session, "session", estimates))
    if (data.subagents !== undefined && data.subagents.length > 0) {
      const steps = data.subagents.reduce((sum, row) => sum + row.steps, 0)
      const cost = data.subagents.reduce((sum, row) => sum + row.cost, 0)
      const listCost = data.subagents.reduce((sum, row) => sum + row.listCost, 0)
      blocks.push({
        kind: "text",
        text: `subagents ${count(data.subagents.length, "session")} · ${count(steps, "step")} · ${formatSpend(
          cost,
          estimates ? listCost : 0,
        )} (their own sessions)`,
      })
    }
  }
  if (data.coverage !== undefined) blocks.push(coverageBlock(data.coverage))
  return { title: "overview", blocks }
}

// ---------------------------------------------------------------------------
// Models
// ---------------------------------------------------------------------------

export type ModelViewExtras = {
  cache?: Map<string, CacheStats> | undefined
  switches?: Map<string, { changes: number; providerChanges: number; cacheLost: number }> | undefined
}

const MODEL_TONES: readonly NativeTone[] = ["success", "accent", "muted", "base"]

export function modelsView(
  rows: readonly ModelUsage[],
  extras?: ModelViewExtras,
  limit = 40,
  estimates = true,
): NativeView {
  const blocks: NativeBlock[] = []
  if (rows.length === 0) {
    return {
      title: "models",
      blocks: [
        {
          kind: "rows",
          title: "Models",
          caption: "0 models · share of prompt tokens",
          items: [],
          empty: "no usage recorded for this range",
        },
      ],
    }
  }
  const prompts = new Map(rows.map((row) => [row, usageBuckets(row.totals).prompt]))
  const totalPrompt = rows.reduce((sum, row) => sum + (prompts.get(row) ?? 0), 0)
  const top = [...rows].sort((left, right) => (prompts.get(right) ?? 0) - (prompts.get(left) ?? 0)).slice(0, 6)
  if (totalPrompt > 0) {
    blocks.push({
      kind: "composition",
      title: "Share of prompt tokens",
      caption: `${count(rows.length, "model")} · top models`,
      segments: top.map((row, index) => ({
        value: prompts.get(row) ?? 0,
        tone: MODEL_TONES[index % MODEL_TONES.length]!,
      })),
      legend: top.map((row, index) => ({
        label: `${modelLabel(row.modelID, row.variant)} ${formatPercent((prompts.get(row) ?? 0) / totalPrompt, 0)}`,
        tone: MODEL_TONES[index % MODEL_TONES.length]!,
      })),
    })
  }
  const items: NativeRow[] = rows.slice(0, limit).map((model) => {
    const buckets = usageBuckets(model.totals)
    const key = modelKey(model.modelID, model.variant)
    const cache = extras?.cache?.get(key)
    const switches = extras?.switches?.get(key)
    const hit = cache?.hit ?? buckets.hit
    const stats: NativeStat[] = [
      { label: "steps", text: formatCount(buckets.steps) },
      { label: "prompt", text: formatTokens(buckets.prompt) },
      { label: "cached", text: formatTokens(buckets.cached) },
      hitStat(hit),
      { label: "out", text: formatTokens(buckets.output) },
      { label: "cost", text: formatSpend(buckets.cost, estimates ? buckets.listCost : 0) },
      shareStat(totalPrompt > 0 ? (prompts.get(model) ?? 0) / totalPrompt : undefined),
    ]
    const details: string[] = []
    if (cache !== undefined) details.push(`p50 hit ${formatPercent(cache.hitP50)}`)
    let lost = false
    if (switches !== undefined && switches.changes > 0) {
      const scope = switches.providerChanges > 0 ? ` (${formatCount(switches.providerChanges)} provider)` : ""
      details.push(`${count(switches.changes, "switch", "switches")}${scope}`)
      if (switches.cacheLost > 0) {
        details.push(`${formatTokens(switches.cacheLost)} lost on a switch`)
        lost = true
      }
    }
    const providers = unique(model.providers.map((provider) => provider.providerID)).join(", ")
    return {
      key,
      title: modelLabel(model.modelID, model.variant),
      ...(providers !== "" ? { subtitle: providers } : {}),
      stats,
      ...(details.length > 0 ? { note: details.join(" · ") } : {}),
      ...(lost ? { loss: true, badge: LOSS_BADGE, badgeTone: "warning" as NativeTone } : {}),
      row: {
        kind: "model",
        value: model.modelID,
        ...(model.variant !== undefined ? { variant: model.variant } : {}),
      },
    }
  })
  blocks.push({
    kind: "rows",
    title: "Models",
    caption: `${count(rows.length, "model")} · prompt tokens, cache reuse and share`,
    items,
    ...(rows.length > limit
      ? { more: `… ${count(rows.length - limit, "more model")} · narrow the range or filter` }
      : {}),
  })
  return { title: "models", blocks }
}

function providerSummaryRows(
  rows: readonly ProviderSummary[],
  limit: number,
  estimates: boolean,
): { items: NativeRow[]; more?: string } {
  const items: NativeRow[] = rows.slice(0, limit).map((row, index) => ({
    key: `${row.provider ?? "unknown"}#${index}`,
    title: row.provider ?? "– (unknown)",
    ...(row.provider === undefined ? { tone: "muted" as NativeTone } : {}),
    stats: [
      { label: "models", text: formatCount(row.models.length) },
      { label: "steps", text: formatCount(row.usage.steps) },
      shareStat(row.share),
      { label: "prompt", text: formatTokens(row.cache.prompt) },
      { label: "cached", text: formatTokens(row.cache.cached) },
      hitStat(row.cache.hit),
      { label: "tps p50", text: formatTps(row.tps) },
      { label: "ttft p50", text: formatMs(row.ttft) },
      { label: "wall", text: formatMs(row.wall) },
      { label: "cost", text: formatSpend(row.usage.cost, estimates ? row.usage.listCost : 0) },
    ],
    ...(row.provider !== undefined ? { row: { kind: "provider" as const, value: row.provider } } : {}),
  }))
  return {
    items,
    ...(rows.length > limit ? { more: `… ${count(rows.length - limit, "more provider")}` } : {}),
  }
}

export function providerSummaryView(
  rows: readonly ProviderSummary[],
  limit = 40,
  estimates = true,
): NativeView {
  const { items, more } = providerSummaryRows(rows, limit, estimates)
  return {
    title: "models",
    blocks: [
      {
        kind: "rows",
        title: "Providers",
        caption: `${count(rows.length, "provider")} · prompt tokens, cache reuse and latency`,
        items,
        ...(rows.length === 0 ? { empty: "no usage recorded for this range" } : {}),
        ...(more !== undefined ? { more } : {}),
      },
    ],
  }
}

export function agentsView(rows: readonly AgentUsage[], limit = 40, estimates = true): NativeView {
  const totalPrompt = rows.reduce((sum, row) => sum + promptOf(row.usage), 0)
  const items: NativeRow[] = rows.slice(0, limit).map((row) => {
    const prompt = promptOf(row.usage)
    return {
      key: row.agent,
      title: row.agent,
      stats: [
        { label: "steps", text: formatCount(row.usage.steps) },
        { label: "sess", text: formatCount(row.sessions) },
        { label: "prompt", text: formatTokens(prompt) },
        { label: "cached", text: formatTokens(row.usage.cached) },
        hitStat(prompt > 0 ? row.usage.cached / prompt : undefined),
        { label: "out", text: formatTokens(row.usage.output + row.usage.reasoning) },
        { label: "cost", text: spendText(row.usage, estimates) },
        shareStat(totalPrompt > 0 ? prompt / totalPrompt : undefined),
      ],
    }
  })
  return {
    title: "models",
    blocks: [
      {
        kind: "rows",
        title: "Agents",
        caption: `${count(rows.length, "agent")} · share of prompt tokens`,
        items,
        ...(rows.length === 0 ? { empty: "no usage recorded for this range" } : {}),
        ...(rows.length > limit ? { more: `… ${count(rows.length - limit, "more agent")} · narrow the range` } : {}),
      },
    ],
  }
}

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------

export function tokensView(data: {
  tokens: number
  steps: number
  conversations: number
  subagents: number
  cacheHit: number | undefined
  burn: { tokens: number; perHour: number }
  context: ContextStats
  start: readonly StartCostRow[]
  recommendations: readonly Recommendation[]
}): NativeView {
  const metrics: NativeMetric[] = [
    { label: "tokens", text: formatTokens(data.tokens), value: data.tokens },
    { label: "steps", text: formatCount(data.steps), value: data.steps },
    { label: "conversations", text: formatCount(data.conversations), value: data.conversations },
    { label: "sub-agents", text: formatCount(data.subagents), value: data.subagents },
    { label: "cache hit", text: formatPercent(data.cacheHit, 0), value: data.cacheHit },
    {
      label: "last 5h",
      text: `${formatTokens(data.burn.tokens)} tokens · ${formatTokens(data.burn.perHour)}/hour`,
      value: data.burn.tokens,
    },
    { label: "context mean", text: formatTokens(data.context.meanContext), value: data.context.meanContext },
    { label: "context max", text: formatTokens(data.context.maxContext), value: data.context.maxContext },
    {
      label: "over 300k",
      text: `${formatCount(data.context.stepsOver300k)} of ${formatCount(data.context.steps)} steps`,
      value: data.context.stepsOver300k,
    },
  ]
  const blocks: NativeBlock[] = [{ kind: "metrics", title: "Tokens", metrics }, { kind: "slot", slot: "fixedContext" }]

  const maxMedian = Math.max(0, ...data.start.map((row) => row.median))
  blocks.push({
    kind: "rows",
    title: "Cost to start a session",
    caption: "median first-request tokens per agent",
    items: data.start.map((row) => ({
      key: row.agent,
      title: row.agent,
      stats: [
        {
          label: "median tokens",
          text: formatTokens(row.median),
          ...(maxMedian > 0
            ? { meter: Math.max(0, Math.min(1, row.median / maxMedian)), meterTone: "accent" as NativeTone }
            : {}),
        },
        { label: "new sessions", text: formatCount(row.samples) },
      ],
    })),
    ...(data.start.length === 0 ? { empty: "no session started in this period" } : {}),
  })

  blocks.push({
    kind: "rows",
    title: "What to do",
    caption: "open a recommendation to see the affected items and the exact threshold",
    items: data.recommendations.map((row, index) => ({
      key: row.rule,
      title: `${index + 1}. ${row.figure}`,
      subtitle: `${row.advice}${row.setting === undefined ? "" : ` · setting ${row.setting}`}`,
      row: { kind: "recommendation", value: row.rule },
    })),
    ...(data.recommendations.length === 0 ? { empty: "nothing stands out in this range" } : {}),
  })
  return { title: "tokens", blocks }
}

// ---------------------------------------------------------------------------
// Cache
// ---------------------------------------------------------------------------

export function cacheChartBlocks(
  series: readonly CacheSeriesPoint[],
  options?: { summaryHit?: number | undefined; title?: string | undefined },
): NativeBlock[] {
  if (series.length <= 1) return []
  const losses = series.reduce((sum, point) => sum + (point.loss ? 1 : 0), 0)
  const columns: NativeChartColumn[] = series.map((point) => ({
    value: point.hit === undefined ? 0 : point.hit * 100,
    tone: hitViewTone(point.hit),
    ...(point.loss ? { loss: true } : {}),
  }))
  const middle = Math.floor(series.length / 2)
  const axis: NativeAxisLabel[] = [
    { index: 0, text: "#1" },
    ...(series.length > 2 ? [{ index: middle, text: `#${middle + 1}` }] : []),
    { index: series.length - 1, text: `#${series.length}` },
  ]
  return [
    {
      kind: "chart",
      title: options?.title ?? "Cache hit rate",
      caption: `per step${options?.summaryHit !== undefined ? ` · ${formatPercent(options.summaryHit, 1)} overall` : ""}`,
      columns,
      max: 100,
      axis,
      legend: [
        { label: "hit rate", tone: "accent" },
        ...(losses > 0 ? [lossLegend()] : []),
      ],
      ...(losses > 0 ? { lossCount: losses, lossLabel: losses === 1 ? "miss" : "misses" } : {}),
    },
  ]
}

export function cacheView(data: {
  drops: readonly CacheDropRow[]
  evidence: readonly TtlEvidenceRow[]
  gap?: GapReport | undefined
  models?: readonly CacheModelRow[] | undefined
  summary?: CacheStats | undefined
  series?: readonly CacheSeriesPoint[] | undefined
}): NativeView {
  const blocks: NativeBlock[] = []
  if (data.summary !== undefined) {
    const summary = data.summary
    const fresh = Math.max(0, summary.prompt - summary.cached - summary.cacheWrite)
    const segments = [
      { value: summary.cached, tone: "success" as NativeTone },
      { value: fresh, tone: "accent" as NativeTone },
      { value: summary.cacheWrite, tone: "muted" as NativeTone },
    ].filter((segment) => segment.value > 0)
    blocks.push({
      kind: "composition",
      title: "Cache",
      ratio: summary.hit,
      ratioText: `${formatPercent(summary.hit, 1)} cache hit`,
      ratioTone: hitViewTone(summary.hit),
      segments,
      legend: [
        { label: `cached ${formatTokens(summary.cached)}`, tone: "success" },
        { label: `fresh ${formatTokens(fresh)}`, tone: "accent" },
        { label: `write ${formatTokens(summary.cacheWrite)}`, tone: "muted" },
      ],
    })
    const metrics: NativeMetric[] = [
      { label: "prompt", text: formatTokens(summary.prompt), value: summary.prompt },
      { label: "steps", text: formatCount(summary.steps), value: summary.steps },
    ]
    if (summary.hitP50 !== undefined) {
      metrics.push({ label: "hit p50", text: formatPercent(summary.hitP50), value: summary.hitP50 })
    }
    blocks.push({ kind: "metrics", metrics })
  }
  if (data.series !== undefined && data.series.length > 1) {
    blocks.push(...cacheChartBlocks(data.series, { summaryHit: data.summary?.hit }))
  }

  const total = data.drops.reduce((sum, drop) => sum + drop.tokens, 0)
  const reasonRows: NativeRow[] = []
  if (data.drops.length === 0) {
    // Empty state below.
  } else {
    for (const reason of ["expired", "compaction", "unknown"] as const) {
      const group = data.drops.filter((drop) => drop.reason === reason)
      if (group.length === 0) continue
      const tokens = group.reduce((sum, drop) => sum + drop.tokens, 0)
      const share = total > 0 ? tokens / total : undefined
      const tone: NativeTone = reason === "expired" ? "warning" : reason === "compaction" ? "accent" : "muted"
      reasonRows.push({
        key: reason,
        title: reason,
        tone: reason === "expired" ? "warning" : "base",
        loss: true,
        badge: lossBadge(reason),
        badgeTone: "warning",
        stats: [
          { label: "events", text: formatCount(group.length) },
          { label: "tokens", text: formatTokens(tokens) },
          {
            label: "share",
            text: formatPercent(share, 1),
            meter: share === undefined ? undefined : Math.max(0, Math.min(1, share)),
            meterTone: tone,
          },
        ],
      })
    }
  }
  blocks.push({
    kind: "rows",
    title: "Reuse losses",
    caption: `${count(data.drops.length, "event")} · ${formatTokens(total)} tokens`,
    ...(data.drops.length > 0 ? { badge: LOSS_BADGE, badgeTone: "warning" as NativeTone } : {}),
    items: reasonRows,
    ...(data.drops.length === 0 ? { empty: "none: prompt cache held through every gap" } : {}),
  })

  if (data.models !== undefined && data.models.length > 0) {
    blocks.push({
      kind: "rows",
      title: "Reuse by model",
      caption: `${count(data.models.length, "model")} · prompt tokens and cache reuse`,
      items: data.models.slice(0, 10).map((row) => ({
        key: modelKey(row.usage.modelID, row.usage.variant),
        title: modelLabel(row.usage.modelID, row.usage.variant),
        stats: [
          { label: "steps", text: formatCount(row.cache.steps) },
          { label: "prompt", text: formatTokens(row.cache.prompt) },
          { label: "cached", text: formatTokens(row.cache.cached) },
          { label: "write", text: formatTokens(row.cache.cacheWrite) },
          hitStat(row.cache.hit),
          { label: "hit p50", text: formatPercent(row.cache.hitP50) },
        ],
        row: {
          kind: "model",
          value: row.usage.modelID,
          ...(row.usage.variant !== undefined ? { variant: row.usage.variant } : {}),
        },
      })),
    })
  }

  if (data.gap !== undefined && data.gap.samples > 0) {
    const buckets = data.gap.buckets.filter((bucket) => bucket.samples > 0)
    blocks.push({
      kind: "rows",
      title: "Cache survival against idle time",
      caption: "kept = reuse still hit after the idle gap",
      items: buckets.map((bucket) => ({
        key: bucket.label,
        title: bucket.label,
        ...(bucket.drops > 0 ? { tone: "warning" as NativeTone } : {}),
        ...(bucket.drops > 0
          ? { loss: true, badge: LOSS_BADGE, badgeTone: "warning" as NativeTone }
          : {}),
        stats: [
          { label: "pairs", text: formatCount(bucket.samples) },
          keptStat(bucket.retainedRatio),
          { label: "drops", text: formatCount(bucket.drops) },
          { label: "lost", text: formatTokens(bucket.lostTokens) },
        ],
      })),
    })
    if (data.gap.providers.length > 1) {
      blocks.push({
        kind: "rows",
        title: "Reuse kept, by provider",
        items: data.gap.providers.slice(0, 8).map((row) => ({
          key: row.provider,
          title: row.provider,
          ...(row.drops > 0
            ? { loss: true, badge: LOSS_BADGE, badgeTone: "warning" as NativeTone }
            : {}),
          stats: [
            { label: "pairs", text: formatCount(row.samples) },
            keptStat(row.retainedRatio),
            { label: "lost", text: formatTokens(row.lostTokens) },
          ],
        })),
      })
    }
  }

  blocks.push({
    kind: "rows",
    title: "Observed cache TTL bounds",
    items: data.evidence.slice(0, 10).map((row, index) => ({
      key: `${row.providerID}/${row.modelID}#${index}`,
      title: `${row.providerID}/${row.modelID}`,
      stats: [
        { label: "hits up to", text: formatGap(row.maxHitGapMs) },
        { label: "drops from", text: formatGap(row.minDropGapMs) },
        { label: "samples", text: formatCount(row.samples) },
      ],
    })),
    ...(data.evidence.length === 0 ? { empty: "no comparable step pairs yet" } : {}),
  })

  if (data.drops.length > 0) {
    blocks.push({
      kind: "rows",
      title: "Recent losses",
      badge: LOSS_BADGE,
      badgeTone: "warning",
      items: [...data.drops]
        .sort((left, right) => right.at - left.at)
        .slice(0, 8)
        .map((drop, index) => {
          const gap = drop.gapMs === undefined ? "" : ` · idle ${formatGap(drop.gapMs)}`
          const tone: NativeTone = drop.reason === "expired" ? "warning" : "base"
          return {
            key: `${drop.sessionID}:${drop.messageID}#${index}`,
            title: `${drop.providerID ?? ""}/${drop.modelID ?? ""}`,
            subtitle: `${new Date(drop.at).toLocaleTimeString("en-GB")}${gap}`,
            tone,
            loss: true,
            badge: lossBadge(drop.reason),
            badgeTone: drop.reason === "expired" ? ("warning" as NativeTone) : ("muted" as NativeTone),
            stats: [{ label: "tokens", text: `−${formatTokens(drop.tokens)}` }],
          }
        }),
    })
  }
  return { title: "cache", blocks }
}

// ---------------------------------------------------------------------------
// Periods
// ---------------------------------------------------------------------------

export function periodsView(
  rows: readonly PeriodRow[],
  granularity: PeriodGranularity,
  limit = 40,
  estimates = true,
  totalSessions?: number,
): NativeView {
  const totals = rows.reduce(
    (sum, row) => {
      sum.steps += row.usage.steps
      sum.sessions += row.sessions
      sum.input += row.usage.input
      sum.cached += row.usage.cached
      sum.cacheWrite += row.usage.cacheWrite
      sum.output += row.usage.output
      sum.reasoning += row.usage.reasoning
      sum.cost += row.usage.cost
      sum.listCost += row.usage.listCost
      return sum
    },
    { steps: 0, sessions: 0, input: 0, cached: 0, cacheWrite: 0, output: 0, reasoning: 0, cost: 0, listCost: 0 },
  )
  const overall = usageBuckets(totals)
  const blocks: NativeBlock[] = []
  const ordered = [...rows].sort((left, right) => left.at - right.at)
  if (ordered.length > 1) {
    const columns: NativeChartColumn[] = ordered.map((row) => {
      const buckets = usageBuckets(row.usage)
      const fresh = Math.max(0, buckets.input - buckets.cacheWrite)
      return {
        label: row.label,
        segments: [
          { value: buckets.cached, tone: "success" },
          { value: fresh, tone: "accent" },
          { value: buckets.cacheWrite, tone: "muted" },
        ],
      }
    })
    const middle = Math.floor(ordered.length / 2)
    blocks.push({
      kind: "chart",
      title: "Tokens per period",
      caption: "cached / fresh / write",
      columns,
      axis: [
        { index: 0, text: ordered[0]!.label },
        ...(ordered.length > 2 ? [{ index: middle, text: ordered[middle]!.label }] : []),
        { index: ordered.length - 1, text: ordered[ordered.length - 1]!.label },
      ],
      legend: [
        { label: "cached", tone: "success" },
        { label: "fresh", tone: "accent" },
        { label: "write", tone: "muted" },
      ],
    })
  }
  const share = (prompt: number): number | undefined => (overall.prompt > 0 ? prompt / overall.prompt : undefined)
  const rowFor = (key: string, label: string, steps: number, sessions: number, buckets: UsageBuckets, cost: string, drill?: PanelRow): NativeRow => ({
    key,
    title: label,
    stats: [
      { label: "steps", text: formatCount(steps) },
      { label: "sess", text: formatCount(sessions) },
      { label: "prompt", text: formatTokens(buckets.prompt) },
      { label: "cached", text: formatTokens(buckets.cached) },
      hitStat(buckets.hit),
      { label: "out", text: formatTokens(buckets.output) },
      { label: "cost", text: cost },
      shareStat(share(buckets.prompt)),
    ],
    ...(drill !== undefined ? { row: drill } : {}),
  })
  const newest = [...rows].sort((left, right) => right.at - left.at).slice(0, limit)
  const items: NativeRow[] = newest.map((row) =>
    rowFor(
      row.key,
      row.label,
      row.steps,
      row.sessions,
      usageBuckets(row.usage),
      formatSpend(row.usage.cost, estimates ? row.usage.listCost : 0),
      { kind: "period", value: row.key },
    ),
  )
  if (rows.length > 0) {
    items.push(
      rowFor(
        "total",
        "Total",
        totals.steps,
        totalSessions ?? totals.sessions,
        overall,
        formatSpend(overall.cost, estimates ? overall.listCost : 0),
      ),
    )
  }
  if (items.length > 0) items[items.length - 1]!.tone = "accent"
  blocks.push({
    kind: "rows",
    title: "Periods",
    caption: `${granularityLabel(granularity)} · ${count(rows.length, "period")} · ${count(totals.steps, "step")} · hit ${formatPercent(overall.hit)}`,
    items,
    ...(rows.length === 0 ? { empty: "no usage recorded for this range" } : {}),
    ...(rows.length > limit ? { more: `… ${count(rows.length - limit, "more period")}` } : {}),
  })
  return { title: "periods", blocks }
}

// ---------------------------------------------------------------------------
// Latency
// ---------------------------------------------------------------------------

export function latencyView(
  report: LatencyReport,
  groups?: readonly LatencyGroupRow[] | undefined,
  limit = 12,
  estimates = true,
  groupTitle = "By group",
): NativeView {
  const timeMax = Math.max(report.wall.p99 ?? 0, report.stream.p99 ?? 0, report.ttft.p99 ?? 0, 0)
  const rateMax = Math.max(report.tps.p99 ?? 0, report.requestTps.p99 ?? 0, 0)
  const metricRow = (
    key: string,
    label: string,
    stats: LatencyStats,
    format: (value: number | undefined) => string,
    max: number,
    tone: NativeTone,
    showCount: boolean,
  ): NativeRow => {
    if (stats.p50 === undefined) {
      return {
        key,
        title: label,
        stats: [
          { label: "p50", text: "–" },
          ...(showCount ? [{ label: "n", text: formatCount(stats.count) }] : []),
        ],
      }
    }
    return { key, title: label, stats: bandStat(stats, max, format, tone, showCount ? "n" : undefined) }
  }
  const metricRows: NativeRow[] = [
    metricRow("wall", "wall", report.wall, formatMs, timeMax, "accent", true),
    metricRow("stream", "stream", report.stream, formatMs, timeMax, "accent", false),
    metricRow("ttft", "ttft", report.ttft, formatMs, timeMax, "accent", false),
    metricRow("tps", "tps", report.tps, formatTps, rateMax, "success", false),
    metricRow("rtps", "rtps", report.requestTps, formatTps, rateMax, "success", false),
  ]
  const blocks: NativeBlock[] = [
    {
      kind: "rows",
      title: "Latency",
      caption: "p50 / p90 / p99",
      items: metricRows,
    },
    { kind: "text", text: "wall = request to completed · stream = request to last chunk" },
    { kind: "text", text: "ttft = request to first token · tps = first token to last chunk · rtps = request to last chunk" },
    { kind: "text", text: "bar = p50 → p90 · tail = p90 → p99" },
  ]
  if (report.wall.count === 0) blocks.push({ kind: "text", text: "no completed steps for this range" })

  if (groups !== undefined && groups.length > 0) {
    const maxWall = Math.max(0, ...groups.map((row) => row.wall.p99 ?? 0))
    const payload: NativeRow[] = groups.slice(0, limit).map((row) => ({
      key: row.key,
      title: row.label,
      ...(row.count < 5 ? { tone: "muted" as NativeTone } : {}),
      stats: [
        { label: "n", text: formatCount(row.count) },
        {
          label: "wall band",
          text: "",
          band: { p50: row.wall.p50, p90: row.wall.p90, p99: row.wall.p99, max: maxWall, tone: "accent" },
        },
        { label: "wall p50", text: formatMs(row.wall.p50) },
        { label: "wall p90", text: formatMs(row.wall.p90) },
        { label: "stream", text: formatMs(row.stream.p50) },
        { label: "tps p50", text: formatTps(row.tps.p50) },
        { label: "tps p90", text: formatTps(row.tps.p90) },
        { label: "ttft p50", text: formatMs(row.ttft.p50) },
        { label: "cost", text: formatSpend(row.usage.cost, estimates ? row.usage.listCost : 0) },
      ],
      row: { kind: "model", value: row.key },
    }))
    blocks.push({
      kind: "rows",
      title: groupTitle,
      caption: "n < 5 is dimmed: too few samples to compare",
      items: payload,
      ...(groups.length > limit ? { more: `… ${count(groups.length - limit, "more group")}` } : {}),
    })
  }
  return { title: "latency", blocks }
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

export function conversationRows(
  rows: readonly ConversationUsage[],
  options: { limit?: number | undefined; estimates?: boolean | undefined; totalTokens: number },
): NativeRow[] {
  const limit = options.limit ?? 5
  const estimates = options.estimates !== false
  return rows.slice(0, limit).map((row) => {
    const tokens = billedTokens(row.usage)
    const share = options.totalTokens > 0 ? tokens / options.totalTokens : undefined
    const subtitle = [basename(row.directory), row.agents.join(", ")].filter((value) => value !== "").join(" · ")
    return {
      key: row.rootID,
      title: titleOf(row.title),
      ...(subtitle !== "" ? { subtitle } : {}),
      stats: [
        { label: "sess", text: row.subagents > 0 ? `${row.sessions} (${row.subagents} sub)` : formatCount(row.sessions) },
        { label: "tokens", text: formatTokens(tokens) },
        shareStat(share),
        { label: "cost", text: spendText(row.usage, estimates) },
      ],
      row: { kind: "conversation", value: row.rootID },
    }
  })
}

export function sessionsView(
  rows: readonly SessionUsage[],
  convs: readonly ConversationUsage[],
  options: {
    limit?: number | undefined
    estimates?: boolean | undefined
    totalTokens: number
    rollup?: { subagentSteps: number; subagentCost: number; subagentListCost?: number | undefined } | undefined
  },
): NativeView {
  const limit = options.limit ?? 20
  const estimates = options.estimates !== false
  const totalTokens = rows.reduce((sum, row) => sum + billedTokens(row), 0)
  const byID = new Map(rows.map((row) => [row.sessionID, row]))
  const ordered = rows.filter((row) => row.parentID === undefined || !byID.has(row.parentID))
  const children = rows.filter((row) => row.parentID !== undefined && byID.has(row.parentID))
  const orderedAll = [...ordered, ...children]
  const items: NativeRow[] = orderedAll.slice(0, limit).map((row) => {
    const child = row.parentID !== undefined && byID.has(row.parentID)
    const buckets = usageBuckets(row)
    const tokens = billedTokens(row)
    const share = totalTokens > 0 ? tokens / totalTokens : undefined
    const details = [
      row.directory ?? "",
      row.models.length > 1 ? count(row.models.length, "model") : "",
      (row.otherCost ?? 0) > 0 ? `other ${formatCost(row.otherCost ?? 0)}` : "",
    ]
      .filter((value) => value !== "")
      .join(" · ")
    return {
      key: row.sessionID,
      title: `${child ? "↳ " : ""}${row.title ?? row.sessionID}`,
      ...(details !== "" ? { subtitle: details } : {}),
      ...(child ? { tone: "muted" as NativeTone } : {}),
      stats: [
        { label: "steps", text: formatCount(buckets.steps) },
        { label: "prompt", text: formatTokens(buckets.prompt) },
        { label: "cached", text: formatTokens(buckets.cached) },
        hitStat(buckets.hit),
        { label: "out", text: formatTokens(buckets.output) },
        { label: "cost", text: formatSpend(buckets.cost, estimates ? buckets.listCost : 0) },
        shareStat(share),
      ],
      row: { kind: "session", value: row.sessionID },
    }
  })
  const blocks: NativeBlock[] = [
    {
      kind: "rows",
      title: "Sessions",
      caption: `${count(rows.length, "session")} · prompt tokens, cache reuse and spend`,
      items,
      ...(rows.length === 0 ? { empty: "no sessions recorded for this range" } : {}),
      ...(rows.length > limit ? { more: `… ${count(rows.length - limit, "more session")} · narrow the range` } : {}),
    },
  ]
  if (options.rollup !== undefined && options.rollup.subagentSteps > 0) {
    const steps = rows.reduce((sum, row) => sum + row.steps, 0)
    blocks.push({
      kind: "text",
      text: `subagents ${formatCount(options.rollup.subagentSteps)} steps (${formatPercent(
        steps > 0 ? options.rollup.subagentSteps / steps : undefined,
      )}) · ${formatSpend(options.rollup.subagentCost, estimates ? (options.rollup.subagentListCost ?? 0) : 0)}`,
    })
  }
  blocks.push({
    kind: "rows",
    title: "Largest conversations",
    caption: "grouped by root prompt · share of billed tokens",
    items: conversationRows(convs, { limit: 5, estimates, totalTokens: options.totalTokens }),
    ...(convs.length === 0 ? { empty: "no conversations in this range" } : {}),
    ...(convs.length > 5 ? { more: `… ${count(convs.length - 5, "more conversation")}` } : {}),
  })
  return { title: "sessions", blocks }
}

// ---------------------------------------------------------------------------
// Database
// ---------------------------------------------------------------------------

export function dbView(data: {
  info: DbInfo
  busy?: boolean | undefined
  now: number
  estimates?: boolean | undefined
  maintenance: boolean
}): NativeView {
  const size = (bytes: number): string => `${(bytes / 1_048_576).toFixed(1)} MB`
  const info = data.info
  const steps = info.tables.find((table) => table.name === "steps")?.rows ?? 0
  const sessions = info.tables.find((table) => table.name === "sessions")?.rows ?? 0
  const blocks: NativeBlock[] = [
    {
      kind: "kv",
      title: "Database",
      pairs: [
        { label: "path", value: info.path },
        {
          label: "size",
          value: `${size(info.bytes)}${info.walBytes === undefined ? "" : ` + ${size(info.walBytes)} wal`}`,
        },
        { label: "schema", value: `v${info.schemaVersion}` },
        {
          label: "window",
          value: `${
            info.firstAt === undefined ? "–" : new Date(info.firstAt).toLocaleDateString("en-GB")
          } → ${info.lastAt === undefined ? "–" : new Date(info.lastAt).toLocaleDateString("en-GB")}`,
        },
      ],
    },
    {
      kind: "rows",
      title: "What it holds",
      items: info.tables.map((table) => ({
        key: table.name,
        title: table.name,
        ...(table.rows === 0 ? { tone: "muted" as NativeTone } : {}),
        stats: [{ label: "rows", text: formatCount(table.rows) }],
      })),
    },
    {
      kind: "rows",
      title: "Retention",
      caption: "removable history by cutoff",
      items: info.removable.map((option) => ({
        key: String(option.days),
        title: `${option.days} days`,
        ...(option.steps === 0 ? { tone: "muted" as NativeTone } : {}),
        stats: [
          { label: "steps", text: formatCount(option.steps) },
          { label: "older than", text: new Date(data.now - option.days * 24 * 60 * 60 * 1000).toLocaleDateString("en-GB") },
        ],
        ...(data.maintenance ? { row: { kind: "prune" as const, value: String(option.days) } } : {}),
      })),
      ...(info.removable.length === 0 ? { empty: "no retention cutoffs available" } : {}),
    },
  ]
  if (data.busy === true) {
    blocks.push({ kind: "callout", tone: "warning", text: "the recorder is writing: try compacting again in a moment" })
  }
  if (!data.maintenance) {
    blocks.push({ kind: "text", text: "database maintenance is disabled by the server policy" })
    return { title: "db", blocks }
  }
  const priceDetail =
    data.estimates === false
      ? "list-price estimates are off"
      : info.schemaVersion < 10
        ? "recorder must upgrade this database first"
        : info.unpriced === 0
          ? "every $0 step has a price"
          : `${formatCount(info.unpriced)} $0 steps without a known price`
  const priceTone: NativeTone = data.estimates !== false && info.unpriced > 0 ? "base" : "muted"
  blocks.push({
    kind: "rows",
    title: "Maintenance",
    caption: "actions ask for confirmation before they run",
    items: [
      {
        key: "backfill",
        title: "Backfill list-price estimates",
        subtitle: priceDetail,
        tone: priceTone,
        row: { kind: "backfill", value: "prices" },
      },
      {
        key: "backfill-host",
        title: "Backfill from OpenCode database",
        subtitle: "agents, prompt and tool sizes, no content",
        row: { kind: "backfillHost", value: "host" },
      },
      {
        key: "vacuum",
        title: "Compact database",
        subtitle: "rewrite the file to reclaim deleted space",
        row: { kind: "vacuum", value: "compact" },
      },
      {
        key: "wipe",
        title: "Wipe everything",
        subtitle: `${formatCount(steps)} steps · ${formatCount(sessions)} sessions · cannot be undone`,
        tone: steps === 0 && sessions === 0 ? "muted" : "warning",
        row: { kind: "wipe", value: "all" },
      },
    ],
  })
  return { title: "db", blocks }
}

// ---------------------------------------------------------------------------
// Turns
// ---------------------------------------------------------------------------

export type TurnViewOptions = LineFormatOptions & {
  sessionTitles?: Map<string, string> | undefined
}

function turnRow(turn: TurnUsage, options: TurnViewOptions): NativeRow {
  const labels: LineLabels = { ...DEFAULT_LABELS, ...options.labels }
  const fields: LineFields = { ...DEFAULT_FIELDS, ...options.fields }
  const estimates = options.estimates !== false
  const display = displayTotals(options.turnTotals === "sum" ? turn.totals : turn.latest)
  const clock = turn.endAt !== undefined ? formatClock(turn.endAt).slice(0, 5) : "--:--"
  const provider = turn.providerID ?? "unknown"
  let identity = provider
  if (fields.model && turn.modelID !== undefined) identity += `/${turn.modelID}`
  if (fields.variant && turn.variant !== undefined && turn.variant !== "") identity += ` ${turn.variant}`
  const sessionTitle =
    options.sessionTitles === undefined
      ? undefined
      : options.sessionTitles.get(turn.sessionID) ?? turn.sessionID
  const title = sessionTitle === undefined ? identity : `${sessionTitle} · ${identity}`
  const changed = [turn.providerChanged ? labels.providerChanged : undefined, turn.modelChanged ? labels.modelChanged : undefined].filter(
    (value): value is string => value !== undefined,
  )
  const subtitleParts: string[] = []
  if (fields.clock) subtitleParts.push(clock)
  if (fields.turn && turn.steps > 0) subtitleParts.push(`${turn.steps} ${turn.steps === 1 ? "step" : "steps"}`)
  if (turn.durationMs !== undefined) subtitleParts.push(formatDuration(turn.durationMs))
  if (turn.finish !== undefined && turn.finish !== "") subtitleParts.push(turn.finish)
  if (fields.cost) {
    const cost = estimates
      ? formatMoney(turn.totals.cost, turn.totals.listCost, labels.estimate) ?? formatCost(turn.totals.cost)
      : formatCost(turn.totals.cost)
    subtitleParts.push(cost)
  }
  subtitleParts.push(...changed)
  const hit = display.prompt > 0 ? display.cached / display.prompt : undefined
  const stats: NativeStat[] = [
    hitStat(hit),
    {
      label: labels.input,
      text: `${formatTokens(display.input)}${display.prompt !== display.input ? ` (${formatTokens(display.prompt)})` : ""}`,
    },
    { label: labels.cached, text: formatTokens(display.cached) },
  ]
  if (display.cacheWrite > 0) stats.push({ label: "write", text: formatTokens(display.cacheWrite) })
  stats.push({ label: labels.output, text: formatTokens(display.output) })
  if (fields.reasoning && display.reasoning > 0) stats.push({ label: labels.reasoning, text: formatTokens(display.reasoning) })
  if (turn.tps !== undefined) stats.push({ label: "tps", text: formatRateValue(turn.tps) })
  if (turn.requestTps !== undefined) stats.push({ label: "rtps", text: formatRateValue(turn.requestTps) })
  if (turn.ttft !== undefined) stats.push({ label: "ttft", text: formatMs(turn.ttft) })
  if (fields.delta && turn.promptGapMs !== undefined) stats.push({ label: labels.delta, text: formatGap(turn.promptGapMs) })

  const drops = fields.cacheExpiry ? turn.drops : []
  const dropped = drops.reduce((sum, drop) => sum + drop.tokens, 0)
  const gap = drops[0]?.gapMs
  return {
    key: `${turn.sessionID}#${turn.promptAt ?? turn.endAt ?? 0}#${turn.endAt ?? 0}#${turn.steps}`,
    title,
    ...(subtitleParts.length > 0 ? { subtitle: subtitleParts.join(" · ") } : {}),
    ...(turn.drops.length > 0 || turn.providerChanged ? { tone: "warning" as NativeTone } : {}),
    stats,
    ...(drops.length > 0
      ? {
          loss: true,
          badge: lossBadge(labels.cacheExpired),
          badgeTone: "warning" as NativeTone,
          note: `−${formatTokens(dropped)}${drops.length > 1 ? ` ×${drops.length}` : ""}${
            gap === undefined ? "" : ` · ${formatGap(gap)} idle`
          }`,
        }
      : {}),
    row: { kind: "turn", value: turn.sessionID },
  }
}

export function turnRows(rows: readonly TurnUsage[], options: TurnViewOptions = {}): NativeRow[] {
  return rows.map((turn, index) => {
    const built = turnRow(turn, options)
    // Session timestamps can repeat in tests: index keeps the key unique.
    return { ...built, key: `${built.key}#${index}` }
  })
}

function turnsChartBlock(rows: readonly TurnUsage[]): NativeBlock | undefined {
  if (rows.length < 2) return undefined
  const ordered = [...rows].sort((left, right) => (left.endAt ?? left.promptAt ?? 0) - (right.endAt ?? right.promptAt ?? 0))
  const losses = ordered.reduce((sum, turn) => sum + (turn.drops.length > 0 ? 1 : 0), 0)
  const columns: NativeChartColumn[] = ordered.map((turn) => {
    const display = displayTotals(turn.totals)
    const fresh = Math.max(0, display.prompt - display.cached - display.cacheWrite)
    return {
      segments: [
        { value: display.cached, tone: "success" },
        { value: fresh, tone: "accent" },
        { value: display.cacheWrite, tone: "muted" },
      ],
      ...(turn.drops.length > 0 ? { loss: true } : {}),
    }
  })
  const middle = Math.floor(ordered.length / 2)
  return {
    kind: "chart",
    title: "Tokens per turn",
    caption: count(rows.length, "turn"),
    columns,
    axis: [
      { index: 0, text: "#1" },
      ...(ordered.length > 2 ? [{ index: middle, text: `#${middle + 1}` }] : []),
      { index: ordered.length - 1, text: `#${ordered.length}` },
    ],
    legend: [
      { label: "cached", tone: "success" },
      { label: "fresh", tone: "accent" },
      { label: "write", tone: "muted" },
      ...(losses > 0 ? [lossLegend()] : []),
    ],
    ...(losses > 0 ? { lossCount: losses, lossLabel: losses === 1 ? "cache loss" : "cache losses" } : {}),
  }
}

export function turnsView(rows: readonly TurnUsage[], options: TurnViewOptions = {}): NativeView {
  if (rows.length === 0) {
    return {
      title: "turns",
      blocks: [
        {
          kind: "rows",
          title: "Turns",
          caption: "0 turns · newest first",
          items: [],
          empty: "no finished turns for this range",
        },
      ],
    }
  }
  const estimates = options.estimates !== false
  const losses = rows.filter((turn) => turn.drops.length > 0).length
  const totals = rows.reduce(
    (sum, turn) => {
      sum.steps += turn.totals.steps
      sum.input += turn.totals.input
      sum.cached += turn.totals.cached
      sum.cacheWrite += turn.totals.cacheWrite
      sum.output += turn.totals.output
      sum.reasoning += turn.totals.reasoning
      sum.cost += turn.totals.cost
      sum.listCost += turn.totals.listCost
      return sum
    },
    { steps: 0, input: 0, cached: 0, cacheWrite: 0, output: 0, reasoning: 0, cost: 0, listCost: 0 },
  )
  const aggregate: ScopeUsage = { ...totals }
  const blocks: NativeBlock[] = [
    {
      kind: "heading",
      title: "Turns",
      caption: `${count(rows.length, "turn")} · newest first${losses > 0 ? ` · ${losses} with a cache loss` : ""}`,
    },
    ...scopeBlocks(aggregate, "session", estimates),
  ]
  const chart = turnsChartBlock(rows)
  if (chart !== undefined) blocks.push(chart)
  blocks.push({
    kind: "rows",
    items: turnRows(rows.slice(0, 60), options),
    ...(rows.length > 60 ? { more: `… ${count(rows.length - 60, "more turn")}` } : {}),
  })
  return { title: "turns", blocks }
}

export function turnsInsightsView(
  usage: ScopeUsage,
  rows: readonly TurnUsage[],
  options: LineFormatOptions & { budget?: number | undefined } = {},
): NativeView {
  const estimates = options.estimates !== false
  const losses = rows.filter((turn) => turn.drops.length > 0).length
  const [baseComposition, baseMetrics] = scopeBlocks(usage, "session", estimates)
  const composition: NativeBlock =
    baseComposition.kind === "composition"
      ? {
          ...baseComposition,
          legend: [
            ...(baseComposition.legend ?? []),
            ...(losses > 0 ? [lossLegend(`${losses} ${losses === 1 ? "turn" : "turns"} with a cache loss`)] : []),
          ],
        }
      : baseComposition
  const metrics: NativeBlock =
    baseMetrics.kind === "metrics"
      ? {
          ...baseMetrics,
          metrics: [
            ...baseMetrics.metrics,
            { label: "turns", text: formatCount(rows.length), value: rows.length },
          ],
        }
      : baseMetrics
  const blocks: NativeBlock[] = [composition, metrics]
  const chart = turnsChartBlock(rows)
  if (chart !== undefined) blocks.push(chart)
  if (rows.length === 0) {
    blocks.push({ kind: "rows", items: [], empty: "no finished turns yet" })
  } else {
    blocks.push({ kind: "rows", items: turnRows(rows, options) })
  }
  return { title: "turns", blocks }
}

// ---------------------------------------------------------------------------
// Drill-down details
// ---------------------------------------------------------------------------

function providerRowItems(
  rows: readonly ProviderRow[],
  limit: number,
  estimates: boolean,
): { items: NativeRow[]; more?: string } {
  return {
    items: rows.slice(0, limit).map((row, index) => ({
      key: `${modelKey(row.modelID, row.variant)}#${row.provider ?? "unknown"}#${index}`,
      title: modelLabel(row.modelID, row.variant),
      subtitle: `provider ${row.provider ?? "– (unknown)"}`,
      ...(row.provider === undefined ? { tone: "muted" as NativeTone } : {}),
      stats: [
        { label: "steps", text: formatCount(row.usage.steps) },
        shareStat(row.share),
        { label: "prompt", text: formatTokens(row.cache.prompt) },
        { label: "cached", text: formatTokens(row.cache.cached) },
        hitStat(row.cache.hit),
        { label: "tps p50", text: formatTps(row.tps) },
        { label: "ttft p50", text: formatMs(row.ttft) },
        { label: "wall", text: formatMs(row.wall) },
        { label: "cost", text: formatSpend(row.usage.cost, estimates ? row.usage.listCost : 0) },
      ],
      row: {
        kind: "model",
        value: row.modelID,
        ...(row.variant !== undefined ? { variant: row.variant } : {}),
      },
    })),
    ...(rows.length > limit ? { more: `… ${count(rows.length - limit, "more row")}` } : {}),
  }
}

export function providerRowsBlock(
  rows: readonly ProviderRow[],
  title: string,
  limit = 40,
  estimates = true,
): NativeBlock {
  const { items, more } = providerRowItems(rows, limit, estimates)
  return {
    kind: "rows",
    title,
    items,
    ...(rows.length === 0 ? { empty: "no usage recorded for this range" } : {}),
    ...(more !== undefined ? { more } : {}),
  }
}

export function cacheStatsMetrics(stats: CacheStats): NativeMetric[] {
  const metrics: NativeMetric[] = [
    { label: "steps", text: formatCount(stats.steps), value: stats.steps },
    { label: "in", text: formatTokens(stats.prompt - stats.cached), value: stats.prompt - stats.cached },
    { label: "prompt", text: formatTokens(stats.prompt), value: stats.prompt },
    { label: "cached", text: formatTokens(stats.cached), value: stats.cached },
    { label: "write", text: formatTokens(stats.cacheWrite), value: stats.cacheWrite },
    { label: "hit", text: formatPercent(stats.hit) },
    { label: "p50", text: formatPercent(stats.hitP50) },
  ]
  return metrics
}

export function modelDetailView(title: string, stats: CacheStats, blocks: readonly NativeBlock[]): NativeView {
  return {
    title,
    blocks: [{ kind: "metrics", title: "Cache reuse", metrics: cacheStatsMetrics(stats) }, ...blocks],
  }
}

export function sessionTurnsDetailView(
  title: string,
  rows: readonly TurnUsage[],
  options: TurnViewOptions = {},
): NativeView {
  const losses = rows.filter((turn) => turn.drops.length > 0).length
  return {
    title,
    blocks: [
      {
        kind: "rows",
        title: "Turns",
        caption: `${count(rows.length, "turn")} · newest first${losses > 0 ? ` · ${count(losses, "turn")} with a cache loss` : ""}`,
        items: turnRows(rows, options),
        ...(rows.length === 0 ? { empty: "no finished turns for this range" } : {}),
      },
    ],
  }
}

export function periodDetailView(
  title: string,
  data: {
    steps: number
    series: readonly CacheSeriesPoint[]
    providers: readonly ProviderSummary[]
    estimates?: boolean | undefined
  },
): NativeView {
  const estimates = data.estimates !== false
  const providerRows = providerSummaryRows(data.providers, 40, estimates)
  const blocks: NativeBlock[] = [
    { kind: "metrics", metrics: [{ label: "steps", text: formatCount(data.steps), value: data.steps }] },
    ...cacheChartBlocks(data.series),
    {
      kind: "rows",
      title: "Providers",
      items: providerRows.items,
      ...(providerRows.more !== undefined ? { more: providerRows.more } : {}),
      ...(data.providers.length === 0 ? { empty: "no usage recorded for this range" } : {}),
    },
  ]
  return { title, blocks }
}
