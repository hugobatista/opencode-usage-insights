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
  type UsageBuckets,
} from "./panel-data"
import { billedTokens, modelKey } from "./usage"
import {
  LOSS_BADGE,
  PROMPT_LEGEND_HELP,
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
  type NativeTableCell,
  type NativeTableColumn,
  type NativeTableRow,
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

const COLUMN_HELP = {
  model: "Model and variant (or model family).",
  provider: "Provider id, or unknown when the step had none.",
  agent: "Agent that produced the step.",
  steps: "Steps recorded in this selection.",
  sessions: "Sessions with at least one step in this selection.",
  prompts: "Prompts recorded in this selection.",
  prompt: "Everything the provider saw: cached + fresh + writes.",
  cached: "Prompt tokens read from the provider prompt cache.",
  write: "Prompt tokens written into the provider prompt cache.",
  hit: "cached / prompt, weighted over the selection.",
  hitP50: "Median of the per-step cache hit rate: spots a split pattern.",
  out: "Everything generated: visible output + reasoning.",
  cost: "Money, not tokens: a turn sums every step; $0 is left out.",
  share: "Share of prompt tokens in the selection.",
  tps: "Tokens/second from first streamed token to last chunk (p50).",
  ttft: "Milliseconds from request dispatch to first streamed token (p50).",
  wall: "Request to completed step (p50).",
  stream: "Request to last streamed chunk (p50).",
} as const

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

function hitStat(hit: number | undefined): NativeStat {
  return {
    label: "hit",
    text: formatPercent(hit),
    tone: hitViewTone(hit),
    ...(hit !== undefined ? { meter: Math.max(0, Math.min(1, hit)), meterTone: hitViewTone(hit) } : {}),
  }
}

function textCell(text: string, tone?: NativeTone): NativeTableCell {
  return { text, ...(tone !== undefined ? { tone } : {}) }
}

function hitTableCell(hit: number | undefined): NativeTableCell {
  return {
    text: formatPercent(hit),
    tone: hitViewTone(hit),
    ...(hit !== undefined ? { meter: Math.max(0, Math.min(1, hit)), meterTone: hitViewTone(hit) } : {}),
  }
}

function shareTableCell(ratio: number | undefined): NativeTableCell {
  return {
    text: formatPercent(ratio, 0),
    tone: "base",
    ...(ratio !== undefined ? { meter: Math.max(0, Math.min(1, ratio)), meterTone: "accent" } : {}),
  }
}

function keptTableCell(ratio: number | undefined): NativeTableCell {
  const tone: NativeTone =
    ratio === undefined ? "muted" : ratio >= 0.99 ? "success" : ratio <= 0 ? "warning" : "accent"
  return {
    text: formatPercent(ratio, 0),
    tone,
    ...(ratio !== undefined ? { meter: Math.max(0, Math.min(1, ratio)), meterTone: tone } : {}),
  }
}

function scopeBlocks(usage: ScopeUsage, scope: "all" | "session", estimates: boolean): [NativeBlock, NativeBlock] {
  const buckets = usageBuckets(usage)
  const fresh = Math.max(0, buckets.prompt - buckets.cached - buckets.cacheWrite)
  const segments = [
    { value: buckets.cached, tone: "success" as NativeTone, help: `${formatTokens(buckets.cached)} cached · ${formatPercent(buckets.hit, 1)} of prompt` },
    { value: fresh, tone: "accent" as NativeTone, help: `${formatTokens(fresh)} fresh · ${formatPercent(buckets.prompt > 0 ? fresh / buckets.prompt : undefined, 1)} of prompt` },
    { value: buckets.cacheWrite, tone: "muted" as NativeTone, help: `${formatTokens(buckets.cacheWrite)} cache writes · ${formatPercent(buckets.prompt > 0 ? buckets.cacheWrite / buckets.prompt : undefined, 1)} of prompt` },
  ].filter((segment) => segment.value > 0)
  const composition: NativeBlock = {
    kind: "composition",
    ratio: buckets.hit,
    ratioText: `${formatPercent(buckets.hit, 1)} cache hit`,
    ratioTone: hitViewTone(buckets.hit),
    segments,
    legend: [
      { label: `cached ${formatTokens(buckets.cached)}`, tone: "success", help: PROMPT_LEGEND_HELP.cached },
      { label: `fresh ${formatTokens(fresh)}`, tone: "accent", help: PROMPT_LEGEND_HELP.fresh },
      { label: `write ${formatTokens(buckets.cacheWrite)}`, tone: "muted", help: PROMPT_LEGEND_HELP.write },
    ],
  }
  const window = scope === "session" ? "this session" : "this range"
  const metrics: NativeMetric[] = [
    {
      label: "prompt",
      text: formatTokens(buckets.prompt),
      value: buckets.prompt,
      help: "everything the provider saw: cached + fresh + writes",
    },
    {
      label: "in",
      text: formatTokens(buckets.input),
      value: buckets.input,
      help: "uncached part: fresh input + cache writes",
    },
    {
      label: "out",
      text: formatTokens(buckets.output),
      value: buckets.output,
      help: "everything generated: visible output + reasoning",
    },
  ]
  if (buckets.reasoning > 0) {
    metrics.push({
      label: "reasoning",
      text: formatTokens(buckets.reasoning),
      value: buckets.reasoning,
      help: "part of out",
    })
  }
  metrics.push({
    label: "cost",
    text: spendText(buckets, estimates),
    value: buckets.cost,
    help: "money, not tokens: a turn sums every step; $0 is left out",
  })
  if (usage.tps !== undefined) {
    metrics.push({
      label: "tps",
      text: formatTps(usage.tps),
      value: usage.tps,
      help: "output+reasoning / first token → last chunk (OpenCode)",
    })
  }
  if (usage.requestTps !== undefined) {
    metrics.push({
      label: "rtps",
      text: formatTps(usage.requestTps),
      value: usage.requestTps,
      help: "output+reasoning / request → last chunk (includes TTFT)",
    })
  }
  if (usage.ttft !== undefined) {
    metrics.push({
      label: "ttft p50",
      text: formatMs(usage.ttft),
      value: usage.ttft,
      help: "request → first streamed token · median over steps",
    })
  }
  metrics.push({
    label: "steps",
    text: formatCount(buckets.steps),
    value: buckets.steps,
    help: `steps recorded in ${window}`,
  })
  if (scope === "all" && usage.sessions !== undefined) {
    metrics.push({
      label: "sessions",
      text: formatCount(usage.sessions),
      value: usage.sessions,
      help: "sessions with at least one recorded step",
    })
  }
  if (scope === "all" && usage.prompts !== undefined) {
    metrics.push({
      label: "prompts",
      text: formatCount(usage.prompts),
      value: usage.prompts,
      help: "prompts recorded in this range",
    })
  }
  if ((usage.otherCost ?? 0) > 0) {
    metrics.push({
      label: "other",
      text: `${formatCost(usage.otherCost ?? 0)} comp/title`,
      value: usage.otherCost,
      help: "compaction/title usage: money with no assistant step",
    })
  }
  metrics.push({
    label: "first",
    text: usage.firstAt === undefined ? "–" : new Date(usage.firstAt).toLocaleString("en-GB"),
    help: `first recorded step in ${window}`,
  })
  metrics.push({
    label: "last",
    text: usage.lastAt === undefined ? "–" : new Date(usage.lastAt).toLocaleString("en-GB"),
    help: `last recorded step in ${window}`,
  })
  return [composition, { kind: "metrics", metrics }]
}

/** Native side panels are narrower than the TUI text chart: keep bars wide enough to read. */
export const NATIVE_CHART_COLUMNS = 28

function chartBucketSize(count: number): number {
  return count <= NATIVE_CHART_COLUMNS ? 1 : Math.ceil(count / NATIVE_CHART_COLUMNS)
}

function activityBlock(activity: readonly ActivityPoint[]): NativeBlock | undefined {
  if (activity.length <= 1) return undefined
  const bucket = chartBucketSize(activity.length)
  const points: ActivityPoint[] = []
  const columns: NativeChartColumn[] = []
  for (let start = 0; start < activity.length; start += bucket) {
    const group = activity.slice(start, start + bucket)
    const first = group[0]!
    const last = group[group.length - 1]!
    const steps = group.reduce((sum, point) => sum + point.steps, 0)
    const fresh = group.reduce((sum, point) => sum + point.fresh, 0)
    const cached = group.reduce((sum, point) => sum + point.cached, 0)
    const write = group.reduce((sum, point) => sum + point.write, 0)
    const point: ActivityPoint = { at: first.at, bucketMs: first.bucketMs, steps, fresh, cached, write }
    points.push(point)
    const prompt = cached + fresh + write
    const hit = prompt > 0 ? cached / prompt : undefined
    const firstLabel = bucketLabel(first.at, first.bucketMs)
    const lastLabel = bucketLabel(last.at, last.bucketMs)
    const range = group.length > 1 ? `${firstLabel} – ${lastLabel}` : firstLabel
    const parts = [
      range,
      ...(group.length > 1 ? [count(group.length, "bucket")] : []),
      count(steps, "step"),
      `${formatTokens(prompt)} prompt`,
      `${formatPercent(hit, 1)} hit`,
      `cached ${formatTokens(cached)}`,
      `fresh ${formatTokens(fresh)}`,
      `write ${formatTokens(write)}`,
    ]
    columns.push({
      label: parts.join(" · "),
      segments: [
        {
          value: cached,
          tone: "success",
          help: `${formatTokens(cached)} cached · ${formatPercent(prompt > 0 ? cached / prompt : undefined, 1)} of prompt`,
        },
        {
          value: fresh,
          tone: "accent",
          help: `${formatTokens(fresh)} fresh · ${formatPercent(prompt > 0 ? fresh / prompt : undefined, 1)} of prompt`,
        },
        {
          value: write,
          tone: "muted",
          help: `${formatTokens(write)} cache writes · ${formatPercent(prompt > 0 ? write / prompt : undefined, 1)} of prompt`,
        },
      ],
    })
  }
  const middle = Math.floor(points.length / 2)
  const axis: NativeAxisLabel[] = [
    { index: 0, text: bucketLabel(points[0]!.at, points[0]!.bucketMs) },
    ...(points.length > 2
      ? [{ index: middle, text: bucketLabel(points[middle]!.at, points[middle]!.bucketMs) }]
      : []),
    { index: points.length - 1, text: bucketLabel(points[points.length - 1]!.at, points[points.length - 1]!.bucketMs) },
  ]
  return {
    kind: "chart",
    title: "Activity",
    caption: `${count(activity.length, "bucket")} · prompt tokens${bucket > 1 ? " · grouped" : ""}`,
    help: "prompt tokens per time bucket, split into cached, fresh and cache-write tokens",
    columns,
    axis,
    legend: [
      { label: "cached", tone: "success", help: PROMPT_LEGEND_HELP.cached },
      { label: "fresh", tone: "accent", help: PROMPT_LEGEND_HELP.fresh },
      { label: "write", tone: "muted", help: PROMPT_LEGEND_HELP.write },
    ],
  }
}

function coverageCell(ratio: number, text: string, help?: string): NativeTableCell {
  return {
    text,
    tone: "base",
    meter: Math.max(0, Math.min(1, ratio)),
    meterTone: "accent",
    ...(help !== undefined ? { help } : {}),
  }
}

function coverageBlock(coverage: CoverageReport): NativeBlock {
  const share = (missing: number): string =>
    coverage.steps === 0 ? "–" : `${((missing / coverage.steps) * 100).toFixed(1)}%`
  const ratioOf = (missing: number): number => (coverage.steps === 0 ? 1 : 1 - missing / coverage.steps)
  const eligibleTps = Math.max(0, coverage.steps - coverage.missingTps)
  const ttftRatio = eligibleTps === 0 ? 1 : Math.max(0, Math.min(1, 1 - coverage.missingFirstToken / eligibleTps))
  const ttftMissingShare =
    eligibleTps === 0 ? "–" : `${((coverage.missingFirstToken / eligibleTps) * 100).toFixed(1)}%`
  const stepsText = count(coverage.steps, "step")
  const fields: readonly NativeTableColumn[] = [
    { key: "item", label: "item", grow: 1.3, help: "What the row measures." },
    {
      key: "coverage",
      label: "coverage",
      align: "right",
      grow: 1.3,
      help: "Share of steps in the selected range with this data recorded.",
    },
    {
      key: "detail",
      label: "detail",
      align: "right",
      grow: 1.9,
      help: "Counts and shares of the steps that are missing this data.",
    },
  ]
  const modelsRatio = ratioOf(coverage.missingModel)
  const modelsHelp = `Known model on ${formatPercent(modelsRatio, 1)} of ${stepsText} (${formatCount(
    coverage.missingModel,
  )} steps missing). ${formatCount(coverage.models)} distinct model/variant identities.`
  const providersRatio = ratioOf(coverage.missingProvider)
  const providersHelp = `Known provider on ${formatPercent(providersRatio, 1)} of ${stepsText} (${formatCount(
    coverage.missingProvider,
  )} steps missing). ${formatCount(coverage.providers)} distinct providers.`
  const tpsRatio = ratioOf(coverage.missingTps)
  const tpsHelp = `Valid tokens/second timing on ${formatPercent(tpsRatio, 1)} of ${stepsText} (${formatCount(
    coverage.missingTps,
  )} steps missing): output + reasoning > 0 and a valid created → streamed window.`
  const ttftHelp = `First-token timing on ${formatPercent(ttftRatio, 1)} of ${formatCount(
    eligibleTps,
  )} TPS-eligible steps (${formatCount(coverage.missingFirstToken)} steps missing, ${ttftMissingShare}). Steps without TPS timing are excluded.`
  const settledRatio = ratioOf(coverage.unsettled)
  const finishedHelp = `Steps with a finish reason or completion time: ${formatPercent(
    settledRatio,
    1,
  )} of ${stepsText} settled; ${formatCount(coverage.unsettled)} steps have no finish reason yet.`
  const windowHelp = `First and last recorded step in the selected range.`
  const rows: NativeTableRow[] = [
    {
      key: "models",
      cells: [
        { text: "Models", help: modelsHelp },
        coverageCell(modelsRatio, formatPercent(modelsRatio, 1), modelsHelp),
        {
          text:
            coverage.missingModel > 0
              ? `${count(coverage.models, "model")} · ${count(coverage.missingModel, "step")} missing (${share(coverage.missingModel)})`
              : count(coverage.models, "model"),
          help: modelsHelp,
        },
      ],
      help: modelsHelp,
    },
    {
      key: "providers",
      cells: [
        { text: "Providers", help: providersHelp },
        coverageCell(providersRatio, formatPercent(providersRatio, 1), providersHelp),
        {
          text:
            coverage.missingProvider > 0
              ? `${count(coverage.providers, "provider")} · ${count(coverage.missingProvider, "step")} missing (${share(coverage.missingProvider)})`
              : count(coverage.providers, "provider"),
          help: providersHelp,
        },
      ],
      help: providersHelp,
    },
    {
      key: "tps",
      cells: [
        { text: "TPS timing", help: tpsHelp },
        coverageCell(tpsRatio, formatPercent(tpsRatio, 1), tpsHelp),
        {
          text:
            coverage.missingTps > 0
              ? `${count(coverage.missingTps, "step")} missing (${share(coverage.missingTps)})`
              : "0 steps missing",
          help: tpsHelp,
        },
      ],
      help: tpsHelp,
    },
    {
      key: "ttft",
      cells: [
        { text: "TTFT", help: ttftHelp },
        coverageCell(ttftRatio, formatPercent(ttftRatio, 1), ttftHelp),
        {
          text: `${formatCount(coverage.missingFirstToken)} of ${count(eligibleTps, "step")} missing${
            eligibleTps > 0 ? ` (${ttftMissingShare})` : ""
          }`,
          help: ttftHelp,
        },
      ],
      help: ttftHelp,
    },
    {
      key: "finished",
      cells: [
        { text: "Finished", help: finishedHelp },
        coverageCell(settledRatio, formatPercent(settledRatio, 1), finishedHelp),
        {
          text:
            coverage.unsettled > 0
              ? `${count(coverage.unsettled, "step")} unsettled (${share(coverage.unsettled)})`
              : "0 steps unsettled",
          help: finishedHelp,
        },
      ],
      help: finishedHelp,
    },
    {
      key: "window",
      cells: [
        { text: "Window", help: windowHelp },
        { text: "", help: windowHelp },
        { text: "", help: windowHelp },
      ],
      note: `${coverage.firstAt === undefined ? "–" : new Date(coverage.firstAt).toLocaleString("en-GB")} → ${
        coverage.lastAt === undefined ? "–" : new Date(coverage.lastAt).toLocaleString("en-GB")
      }`,
      help: windowHelp,
    },
  ]
  return {
    kind: "table",
    title: "Data coverage",
    help: "How complete the recorded data is for the selected range: share of steps with each field recorded.",
    fields,
    rows,
  }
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
  if (data.session !== undefined && data.range !== "session") {
    blocks.push({ kind: "heading", title: "This session" })
    blocks.push(...scopeBlocks(data.session, "session", estimates))
  }
  if (data.session !== undefined && data.subagents !== undefined && data.subagents.length > 0) {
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
  const prompts = new Map(rows.map((row) => [row, usageBuckets(row.totals).prompt]))
  const totalPrompt = rows.reduce((sum, row) => sum + (prompts.get(row) ?? 0), 0)
  const top = [...rows].sort((left, right) => (prompts.get(right) ?? 0) - (prompts.get(left) ?? 0)).slice(0, 6)
  if (totalPrompt > 0) {
    const shareOf = (row: ModelUsage): number => (prompts.get(row) ?? 0) / totalPrompt
    blocks.push({
      kind: "composition",
      title: "Share of prompt tokens",
      caption: `${count(rows.length, "model")} · top models`,
      help: "Prompt tokens by model; each segment is a model's share of the total prompt.",
      segments: top.map((row, index) => ({
        value: prompts.get(row) ?? 0,
        tone: MODEL_TONES[index % MODEL_TONES.length]!,
        help: `${modelLabel(row.modelID, row.variant)} · ${formatTokens(prompts.get(row) ?? 0)} prompt · ${formatPercent(shareOf(row), 0)}`,
      })),
      legend: top.map((row, index) => ({
        label: `${modelLabel(row.modelID, row.variant)} ${formatPercent(shareOf(row), 0)}`,
        tone: MODEL_TONES[index % MODEL_TONES.length]!,
        help: `${formatTokens(prompts.get(row) ?? 0)} prompt tokens`,
      })),
    })
  }
  const fields: readonly NativeTableColumn[] = [
    { key: "model", label: "model", grow: 1.9, help: COLUMN_HELP.model },
    { key: "steps", label: "steps", align: "right", grow: 0.7, help: COLUMN_HELP.steps },
    { key: "prompt", label: "prompt", align: "right", grow: 0.95, hideBelow: 320, help: COLUMN_HELP.prompt },
    { key: "cached", label: "cached", align: "right", grow: 0.95, hideBelow: 390, help: COLUMN_HELP.cached },
    { key: "hit", label: "hit", align: "right", grow: 1.35, help: COLUMN_HELP.hit },
    { key: "out", label: "out", align: "right", grow: 0.8, hideBelow: 470, help: COLUMN_HELP.out },
    { key: "cost", label: "cost", align: "right", grow: 1, help: COLUMN_HELP.cost },
    { key: "share", label: "share", align: "right", grow: 1.3, hideBelow: 420, help: COLUMN_HELP.share },
  ]
  const tableRows: NativeTableRow[] = rows.slice(0, limit).map((model) => {
    const buckets = usageBuckets(model.totals)
    const key = modelKey(model.modelID, model.variant)
    const cache = extras?.cache?.get(key)
    const switches = extras?.switches?.get(key)
    const hit = cache?.hit ?? buckets.hit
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
    const note = [providers, details.join(" · ")].filter((value) => value !== "").join(" · ")
    return {
      key,
      cells: [
        {
          text: modelLabel(model.modelID, model.variant),
          ...(lost ? { badge: LOSS_BADGE, badgeTone: "warning" as NativeTone } : {}),
        },
        textCell(formatCount(buckets.steps)),
        textCell(formatTokens(buckets.prompt)),
        textCell(formatTokens(buckets.cached)),
        hitTableCell(hit),
        textCell(formatTokens(buckets.output)),
        textCell(formatSpend(buckets.cost, estimates ? buckets.listCost : 0)),
        shareTableCell(totalPrompt > 0 ? (prompts.get(model) ?? 0) / totalPrompt : undefined),
      ],
      ...(note !== "" ? { note } : {}),
      row: {
        kind: "model",
        value: model.modelID,
        ...(model.variant !== undefined ? { variant: model.variant } : {}),
      },
    }
  })
  blocks.push({
    kind: "table",
    title: "Models",
    caption: `${count(rows.length, "model")} · prompt tokens, cache reuse and share`,
    fields,
    rows: tableRows,
    ...(rows.length === 0 ? { empty: "no usage recorded for this range" } : {}),
    ...(rows.length > limit
      ? { more: `… ${count(rows.length - limit, "more model")} · narrow the range or filter` }
      : {}),
  })
  return { title: "models", blocks }
}

const PROVIDER_FIELDS: readonly NativeTableColumn[] = [
  { key: "provider", label: "provider", grow: 1.65, help: COLUMN_HELP.provider },
  { key: "models", label: "models", align: "right", grow: 0.7, hideBelow: 390, help: "Distinct models seen through this provider." },
  { key: "steps", label: "steps", align: "right", grow: 0.8, help: COLUMN_HELP.steps },
  { key: "share", label: "share", align: "right", grow: 1.25, hideBelow: 330, help: COLUMN_HELP.share },
  { key: "prompt", label: "prompt", align: "right", grow: 1, hideBelow: 360, help: COLUMN_HELP.prompt },
  { key: "cached", label: "cached", align: "right", grow: 1, hideBelow: 420, help: COLUMN_HELP.cached },
  { key: "hit", label: "hit", align: "right", grow: 1.3, help: COLUMN_HELP.hit },
  { key: "tps", label: "tps p50", align: "right", grow: 0.9, hideBelow: 480, help: COLUMN_HELP.tps },
  { key: "ttft", label: "ttft p50", align: "right", grow: 0.9, hideBelow: 520, help: COLUMN_HELP.ttft },
  { key: "wall", label: "wall", align: "right", grow: 0.8, hideBelow: 560, help: COLUMN_HELP.wall },
  { key: "cost", label: "cost", align: "right", grow: 1, help: COLUMN_HELP.cost },
]

function providerSummaryRows(
  rows: readonly ProviderSummary[],
  limit: number,
  estimates: boolean,
): { rows: NativeTableRow[]; more?: string } {
  const tableRows: NativeTableRow[] = rows.slice(0, limit).map((row, index) => ({
    key: `${row.provider ?? "unknown"}#${index}`,
    cells: [
      textCell(row.provider ?? "– (unknown)"),
      textCell(formatCount(row.models.length)),
      textCell(formatCount(row.usage.steps)),
      shareTableCell(row.share),
      textCell(formatTokens(row.cache.prompt)),
      textCell(formatTokens(row.cache.cached)),
      hitTableCell(row.cache.hit),
      textCell(formatTps(row.tps)),
      textCell(formatMs(row.ttft)),
      textCell(formatMs(row.wall)),
      textCell(formatSpend(row.usage.cost, estimates ? row.usage.listCost : 0)),
    ],
    ...(row.provider === undefined ? { tone: "muted" as NativeTone } : {}),
    ...(row.provider !== undefined ? { row: { kind: "provider" as const, value: row.provider } } : {}),
  }))
  return {
    rows: tableRows,
    ...(rows.length > limit ? { more: `… ${count(rows.length - limit, "more provider")}` } : {}),
  }
}

export function providerSummaryView(
  rows: readonly ProviderSummary[],
  limit = 40,
  estimates = true,
): NativeView {
  const { rows: tableRows, more } = providerSummaryRows(rows, limit, estimates)
  return {
    title: "models",
    blocks: [
      {
        kind: "table",
        title: "Providers",
        caption: `${count(rows.length, "provider")} · prompt tokens, cache reuse and latency`,
        fields: PROVIDER_FIELDS,
        rows: tableRows,
        ...(rows.length === 0 ? { empty: "no usage recorded for this range" } : {}),
        ...(more !== undefined ? { more } : {}),
      },
    ],
  }
}

export function agentsView(rows: readonly AgentUsage[], limit = 40, estimates = true): NativeView {
  const totalPrompt = rows.reduce((sum, row) => sum + promptOf(row.usage), 0)
  const fields: readonly NativeTableColumn[] = [
    { key: "agent", label: "agent", grow: 1.7, help: COLUMN_HELP.agent },
    { key: "steps", label: "steps", align: "right", grow: 0.75, help: COLUMN_HELP.steps },
    { key: "sess", label: "sess", align: "right", grow: 0.7, hideBelow: 380, help: COLUMN_HELP.sessions },
    { key: "prompt", label: "prompt", align: "right", grow: 1, hideBelow: 330, help: COLUMN_HELP.prompt },
    { key: "cached", label: "cached", align: "right", grow: 1, hideBelow: 400, help: COLUMN_HELP.cached },
    { key: "hit", label: "hit", align: "right", grow: 1.3, help: COLUMN_HELP.hit },
    { key: "out", label: "out", align: "right", grow: 0.85, hideBelow: 480, help: COLUMN_HELP.out },
    { key: "cost", label: "cost", align: "right", grow: 0.95, help: COLUMN_HELP.cost },
    { key: "share", label: "share", align: "right", grow: 1.3, hideBelow: 400, help: COLUMN_HELP.share },
  ]
  const tableRows: NativeTableRow[] = rows.slice(0, limit).map((row) => {
    const prompt = promptOf(row.usage)
    return {
      key: row.agent,
      cells: [
        textCell(row.agent),
        textCell(formatCount(row.usage.steps)),
        textCell(formatCount(row.sessions)),
        textCell(formatTokens(prompt)),
        textCell(formatTokens(row.usage.cached)),
        hitTableCell(prompt > 0 ? row.usage.cached / prompt : undefined),
        textCell(formatTokens(row.usage.output + row.usage.reasoning)),
        textCell(spendText(row.usage, estimates)),
        shareTableCell(totalPrompt > 0 ? prompt / totalPrompt : undefined),
      ],
    }
  })
  return {
    title: "models",
    blocks: [
      {
        kind: "table",
        title: "Agents",
        caption: `${count(rows.length, "agent")} · share of prompt tokens`,
        fields,
        rows: tableRows,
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
    { label: "tokens", text: formatTokens(data.tokens), value: data.tokens, help: "Billed tokens: prompt + output (with reasoning) over the range." },
    { label: "steps", text: formatCount(data.steps), value: data.steps, help: "Steps recorded in this range." },
    { label: "conversations", text: formatCount(data.conversations), value: data.conversations, help: "Conversation roots in this range." },
    { label: "sub-agents", text: formatCount(data.subagents), value: data.subagents, help: "Sub-agent sessions in this range." },
    { label: "cache hit", text: formatPercent(data.cacheHit, 0), value: data.cacheHit, help: "cached / prompt, weighted over the range." },
    {
      label: "last 5h tokens",
      text: formatTokens(data.burn.tokens),
      value: data.burn.tokens,
      help: `last 5 hours · ${formatTokens(data.burn.tokens)} tokens`,
    },
    {
      label: "burn rate",
      text: `${formatTokens(data.burn.perHour)}/hour`,
      value: data.burn.perHour,
      help: "tokens per hour over the last 5 hours",
    },
    { label: "context mean", text: formatTokens(data.context.meanContext), value: data.context.meanContext, help: "Mean prompt size per step in the range." },
    { label: "context max", text: formatTokens(data.context.maxContext), value: data.context.maxContext, help: "Largest prompt recorded in a step in the range." },
    {
      label: "over 300k",
      text: `${formatCount(data.context.stepsOver300k)} steps`,
      value: data.context.stepsOver300k,
      help: `of ${formatCount(data.context.steps)} steps in the range`,
    },
  ]
  const blocks: NativeBlock[] = [
    { kind: "metrics", title: "Tokens", metrics, help: "Token totals, cache reuse, burn and context size in this range." },
    { kind: "slot", slot: "fixedContext" },
  ]

  const maxMedian = Math.max(0, ...data.start.map((row) => row.median))
  const startFields: readonly NativeTableColumn[] = [
    { key: "agent", label: "agent", grow: 1.8, help: COLUMN_HELP.agent },
    {
      key: "median",
      label: "median tokens",
      align: "right",
      grow: 1.8,
      help: "Median prompt tokens of the first step of a new session, before your message.",
    },
    { key: "samples", label: "new sessions", align: "right", grow: 1.1, hideBelow: 300, help: "New sessions sampled for this agent." },
  ]
  blocks.push({
    kind: "table",
    title: "Cost to start a session",
    caption: "median first-request tokens per agent",
    fields: startFields,
    rows: data.start.map((row) => ({
      key: row.agent,
      cells: [
        textCell(row.agent),
        {
          text: formatTokens(row.median),
          ...(maxMedian > 0
            ? { meter: Math.max(0, Math.min(1, row.median / maxMedian)), meterTone: "accent" as NativeTone }
            : {}),
        },
        textCell(formatCount(row.samples)),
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
      help: row.advice,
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
  // A per-step chart can have hundreds or thousands of columns: bucket adjacent
  // steps so every native bar keeps a readable width. The loss flag survives
  // on any bucket that contains a loss; the hit rate stays token-weighted.
  const bucket = chartBucketSize(series.length)
  const buckets: CacheSeriesPoint[] = []
  const columns: NativeChartColumn[] = []
  for (let start = 0; start < series.length; start += bucket) {
    const group = series.slice(start, start + bucket)
    const prompt = group.reduce((sum, point) => sum + point.prompt, 0)
    const cached = group.reduce((sum, point) => sum + point.cached, 0)
    const fresh = group.reduce((sum, point) => sum + point.fresh, 0)
    const write = group.reduce((sum, point) => sum + point.write, 0)
    const hit = prompt > 0 ? cached / prompt : undefined
    const lossesInGroup = group.reduce((sum, point) => sum + (point.loss ? 1 : 0), 0)
    const point: CacheSeriesPoint = {
      at: group[0]!.at,
      prompt,
      cached,
      fresh,
      write,
      hit,
      loss: lossesInGroup > 0,
    }
    buckets.push(point)
    const span = group.length > 1 ? `#${start + 1}–#${start + group.length}` : `#${start + 1}`
    const parts = [
      span,
      ...(group.length > 1 ? [`${count(group.length, "step")}`] : []),
      `${formatPercent(hit, 1)} hit`,
      `${formatTokens(prompt)} prompt`,
      `cached ${formatTokens(cached)}`,
      `fresh ${formatTokens(fresh)}`,
      `write ${formatTokens(write)}`,
      ...(lossesInGroup > 0
        ? [`⚠ ${lossesInGroup} ${lossesInGroup === 1 ? "cache loss" : "cache losses"}`]
        : []),
    ]
    columns.push({
      label: parts.join(" · "),
      value: hit === undefined ? 0 : hit * 100,
      tone: hitViewTone(hit),
      ...(point.loss ? { loss: true } : {}),
    })
  }
  const middle = Math.floor(series.length / 2)
  const middleColumn = Math.floor(buckets.length / 2)
  const axis: NativeAxisLabel[] = [
    { index: 0, text: "#1" },
    ...(series.length > 2 ? [{ index: middleColumn, text: `#${middle + 1}` }] : []),
    { index: buckets.length - 1, text: `#${series.length}` },
  ]
  return [
    {
      kind: "chart",
      title: options?.title ?? "Cache hit rate",
      caption: `per step${bucket > 1 ? ` · ${bucket} steps/column` : ""}${
        options?.summaryHit !== undefined ? ` · ${formatPercent(options.summaryHit, 1)} overall` : ""
      }`,
      help: "Cached share of prompt tokens per step (token-weighted when steps are grouped).",
      columns,
      max: 100,
      axis,
      legend: [
        { label: "hit rate", tone: "accent", help: "cached / prompt tokens for each step or step group" },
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
      {
        value: summary.cached,
        tone: "success" as NativeTone,
        help: `${formatTokens(summary.cached)} cached · ${formatPercent(summary.prompt > 0 ? summary.cached / summary.prompt : undefined, 1)} of prompt`,
      },
      {
        value: fresh,
        tone: "accent" as NativeTone,
        help: `${formatTokens(fresh)} fresh · ${formatPercent(summary.prompt > 0 ? fresh / summary.prompt : undefined, 1)} of prompt`,
      },
      {
        value: summary.cacheWrite,
        tone: "muted" as NativeTone,
        help: `${formatTokens(summary.cacheWrite)} cache writes · ${formatPercent(summary.prompt > 0 ? summary.cacheWrite / summary.prompt : undefined, 1)} of prompt`,
      },
    ].filter((segment) => segment.value > 0)
    blocks.push({
      kind: "composition",
      title: "Cache",
      ratio: summary.hit,
      ratioText: `${formatPercent(summary.hit, 1)} cache hit`,
      ratioTone: hitViewTone(summary.hit),
      help: "Cached, fresh and cache-write prompt tokens in this range.",
      segments,
      legend: [
        { label: `cached ${formatTokens(summary.cached)}`, tone: "success", help: PROMPT_LEGEND_HELP.cached },
        { label: `fresh ${formatTokens(fresh)}`, tone: "accent", help: PROMPT_LEGEND_HELP.fresh },
        { label: `write ${formatTokens(summary.cacheWrite)}`, tone: "muted", help: PROMPT_LEGEND_HELP.write },
      ],
    })
    const metrics: NativeMetric[] = [
      { label: "prompt", text: formatTokens(summary.prompt), value: summary.prompt, help: "everything the provider saw: cached + fresh + writes" },
      { label: "steps", text: formatCount(summary.steps), value: summary.steps, help: "steps recorded in this range" },
    ]
    if (summary.hitP50 !== undefined) {
      metrics.push({
        label: "hit p50",
        text: formatPercent(summary.hitP50),
        value: summary.hitP50,
        help: "median of the per-step cache hit rate: spots a split pattern",
      })
    }
    blocks.push({ kind: "metrics", metrics })
  }
  if (data.series !== undefined && data.series.length > 1) {
    blocks.push(...cacheChartBlocks(data.series, { summaryHit: data.summary?.hit }))
  }

  const total = data.drops.reduce((sum, drop) => sum + drop.tokens, 0)
  const reasonFields: readonly NativeTableColumn[] = [
    { key: "reason", label: "reason", grow: 1.25, help: "Why the provider dropped cached prompt tokens." },
    { key: "events", label: "events", align: "right", grow: 0.8, help: "Number of cache-loss events." },
    { key: "tokens", label: "tokens", align: "right", grow: 1.05, help: "Prompt tokens that stopped being cached." },
    { key: "share", label: "share", align: "right", grow: 1.5, help: "Share of all lost cache tokens." },
  ]
  const reasonRows: NativeTableRow[] = []
  if (data.drops.length > 0) {
    for (const reason of ["expired", "compaction", "unknown"] as const) {
      const group = data.drops.filter((drop) => drop.reason === reason)
      if (group.length === 0) continue
      const tokens = group.reduce((sum, drop) => sum + drop.tokens, 0)
      const share = total > 0 ? tokens / total : undefined
      const tone: NativeTone = reason === "expired" ? "warning" : reason === "compaction" ? "accent" : "muted"
      reasonRows.push({
        key: reason,
        cells: [
          { text: "", badge: lossBadge(reason), badgeTone: "warning" },
          textCell(formatCount(group.length)),
          textCell(formatTokens(tokens)),
          {
            text: formatPercent(share, 1),
            ...(share !== undefined
              ? { meter: Math.max(0, Math.min(1, share)), meterTone: tone }
              : {}),
          },
        ],
      })
    }
  }
  blocks.push({
    kind: "table",
    title: "Reuse losses",
    caption: `${count(data.drops.length, "event")} · ${formatTokens(total)} tokens`,
    help: "Cache-loss events grouped by cause; tokens are prompt tokens that stopped being cached.",
    ...(data.drops.length > 0 ? { badge: LOSS_BADGE, badgeTone: "warning" as NativeTone } : {}),
    fields: reasonFields,
    rows: reasonRows,
    ...(data.drops.length === 0 ? { empty: "none: prompt cache held through every gap" } : {}),
  })

  if (data.models !== undefined && data.models.length > 0) {
    const reuseFields: readonly NativeTableColumn[] = [
      { key: "model", label: "model", grow: 1.8, help: COLUMN_HELP.model },
      { key: "steps", label: "steps", align: "right", grow: 0.7, hideBelow: 360, help: COLUMN_HELP.steps },
      { key: "prompt", label: "prompt", align: "right", grow: 1, hideBelow: 340, help: COLUMN_HELP.prompt },
      { key: "cached", label: "cached", align: "right", grow: 1, hideBelow: 400, help: COLUMN_HELP.cached },
      { key: "write", label: "write", align: "right", grow: 0.8, hideBelow: 470, help: COLUMN_HELP.write },
      { key: "hit", label: "hit", align: "right", grow: 1.35, help: COLUMN_HELP.hit },
      { key: "hitP50", label: "hit p50", align: "right", grow: 1, hideBelow: 520, help: COLUMN_HELP.hitP50 },
    ]
    blocks.push({
      kind: "table",
      title: "Reuse by model",
      caption: `${count(data.models.length, "model")} · prompt tokens and cache reuse`,
      fields: reuseFields,
      rows: data.models.slice(0, 10).map((row) => ({
        key: modelKey(row.usage.modelID, row.usage.variant),
        cells: [
          textCell(modelLabel(row.usage.modelID, row.usage.variant)),
          textCell(formatCount(row.cache.steps)),
          textCell(formatTokens(row.cache.prompt)),
          textCell(formatTokens(row.cache.cached)),
          textCell(formatTokens(row.cache.cacheWrite)),
          hitTableCell(row.cache.hit),
          textCell(formatPercent(row.cache.hitP50)),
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
    const gapFields: readonly NativeTableColumn[] = [
      { key: "gap", label: "gap", grow: 1.3, help: "Idle gap between consecutive steps." },
      { key: "pairs", label: "pairs", align: "right", grow: 0.8, hideBelow: 320, help: "Step pairs observed in this gap bucket." },
      { key: "kept", label: "kept", align: "right", grow: 1.5, help: "Reuse still hit after the idle gap." },
      { key: "drops", label: "drops", align: "right", grow: 0.75, hideBelow: 420, help: "Pairs where cached prompt tokens were lost." },
      { key: "lost", label: "lost", align: "right", grow: 0.95, hideBelow: 480, help: "Prompt tokens lost in this gap bucket." },
    ]
    const anyDrops = buckets.some((bucket) => bucket.drops > 0) || data.gap.providers.some((row) => row.drops > 0)
    blocks.push({
      kind: "table",
      title: "Cache survival against idle time",
      caption: "kept = reuse still hit after the idle gap",
      ...(anyDrops ? { badge: LOSS_BADGE, badgeTone: "warning" as NativeTone } : {}),
      fields: gapFields,
      rows: buckets.map((bucket) => ({
        key: bucket.label,
        cells: [
          textCell(bucket.label, bucket.drops > 0 ? "warning" : undefined),
          textCell(formatCount(bucket.samples)),
          keptTableCell(bucket.retainedRatio),
          textCell(formatCount(bucket.drops), bucket.drops > 0 ? "warning" : undefined),
          textCell(formatTokens(bucket.lostTokens)),
        ],
      })),
    })
    if (data.gap.providers.length > 1) {
      const providerFields: readonly NativeTableColumn[] = [
        { key: "provider", label: "provider", grow: 1.6, help: COLUMN_HELP.provider },
        { key: "pairs", label: "pairs", align: "right", grow: 0.8, help: "Step pairs observed for this provider." },
        { key: "kept", label: "kept", align: "right", grow: 1.5, help: "Reuse still hit after the idle gap." },
        { key: "lost", label: "lost", align: "right", grow: 0.95, hideBelow: 400, help: "Prompt tokens lost after idle gaps." },
      ]
      blocks.push({
        kind: "table",
        title: "Reuse kept, by provider",
        ...(data.gap.providers.some((row) => row.drops > 0)
          ? { badge: LOSS_BADGE, badgeTone: "warning" as NativeTone }
          : {}),
        fields: providerFields,
        rows: data.gap.providers.slice(0, 8).map((row) => ({
          key: row.provider,
          cells: [
            textCell(row.provider),
            textCell(formatCount(row.samples)),
            keptTableCell(row.retainedRatio),
            textCell(formatTokens(row.lostTokens)),
          ],
        })),
      })
    }
  }

  const ttlFields: readonly NativeTableColumn[] = [
    { key: "model", label: "model", grow: 1.8, help: COLUMN_HELP.model },
    { key: "hits", label: "hits up to", align: "right", grow: 1.1, help: "Longest idle gap after which reuse still hit." },
    { key: "drops", label: "drops from", align: "right", grow: 1.1, help: "Shortest idle gap after which reuse dropped." },
    { key: "samples", label: "samples", align: "right", grow: 0.8, hideBelow: 360, help: "Comparable step pairs behind these bounds." },
  ]
  blocks.push({
    kind: "table",
    title: "Observed cache TTL bounds",
    help: "Observed idle-time bounds for cache survival: hits up to the longest hit gap and drops from the shortest drop gap.",
    fields: ttlFields,
    rows: data.evidence.slice(0, 10).map((row, index) => ({
      key: `${row.providerID}/${row.modelID}#${index}`,
      cells: [
        textCell(`${row.providerID}/${row.modelID}`),
        textCell(formatGap(row.maxHitGapMs)),
        textCell(formatGap(row.minDropGapMs)),
        textCell(formatCount(row.samples)),
      ],
    })),
    ...(data.evidence.length === 0 ? { empty: "no comparable step pairs yet" } : {}),
  })

  if (data.drops.length > 0) {
    const lossFields: readonly NativeTableColumn[] = [
      { key: "when", label: "when", grow: 0.9, help: "Time of the cache-loss event." },
      { key: "model", label: "provider/model", grow: 1.8, help: "Provider and model of the step that lost cached prompt tokens." },
      { key: "tokens", label: "tokens", align: "right", grow: 0.95, help: "Prompt tokens that stopped being cached." },
      { key: "idle", label: "idle", align: "right", grow: 0.85, hideBelow: 420, help: "Idle gap since the previous step." },
      { key: "reason", label: "reason", align: "right", grow: 1.3, help: "Why the cache was lost: expired, compaction or unknown." },
    ]
    blocks.push({
      kind: "table",
      title: "Recent losses",
      help: "Most recent cache-loss events with tokens lost and idle gap.",
      badge: LOSS_BADGE,
      badgeTone: "warning",
      fields: lossFields,
      rows: [...data.drops]
        .sort((left, right) => right.at - left.at)
        .slice(0, 8)
        .map((drop, index) => {
          const warning = drop.reason === "expired"
          return {
            key: `${drop.sessionID}:${drop.messageID}#${index}`,
            cells: [
              textCell(new Date(drop.at).toLocaleTimeString("en-GB")),
              textCell(`${drop.providerID ?? ""}/${drop.modelID ?? ""}`, warning ? "warning" : undefined),
              textCell(`−${formatTokens(drop.tokens)}`),
              textCell(formatGap(drop.gapMs)),
              {
                text: "",
                badge: lossBadge(drop.reason),
                badgeTone: warning ? ("warning" as NativeTone) : ("muted" as NativeTone),
              },
            ],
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
    const bucket = chartBucketSize(ordered.length)
    const columns: NativeChartColumn[] = []
    for (let start = 0; start < ordered.length; start += bucket) {
      const group = ordered.slice(start, start + bucket)
      let cached = 0
      let fresh = 0
      let write = 0
      let steps = 0
      let sessions = 0
      let cost = 0
      let listCost = 0
      for (const row of group) {
        const buckets = usageBuckets(row.usage)
        cached += buckets.cached
        fresh += Math.max(0, buckets.input - buckets.cacheWrite)
        write += buckets.cacheWrite
        steps += row.usage.steps
        sessions += row.sessions
        cost += row.usage.cost
        listCost += row.usage.listCost
      }
      const prompt = cached + fresh + write
      const hit = prompt > 0 ? cached / prompt : undefined
      const first = group[0]!.label
      const last = group[group.length - 1]!.label
      const range = group.length > 1 ? `${first} – ${last}` : first
      const parts = [
        range,
        ...(group.length > 1 ? [count(group.length, "period")] : []),
        count(steps, "step"),
        ...(sessions > 0 ? [count(sessions, "session")] : []),
        `${formatTokens(prompt)} prompt`,
        `${formatPercent(hit, 1)} hit`,
        `cached ${formatTokens(cached)}`,
        `fresh ${formatTokens(fresh)}`,
        `write ${formatTokens(write)}`,
        spendText({ cost, listCost }, estimates),
      ]
      columns.push({
        label: parts.join(" · "),
        segments: [
          {
            value: cached,
            tone: "success",
            help: `${formatTokens(cached)} cached · ${formatPercent(prompt > 0 ? cached / prompt : undefined, 1)} of prompt`,
          },
          {
            value: fresh,
            tone: "accent",
            help: `${formatTokens(fresh)} fresh · ${formatPercent(prompt > 0 ? fresh / prompt : undefined, 1)} of prompt`,
          },
          {
            value: write,
            tone: "muted",
            help: `${formatTokens(write)} cache writes · ${formatPercent(prompt > 0 ? write / prompt : undefined, 1)} of prompt`,
          },
        ],
      })
    }
    const middle = Math.floor(ordered.length / 2)
    const middleColumn = Math.floor(columns.length / 2)
    blocks.push({
      kind: "chart",
      title: "Tokens per period",
      caption: `cached / fresh / write${bucket > 1 ? ` · ${bucket} periods/column` : ""}`,
      help: "Prompt tokens per period, split into cached, fresh and cache-write tokens.",
      columns,
      axis: [
        { index: 0, text: ordered[0]!.label },
        ...(ordered.length > 2 ? [{ index: middleColumn, text: ordered[middle]!.label }] : []),
        { index: columns.length - 1, text: ordered[ordered.length - 1]!.label },
      ],
      legend: [
        { label: "cached", tone: "success", help: PROMPT_LEGEND_HELP.cached },
        { label: "fresh", tone: "accent", help: PROMPT_LEGEND_HELP.fresh },
        { label: "write", tone: "muted", help: PROMPT_LEGEND_HELP.write },
      ],
    })
  }
  const share = (prompt: number): number | undefined => (overall.prompt > 0 ? prompt / overall.prompt : undefined)
  const periodFields: readonly NativeTableColumn[] = [
    { key: "period", label: "period", grow: 1.4, help: "Calendar period in the selected range." },
    { key: "steps", label: "steps", align: "right", grow: 0.75, help: "Steps recorded in the period." },
    { key: "sessions", label: "sess", align: "right", grow: 0.7, hideBelow: 480, help: "Sessions with a step in the period." },
    { key: "prompt", label: "prompt", align: "right", grow: 0.95, hideBelow: 320, help: "Everything the provider saw: cached + fresh + writes." },
    { key: "cached", label: "cached", align: "right", grow: 0.95, hideBelow: 380, help: "Prompt tokens read from the provider prompt cache." },
    { key: "hit", label: "hit", align: "right", grow: 1.3, help: "cached / prompt, weighted over the period." },
    { key: "out", label: "out", align: "right", grow: 0.85, hideBelow: 460, help: "Everything generated: visible output + reasoning." },
    { key: "cost", label: "cost", align: "right", grow: 0.95, help: "Money, not tokens: a turn sums every step; $0 is left out." },
    { key: "share", label: "share", align: "right", grow: 1.25, hideBelow: 420, help: "Share of prompt tokens in the range." },
  ]
  const rowFor = (
    key: string,
    label: string,
    steps: number,
    sessions: number,
    buckets: UsageBuckets,
    cost: string,
    drill?: PanelRow,
    emphasis = false,
  ): NativeTableRow => ({
    key,
    cells: [
      textCell(label),
      textCell(formatCount(steps)),
      textCell(formatCount(sessions)),
      textCell(formatTokens(buckets.prompt)),
      textCell(formatTokens(buckets.cached)),
      hitTableCell(buckets.hit),
      textCell(formatTokens(buckets.output)),
      textCell(cost),
      shareTableCell(share(buckets.prompt)),
    ],
    ...(drill !== undefined ? { row: drill } : {}),
    ...(emphasis ? { emphasis: true } : {}),
  })
  const newest = [...rows].sort((left, right) => right.at - left.at).slice(0, limit)
  const tableRows: NativeTableRow[] = newest.map((row) =>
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
    tableRows.push(
      rowFor(
        "total",
        "Total",
        totals.steps,
        totalSessions ?? totals.sessions,
        overall,
        formatSpend(overall.cost, estimates ? overall.listCost : 0),
        undefined,
        true,
      ),
    )
  }
  blocks.push({
    kind: "table",
    title: "Periods",
    caption: `${granularityLabel(granularity)} · ${count(rows.length, "period")} · ${count(totals.steps, "step")} · hit ${formatPercent(overall.hit)}`,
    fields: periodFields,
    rows: tableRows,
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
  const metricFields: readonly NativeTableColumn[] = [
    { key: "metric", label: "metric", grow: 1.1, help: "Latency or throughput metric." },
    {
      key: "range",
      label: "p50 → p90 → p99",
      grow: 1.5,
      help: "Distribution bar: dark = p50 → p90, light tail = p90 → p99.",
    },
    { key: "p50", label: "p50", align: "right", grow: 0.9, help: "Median (50th percentile)." },
    { key: "p90", label: "p90", align: "right", grow: 0.9, help: "90th percentile." },
    { key: "p99", label: "p99", align: "right", grow: 0.9, help: "99th percentile." },
    { key: "n", label: "n", align: "right", grow: 0.7, hideBelow: 300, help: "Number of steps behind the percentiles." },
  ]
  const metricRow = (
    key: string,
    label: string,
    stats: LatencyStats,
    format: (value: number | undefined) => string,
    max: number,
    tone: NativeTone,
    description: string,
  ): NativeTableRow => {
    const bandHelp = `p50 ${format(stats.p50)} · p90 ${format(stats.p90)} · p99 ${format(stats.p99)} · n ${formatCount(
      stats.count,
    )} · bar = p50→p90 · tail = p90→p99`
    return {
      key,
      cells: [
        { text: label, help: description },
        {
          text: "",
          band: { p50: stats.p50, p90: stats.p90, p99: stats.p99, max, tone },
          help: bandHelp,
        },
        textCell(format(stats.p50)),
        textCell(format(stats.p90)),
        textCell(format(stats.p99)),
        textCell(formatCount(stats.count)),
      ],
      help: description,
    }
  }
  const metricRows: NativeTableRow[] = [
    metricRow("wall", "wall", report.wall, formatMs, timeMax, "accent", "Request dispatch → completed step."),
    metricRow("stream", "stream", report.stream, formatMs, timeMax, "accent", "Request dispatch → last streamed chunk."),
    metricRow("ttft", "ttft", report.ttft, formatMs, timeMax, "accent", "Request dispatch → first streamed token."),
    metricRow(
      "tps",
      "tps",
      report.tps,
      formatTps,
      rateMax,
      "success",
      "Output + reasoning tokens / first token → last chunk (OpenCode).",
    ),
    metricRow(
      "rtps",
      "rtps",
      report.requestTps,
      formatTps,
      rateMax,
      "success",
      "Output + reasoning tokens / request → last chunk (includes TTFT).",
    ),
  ]
  const blocks: NativeBlock[] = [
    {
      kind: "table",
      title: "Latency",
      caption: "p50 / p90 / p99",
      help: "Latency and throughput percentiles over completed steps in the selected range.",
      fields: metricFields,
      rows: metricRows,
    },
    { kind: "text", text: "wall = request to completed · stream = request to last chunk" },
    { kind: "text", text: "ttft = request to first token · tps = first token to last chunk · rtps = request to last chunk" },
    { kind: "text", text: "bar = p50 → p90 · tail = p90 → p99" },
  ]
  if (report.wall.count === 0) blocks.push({ kind: "text", text: "no completed steps for this range" })

  if (groups !== undefined && groups.length > 0) {
    const maxWall = Math.max(0, ...groups.map((row) => row.wall.p99 ?? 0))
    const groupFields: readonly NativeTableColumn[] = [
      { key: "group", label: "group", grow: 1.6, help: "Model, provider or agent group." },
      { key: "n", label: "n", align: "right", grow: 0.65, help: "Number of steps in the group." },
      { key: "band", label: "wall band", grow: 1.3, help: "Wall-time distribution: dark = p50 → p90, tail = p90 → p99." },
      { key: "wallP50", label: "wall p50", align: "right", grow: 0.85, hideBelow: 500, help: "Median request → completed step." },
      { key: "wallP90", label: "wall p90", align: "right", grow: 0.85, hideBelow: 540, help: "90th percentile request → completed step." },
      { key: "stream", label: "stream", align: "right", grow: 0.8, hideBelow: 460, help: "Median request → last streamed chunk." },
      { key: "tpsP50", label: "tps p50", align: "right", grow: 0.85, hideBelow: 500, help: "Median tokens/second from first token to last chunk." },
      { key: "tpsP90", label: "tps p90", align: "right", grow: 0.85, hideBelow: 580, help: "90th percentile tokens/second." },
      { key: "ttftP50", label: "ttft p50", align: "right", grow: 0.85, hideBelow: 460, help: "Median request → first streamed token." },
      { key: "cost", label: "cost", align: "right", grow: 0.9, help: COLUMN_HELP.cost },
    ]
    const payload: NativeTableRow[] = groups.slice(0, limit).map((row) => ({
      key: row.key,
      cells: [
        textCell(row.label),
        textCell(formatCount(row.count)),
        {
          text: "",
          band: { p50: row.wall.p50, p90: row.wall.p90, p99: row.wall.p99, max: maxWall, tone: "accent" },
          help: `p50 ${formatMs(row.wall.p50)} · p90 ${formatMs(row.wall.p90)} · p99 ${formatMs(
            row.wall.p99,
          )} · n ${formatCount(row.count)} · bar = p50→p90 · tail = p90→p99`,
        },
        textCell(formatMs(row.wall.p50)),
        textCell(formatMs(row.wall.p90)),
        textCell(formatMs(row.stream.p50)),
        textCell(formatTps(row.tps.p50)),
        textCell(formatTps(row.tps.p90)),
        textCell(formatMs(row.ttft.p50)),
        textCell(formatSpend(row.usage.cost, estimates ? row.usage.listCost : 0)),
      ],
      ...(row.count < 5 ? { tone: "muted" as NativeTone } : {}),
      row: { kind: "model", value: row.key },
    }))
    blocks.push({
      kind: "table",
      title: groupTitle,
      caption: "n < 5 is dimmed: too few samples to compare",
      help: "Latency and throughput by group; groups with fewer than 5 steps are dimmed.",
      fields: groupFields,
      rows: payload,
      ...(groups.length > limit ? { more: `… ${count(groups.length - limit, "more group")}` } : {}),
    })
  }
  return { title: "latency", blocks }
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

const CONVERSATION_FIELDS: readonly NativeTableColumn[] = [
  { key: "title", label: "title", grow: 1.8, help: "Conversation title (root prompt)." },
  { key: "sess", label: "sess", align: "right", grow: 0.8, hideBelow: 380, help: "Sessions in the conversation, including sub-agents." },
  { key: "tokens", label: "tokens", align: "right", grow: 0.95, help: "Billed tokens: prompt + output (with reasoning)." },
  { key: "share", label: "share", align: "right", grow: 1.2, hideBelow: 360, help: "Share of billed tokens in the range." },
  { key: "cost", label: "cost", align: "right", grow: 0.95, help: COLUMN_HELP.cost },
]

export function conversationRows(
  rows: readonly ConversationUsage[],
  options: { limit?: number | undefined; estimates?: boolean | undefined; totalTokens: number },
): NativeTableRow[] {
  const limit = options.limit ?? 5
  const estimates = options.estimates !== false
  return rows.slice(0, limit).map((row) => {
    const tokens = billedTokens(row.usage)
    const share = options.totalTokens > 0 ? tokens / options.totalTokens : undefined
    const note = [basename(row.directory), row.agents.join(", ")].filter((value) => value !== "").join(" · ")
    return {
      key: row.rootID,
      cells: [
        textCell(titleOf(row.title)),
        textCell(row.subagents > 0 ? `${row.sessions} (${row.subagents} sub)` : formatCount(row.sessions)),
        textCell(formatTokens(tokens)),
        shareTableCell(share),
        textCell(spendText(row.usage, estimates)),
      ],
      ...(note !== "" ? { note } : {}),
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
  const sessionFields: readonly NativeTableColumn[] = [
    { key: "title", label: "title", grow: 1.8, help: "Session title; sub-agent sessions are indented with ↳." },
    { key: "steps", label: "steps", align: "right", grow: 0.75, help: COLUMN_HELP.steps },
    { key: "prompt", label: "prompt", align: "right", grow: 0.95, hideBelow: 330, help: COLUMN_HELP.prompt },
    { key: "cached", label: "cached", align: "right", grow: 0.95, hideBelow: 400, help: COLUMN_HELP.cached },
    { key: "hit", label: "hit", align: "right", grow: 1.25, help: COLUMN_HELP.hit },
    { key: "out", label: "out", align: "right", grow: 0.85, hideBelow: 480, help: COLUMN_HELP.out },
    { key: "cost", label: "cost", align: "right", grow: 0.95, help: COLUMN_HELP.cost },
    { key: "share", label: "share", align: "right", grow: 1.2, hideBelow: 420, help: "Share of billed tokens in the range." },
  ]
  const tableRows: NativeTableRow[] = orderedAll.slice(0, limit).map((row) => {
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
      cells: [
        textCell(`${child ? "↳ " : ""}${row.title ?? row.sessionID}`),
        textCell(formatCount(buckets.steps)),
        textCell(formatTokens(buckets.prompt)),
        textCell(formatTokens(buckets.cached)),
        hitTableCell(buckets.hit),
        textCell(formatTokens(buckets.output)),
        textCell(formatSpend(buckets.cost, estimates ? buckets.listCost : 0)),
        shareTableCell(share),
      ],
      ...(details !== "" ? { note: details } : {}),
      ...(child ? { tone: "muted" as NativeTone } : {}),
      row: { kind: "session", value: row.sessionID },
    }
  })
  const blocks: NativeBlock[] = [
    {
      kind: "table",
      title: "Sessions",
      caption: `${count(rows.length, "session")} · prompt tokens, cache reuse and spend`,
      fields: sessionFields,
      rows: tableRows,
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
    kind: "table",
    title: "Largest conversations",
    caption: "grouped by root prompt · share of billed tokens",
    fields: CONVERSATION_FIELDS,
    rows: conversationRows(convs, { limit: 5, estimates, totalTokens: options.totalTokens }),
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
      help: "SQLite file used by the recorder on the server.",
      pairs: [
        { label: "path", value: info.path, help: "SQLite database file path." },
        {
          label: "size",
          value: `${size(info.bytes)}${info.walBytes === undefined ? "" : ` + ${size(info.walBytes)} wal`}`,
          help: "Database file size, plus the write-ahead log when present.",
        },
        { label: "schema", value: `v${info.schemaVersion}`, help: "Recorder schema version." },
        {
          label: "window",
          value: `${
            info.firstAt === undefined ? "–" : new Date(info.firstAt).toLocaleDateString("en-GB")
          } → ${info.lastAt === undefined ? "–" : new Date(info.lastAt).toLocaleDateString("en-GB")}`,
          help: "First and last recorded step date in the database.",
        },
      ],
    },
    {
      kind: "table",
      title: "What it holds",
      help: "Row counts per table in the local SQLite database.",
      fields: [
        { key: "table", label: "table", grow: 2, help: "Table name." },
        { key: "rows", label: "rows", align: "right", grow: 1, help: "Rows stored in the table." },
      ],
      rows: info.tables.map((table) => ({
        key: table.name,
        cells: [textCell(table.name), textCell(formatCount(table.rows))],
        ...(table.rows === 0 ? { tone: "muted" as NativeTone } : {}),
      })),
    },
    {
      kind: "table",
      title: "Retention",
      caption: "removable history by cutoff",
      help: "History that a prune would delete for each retention cutoff.",
      fields: [
        { key: "cutoff", label: "cutoff", grow: 1.3, help: "Retention age cutoff." },
        { key: "steps", label: "removes", align: "right", grow: 1.2, help: "Steps older than the cutoff that prune would delete." },
        { key: "older", label: "older than", align: "right", grow: 1.3, hideBelow: 360, help: "Calendar date of the cutoff." },
      ],
      rows: info.removable.map((option) => ({
        key: String(option.days),
        cells: [
          textCell(`${option.days} days`),
          textCell(formatCount(option.steps)),
          textCell(new Date(data.now - option.days * 24 * 60 * 60 * 1000).toLocaleDateString("en-GB")),
        ],
        ...(option.steps === 0 ? { tone: "muted" as NativeTone } : {}),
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
        help: "Fill missing list-price estimates for $0 steps with today's catalog prices.",
        tone: priceTone,
        row: { kind: "backfill", value: "prices" },
      },
      {
        key: "backfill-host",
        title: "Backfill from OpenCode database",
        subtitle: "agents, prompt and tool sizes, no content",
        help: "Import agent names and prompt/tool sizes from OpenCode's database; no prompts or responses are copied.",
        row: { kind: "backfillHost", value: "host" },
      },
      {
        key: "vacuum",
        title: "Compact database",
        subtitle: "rewrite the file to reclaim deleted space",
        help: "Run SQLite VACUUM to reclaim space from deleted rows; needs the recorder idle.",
        row: { kind: "vacuum", value: "compact" },
      },
      {
        key: "wipe",
        title: "Wipe everything",
        subtitle: `${formatCount(steps)} steps · ${formatCount(sessions)} sessions · cannot be undone`,
        help: "Delete all recorded usage, prompts, compactions and sessions; cannot be undone.",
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
  sort?: string | undefined
}

function turnsOrderLabel(sort: string | undefined): string {
  if (sort === "cost") return "by cost"
  if (sort === "tokens") return "by tokens"
  return "newest first"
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
  subtitleParts.push(...changed)
  const cost = estimates
    ? formatMoney(turn.totals.cost, turn.totals.listCost, labels.estimate) ?? formatCost(turn.totals.cost)
    : formatCost(turn.totals.cost)
  const hit = display.prompt > 0 ? display.cached / display.prompt : undefined
  const hitValue = hitStat(hit)
  const tokenStats: NativeStat[] = [
    hit !== undefined
      ? {
          ...hitValue,
          meterWidth: 76,
          width: 132,
          help: "cached / prompt for this turn",
        }
      : { ...hitValue, help: "cached / prompt for this turn" },
    {
      label: labels.input,
      text: `${formatTokens(display.input)}${display.prompt !== display.input ? ` (${formatTokens(display.prompt)})` : ""}`,
      width: 106,
      help: "uncached part: fresh input + cache writes",
    },
    {
      label: labels.cached,
      text: formatTokens(display.cached),
      width: 78,
      help: "prompt read from the provider prompt cache",
    },
  ]
  if (display.cacheWrite > 0) {
    tokenStats.push({
      label: "write",
      text: formatTokens(display.cacheWrite),
      width: 68,
      help: "part of in: prompt written into that cache",
    })
  }
  tokenStats.push({
    label: labels.output,
    text: formatTokens(display.output),
    width: 62,
    help: "visible output + reasoning",
  })
  if (fields.reasoning && display.reasoning > 0) {
    tokenStats.push({
      label: labels.reasoning,
      text: formatTokens(display.reasoning),
      width: 92,
      help: "part of out",
    })
  }
  const rateStats: NativeStat[] = []
  if (turn.tps !== undefined) {
    rateStats.push({ label: "tps", text: formatRateValue(turn.tps), width: 56, help: "output+reasoning / first token → last chunk (OpenCode)" })
  }
  if (turn.requestTps !== undefined) {
    rateStats.push({
      label: "rtps",
      text: formatRateValue(turn.requestTps),
      width: 62,
      help: "output+reasoning / request → last chunk (includes TTFT)",
    })
  }
  if (turn.ttft !== undefined) {
    rateStats.push({ label: "ttft", text: formatMs(turn.ttft), width: 62, help: "request → first streamed token" })
  }
  if (fields.delta && turn.promptGapMs !== undefined) {
    rateStats.push({
      label: labels.delta,
      text: formatGap(turn.promptGapMs),
      width: 62,
      help: "time between the previous turn and this one",
    })
  }
  const statRows: NativeStat[][] = [tokenStats]
  if (rateStats.length > 0) statRows.push(rateStats)

  const drops = fields.cacheExpiry ? turn.drops : []
  const dropped = drops.reduce((sum, drop) => sum + drop.tokens, 0)
  const gap = drops[0]?.gapMs
  return {
    key: `${turn.sessionID}#${turn.promptAt ?? turn.endAt ?? 0}#${turn.endAt ?? 0}#${turn.steps}`,
    title,
    ...(subtitleParts.length > 0 ? { subtitle: subtitleParts.join(" · ") } : {}),
    ...(turn.drops.length > 0 || turn.providerChanged ? { tone: "warning" as NativeTone } : {}),
    ...(fields.cost
      ? {
          trailing: [
            {
              label: "cost",
              text: cost,
              help: "sum over every step of this turn; $0 is left out",
            },
          ],
        }
      : {}),
    statRows,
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

function turnsChartBlock(rows: readonly TurnUsage[], estimates = true): NativeBlock | undefined {
  if (rows.length < 2) return undefined
  const ordered = [...rows].sort((left, right) => (left.endAt ?? left.promptAt ?? 0) - (right.endAt ?? right.promptAt ?? 0))
  const losses = ordered.reduce((sum, turn) => sum + (turn.drops.length > 0 ? 1 : 0), 0)
  const bucket = chartBucketSize(ordered.length)
  const columns: NativeChartColumn[] = []
  for (let start = 0; start < ordered.length; start += bucket) {
    const group = ordered.slice(start, start + bucket)
    let cached = 0
    let fresh = 0
    let write = 0
    let cost = 0
    let listCost = 0
    let loss = false
    let lossesInGroup = 0
    for (const turn of group) {
      const display = displayTotals(turn.totals)
      cached += display.cached
      fresh += Math.max(0, display.prompt - display.cached - display.cacheWrite)
      write += display.cacheWrite
      cost += turn.totals.cost
      listCost += turn.totals.listCost
      if (turn.drops.length > 0) {
        loss = true
        lossesInGroup += 1
      }
    }
    const prompt = cached + fresh + write
    const hit = prompt > 0 ? cached / prompt : undefined
    const span = bucket > 1 ? `#${start + 1}–#${start + group.length}` : `#${start + 1}`
    const firstTurn = group[0]!
    const clock = firstTurn.endAt !== undefined ? formatClock(firstTurn.endAt).slice(0, 5) : "--:--"
    const parts = [
      span,
      ...(bucket > 1 ? [`${count(group.length, "turn")}`] : [clock]),
      `${formatTokens(prompt)} prompt`,
      `${formatPercent(hit, 1)} hit`,
      spendText({ cost, listCost }, estimates),
    ]
    if (lossesInGroup > 0) {
      parts.push(`⚠ ${lossesInGroup} ${lossesInGroup === 1 ? "cache loss" : "cache losses"}`)
    }
    columns.push({
      label: parts.join(" · "),
      segments: [
        { value: cached, tone: "success" },
        { value: fresh, tone: "accent" },
        { value: write, tone: "muted" },
      ],
      ...(loss ? { loss: true } : {}),
    })
  }
  const middle = Math.floor(ordered.length / 2)
  const middleColumn = Math.floor(columns.length / 2)
  return {
    kind: "chart",
    title: "Tokens per turn",
    caption: `${count(rows.length, "turn")}${bucket > 1 ? ` · ${bucket} turns/column` : ""}`,
    help: "Prompt tokens per turn, split into cached, fresh and cache-write tokens; cost and hit rate are in each column's tooltip.",
    columns,
    axis: [
      { index: 0, text: "#1" },
      ...(ordered.length > 2 ? [{ index: middleColumn, text: `#${middle + 1}` }] : []),
      { index: columns.length - 1, text: `#${ordered.length}` },
    ],
    legend: [
      { label: "cached", tone: "success", help: PROMPT_LEGEND_HELP.cached },
      { label: "fresh", tone: "accent", help: PROMPT_LEGEND_HELP.fresh },
      { label: "write", tone: "muted", help: PROMPT_LEGEND_HELP.write },
      ...(losses > 0 ? [lossLegend()] : []),
    ],
    ...(losses > 0 ? { lossCount: losses, lossLabel: losses === 1 ? "cache loss" : "cache losses" } : {}),
  }
}

function turnRange(rows: readonly TurnUsage[]): { firstAt?: number; lastAt?: number } {
  let firstAt: number | undefined
  let lastAt: number | undefined
  for (const turn of rows) {
    const start = turn.promptAt ?? turn.endAt
    const end = turn.endAt ?? turn.promptAt
    if (start !== undefined) firstAt = firstAt === undefined ? start : Math.min(firstAt, start)
    if (end !== undefined) lastAt = lastAt === undefined ? end : Math.max(lastAt, end)
  }
  return {
    ...(firstAt !== undefined ? { firstAt } : {}),
    ...(lastAt !== undefined ? { lastAt } : {}),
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
          caption: "0 turns",
          items: [],
          cards: true,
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
  const aggregate: ScopeUsage = { ...totals, ...turnRange(rows) }
  const blocks: NativeBlock[] = [
    {
      kind: "heading",
      title: "Turns",
      caption: `${count(rows.length, "turn")} · ${turnsOrderLabel(options.sort)}${losses > 0 ? ` · ${losses} with a cache loss` : ""}`,
    },
    ...scopeBlocks(aggregate, "session", estimates),
  ]
  const chart = turnsChartBlock(rows, estimates)
  if (chart !== undefined) blocks.push(chart)
  blocks.push({
    kind: "rows",
    items: turnRows(rows.slice(0, 60), options),
    cards: true,
    ...(rows.length > 60 ? { more: `… ${count(rows.length - 60, "more turn")}` } : {}),
  })
  return { title: "turns", blocks }
}

export function sessionInsightsView(
  usage: ScopeUsage,
  rows: readonly TurnUsage[],
  options: LineFormatOptions & { budget?: number | undefined } = {},
): NativeView {
  const estimates = options.estimates !== false
  const losses = rows.filter((turn) => turn.drops.length > 0).length
  const range = turnRange(rows)
  const scoped: ScopeUsage = {
    ...usage,
    ...(usage.firstAt === undefined && range.firstAt !== undefined ? { firstAt: range.firstAt } : {}),
    ...(usage.lastAt === undefined && range.lastAt !== undefined ? { lastAt: range.lastAt } : {}),
  }
  const [baseComposition, baseMetrics] = scopeBlocks(scoped, "session", estimates)
  const composition: NativeBlock =
    baseComposition.kind === "composition"
      ? {
          ...baseComposition,
          legend: [
            ...(baseComposition.legend ?? []),
            ...(losses > 0 ? [lossLegend(`${losses} shown ${losses === 1 ? "turn" : "turns"} with a cache loss`)] : []),
          ],
        }
      : baseComposition
  const metrics: NativeBlock =
    baseMetrics.kind === "metrics"
      ? {
          ...baseMetrics,
          metrics: [
            ...baseMetrics.metrics,
            {
              label: "shown turns",
              text: formatCount(rows.length),
              value: rows.length,
              help: "finished turns shown in this panel; increase Turns shown in settings to show more",
            },
          ],
        }
      : baseMetrics
  const blocks: NativeBlock[] = [composition, metrics]
  const chart = turnsChartBlock(rows, estimates)
  if (chart !== undefined) blocks.push(chart)
  if (rows.length === 0) {
    blocks.push({ kind: "rows", items: [], cards: true, empty: "no finished turns yet" })
  } else {
    blocks.push({ kind: "rows", items: turnRows(rows, options), cards: true })
  }
  return { title: "session-insights", blocks }
}

// ---------------------------------------------------------------------------
// Drill-down details
// ---------------------------------------------------------------------------

const PROVIDER_ROW_FIELDS: readonly NativeTableColumn[] = [
  { key: "model", label: "model", grow: 1.55, help: COLUMN_HELP.model },
  { key: "provider", label: "provider", grow: 1.05, help: COLUMN_HELP.provider },
  { key: "steps", label: "steps", align: "right", grow: 0.7, help: COLUMN_HELP.steps },
  { key: "share", label: "share", align: "right", grow: 1.2, hideBelow: 340, help: COLUMN_HELP.share },
  { key: "prompt", label: "prompt", align: "right", grow: 0.95, hideBelow: 360, help: COLUMN_HELP.prompt },
  { key: "cached", label: "cached", align: "right", grow: 0.95, hideBelow: 420, help: COLUMN_HELP.cached },
  { key: "hit", label: "hit", align: "right", grow: 1.25, help: COLUMN_HELP.hit },
  { key: "tps", label: "tps p50", align: "right", grow: 0.85, hideBelow: 480, help: COLUMN_HELP.tps },
  { key: "ttft", label: "ttft p50", align: "right", grow: 0.85, hideBelow: 520, help: COLUMN_HELP.ttft },
  { key: "wall", label: "wall", align: "right", grow: 0.8, hideBelow: 560, help: COLUMN_HELP.wall },
  { key: "cost", label: "cost", align: "right", grow: 0.95, help: COLUMN_HELP.cost },
]

function providerRowItems(
  rows: readonly ProviderRow[],
  limit: number,
  estimates: boolean,
): { rows: NativeTableRow[]; more?: string } {
  return {
    rows: rows.slice(0, limit).map((row, index) => ({
      key: `${modelKey(row.modelID, row.variant)}#${row.provider ?? "unknown"}#${index}`,
      cells: [
        textCell(modelLabel(row.modelID, row.variant)),
        textCell(row.provider ?? "– (unknown)"),
        textCell(formatCount(row.usage.steps)),
        shareTableCell(row.share),
        textCell(formatTokens(row.cache.prompt)),
        textCell(formatTokens(row.cache.cached)),
        hitTableCell(row.cache.hit),
        textCell(formatTps(row.tps)),
        textCell(formatMs(row.ttft)),
        textCell(formatMs(row.wall)),
        textCell(formatSpend(row.usage.cost, estimates ? row.usage.listCost : 0)),
      ],
      ...(row.provider === undefined ? { tone: "muted" as NativeTone } : {}),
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
  const { rows: tableRows, more } = providerRowItems(rows, limit, estimates)
  return {
    kind: "table",
    title,
    fields: PROVIDER_ROW_FIELDS,
    rows: tableRows,
    ...(rows.length === 0 ? { empty: "no usage recorded for this range" } : {}),
    ...(more !== undefined ? { more } : {}),
  }
}

export function cacheStatsMetrics(stats: CacheStats): NativeMetric[] {
  const metrics: NativeMetric[] = [
    { label: "steps", text: formatCount(stats.steps), value: stats.steps, help: COLUMN_HELP.steps },
    {
      label: "in",
      text: formatTokens(stats.prompt - stats.cached),
      value: stats.prompt - stats.cached,
      help: "uncached part: fresh input + cache writes",
    },
    { label: "prompt", text: formatTokens(stats.prompt), value: stats.prompt, help: COLUMN_HELP.prompt },
    { label: "cached", text: formatTokens(stats.cached), value: stats.cached, help: COLUMN_HELP.cached },
    { label: "write", text: formatTokens(stats.cacheWrite), value: stats.cacheWrite, help: COLUMN_HELP.write },
    { label: "hit", text: formatPercent(stats.hit), help: COLUMN_HELP.hit },
    { label: "p50", text: formatPercent(stats.hitP50), help: COLUMN_HELP.hitP50 },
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
  more?: string | undefined,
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
        cards: true,
        ...(more !== undefined ? { more } : {}),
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
    { kind: "metrics", metrics: [{ label: "steps", text: formatCount(data.steps), value: data.steps, help: COLUMN_HELP.steps }] },
    ...cacheChartBlocks(data.series),
    {
      kind: "table",
      title: "Providers",
      fields: PROVIDER_FIELDS,
      rows: providerRows.rows,
      ...(providerRows.more !== undefined ? { more: providerRows.more } : {}),
      ...(data.providers.length === 0 ? { empty: "no usage recorded for this range" } : {}),
    },
  ]
  return { title, blocks }
}
