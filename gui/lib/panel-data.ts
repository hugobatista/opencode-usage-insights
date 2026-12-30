import {
  DEFAULT_FIELDS,
  DEFAULT_LABELS,
  displayTotals,
  formatClock,
  formatCost,
  formatDuration,
  formatLine,
  formatMoney,
  formatSpend,
  formatTokens,
  type LineFields,
  type LineLabels,
  type TurnStats,
  type TurnTotalsView,
} from "./core"
import type {
  CacheDropRow,
  CacheStats,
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
  Range,
  SessionUsage,
  SwitchRow,
  TtlEvidenceRow,
  TurnUsage,
} from "./types"
import { billedTokens, modelKey } from "./usage"
import { sanitizeText } from "./text"
import {
  LOSS_MARK,
  barCell,
  chartAxis,
  chartColumns,
  hitTone,
  joinCells,
  legendItem,
  lossLegendItem,
  meterBar,
  packParts,
  padParts,
  part,
  rangeBarParts,
  richLine,
  stackedBar,
  stat,
  textOf,
  truncateRich,
  type ChartColumn,
} from "./graph"
import {
  DEFAULT_QUOTA_NAME,
  QUOTA_VIEW,
  formatCountdown,
  formatRenewal,
  formatRenewalCompact,
  forecastMonthly,
  meterSeverity,
  metersSeverity,
  quotaBar,
  quotaStatus,
  type GoMeter,
  type QuotaFetch,
  type QuotaSeverity,
} from "./quota"

/**
 * View models and formatting for the stats panel. Everything here is pure:
 * the panel component feeds query results in and renders the lines out, which
 * keeps the layout testable without a terminal. Lines may carry a `row`, the
 * identity the cursor selects and Enter drills into.
 */

export const USAGE_PANEL_ID = "usage-insights"
export const SESSION_PANEL_ID = "session-insights"

export const PANEL_VIEWS = ["overview", "models", "tokens", "cache", "periods", "latency", "sessions", "turns", "db"] as const
/**
 * The panel catalogue seen by the TUI and the Desktop. `go` is client-side
 * because the server part cannot reach the host's usage-limits endpoint; the
 * database-backed views stay in `PANEL_VIEWS`.
 */
export const CLIENT_VIEWS = [...PANEL_VIEWS, QUOTA_VIEW] as const
export type PanelView = (typeof PANEL_VIEWS)[number] | typeof QUOTA_VIEW

export const RANGE_KEYS = ["session", "today", "7d", "30d", "all"] as const
export type RangeKey = (typeof RANGE_KEYS)[number]

export const GRANULARITIES = ["day", "week", "month"] as const
export type Granularity = (typeof GRANULARITIES)[number]

export const DIMENSIONS = ["model", "provider", "agent"] as const
export type DimensionKey = (typeof DIMENSIONS)[number]

export type PanelTone = "base" | "muted" | "warning" | "danger" | "accent" | "success"

/** One coloured run of a line. Used when values in one line need their own tone. */
export type PanelPart = {
  text: string
  tone?: PanelTone
}

/** What a selectable line stands for; Enter drills into it. */
export type PanelRow = {
  kind:
    | "model"
    | "session"
    | "conversation"
    | "period"
    | "provider"
    | "turn"
    | "prune"
    | "wipe"
    | "fixedContextRow"
    | "recommendation"
    | "backfill"
    | "vacuum"
    | "backfillHost"
  value: string
  variant?: string | undefined
}

export type PanelLine = {
  text: string
  tone?: PanelTone
  /** Coloured runs; when present, `text` is their concatenation. */
  parts?: readonly PanelPart[] | undefined
  row?: PanelRow | undefined
  /** TUI-only key hint; the desktop GUI filters these lines out. */
  hint?: boolean | undefined
  /** Client-side section placeholder (live context, replaced by the client). */
  slot?: "fixedContext" | "contextGrowth" | undefined
}

/** Sorting options per view; the first is the default. */
export const SORT_KEYS: Partial<Record<PanelView, readonly string[]>> = {
  models: ["steps", "cached", "hit", "out", "cost", "share", "tps", "ttft"],
  latency: ["n", "tps", "ttft", "wall"],
  sessions: ["last", "steps", "cached", "cost"],
  turns: ["time", "cost", "tokens"],
}

export function sortKeys(view: PanelView): readonly string[] {
  return SORT_KEYS[view] ?? []
}

export function defaultSort(view: PanelView): string {
  return sortKeys(view)[0] ?? ""
}

/**
 * The Desktop view menu places Go immediately after Overview, because it is
 * live host state rather than a database report. The TUI keeps its numeric
 * key order (9 is db, 0 is go); only the Desktop dropdown uses this order.
 */
export function desktopViewOrder(views: readonly PanelView[]): readonly PanelView[] {
  const go = views.indexOf(QUOTA_VIEW)
  if (go === -1) return views
  const withoutGo = views.filter((view) => view !== QUOTA_VIEW)
  const overview = withoutGo.indexOf("overview")
  const at = overview === -1 ? 0 : overview + 1
  return [...withoutGo.slice(0, at), QUOTA_VIEW, ...withoutGo.slice(at)]
}

export function nextSort(view: PanelView, current: string, step: number): string {
  const keys = sortKeys(view)
  if (keys.length === 0) return current
  const index = keys.indexOf(current)
  if (index === -1) return keys[0]!
  return keys[(index + step + keys.length) % keys.length]!
}

/** The views and ranges, as the command and the panel header understand them. */
export function parseArgs(
  input: string | undefined,
  views: readonly PanelView[] = CLIENT_VIEWS,
): { view?: PanelView; range?: RangeKey; dimension?: DimensionKey } {
  const parsed: { view?: PanelView; range?: RangeKey; dimension?: DimensionKey } = {}
  for (const token of (input ?? "").split(/\s+/)) {
    const value = token.trim().toLowerCase()
    if (value === "") continue
    if (value === "providers" && (views as readonly string[]).includes("models")) {
      parsed.view = "models"
      parsed.dimension = "provider"
    } else if ((views as readonly string[]).includes(value)) parsed.view = value as PanelView
    else if ((RANGE_KEYS as readonly string[]).includes(value)) parsed.range = value as RangeKey
  }
  return parsed
}

export function rangeFor(key: RangeKey, now: number, sessionStart?: number | undefined): Range | undefined {
  switch (key) {
    case "session":
      return sessionStart === undefined ? undefined : { from: sessionStart }
    case "today": {
      const start = new Date(now)
      start.setHours(0, 0, 0, 0)
      return { from: start.getTime() }
    }
    case "7d":
      return { from: now - 7 * 24 * 60 * 60 * 1000 }
    case "30d":
      return { from: now - 30 * 24 * 60 * 60 * 1000 }
    case "all":
      return undefined
  }
}

export function rangeLabel(key: RangeKey): string {
  switch (key) {
    case "session":
      return "this session"
    case "today":
      return "today"
    case "7d":
      return "7 days"
    case "30d":
      return "30 days"
    case "all":
      return "all time"
  }
}

export function nextIn<Value>(values: readonly Value[], current: Value, step: number): Value {
  const index = values.indexOf(current)
  if (index === -1) return values[0]!
  return values[(index + step + values.length) % values.length]!
}

/** Which turns the `turns` view lists: the open session, or every session. */
export type TurnsScope = "session" | "all"

/**
 * Everything the panel remembers between openings. Stored through the host's
 * durable storage, so the panel reopens where the user left it.
 */
export type UsagePanelSettings = {
  view: PanelView
  range: RangeKey
  sort: string
  sortDesc: boolean
  granularity: Granularity
  turnsScope: TurnsScope
  /** What the models view breaks down by. */
  dimension: DimensionKey
  /** Empty string means "no filter". */
  modelID: string
  /** The provider the model ran through. */
  providerID: string
}

export const DEFAULT_PANEL_SETTINGS: UsagePanelSettings = {
  view: "overview",
  range: "all",
  sort: "",
  sortDesc: true,
  granularity: "day",
  turnsScope: "session",
  dimension: "model",
  modelID: "",
  providerID: "",
}

/** Merge persisted state with the defaults, dropping anything unrecognized. */
export function sanitizePanelSettings(
  raw: Partial<UsagePanelSettings> | undefined,
  views: readonly PanelView[] = CLIENT_VIEWS,
): UsagePanelSettings {
  const settings = { ...DEFAULT_PANEL_SETTINGS, ...(raw ?? {}) }
  // The providers view used to be its own tab; persisted state from before
  // the merge lands on the models view with the provider dimension.
  const legacyProvider = (settings.view as string) === "providers"
  const viewValue = legacyProvider ? "models" : settings.view
  const view = (views as readonly string[]).includes(viewValue) ? (viewValue as PanelView) : DEFAULT_PANEL_SETTINGS.view
  const explicitDimension = (raw as { dimension?: unknown } | undefined)?.dimension
  return {
    view,
    range: (RANGE_KEYS as readonly string[]).includes(settings.range) ? settings.range : DEFAULT_PANEL_SETTINGS.range,
    sort: typeof settings.sort === "string" ? settings.sort : DEFAULT_PANEL_SETTINGS.sort,
    sortDesc: settings.sortDesc === true,
    granularity: (GRANULARITIES as readonly string[]).includes(settings.granularity) ? settings.granularity : DEFAULT_PANEL_SETTINGS.granularity,
    turnsScope: settings.turnsScope === "all" ? "all" : "session",
    dimension:
      typeof explicitDimension === "string" && (DIMENSIONS as readonly string[]).includes(explicitDimension)
        ? (explicitDimension as DimensionKey)
        : legacyProvider
          ? "provider"
          : DEFAULT_PANEL_SETTINGS.dimension,
    modelID: typeof settings.modelID === "string" ? settings.modelID : "",
    providerID: typeof settings.providerID === "string" ? settings.providerID : "",
  }
}

// ---------------------------------------------------------------------------
// Primitive formatting
// ---------------------------------------------------------------------------

export function formatPercent(value: number | undefined, digits = 1): string {
  if (value === undefined || !Number.isFinite(value)) return "–"
  return `${(value * 100).toFixed(digits)}%`
}

export function formatCount(value: number): string {
  return Number.isFinite(value) ? Math.round(value).toLocaleString("en-US") : "–"
}

export function formatMs(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return "–"
  const ms = Math.max(0, value)
  if (ms < 1_000) return `${Math.round(ms)}ms`
  if (ms < 60_000) return `${(ms / 1_000).toFixed(1)}s`
  return formatDuration(ms)
}

export function formatTps(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value) || value < 0) return "–"
  return `${value.toFixed(1)}/s`
}

/** A rate that has to fit a sidebar: whole numbers from 10 up. */
export function formatTpsCompact(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value) || value < 0) return "–"
  return value >= 10 ? `${Math.round(value)}/s` : `${value.toFixed(1)}/s`
}

/**
 * A bare rate for a line that supplies its own `tps`/`rtps` label. Adding the
 * unit twice (`50/s tps`) is the easy mistake; this formatter exists so no
 * caller has to remember which one carries it.
 */
export function formatRateValue(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value) || value < 0) return "–"
  return value >= 10 ? String(Math.round(value)) : value.toFixed(1)
}

/** Idle gaps are read at a glance: seconds, minutes, hours, days. */
export function formatGap(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return "–"
  const gap = Math.max(0, value)
  if (gap < 60_000) return `${Math.round(gap / 1_000)}s`
  if (gap < 3_600_000) return `${Math.round(gap / 60_000)}m`
  if (gap < 86_400_000) return `${(gap / 3_600_000).toFixed(1)}h`
  return `${(gap / 86_400_000).toFixed(1)}d`
}

/** Cut a value to the width, dropping control characters first. */
export function truncate(value: string, width: number): string {
  if (width <= 1) return ""
  const clean = sanitizeText(value)
  if (clean.length <= width) return clean
  return `${clean.slice(0, width - 1).trimEnd()}…`
}

/**
 * Cut coloured runs to `width` cells while keeping each run's tone. The
 * ellipsis inherits the tone of the run it cuts, so the last visible colour
 * still describes the truncated value.
 */
export function truncateParts(parts: readonly PanelPart[], width: number): PanelPart[] {
  if (width <= 0) return []
  const clean = parts.map((part) => ({
    text: sanitizeText(part.text),
    ...(part.tone !== undefined ? { tone: part.tone } : {}),
  }))
  const total = clean.reduce((sum, part) => sum + part.text.length, 0)
  if (total <= width) return clean
  if (width <= 1) return []
  const budget = width - 1
  const visible: PanelPart[] = []
  let used = 0
  for (const part of clean) {
    const room = budget - used
    if (room <= 0) break
    if (part.text.length <= room) {
      visible.push(part)
      used += part.text.length
      continue
    }
    const head = part.text.slice(0, room).trimEnd()
    if (head !== "") visible.push({ ...part, text: head })
    used = budget
    break
  }
  const last = visible[visible.length - 1]
  visible.push({ text: "…", ...(last?.tone !== undefined ? { tone: last.tone } : {}) })
  return visible
}

/** Keep both ends of a long id: the family reads first, the `#variant` last. */
export function truncateMiddle(value: string, width: number): string {
  if (width <= 1) return ""
  const clean = sanitizeText(value)
  if (clean.length <= width) return clean
  const head = Math.ceil((width - 1) / 2)
  const tail = width - 1 - head
  return `${clean.slice(0, head)}…${clean.slice(clean.length - tail)}`
}

/**
 * A model cell keeps the variant visible: two rows of the same family must not
 * read alike after truncation.
 */
export function modelCell(modelID: string, variant: string | undefined, width: number): string {
  return truncateMiddle(variant === undefined ? modelID : `${modelID} ${variant}`, width)
}

export function padCell(value: string, width: number, align: "left" | "right" = "left"): string {
  if (value.length >= width) return value
  const padding = " ".repeat(width - value.length)
  return align === "right" ? `${padding}${value}` : `${value}${padding}`
}

export function formatTableRow(cells: readonly string[], widths: readonly number[], aligns?: readonly ("left" | "right")[]): string {
  const parts: string[] = []
  for (let index = 0; index < cells.length; index += 1) {
    const width = widths[index] ?? 8
    const align = aligns?.[index] ?? "left"
    parts.push(padCell(truncate(cells[index] ?? "", width), width, align))
  }
  return parts.join(" ")
}

/**
 * One column in a table that has to fit a panel width. `width` is the compact
 * width (and the fixed width when `max` is omitted); `max` is the widest it may
 * grow into leftover space; optional columns carry a priority and are added
 * only when they fit. `reserve` keeps the space an optional column would
 * otherwise take from the text column before it (a model name, a provider).
 */
export type TableColumnFit = {
  width: number
  max?: number | undefined
  priority?: number | undefined
  reserve?: number | undefined
}

export type FittedWidth = {
  index: number
  width: number
}

/**
 * Fit a table's columns into the panel width. Required columns are kept,
 * optional ones are added in priority order while they fit, and the leftover
 * goes to the columns in display order, each up to its maximum. Dropped
 * columns are absent from the result, so a caller never renders a zero-width
 * cell. The growth order is the display order: the text column is first.
 */
export function fitTableColumns(columns: readonly TableColumnFit[], width: number): FittedWidth[] {
  const chosen = new Set<number>()
  for (let index = 0; index < columns.length; index += 1) {
    if (columns[index]!.priority === undefined) chosen.add(index)
  }
  if (chosen.size === 0) return []
  const total = (): number => {
    let sum = chosen.size - 1
    for (const index of chosen) sum += columns[index]!.width
    return sum
  }
  const optional = columns
    .map((column, index) => ({ column, index }))
    .filter((entry) => entry.column.priority !== undefined)
    .sort((left, right) => left.column.priority! - right.column.priority! || left.index - right.index)
  for (const { column, index } of optional) {
    if (total() + column.width + 1 + (column.reserve ?? 0) <= width) chosen.add(index)
  }
  // A panel narrower than the required set drops its trailing columns. Every
  // formatter orders the least important required column last for this case.
  while (chosen.size > 1 && total() > width) chosen.delete(Math.max(...chosen))
  const widths = new Map<number, number>()
  let room = width - total()
  for (let index = 0; index < columns.length && room > 0; index += 1) {
    if (!chosen.has(index)) continue
    const column = columns[index]!
    const grow = Math.min(room, (column.max ?? column.width) - column.width)
    if (grow <= 0) continue
    widths.set(index, column.width + grow)
    room -= grow
  }
  return [...chosen]
    .sort((left, right) => left - right)
    .map((index) => ({ index, width: widths.get(index) ?? columns[index]!.width }))
}

/** A fitted column ready to render: header, final width, alignment and cell. */
export type FittedTableColumn<Row> = {
  /** The column's position in the input, so callers can find a special one. */
  index: number
  header: string
  width: number
  align: "left" | "right"
  cell: (row: Row) => string
}

export function fitTable<Row>(
  columns: readonly (TableColumnFit & {
    header: string
    align?: "left" | "right" | undefined
    cell: (row: Row) => string
  })[],
  width: number,
): FittedTableColumn<Row>[] {
  return fitTableColumns(columns, width).map(({ index, width: fitted }) => {
    const column = columns[index]!
    return { index, header: column.header, width: fitted, align: column.align ?? "left", cell: column.cell }
  })
}

/** One table cell in the rich table: plain `text` plus optional coloured runs. */
export type RichCell = { text: string; parts?: readonly PanelPart[] | undefined }

/** A rich column: the cell receives its final width so it can size a bar. */
export type RichTableColumn<Row> = TableColumnFit & {
  header: string
  align?: "left" | "right" | undefined
  cell: (row: Row, width: number) => RichCell | string
}

export type FittedRichColumn<Row> = RichTableColumn<Row> & {
  index: number
  width: number
  align: "left" | "right"
}

export function fitRichTable<Row>(
  columns: readonly RichTableColumn<Row>[],
  width: number,
): FittedRichColumn<Row>[] {
  return fitTableColumns(columns, width).map(({ index, width: fitted }) => {
    const column = columns[index]!
    return { ...column, index, width: fitted, align: column.align ?? "left" }
  })
}

/** Render one rich table cell at its column width and alignment. */
export function renderRichCell<Row>(column: FittedRichColumn<Row>, row: Row): PanelPart[] {
  const cell = column.cell(row, column.width)
  const raw = typeof cell === "string" ? [part(cell, "base")] : cell.parts !== undefined && cell.parts.length > 0 ? [...cell.parts] : [part(cell.text, "base")]
  return padParts(raw, column.width, column.align)
}

/** One table row as rich runs: cells padded to their fitted widths. */
export function richTableRow<Row>(columns: readonly FittedRichColumn<Row>[], row: Row): PanelPart[] {
  return joinCells(columns.map((column) => renderRichCell(column, row)), " ")
}

/**
 * Build a table whose cells may carry coloured runs. It uses the same column
 * fitting rules as `fitTable`, and a row keeps its selectable `row` identity.
 */
export function richTable<Row>(
  rows: readonly Row[],
  columns: readonly RichTableColumn<Row>[],
  width: number,
  options?: {
    limit?: number | undefined
    empty?: string | undefined
    headerTone?: PanelTone | undefined
    row?: ((row: Row) => PanelRow | undefined) | undefined
    tone?: ((row: Row) => PanelTone | undefined) | undefined
    more?: ((remaining: number) => string) | undefined
  },
): PanelLine[] {
  const fitted = fitRichTable(columns, width)
  if (fitted.length === 0) return [{ text: truncate("no room for a table at this width", width), tone: "muted" }]
  const lines: PanelLine[] = [
    {
      text: formatTableRow(
        fitted.map((column) => column.header),
        fitted.map((column) => column.width),
        fitted.map((column) => column.align),
      ),
      tone: options?.headerTone ?? HEADER_TONE,
    },
  ]
  if (rows.length === 0) {
    if (options?.empty !== undefined) lines.push({ text: truncate(options.empty, width), tone: "muted" })
    return lines
  }
  const limit = options?.limit ?? rows.length
  for (const row of rows.slice(0, limit)) {
    lines.push(
      richLine(richTableRow(fitted, row), {
        tone: options?.tone?.(row) ?? "base",
        ...(options?.row?.(row) !== undefined ? { row: options.row(row) } : {}),
      }),
    )
  }
  if (rows.length > limit && options?.more !== undefined) {
    lines.push({ text: truncate(options.more(rows.length - limit), width), tone: "muted" })
  }
  return lines
}


export function count(n: number, singular: string, plural = `${singular}s`): string {
  return `${formatCount(n)} ${n === 1 ? singular : plural}`
}

/** Two label/value pairs per row, collapsed to one pair on narrow panels. */
export function kvGrid(pairs: readonly (readonly [string, string])[], width: number): PanelLine[] {
  const lines: PanelLine[] = []
  const label = 11
  const column = Math.floor(width / 2)
  // A pair that cannot fit on one line keeps its label and moves the value to
  // its own indented line. The coverage window is the long one: splitting it
  // preserves the whole range instead of cutting the end date.
  const pairLines = (pair: readonly [string, string]): string[] => {
    const text = `${padCell(pair[0], label)}${pair[1]}`
    if (text.length <= width) return [text]
    return [padCell(pair[0], label), `  ${pair[1]}`].map((line) => truncate(line, width))
  }
  for (let index = 0; index < pairs.length; index += 2) {
    const left = pairs[index]!
    const right = pairs[index + 1]
    if (right === undefined) {
      for (const text of pairLines(left)) lines.push({ text, tone: "base" })
      continue
    }
    const leftText = `${padCell(left[0], label)}${left[1]}`
    const rightText = `${padCell(right[0], label)}${right[1]}`
    // Both columns have to fit the requested width: the value on the right may
    // be wider than half the panel (the coverage window dates are), and a line
    // that overflows wraps in the terminal instead of ending.
    const gap = Math.max(2, column - leftText.length)
    if (leftText.length + gap + rightText.length <= width) {
      lines.push({ text: `${leftText}${" ".repeat(gap)}${rightText}`, tone: "base" })
    } else {
      for (const text of pairLines(left)) lines.push({ text, tone: "base" })
      for (const text of pairLines(right)) lines.push({ text, tone: "base" })
    }
  }
  return lines
}

const HEADER_TONE: PanelTone = "accent"
const SPARK = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"] as const

/** Fold a series into at most `maxBars` summed buckets, so a sparkline stays a line. */
export function reduceSeries(values: readonly number[], maxBars = 48): number[] {
  if (values.length <= maxBars) return [...values]
  const group = Math.ceil(values.length / maxBars)
  const reduced: number[] = []
  for (let index = 0; index < values.length; index += group) {
    reduced.push(values.slice(index, index + group).reduce((sum, value) => sum + value, 0))
  }
  return reduced
}

/** Text sparkline: trends at a glance without a chart renderable. */
export function sparkline(values: readonly number[], maxBars = 48): string {
  if (values.length === 0) return ""
  const series = reduceSeries(values, maxBars)
  const max = Math.max(...series)
  if (max <= 0) return SPARK[0]!.repeat(series.length)
  return series.map((value) => SPARK[Math.min(SPARK.length - 1, Math.max(0, Math.round((value / max) * (SPARK.length - 1))))]!).join("")
}

/**
 * The live line's buckets, so every aggregate the panel shows reconciles with
 * it: `in` is the uncached prompt (fresh input *and* cache writes), `prompt` is
 * what the provider saw, `out` is everything generated (visible *and*
 * reasoning). `write` and `reasoning` are the parts of `in` and `out`.
 */
export type UsageBuckets = {
  steps: number
  input: number
  prompt: number
  cached: number
  cacheWrite: number
  output: number
  reasoning: number
  cost: number
  listCost: number
  hit: number | undefined
}

export function usageBuckets(usage: {
  steps: number
  input: number
  cached: number
  cacheWrite: number
  output: number
  reasoning: number
  cost: number
  listCost?: number | undefined
}): UsageBuckets {
  const prompt = usage.input + usage.cached + usage.cacheWrite
  return {
    steps: usage.steps,
    input: prompt - usage.cached,
    prompt,
    cached: usage.cached,
    cacheWrite: usage.cacheWrite,
    output: usage.output + usage.reasoning,
    reasoning: usage.reasoning,
    cost: usage.cost,
    listCost: usage.listCost ?? 0,
    hit: prompt > 0 ? usage.cached / prompt : undefined,
  }
}

// ---------------------------------------------------------------------------
// Chrome shared by every view
// ---------------------------------------------------------------------------

/**
 * The view tabs. The active one is bracketed so a single tone still reads
 * clearly; on a narrow panel the names shorten instead of wrapping, and the
 * active view always keeps its full name.
 */
export function viewBar(view: PanelView, width = 200, views: readonly PanelView[] = CLIENT_VIEWS): PanelLine {
  // Ten client views, ten digits: `0` is the tenth.
  const key = (index: number) => String((index + 1) % 10)
  const full = views.map((name, index) => (name === view ? `[${key(index)} ${name}]` : `${key(index)} ${name}`))
  const candidates = [full, views.map((name, index) => (name === view ? `[${key(index)} ${name}]` : `${key(index)} ${name.slice(0, 3)}`))]
  for (const parts of candidates) {
    const text = parts.join("  ")
    if (text.length <= width) return { text, tone: "muted" }
  }
  const index = views.indexOf(view)
  return { text: `[${index === -1 ? "?" : key(index)} ${view}] · 1-9 0 or [ ] to switch`, tone: "muted" }
}

export function keysFor(of: PanelView, range?: RangeKey): string {
  if (of === QUOTA_VIEW) return "r refresh · t range · 0 view · ? help · the quotas come from OpenCode Go"
  if (of === "db") return "↑↓ pick an action · enter runs it · e prices · i host backfill · v compact · r refresh · 1-9 0 view · ? help"
  if (of === "models") return "↑↓ move · enter drill · d model/provider/agent · s sort · t range · m/p filter · x clear · 1-9 0 view · ? help"
  if (of === "tokens") return "↑↓ move · enter open detail · t range · r refresh · 1-9 0 view · ? help"
  if (of === "periods") return "↑↓ move · enter drill · b bucket · t range · m/p filter · x clear · 1-9 0 view · ? help"
  if (of === "turns") {
    return range === "session"
      ? "↑↓ move · t range · m/p filter · x clear · 1-9 0 view · ? help"
      : "↑↓ move · a scope · t range · m/p filter · x clear · 1-9 0 view · ? help"
  }
  return "↑↓ move · enter drill · s sort · t range · m/p filter · x clear · 1-9 0 view · ? help"
}

export function filterSummary(filters: { modelID?: string | undefined; providerID?: string | undefined }): string | undefined {
  const parts: string[] = []
  if (filters.modelID !== undefined && filters.modelID !== "") parts.push(`model=${filters.modelID}`)
  if (filters.providerID !== undefined && filters.providerID !== "") parts.push(`provider=${filters.providerID}`)
  return parts.length > 0 ? parts.join(" · ") : undefined
}

export function granularityLabel(granularity: PeriodGranularity): string {
  return granularity === "day" ? "per day" : granularity === "week" ? "per week" : "per month"
}

/** Help overlay: the keys and the exact meaning of every number. */
export function helpLines(width: number): PanelLine[] {
  const lines: PanelLine[] = [
    { text: "keys", tone: HEADER_TONE },
    { text: "  ↑ ↓ j k      move the cursor · enter drills in · backspace goes back" },
    { text: "  1-9 0 [ ]    choose a view · cycle views (1 overview 2 models 3 tokens 9 db 0 go)" },
    { text: "  t shift+t    previous / next range" },
    { text: "  s shift+s    cycle sort column · reverse" },
    { text: "  d            models: dimension model → provider → agent" },
    { text: "  b            periods bucket: day → week → month" },
    { text: "  a            turns scope: this session ↔ all sessions (time ranges)" },
    { text: "  m p          filter by model / provider (x clears)" },
    { text: "  r            re-read the database · f full screen · escape close" },
    { text: "  e i v        db shortcuts: list-price backfill · host metadata backfill · compact" },
    { text: "" },
    { text: "tokens · fixed context and advice", tone: HEADER_TONE },
    { text: "  fixed context  things every request carries before the conversation:" },
    { text: "                 agent prompt, instructions, tools, skills, OpenCode guidance" },
    { text: "  entered        context growth between steps, shared by inserted item size" },
    { text: "  re-read        that growth carried into later steps of the same chain (≈)" },
    { text: "  in period      per request × covered steps · fixed items are sent each request" },
    { text: "  share          each row and item as % of the total fixed context" },
    { text: "  start cost     median context of the first step of new sessions per agent" },
    { text: "  row detail     enter a fixed-context or recommendation row for the full list" },
    { text: "" },
    { text: "go quota · the host's OpenCode Go allowance", tone: HEADER_TONE },
    { text: "  rolling      the 5-hour window · weekly · monthly" },
    { text: "  forecast     the monthly percentage at its reset, from the" },
    { text: "               cycle's average pace (not a sample history)" },
    { text: "  renews       the monthly reset reported by the host" },
    { text: "  the plugin reads the host's local usage-limits endpoint;" },
    { text: "  it never reads your API key and never talks to the Console." },
    { text: "numbers · the same buckets as the live line", tone: HEADER_TONE },
    { text: "  prompt    everything the provider saw: cached + fresh + writes" },
    { text: "  in        the uncached part: fresh input + cache writes" },
    { text: "  cached    prompt read from the provider prompt cache" },
    { text: "  write     part of `in`: prompt written into that cache" },
    { text: "  hit       cached / prompt, weighted over the selection" },
    { text: "  hit p50   median of the per-step hit: spots a split pattern" },
    { text: "  out       everything generated: visible output + reasoning" },
    { text: "  reasoning part of `out`" },
    { text: "  cost      money, not tokens: a turn sums every step; $0 is left out" },
    { text: "  other     compaction/title usage: money with no assistant step;" },
    { text: "            overview, periods and sessions include it; model rows do not" },
    { text: "  ≈         list-price estimate for steps the host reported as $0;" },
    { text: "            `$0.12 + ≈ $3.40` keeps charged and estimated money apart" },
    { text: "  wall      request → completed step · stream request → last chunk" },
    { text: "  ttft      request → first streamed token" },
    { text: "  tps       output+reasoning / first token → last chunk (OpenCode)" },
    { text: "  rtps      output+reasoning / request → last chunk (includes TTFT)" },
    { text: "  turn      200 tps · 2.1s ttft · cost" },
    { text: "  session   200 tps · 167 rtps · ttft p50 · cost" },
    { text: "  switches  how often a step's model or provider differs from the step" },
    { text: "            before it in the same session (the models view's detail), with" },
    { text: "            the cache a provider switch cost" },
    { text: "" },
    { text: "identity", tone: HEADER_TONE },
    { text: "  provider  the provider the model ran through, as OpenCode is configured" },
    { text: "            (opencode, opencode-go, deepseek, …). A gateway may re-route" },
    { text: "            a request, but the upstream that ran the inference is not" },
    { text: "            observable, so the provider is the identity every view shows." },
    { text: "" },
    { text: "database", tone: HEADER_TONE },
    { text: "  the db view shows where the file lives and what it holds; every action" },
    { text: "  is a row: pick it with ↑↓ and enter asks before it runs" },
    { text: "  local time · SQLite in the OpenCode state directory" },
  ]
  return lines.map((line) => ({ ...line, text: truncate(line.text, width) }))
}

// ---------------------------------------------------------------------------
// OpenCode Go quota
// ---------------------------------------------------------------------------

function quotaMeterLine(label: string, meter: GoMeter, now: number): PanelLine {
  const state = meter.limited || meter.percent >= 100 ? "rate-limited" : `${Math.round(meter.percent)}% used`
  const countdown = formatCountdown(meter.resetsAt, now)
  return {
    text: `  ${padCell(label, 9)}${quotaBar(meter.percent)}  ${state} · ${countdown === "due" ? "resets due" : `resets in ${countdown}`}`,
    tone: severityTone(meterSeverity(meter)),
  }
}

/** The quota severity as a line tone; `normal` reads as the default tone. */
export function severityTone(severity: QuotaSeverity): PanelTone {
  switch (severity) {
    case "danger":
      return "danger"
    case "warning":
      return "warning"
    default:
      return "base"
  }
}

/** The full `go` view: the three meters, the monthly forecast and renewal. */
export function goQuotaLines(
  state: QuotaFetch | undefined,
  options: { now: number; width: number; name?: string | undefined; loading?: boolean | undefined; error?: string | undefined },
): PanelLine[] {
  const { now, width, loading, error } = options
  const name = options.name?.trim() || DEFAULT_QUOTA_NAME
  const lines: PanelLine[] = []
  const push = (text: string, tone: PanelTone = "base"): void => {
    lines.push({ text, tone })
  }

  if (state === undefined) {
    if (error !== undefined && error !== "") push(`Go quota unavailable: ${error}`, "warning")
    else if (loading === true) push("reading OpenCode Go quota…", "muted")
    else push("OpenCode Go quota is unavailable", "muted")
    return lines.map((line) => ({ ...line, text: truncate(line.text, width) }))
  }

  if (state.kind === "none") {
    push(name, "accent")
    push(
      state.reason === "console"
        ? "Connect OpenCode Console with /connect to see your Go allowance."
        : "This workspace has no active OpenCode Go subscription.",
      "muted",
    )
    return lines.map((line) => ({ ...line, text: truncate(line.text, width) }))
  }

  const quota = state.quota
  const workspace = quota.workspace?.name ?? quota.workspace?.id ?? "workspace"
  const status = quotaStatus(quota)
  const forecast = forecastMonthly(quota.monthly, now)

  push(`${name} · ${workspace}`, "accent")
  push(`status    ${status}`, status === "active" ? "base" : "danger")
  // The three meters keep their own line; the helper carries the tone.
  lines.push(quotaMeterLine("rolling", quota.rolling, now))
  lines.push(quotaMeterLine("weekly", quota.weekly, now))
  lines.push(quotaMeterLine("monthly", quota.monthly, now))
  push("")

  if (forecast.reached || quota.monthly.limited) {
    push(`forecast  monthly limit reached · renews ${formatRenewal(quota.monthly.resetsAt)}`, "danger")
  } else if (now >= forecast.endAt) {
    push("forecast  monthly reset due · refresh", "warning")
  } else if (!forecast.available) {
    push("forecast  too early in the cycle to project a monthly pace", "muted")
  } else if (quota.monthly.percent === 0) {
    push("forecast  no monthly usage yet this cycle", "muted")
  } else if (forecast.willExhaust && forecast.exhaustAt !== undefined) {
    const projected = Math.min(999, Math.round(forecast.projectedPercent))
    const headroom = Math.max(0, Math.round(100 - forecast.projectedPercent))
    push(
      `forecast  ~${projected}% at reset · ${headroom}% headroom · limit before renewal ~${formatRenewal(
        forecast.exhaustAt,
      )} · ${forecast.ratePerDay.toFixed(1)}%/day`,
      "danger",
    )
  } else {
    const projected = Math.min(999, Math.round(forecast.projectedPercent))
    const headroom = Math.max(0, Math.round(100 - forecast.projectedPercent))
    push(
      `forecast  ~${projected}% at reset · ${headroom}% headroom · ${forecast.ratePerDay.toFixed(1)}%/day`,
      severityTone(forecast.severity),
    )
  }

  const renewal = formatRenewal(quota.monthly.resetsAt)
  const countdown = formatCountdown(quota.monthly.resetsAt, now)
  push(`renews    ${renewal} · ${countdown === "due" ? "renewal due" : `in ${countdown}`}`, "muted")
  if (quota.workspace?.usageURL !== undefined) push(`console   ${quota.workspace.usageURL}`, "muted")
  const age = Math.max(0, now - quota.observedAt)
  push(`updated   ${age < 1_000 ? "just now" : `${formatDuration(age)} ago`}`, "muted")
  if (loading === true) push("refreshing…", "muted")
  if (error !== undefined && error !== "") push(`quota refresh failed: ${error}`, "warning")

  return lines.map((line) => ({ ...line, text: truncate(line.text, width) }))
}

/** The compact block the TUI sidebar and Desktop Session insights panel show before the session summary. */
export function goSidebarLines(
  state: QuotaFetch | undefined,
  now: number,
  width: number,
  name = DEFAULT_QUOTA_NAME,
): PanelLine[] {
  if (state?.kind !== "ok" || width <= 0) return []
  const quota = state.quota
  const forecast = forecastMonthly(quota.monthly, now)
  const meters = truncateParts(
    [
      { text: `5h ${Math.round(quota.rolling.percent)}%`, tone: severityTone(meterSeverity(quota.rolling)) },
      { text: " · ", tone: "muted" },
      { text: `week ${Math.round(quota.weekly.percent)}%`, tone: severityTone(meterSeverity(quota.weekly)) },
      { text: " · ", tone: "muted" },
      { text: `month ${Math.round(quota.monthly.percent)}%`, tone: severityTone(meterSeverity(quota.monthly)) },
    ],
    width,
  )
  let forecastText = "forecast too early"
  let forecastTone: PanelTone = "muted"
  if (forecast.reached || quota.monthly.limited) {
    forecastText = "monthly limit reached"
    forecastTone = "danger"
  } else if (forecast.available && quota.monthly.percent > 0) {
    forecastText = `~${Math.min(999, Math.round(forecast.projectedPercent))}% at reset · ${forecast.ratePerDay.toFixed(1)}%/day`
    forecastTone = forecast.severity === "normal" ? "muted" : forecast.severity
  } else if (forecast.available && quota.monthly.percent === 0) {
    forecastText = "forecast no usage yet"
  }
  return [
    { text: truncate(name, width), tone: "accent" },
    {
      text: meters.map((part) => part.text).join(""),
      tone: severityTone(metersSeverity(quota)),
      parts: meters,
    },
    { text: truncate(forecastText, width), tone: forecastTone },
    { text: truncate(`renews ${formatRenewalCompact(quota.monthly.resetsAt)}`, width), tone: "muted" },
  ]
}

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------

/** One activity bucket: prompt tokens by cache class and the steps inside it. */
export type ActivityPoint = {
  at: number
  bucketMs: number
  steps: number
  fresh: number
  cached: number
  write: number
}

function spendText(cost: number, listCost: number, estimates: boolean): string {
  return (estimates ? formatMoney(cost, listCost) : undefined) ?? formatCost(cost)
}

function bucketLabel(at: number, bucketMs: number): string {
  const date = new Date(at)
  return bucketMs >= 86_400_000
    ? date.toLocaleDateString("en-GB", { day: "numeric", month: "short" })
    : date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })
}

function scopeGroups(
  usage: Overview | SessionUsage,
  scope: "all" | "session",
  estimates: boolean,
): PanelPart[][][] {
  const buckets = usageBuckets(usage)
  const tokens: PanelPart[][] = [
    stat("prompt", formatTokens(buckets.prompt)),
    stat("in", formatTokens(buckets.input)),
    stat("out", formatTokens(buckets.output)),
  ]
  if (buckets.reasoning > 0) tokens.push(stat("reasoning", formatTokens(buckets.reasoning)))

  const money: PanelPart[][] = [stat("cost", spendText(buckets.cost, buckets.listCost, estimates))]
  if ("tps" in usage && usage.tps !== undefined) money.push(stat("tps", formatTps(usage.tps)))
  if ("requestTps" in usage && usage.requestTps !== undefined) money.push(stat("rtps", formatTps(usage.requestTps)))
  if ("ttft" in usage && usage.ttft !== undefined) money.push(stat("ttft p50", formatMs(usage.ttft)))

  const counts: PanelPart[][] = [stat("steps", formatCount(buckets.steps))]
  if (scope === "all" && "sessions" in usage) counts.push(stat("sessions", formatCount(usage.sessions)))
  if (scope === "all" && "prompts" in usage) counts.push(stat("prompts", formatCount(usage.prompts)))
  const other = usage.otherCost ?? 0
  if (other > 0) counts.push(stat("other", `${formatCost(other)} comp/title`))

  const out = [tokens, money, counts]
  if (scope === "all" && "firstAt" in usage) {
    out.push([
      stat("first", usage.firstAt === undefined ? "–" : new Date(usage.firstAt).toLocaleString("en-GB")),
      stat("last", usage.lastAt === undefined ? "–" : new Date(usage.lastAt).toLocaleString("en-GB")),
    ])
  }
  return out
}

/** Lines of one scope: hit meter, composition bar, legend and the complete stats. */
function pushScope(
  lines: PanelLine[],
  usage: Overview | SessionUsage,
  scope: "all" | "session",
  width: number,
  estimates: boolean,
): void {
  const buckets = usageBuckets(usage)
  const fresh = Math.max(0, buckets.prompt - buckets.cached - buckets.cacheWrite)
  lines.push(
    richLine(
      truncateRich(
        [part(formatPercent(buckets.hit, 1), buckets.hit === undefined ? "muted" : hitTone(buckets.hit)), part(" cache hit", "muted")],
        width,
      ),
      { tone: "base" },
    ),
  )
  lines.push(richLine(stackedBar(
    [
      { value: buckets.cached, tone: "success" },
      { value: fresh, tone: "accent" },
      { value: buckets.cacheWrite, tone: "muted" },
    ],
    Math.max(8, Math.min(48, width - 2)),
    { track: buckets.prompt <= 0 },
  )))
  lines.push(...packParts(
    [
      legendItem(`cached ${formatTokens(buckets.cached)}`, "success"),
      legendItem(`fresh ${formatTokens(fresh)}`, "accent"),
      legendItem(`write ${formatTokens(buckets.cacheWrite)}`, "muted"),
    ],
    width,
  ))
  for (const group of scopeGroups(usage, scope, estimates)) {
    lines.push(...packParts(group, width))
  }
}

export function overviewLines(
  data: {
    usage: Overview
    session: Overview | undefined
    /** Child sessions of the open session, when it has any. */
    subagents?: readonly SessionUsage[] | undefined
    range: RangeKey
    activity?: readonly ActivityPoint[] | undefined
    coverage?: CoverageReport | undefined
    /** `false` hides list-price estimates. */
    estimates?: boolean | undefined
  },
  width: number,
): PanelLine[] {
  const lines: PanelLine[] = []
  const estimates = data.estimates !== false
  lines.push({ text: truncate(`overview · ${rangeLabel(data.range)}`, width), tone: HEADER_TONE })
  pushScope(lines, data.usage, "all", width, estimates)

  if (data.activity !== undefined && data.activity.length > 1) {
    const points = data.activity
    const columns: ChartColumn[] = points.map((point) => ({
      total: Math.max(0, point.fresh + point.cached + point.write),
      segments: [
        { value: point.cached, tone: "success" },
        { value: point.fresh, tone: "accent" },
        { value: point.write, tone: "muted" },
      ],
    }))
    const chart = chartColumns(columns, { width, height: 3 })
    lines.push({ text: "", tone: "muted" })
    lines.push({
      text: truncate(`activity · ${count(points.length, "bucket")} · prompt tokens`, width),
      tone: HEADER_TONE,
    })
    if (chart.lines.length > 0) {
      lines.push(...chart.lines)
      const middle = Math.floor(points.length / 2)
      const labels = [
        { index: 0, text: bucketLabel(points[0]!.at, points[0]!.bucketMs) },
        ...(points.length > 2
          ? [{ index: middle, text: bucketLabel(points[middle]!.at, points[middle]!.bucketMs) }]
          : []),
        ...(points.length > 1
          ? [{ index: points.length - 1, text: bucketLabel(points[points.length - 1]!.at, points[points.length - 1]!.bucketMs) }]
          : []),
      ]
      lines.push(...chartAxis(chart.layout, labels, width))
      lines.push(
        ...packParts(
          [legendItem("cached", "success"), legendItem("fresh", "accent"), legendItem("write", "muted")],
          width,
        ),
      )
    }
  }

  if (data.session !== undefined) {
    if (data.range !== "session") {
      lines.push({ text: "", tone: "muted" })
      lines.push({ text: truncate("this session", width), tone: HEADER_TONE })
      pushScope(lines, data.session, "session", width, estimates)
    }
    if (data.subagents !== undefined && data.subagents.length > 0) {
      const steps = data.subagents.reduce((sum, row) => sum + row.steps, 0)
      const cost = data.subagents.reduce((sum, row) => sum + row.cost, 0)
      const listCost = data.subagents.reduce((sum, row) => sum + row.listCost, 0)
      lines.push({
        text: truncate(
          `subagents ${count(data.subagents.length, "session")} · ${count(steps, "step")} · ${formatSpend(cost, estimates ? listCost : 0)} (their own sessions)`,
          width,
        ),
        tone: "muted",
      })
    }
  }

  if (data.coverage !== undefined) {
    const coverage = data.coverage
    const share = (missing: number): string =>
      coverage.steps === 0 ? "–" : `${((missing / coverage.steps) * 100).toFixed(1)}%`
    const coverageLine = (label: string, ratio: number, text: string): PanelLine => {
      const barWidth = Math.max(4, Math.min(12, width - 12 - text.length - 2))
      const parts: PanelPart[] = [part(padCell(label, 11), "muted")]
      if (barWidth >= 4) parts.push(...meterBar(ratio, barWidth, "accent"), part(" ", "muted"))
      parts.push(part(text, "base"))
      return richLine(truncateRich(parts, width))
    }
    lines.push({ text: "", tone: "muted" })
    lines.push({ text: truncate("data coverage", width), tone: HEADER_TONE })
    lines.push(
      coverageLine(
        "models",
        coverage.steps > 0 ? 1 - coverage.missingModel / coverage.steps : 1,
        coverage.missingModel > 0
          ? `${count(coverage.models, "model")} · ${count(coverage.missingModel, "step")} missing ${share(coverage.missingModel)}`
          : count(coverage.models, "model"),
      ),
    )
    lines.push(
      coverageLine(
        "providers",
        coverage.steps > 0 ? 1 - coverage.missingProvider / coverage.steps : 1,
        coverage.missingProvider > 0
          ? `${count(coverage.providers, "provider")} · ${count(coverage.missingProvider, "step")} missing ${share(coverage.missingProvider)}`
          : count(coverage.providers, "provider"),
      ),
    )
    lines.push(
      coverageLine(
        "tps timing",
        coverage.steps > 0 ? 1 - coverage.missingTps / coverage.steps : 1,
        coverage.missingTps > 0
          ? `${count(coverage.missingTps, "step")} missing ${share(coverage.missingTps)}`
          : "0 steps missing",
      ),
    )
    {
      const eligible = Math.max(0, coverage.steps - coverage.missingTps)
      const eligibleShare =
        eligible === 0 ? "–" : `${((coverage.missingFirstToken / eligible) * 100).toFixed(1)}%`
      lines.push(
        coverageLine(
          "ttft",
          eligible > 0 ? Math.max(0, 1 - coverage.missingFirstToken / eligible) : 1,
          `${formatCount(coverage.missingFirstToken)}/${formatCount(eligible)} steps missing${eligible > 0 ? ` ${eligibleShare}` : ""}`,
        ),
      )
    }
    lines.push(
      coverageLine(
        "finished",
        coverage.steps > 0 ? 1 - coverage.unsettled / coverage.steps : 1,
        coverage.unsettled > 0
          ? `${count(coverage.unsettled, "step")} unsettled ${share(coverage.unsettled)}`
          : "0 steps unsettled",
      ),
    )
    lines.push(
      richLine(
        truncateRich(
          [
            part(padCell("window", 11), "muted"),
            part(
              `${coverage.firstAt === undefined ? "–" : new Date(coverage.firstAt).toLocaleString("en-GB")} → ${
                coverage.lastAt === undefined ? "–" : new Date(coverage.lastAt).toLocaleString("en-GB")
              }`,
              "base",
            ),
          ],
          width,
        ),
      ),
    )
  }
  return lines
}

// ---------------------------------------------------------------------------
// Models
// ---------------------------------------------------------------------------

export type ModelExtras = {
  /** Reuse stats per `modelKey`, computed from the step facts. */
  cache?: Map<string, CacheStats> | undefined
  /** Switches per `modelKey`, computed from the consecutive step pairs. */
  switches?: Map<string, SwitchRow> | undefined
}

/**
 * Usage per model with the cache it actually got, the providers it ran through
 * and how often its identity changed. One line per model; `providers` keeps the
 * per-provider detail.
 */
export function shareBarCell(ratio: number | undefined, width: number, tone: PanelTone = "accent"): RichCell {
  return richTableCell(barCell(ratio, formatPercent(ratio, 0), width, tone))
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)]
}

function modelLabel(modelID: string, variant: string | undefined): string {
  return `${modelID}${variant === undefined ? "" : ` ${variant}`}`
}

const MODEL_CHART_TONES: readonly PanelTone[] = ["success", "accent", "muted", "base"]

export function modelsLines(rows: readonly ModelUsage[], width: number, extras?: ModelExtras, limit = 40, estimates = true): PanelLine[] {
  const lines: PanelLine[] = [
    richLine(
      truncateRich(
        [part("models", HEADER_TONE), part(` · ${count(rows.length, "model")} · share of prompt tokens`, "muted")],
        width,
      ),
    ),
  ]
  if (rows.length === 0) {
    lines.push({ text: truncate("no usage recorded for this range", width), tone: "muted" })
    return lines
  }
  const prompts = new Map(rows.map((row) => [row, usageBuckets(row.totals).prompt]))
  const totalPrompt = rows.reduce((sum, row) => sum + (prompts.get(row) ?? 0), 0)
  const top = [...rows]
    .sort((left, right) => (prompts.get(right) ?? 0) - (prompts.get(left) ?? 0))
    .slice(0, 6)
  if (totalPrompt > 0) {
    lines.push(
      richLine(
        stackedBar(
          top.map((row, index) => ({
            value: prompts.get(row) ?? 0,
            tone: MODEL_CHART_TONES[index % MODEL_CHART_TONES.length]!,
          })),
          Math.max(8, Math.min(44, width - 2)),
          { track: true },
        ),
      ),
    )
    lines.push(
      ...packParts(
        top.map((row, index) =>
          legendItem(
            `${modelLabel(row.modelID, row.variant)} ${formatPercent((prompts.get(row) ?? 0) / totalPrompt, 0)}`,
            MODEL_CHART_TONES[index % MODEL_CHART_TONES.length]!,
          ),
        ),
        width,
      ),
    )
  }

  const columns = fitRichTable<ModelUsage>(
    [
      { header: "model", width: 14, max: 36, cell: (row, column) => modelCell(row.modelID, row.variant, column) },
      { header: "steps", width: 6, align: "right", cell: (row) => formatCount(usageBuckets(row.totals).steps) },
      { header: "prompt", width: 7, max: 10, align: "right", priority: 1, cell: (row) => formatTokens(prompts.get(row) ?? 0) },
      { header: "cached", width: 7, max: 10, align: "right", priority: 2, cell: (row) => formatTokens(usageBuckets(row.totals).cached) },
      {
        header: "hit",
        width: 12,
        max: 15,
        align: "right",
        priority: 3,
        cell: (row, column) => {
          const cache = extras?.cache?.get(modelKey(row.modelID, row.variant))
          const hit = cache?.hit ?? usageBuckets(row.totals).hit
          return hitBarCell(hit, column)
        },
      },
      { header: "out", width: 7, max: 9, align: "right", priority: 4, cell: (row) => formatTokens(usageBuckets(row.totals).output) },
      {
        header: "cost",
        width: 8,
        max: 9,
        align: "right",
        cell: (row) => {
          const buckets = usageBuckets(row.totals)
          return formatSpend(buckets.cost, estimates ? buckets.listCost : 0)
        },
      },
      {
        header: "providers",
        width: 21,
        max: 24,
        priority: 5,
        reserve: 22,
        cell: (row) => unique(row.providers.map((provider) => provider.providerID)).join(", "),
      },
      {
        header: "share",
        width: 11,
        max: 13,
        align: "right",
        priority: 6,
        cell: (row, column) => shareBarCell(totalPrompt > 0 ? (prompts.get(row) ?? 0) / totalPrompt : undefined, column),
      },
    ],
    width,
  )
  if (columns.length === 0) return [{ text: truncate("no room for a table at this width", width), tone: "muted" }]
  const modelWidth = columns.find((column) => column.index === 0)?.width ?? 0
  lines.push({
    text: formatTableRow(
      columns.map((column) => column.header),
      columns.map((column) => column.width),
      columns.map((column) => column.align),
    ),
    tone: HEADER_TONE,
  })

  for (const model of rows.slice(0, limit)) {
    const key = modelKey(model.modelID, model.variant)
    const cache = extras?.cache?.get(key)
    const switches = extras?.switches?.get(key)
    const details: string[] = []
    if (cache !== undefined) details.push(`p50 hit ${formatPercent(cache.hitP50)}`)
    if (switches !== undefined && switches.changes > 0) {
      // The dimensions overlap — a single switch can change both — so the
      // provider count is given as the part of the total that can cost a cache.
      const scope = switches.providerChanges > 0 ? ` (${formatCount(switches.providerChanges)} provider)` : ""
      details.push(`${count(switches.changes, "switch", "switches")}${scope}`)
      if (switches.cacheLost > 0) details.push(`${formatTokens(switches.cacheLost)} lost on a switch`)
    }
    lines.push(
      richLine(richTableRow(columns, model), {
        tone: "base",
        row: { kind: "model", value: model.modelID, ...(model.variant !== undefined ? { variant: model.variant } : {}) },
      }),
    )
    if (details.length > 0) {
      lines.push({ text: truncate(`${" ".repeat(Math.min(modelWidth + 1, Math.max(0, width - 1)))}${details.join(" · ")}`, width), tone: "muted" })
    }
  }
  if (rows.length > limit) lines.push({ text: truncate(`… ${count(rows.length - limit, "more model")} · narrow the range or filter`, width), tone: "muted" })
  return lines
}

// ---------------------------------------------------------------------------
// Providers (model × provider)
// ---------------------------------------------------------------------------

/** One row per provider, over every model it served. */
export function providerSummaryLines(rows: readonly ProviderSummary[], width: number, limit = 40, estimates = true): PanelLine[] {
  return richTable(
    rows,
    [
      { header: "provider", width: 14, max: 32, cell: (row, column) => padText(row.provider ?? "– (unknown)", column) },
      { header: "models", width: 6, align: "right", priority: 4, cell: (row) => formatCount(row.models.length) },
      { header: "steps", width: 6, align: "right", cell: (row) => formatCount(row.usage.steps) },
      { header: "share", width: 11, max: 13, align: "right", priority: 3, cell: (row, column) => shareBarCell(row.share, column) },
      { header: "prompt", width: 7, max: 10, align: "right", cell: (row) => formatTokens(row.cache.prompt) },
      { header: "cached", width: 7, max: 10, align: "right", cell: (row) => formatTokens(row.cache.cached) },
      { header: "hit", width: 12, max: 15, align: "right", priority: 2, cell: (row, column) => hitBarCell(row.cache.hit, column) },
      { header: "tps p50", width: 8, align: "right", priority: 5, cell: (row) => formatTps(row.tps) },
      { header: "ttft p50", width: 8, max: 9, align: "right", priority: 6, cell: (row) => formatMs(row.ttft) },
      { header: "wall", width: 7, align: "right", priority: 7, cell: (row) => formatMs(row.wall) },
      { header: "cost", width: 8, max: 9, align: "right", priority: 1, cell: (row) => formatSpend(row.usage.cost, estimates ? row.usage.listCost : 0) },
    ],
    width,
    {
      limit,
      empty: "no usage recorded for this range",
      // A step recorded without a provider is not a row to drill into.
      row: (row) => (row.provider === undefined ? undefined : { kind: "provider", value: row.provider }),
      tone: (row) => (row.provider === undefined ? "muted" : "base"),
    },
  )
}

/** One row per model × provider: the providers each model ran through. */
export function providerLines(rows: readonly ProviderRow[], width: number, limit = 40, estimates = true): PanelLine[] {
  return richTable(
    rows,
    [
      { header: "model", width: 24, max: 30, cell: (row, column) => modelCell(row.modelID, row.variant, column) },
      { header: "provider", width: 12, max: 24, cell: (row, column) => padText(row.provider ?? "– (unknown)", column) },
      { header: "steps", width: 6, align: "right", cell: (row) => formatCount(row.usage.steps) },
      { header: "share", width: 11, max: 13, align: "right", priority: 5, cell: (row, column) => shareBarCell(row.share, column) },
      { header: "prompt", width: 7, max: 10, align: "right", priority: 2, cell: (row) => formatTokens(row.cache.prompt) },
      { header: "cached", width: 7, max: 10, align: "right", priority: 3, cell: (row) => formatTokens(row.cache.cached) },
      { header: "hit", width: 12, max: 15, align: "right", priority: 4, cell: (row, column) => hitBarCell(row.cache.hit, column) },
      { header: "tps p50", width: 8, align: "right", priority: 6, cell: (row) => formatTps(row.tps) },
      { header: "ttft p50", width: 8, max: 9, align: "right", priority: 7, cell: (row) => formatMs(row.ttft) },
      { header: "wall", width: 7, align: "right", priority: 8, cell: (row) => formatMs(row.wall) },
      { header: "cost", width: 8, max: 9, align: "right", priority: 1, cell: (row) => formatSpend(row.usage.cost, estimates ? row.usage.listCost : 0) },
    ],
    width,
    {
      limit,
      empty: "no usage recorded for this range",
      row: (row) => ({ kind: "model", value: row.modelID, ...(row.variant !== undefined ? { variant: row.variant } : {}) }),
      tone: (row) => (row.provider === undefined ? "muted" : "base"),
    },
  )
}

function padText(text: string, width: number): string {
  return text.length > width ? truncate(text, width) : text
}


// ---------------------------------------------------------------------------
// Cache
// ---------------------------------------------------------------------------

/** One model's reuse row, shared by the models and cache views. */
export type CacheModelRow = {
  usage: { modelID: string; variant: string | undefined }
  cache: CacheStats
}

export type CacheSeriesPoint = {
  at: number
  hit: number | undefined
  prompt: number
  cached: number
  fresh: number
  write: number
  loss: boolean
}

export function richTableCell(parts: readonly PanelPart[]): RichCell {
  return { text: textOf(parts), parts }
}

export function hitBarCell(hit: number | undefined, width: number): RichCell {
  const label = formatPercent(hit)
  return richTableCell(barCell(hit, label, width, hitTone(hit)))
}

function keptBarCell(ratio: number | undefined, width: number): RichCell {
  const label = formatPercent(ratio, 0)
  const barWidth = Math.max(4, width - label.length - 1)
  const tone: PanelTone = ratio === undefined ? "muted" : ratio >= 0.99 ? "success" : ratio <= 0 ? "warning" : "accent"
  return richTableCell([...meterBar(ratio, barWidth, tone), part(` ${label}`, "base")])
}

/** Hit-rate column chart shared by the cache view and the period detail. */
export function cacheChartLines(
  series: readonly CacheSeriesPoint[],
  width: number,
  options?: { summaryHit?: number | undefined; title?: string | undefined },
): PanelLine[] {
  if (series.length <= 1) return []
  const lines: PanelLine[] = []
  const lossIndexes = series.map((point, index) => (point.loss ? index : -1)).filter((index) => index >= 0)
  const columns: ChartColumn[] = series.map((point) => {
    const value = point.hit === undefined ? 0 : point.hit * 100
    return { total: value, segments: [{ value, tone: hitTone(point.hit) }] }
  })
  const chart = chartColumns(columns, { width, height: 3, max: 100, losses: lossIndexes })
  if (chart.lines.length === 0) return lines
  lines.push(
    richLine(
      truncateRich(
        [
          part(options?.title ?? "Cache hit rate", HEADER_TONE),
          part(" · per step", "muted"),
          ...(options?.summaryHit !== undefined ? [part(` · ${formatPercent(options.summaryHit, 1)}`, "muted")] : []),
          ...(lossIndexes.length > 0
            ? [part(` · ${lossIndexes.length} ${lossIndexes.length === 1 ? "miss" : "misses"}`, "warning")]
            : []),
        ],
        width,
      ),
    ),
  )
  lines.push(...chart.lines)
  const middle = Math.floor(series.length / 2)
  lines.push(
    ...chartAxis(
      chart.layout,
      [
        { index: 0, text: "#1" },
        ...(series.length > 2 ? [{ index: middle, text: `#${middle + 1}` }] : []),
        { index: series.length - 1, text: `#${series.length}` },
      ],
      width,
    ),
  )
  lines.push(
    ...packParts(
      [legendItem("hit rate", "accent"), ...(lossIndexes.length > 0 ? [lossLegendItem()] : [])],
      width,
    ),
  )
  return lines
}

export function cacheLines(
  data: {
    drops: readonly CacheDropRow[]
    evidence: readonly TtlEvidenceRow[]
    gap?: GapReport | undefined
    models?: readonly CacheModelRow[] | undefined
    summary?: CacheStats | undefined
    series?: readonly CacheSeriesPoint[] | undefined
  },
  width: number,
): PanelLine[] {
  const lines: PanelLine[] = []
  const push = (text: string, tone: PanelTone = "base"): void => {
    lines.push({ text: truncate(text, width), tone })
  }
  lines.push({ text: truncate("cache", width), tone: HEADER_TONE })

  if (data.summary !== undefined) {
    const summary = data.summary
    const fresh = Math.max(0, summary.prompt - summary.cached - summary.cacheWrite)
    lines.push(
      richLine(
        truncateRich(
          [part(formatPercent(summary.hit, 1), hitTone(summary.hit)), part(" cache hit", "muted")],
          width,
        ),
      ),
    )
    lines.push(richLine(stackedBar(
      [
        { value: summary.cached, tone: "success" },
        { value: fresh, tone: "accent" },
        { value: summary.cacheWrite, tone: "muted" },
      ],
      Math.max(8, Math.min(48, width - 2)),
      { track: summary.prompt <= 0 },
    )))
    lines.push(
      ...packParts(
        [
          legendItem(`cached ${formatTokens(summary.cached)}`, "success"),
          legendItem(`fresh ${formatTokens(fresh)}`, "accent"),
          legendItem(`write ${formatTokens(summary.cacheWrite)}`, "muted"),
        ],
        width,
      ),
    )
    const stats: PanelPart[][] = [
      stat("prompt", formatTokens(summary.prompt)),
      stat("steps", formatCount(summary.steps)),
    ]
    if (summary.hitP50 !== undefined) stats.push(stat("hit p50", formatPercent(summary.hitP50)))
    lines.push(...packParts(stats, width))
  }

  if (data.series !== undefined && data.series.length > 1) {
    const chart = cacheChartLines(data.series, width, { summaryHit: data.summary?.hit })
    if (chart.length > 0) lines.push({ text: "", tone: "muted" }, ...chart)
  }

  const total = data.drops.reduce((sum, drop) => sum + drop.tokens, 0)
  lines.push({ text: "", tone: "muted" })
  lines.push({ text: truncate("reuse losses", width), tone: HEADER_TONE })
  push(`${count(data.drops.length, "event")} · ${formatTokens(total)} tokens`, total > 0 ? "warning" : "muted")
  if (data.drops.length === 0) push("  none: prompt cache held through every gap", "muted")
  for (const reason of ["expired", "compaction", "unknown"] as const) {
    const group = data.drops.filter((drop) => drop.reason === reason)
    if (group.length === 0) continue
    const tokens = group.reduce((sum, drop) => sum + drop.tokens, 0)
    const share = total > 0 ? tokens / total : undefined
    const prefix = `  ${padCell(reason, 11)}${formatCount(group.length)} · ${formatTokens(tokens)}`
    const barWidth = width - prefix.length - 8
    if (barWidth >= 4) {
      const tone: PanelTone = reason === "expired" ? "warning" : reason === "compaction" ? "accent" : "muted"
      lines.push(
        richLine(
          truncateRich(
            [
              part(`  ${padCell(reason, 11)}`, reason === "expired" ? "warning" : "muted"),
              part(`${formatCount(group.length)} · ${formatTokens(tokens)} `, reason === "expired" ? "warning" : "base"),
              ...meterBar(share, barWidth, tone),
              part(` ${formatPercent(share, 1)}`, "muted"),
            ],
            width,
          ),
        ),
      )
    } else {
      push(`${prefix}  ${formatPercent(share, 1)}`, reason === "expired" ? "warning" : "muted")
    }
  }

  if (data.models !== undefined && data.models.length > 0) {
    lines.push({ text: "", tone: "muted" })
    push("reuse by model", HEADER_TONE)
    lines.push(
      ...richTable(
        data.models.slice(0, 10),
        [
          { header: "model", width: 12, max: 30, cell: (row, column) => modelCell(row.usage.modelID, row.usage.variant, column) },
          { header: "steps", width: 6, align: "right", cell: (row) => formatCount(row.cache.steps) },
          { header: "prompt", width: 7, max: 10, align: "right", cell: (row) => formatTokens(row.cache.prompt) },
          { header: "cached", width: 7, max: 10, align: "right", cell: (row) => formatTokens(row.cache.cached) },
          { header: "write", width: 6, max: 8, align: "right", priority: 1, cell: (row) => formatTokens(row.cache.cacheWrite) },
          { header: "hit", width: 12, max: 15, align: "right", priority: 2, cell: (row, column) => hitBarCell(row.cache.hit, column) },
          { header: "hit p50", width: 7, max: 9, align: "right", priority: 3, cell: (row) => formatPercent(row.cache.hitP50) },
        ],
        width,
        {
          row: (row) => ({
            kind: "model",
            value: row.usage.modelID,
            ...(row.usage.variant !== undefined ? { variant: row.usage.variant } : {}),
          }),
        },
      ),
    )
  }

  if (data.gap !== undefined && data.gap.samples > 0) {
    lines.push({ text: "", tone: "muted" })
    push("cache survival against idle time", HEADER_TONE)
    const buckets = data.gap.buckets.filter((bucket) => bucket.samples > 0)
    lines.push(
      ...richTable(
        buckets,
        [
          { header: "gap", width: 8, max: 12, cell: (bucket) => bucket.label },
          { header: "pairs", width: 6, align: "right", cell: (bucket) => formatCount(bucket.samples) },
          { header: "kept", width: 12, max: 15, align: "right", cell: (bucket, column) => keptBarCell(bucket.retainedRatio, column) },
          { header: "drops", width: 7, align: "right", cell: (bucket) => formatCount(bucket.drops) },
          { header: "lost", width: 8, align: "right", cell: (bucket) => formatTokens(bucket.lostTokens) },
        ],
        width,
        { tone: (bucket) => (bucket.drops > 0 ? "warning" : "base") },
      ),
    )
    if (data.gap.providers.length > 1) {
      lines.push({ text: "", tone: "muted" })
      push("reuse kept, by provider", HEADER_TONE)
      lines.push(
        ...richTable(
          data.gap.providers.slice(0, 8),
          [
            { header: "provider", width: 12, max: 30, cell: (row) => row.provider },
            { header: "pairs", width: 6, align: "right", cell: (row) => formatCount(row.samples) },
            { header: "kept", width: 12, max: 15, align: "right", cell: (row, column) => keptBarCell(row.retainedRatio, column) },
            { header: "lost", width: 8, align: "right", cell: (row) => formatTokens(row.lostTokens) },
          ],
          width,
        ),
      )
    }
  }

  lines.push({ text: "", tone: "muted" })
  push("observed cache TTL bounds", HEADER_TONE)
  if (data.evidence.length === 0) {
    push("  no comparable step pairs yet", "muted")
  } else {
    const evidence = fitTable<TtlEvidenceRow>(
      [
        { header: "model", width: 12, max: 44, cell: (row) => `${row.providerID}/${row.modelID}` },
        { header: "hits up to", width: 10, align: "right", cell: (row) => formatGap(row.maxHitGapMs) },
        { header: `drops from`, width: 10, align: "right", cell: (row) => formatGap(row.minDropGapMs) },
        { header: "samples", width: 7, align: "right", priority: 1, cell: (row) => formatCount(row.samples) },
      ],
      width,
    )
    if (evidence.length > 0) {
      lines.push({ text: formatTableRow(evidence.map((column) => column.header), evidence.map((column) => column.width), evidence.map((column) => column.align)), tone: "muted" })
      for (const row of data.evidence.slice(0, 10)) {
        lines.push({
          text: formatTableRow(
            evidence.map((column) => column.cell(row)),
            evidence.map((column) => column.width),
            evidence.map((column) => column.align),
          ),
          tone: "base",
        })
      }
    }
  }

  if (data.drops.length > 0) {
    lines.push({ text: "", tone: "muted" })
    push("recent losses", HEADER_TONE)
    lines.push(
      ...richTable(
        [...data.drops].sort((left, right) => right.at - left.at).slice(0, 8),
        [
          { header: "when", width: 8, cell: (drop) => new Date(drop.at).toLocaleTimeString("en-GB") },
          { header: "provider/model", width: 14, max: 40, cell: (drop) => `${drop.providerID ?? ""}/${drop.modelID ?? ""}` },
          { header: "tokens", width: 7, align: "right", cell: (drop) => `−${formatTokens(drop.tokens)}` },
          { header: "idle", width: 8, max: 12, priority: 1, cell: (drop) => `${formatGap(drop.gapMs)}` },
          {
            header: "reason",
            width: 14,
            max: 18,
            cell: (drop) => {
              const reasonTone: PanelTone = drop.reason === "expired" ? "warning" : "muted"
              const parts = [part(`${LOSS_MARK} `, "warning"), part(drop.reason, reasonTone)]
              return { text: textOf(parts), parts }
            },
          },
        ],
        width,
        {
          tone: (drop) => (drop.reason === "expired" ? "warning" : "base"),
        },
      ),
    )
  }
  return lines
}

// ---------------------------------------------------------------------------
// Periods
// ---------------------------------------------------------------------------

export function periodLines(
  rows: readonly PeriodRow[],
  width: number,
  granularity: PeriodGranularity,
  limit = 40,
  estimates = true,
  totalSessions?: number,
): PanelLine[] {
  const lines: PanelLine[] = []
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
  lines.push(
    richLine(
      truncateRich(
        [
          part("periods", HEADER_TONE),
          part(
            ` · ${granularityLabel(granularity)} · ${count(rows.length, "period")} · ${count(totals.steps, "step")} · hit ${formatPercent(overall.hit)}`,
            "muted",
          ),
        ],
        width,
      ),
    ),
  )

  const ordered = [...rows].sort((left, right) => left.at - right.at)
  if (ordered.length > 1) {
    const columns: ChartColumn[] = ordered.map((row) => {
      const buckets = usageBuckets(row.usage)
      const fresh = Math.max(0, buckets.input - buckets.cacheWrite)
      return {
        total: Math.max(0, buckets.prompt),
        segments: [
          { value: buckets.cached, tone: "success" as PanelTone },
          { value: fresh, tone: "accent" as PanelTone },
          { value: buckets.cacheWrite, tone: "muted" as PanelTone },
        ],
      }
    })
    const chart = chartColumns(columns, { width, height: 3 })
    lines.push(
      richLine(
        truncateRich(
          [
            part("tokens per period", HEADER_TONE),
            part(" · cached / fresh / write", "muted"),
          ],
          width,
        ),
      ),
    )
    if (chart.lines.length > 0) {
      lines.push(...chart.lines)
      const middle = Math.floor(ordered.length / 2)
      lines.push(
        ...chartAxis(
          chart.layout,
          [
            { index: 0, text: ordered[0]!.label },
            ...(ordered.length > 2 ? [{ index: middle, text: ordered[middle]!.label }] : []),
            { index: ordered.length - 1, text: ordered[ordered.length - 1]!.label },
          ],
          width,
        ),
      )
      lines.push(
        ...packParts(
          [legendItem("cached", "success"), legendItem("fresh", "accent"), legendItem("write", "muted")],
          width,
        ),
      )
    }
  }

  type PeriodDisplay = {
    key: string
    label: string
    steps: number
    sessions: number
    buckets: UsageBuckets
    cost: string
  }
  const share = (prompt: number): number | undefined => (overall.prompt > 0 ? prompt / overall.prompt : undefined)
  const columns = fitRichTable<PeriodDisplay>(
    [
      { header: "period", width: 10, max: 24, cell: (row) => row.label },
      { header: "steps", width: 6, align: "right", cell: (row) => formatCount(row.steps) },
      { header: "sess", width: 6, align: "right", priority: 5, cell: (row) => formatCount(row.sessions) },
      { header: "prompt", width: 7, max: 10, align: "right", priority: 1, cell: (row) => formatTokens(row.buckets.prompt) },
      { header: "cached", width: 7, max: 10, align: "right", priority: 2, cell: (row) => formatTokens(row.buckets.cached) },
      {
        header: "hit",
        width: 12,
        max: 15,
        align: "right",
        priority: 3,
        cell: (row, column) => hitBarCell(row.buckets.hit, column),
      },
      { header: "out", width: 7, max: 9, align: "right", priority: 4, cell: (row) => formatTokens(row.buckets.output) },
      { header: "cost", width: 8, max: 9, align: "right", cell: (row) => row.cost },
      {
        header: "share",
        width: 11,
        max: 13,
        align: "right",
        priority: 6,
        cell: (row, column) => {
          const ratio = share(row.buckets.prompt)
          return richTableCell(barCell(ratio, formatPercent(ratio, 0), column, "accent"))
        },
      },
    ],
    width,
  )
  if (columns.length === 0) return [...lines, { text: truncate("no room for a table at this width", width), tone: "muted" }]
  lines.push({
    text: formatTableRow(
      columns.map((column) => column.header),
      columns.map((column) => column.width),
      columns.map((column) => column.align),
    ),
    tone: HEADER_TONE,
  })
  const newest = [...rows].sort((left, right) => right.at - left.at).slice(0, limit)
  for (const row of newest) {
    const display: PeriodDisplay = {
      key: row.key,
      label: row.label,
      steps: row.steps,
      sessions: row.sessions,
      buckets: usageBuckets(row.usage),
      cost: formatSpend(row.usage.cost, estimates ? row.usage.listCost : 0),
    }
    lines.push(
      richLine(richTableRow(columns, display), {
        tone: "base",
        row: { kind: "period", value: row.key },
      }),
    )
  }
  lines.push({ text: "", tone: "muted" })
  const total: PeriodDisplay = {
    key: "total",
    label: "total",
    steps: totals.steps,
    sessions: totalSessions ?? totals.sessions,
    buckets: overall,
    cost: formatSpend(overall.cost, estimates ? overall.listCost : 0),
  }
  lines.push(richLine(richTableRow(columns, total), { tone: HEADER_TONE }))
  if (rows.length === 0) lines.push({ text: truncate("no usage recorded for this range", width), tone: "muted" })
  return lines
}

// ---------------------------------------------------------------------------
// Latency
// ---------------------------------------------------------------------------

export function latencyLines(report: LatencyReport, width: number, groups?: readonly LatencyGroupRow[] | undefined, limit = 12, estimates = true): PanelLine[] {
  const lines: PanelLine[] = []
  lines.push({ text: truncate("latency · p50 / p90 / p99", width), tone: HEADER_TONE })

  const timeMax = Math.max(report.wall.p99 ?? 0, report.stream.p99 ?? 0, report.ttft.p99 ?? 0, 0)
  const rateMax = Math.max(report.tps.p99 ?? 0, report.requestTps.p99 ?? 0, 0)
  const metricLine = (
    label: string,
    stats: LatencyStats,
    format: (value: number | undefined) => string,
    max: number,
    tone: PanelTone,
    countValue?: number,
  ): PanelLine[] => {
    if (stats.p50 === undefined) {
      const missing = countValue === undefined ? "–" : `– · n ${formatCount(countValue)}`
      return [richLine([part(padCell(label, 7), "base"), part(missing, "muted")])]
    }
    const values = `p50 ${format(stats.p50)} · p90 ${format(stats.p90)} · p99 ${format(stats.p99)}${
      countValue === undefined ? "" : ` · n ${formatCount(countValue)}`
    }`
    const barWidth = Math.min(20, width - 7 - 2 - values.length - 2)
    if (barWidth >= 6) {
      return [
        richLine(
          truncateRich(
            [
              part(padCell(label, 7), "base"),
              ...rangeBarParts(stats.p50, stats.p90, stats.p99, max, barWidth, tone),
              part(` ${values}`, "muted"),
            ],
            width,
          ),
        ),
      ]
    }
    const plain = `${padCell(label, 7)}${values}`
    if (plain.length <= width) return [{ text: plain, tone: "base" }]
    return packParts([stat(label, values)], width)
  }

  lines.push(...metricLine("wall", report.wall, formatMs, timeMax, "accent", report.wall.count))
  lines.push(...metricLine("stream", report.stream, formatMs, timeMax, "accent"))
  lines.push(...metricLine("ttft", report.ttft, formatMs, timeMax, "accent"))
  lines.push(...metricLine("tps", report.tps, formatTps, rateMax, "success"))
  lines.push(...metricLine("rtps", report.requestTps, formatTps, rateMax, "success"))

  lines.push({ text: "", tone: "muted" })
  lines.push({
    text: truncate("wall = request to completed · stream = request to last chunk", width),
    tone: "muted",
  })
  lines.push({
    text: truncate("ttft = request to first token · tps = first token to last chunk · rtps = request to last chunk", width),
    tone: "muted",
  })
  lines.push({
    text: truncate("bar = p50 → p90 · tail = p90 → p99", width),
    tone: "muted",
  })
  if (report.wall.count === 0) lines.push({ text: truncate("no completed steps for this range", width), tone: "muted" })

  if (groups !== undefined && groups.length > 0) {
    lines.push({ text: "", tone: "muted" })
    lines.push({ text: truncate("by group", width), tone: HEADER_TONE })
    const maxWall = Math.max(0, ...groups.map((row) => row.wall.p99 ?? 0))
    const shown = groups.slice(0, limit)
    const fitted = fitRichTable<LatencyGroupRow>(
      [
        { header: "group", width: 8, max: 32, cell: (row) => row.label },
        { header: "n", width: 4, align: "right", cell: (row) => formatCount(row.count) },
        {
          header: "wall band",
          width: 10,
          max: 12,
          priority: 2,
          cell: (row) => {
            const parts = rangeBarParts(row.wall.p50, row.wall.p90, row.wall.p99, maxWall, 10, "accent")
            return { text: textOf(parts), parts }
          },
        },
        { header: "wall p50", width: 8, align: "right", cell: (row) => formatMs(row.wall.p50) },
        { header: "wall p90", width: 8, max: 9, align: "right", priority: 1, cell: (row) => formatMs(row.wall.p90) },
        { header: "stream", width: 6, max: 9, align: "right", priority: 3, cell: (row) => formatMs(row.stream.p50) },
        { header: "tps p50", width: 8, max: 9, align: "right", cell: (row) => formatTps(row.tps.p50) },
        { header: "tps p90", width: 8, max: 9, align: "right", priority: 4, cell: (row) => formatTps(row.tps.p90) },
        { header: "ttft p50", width: 8, max: 9, align: "right", priority: 5, cell: (row) => formatMs(row.ttft.p50) },
        { header: "cost", width: 8, max: 9, align: "right", cell: (row) => formatSpend(row.usage.cost, estimates ? row.usage.listCost : 0) },
      ],
      width,
    )
    if (fitted.length > 0) {
      lines.push({
        text: formatTableRow(
          fitted.map((column) => column.header),
          fitted.map((column) => column.width),
          fitted.map((column) => column.align),
        ),
        tone: "muted",
      })
      for (const row of shown) {
        const thin = row.count < 5
        lines.push(
          richLine(richTableRow(fitted, row), {
            tone: thin ? "muted" : "base",
            row: { kind: "model", value: row.key },
          }),
        )
      }
    }
    lines.push({ text: truncate("n < 5 is dimmed: too few samples to compare", width), tone: "muted" })
  }
  return lines
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

export function sessionsLines(
  rows: readonly SessionUsage[],
  width: number,
  options?: {
    limit?: number | undefined
    estimates?: boolean | undefined
    rollup?: { subagentSteps: number; subagentCost: number; subagentListCost?: number | undefined } | undefined
  },
): PanelLine[] {
  const limit = options?.limit ?? 20
  const estimates = options?.estimates !== false
  const totalTokens = rows.reduce((sum, row) => sum + billedTokens(row), 0)
  type SessionView = {
    title: string
    steps: string
    prompt: string
    cached: string
    hit: number | undefined
    hitText: string
    output: string
    cost: string
    share: number | undefined
    shareText: string
  }
  const viewOf = (row: SessionUsage, child: boolean): SessionView => {
    const buckets = usageBuckets(row)
    const tokens = billedTokens(row)
    const share = totalTokens > 0 ? tokens / totalTokens : undefined
    return {
      title: `${child ? "↳ " : ""}${row.title ?? row.sessionID}`,
      steps: formatCount(buckets.steps),
      prompt: formatTokens(buckets.prompt),
      cached: formatTokens(buckets.cached),
      hit: buckets.hit,
      hitText: formatPercent(buckets.hit),
      output: formatTokens(buckets.output),
      cost: formatSpend(buckets.cost, estimates ? buckets.listCost : 0),
      share,
      shareText: formatPercent(share, 0),
    }
  }
  const columns = fitRichTable<SessionView>(
    [
      { header: "title", width: 10, max: 48, cell: (row) => row.title },
      { header: "steps", width: 6, align: "right", cell: (row) => row.steps },
      { header: "prompt", width: 7, max: 10, align: "right", priority: 1, cell: (row) => row.prompt },
      { header: "cached", width: 7, max: 10, align: "right", priority: 2, cell: (row) => row.cached },
      {
        header: "hit",
        width: 12,
        max: 15,
        align: "right",
        priority: 3,
        cell: (row, column) => hitBarCell(row.hit, column),
      },
      { header: "out", width: 7, max: 9, align: "right", priority: 4, cell: (row) => row.output },
      // The cost is the one column a narrow panel must keep: the list is a
      // spend report before it is a token report.
      { header: "cost", width: 8, max: 9, align: "right", cell: (row) => row.cost },
      {
        header: "share",
        width: 11,
        max: 13,
        align: "right",
        priority: 5,
        cell: (row, column) => shareBarCell(row.share, column),
      },
    ],
    width,
  )
  const lines: PanelLine[] = []
  if (columns.length === 0) return [{ text: truncate("no room for a table at this width", width), tone: "muted" }]
  lines.push({
    text: formatTableRow(
      columns.map((column) => column.header),
      columns.map((column) => column.width),
      columns.map((column) => column.align),
    ),
    tone: HEADER_TONE,
  })
  const byID = new Map(rows.map((row) => [row.sessionID, row]))
  const ordered = rows.filter((row) => row.parentID === undefined || !byID.has(row.parentID))
  const children = rows.filter((row) => row.parentID !== undefined && byID.has(row.parentID))
  const orderedAll = [...ordered, ...children]

  for (const row of orderedAll.slice(0, limit)) {
    const child = row.parentID !== undefined && byID.has(row.parentID)
    const view = viewOf(row, child)
    lines.push(
      richLine(richTableRow(columns, view), {
        tone: child ? "muted" : "base",
        row: { kind: "session", value: row.sessionID },
      }),
    )
    const details = [
      row.directory ?? "",
      row.models.length > 1 ? count(row.models.length, "model") : "",
      (row.otherCost ?? 0) > 0 ? `other ${formatCost(row.otherCost!)}` : "",
    ]
      .filter((partText) => partText !== "")
      .join(" · ")
    lines.push({ text: truncate(`${" ".repeat(child ? 2 : 0)}  ${details}`, width), tone: "muted" })
  }
  if (options?.rollup !== undefined && options.rollup.subagentSteps > 0) {
    const share = rows.reduce((sum, row) => sum + row.steps, 0)
    lines.push({ text: "", tone: "muted" })
    lines.push({
      text: truncate(
        `subagents ${formatCount(options.rollup.subagentSteps)} steps (${formatPercent(share > 0 ? options.rollup.subagentSteps / share : undefined)}) · ${formatSpend(
          options.rollup.subagentCost,
          estimates ? (options.rollup.subagentListCost ?? 0) : 0,
        )}`,
        width,
      ),
      tone: "muted",
    })
  }
  if (rows.length > limit) lines.push({ text: truncate(`… ${count(rows.length - limit, "more session")} · narrow the range`, width), tone: "muted" })
  if (rows.length === 0) lines.push({ text: truncate("no sessions recorded for this range", width), tone: "muted" })
  return lines
}

// ---------------------------------------------------------------------------
// Database
// ---------------------------------------------------------------------------

/** The database view: where it lives, what it holds, and the two cleanups. */
export function dbLines(data: { info: DbInfo; busy?: boolean | undefined; now: number; estimates?: boolean | undefined }, width: number): PanelLine[] {
  const lines: PanelLine[] = []
  const size = (bytes: number) => `${(bytes / 1_048_576).toFixed(1)} MB`
  lines.push({ text: truncate(data.info.path, width), tone: "base" })
  lines.push({
    text: truncate(
      `${size(data.info.bytes)}${data.info.walBytes === undefined ? "" : ` + ${size(data.info.walBytes)} wal`} · schema v${data.info.schemaVersion}`,
      width,
    ),
    tone: "muted",
  })
  lines.push({ text: "", tone: "muted" })
  lines.push({ text: "what it holds", tone: HEADER_TONE })
  const tableWidth = Math.max(12, ...data.info.tables.map((table) => table.name.length + 1))
  for (const table of data.info.tables) {
    lines.push({
      text: truncate(`  ${padCell(table.name, tableWidth)}${formatCount(table.rows)} rows`, width),
      tone: table.rows === 0 ? "muted" : "base",
    })
  }
  lines.push({
    text: truncate(
      `  window      ${data.info.firstAt === undefined ? "–" : new Date(data.info.firstAt).toLocaleDateString("en-GB")} → ${
        data.info.lastAt === undefined ? "–" : new Date(data.info.lastAt).toLocaleDateString("en-GB")
      }`,
      width,
    ),
    tone: "muted",
  })

  lines.push({ text: "", tone: "muted" })
  lines.push({ text: "actions", tone: HEADER_TONE })
  // Every action is a selectable row in the TUI and a button with the same
  // meaning in the Desktop. Keys are shortcuts only; Enter/click always works.
  lines.push({
    text: truncate("  ↑↓ pick an action · enter runs it (asks first) · e/i/v are shortcuts", width),
    tone: "muted",
    hint: true,
  })
  const widths = [9, 11, 10]
  lines.push({ text: formatTableRow(["prune", "removes", "older than"], widths, ["left", "right", "left"]), tone: "muted" })
  for (const option of data.info.removable) {
    const before = new Date(data.now - option.days * 24 * 60 * 60 * 1000).toLocaleDateString("en-GB")
    lines.push({
      text: formatTableRow([`${option.days} days`, `${formatCount(option.steps)} steps`, before], widths, ["left", "right", "left"]),
      tone: option.steps === 0 ? "muted" : "base",
      row: { kind: "prune", value: String(option.days) },
    })
  }
  const priceDetail =
    data.estimates === false
      ? "list-price estimates are off"
      : data.info.schemaVersion < 10
        ? "recorder must upgrade this database first"
        : data.info.unpriced === 0
          ? "every $0 step has a price"
          : `${formatCount(data.info.unpriced)} $0 steps without a known price`
  lines.push({
    text: truncate(`  backfill list-price estimates · ${priceDetail}`, width),
    tone: data.estimates !== false && data.info.unpriced > 0 ? "base" : "muted",
    row: { kind: "backfill", value: "prices" },
  })
  lines.push({
    text: truncate("  backfill from OpenCode database · agents, prompt and tool sizes, no content", width),
    tone: "base",
    row: { kind: "backfillHost", value: "host" },
  })
  lines.push({
    text: truncate("  compact database · rewrite the file to reclaim deleted space", width),
    tone: "base",
    row: { kind: "vacuum", value: "compact" },
  })
  const steps = data.info.tables.find((table) => table.name === "steps")?.rows ?? 0
  const sessions = data.info.tables.find((table) => table.name === "sessions")?.rows ?? 0
  lines.push({
    text: truncate(`  wipe everything · ${formatCount(steps)} steps · ${formatCount(sessions)} sessions · cannot be undone`, width),
    tone: steps === 0 && sessions === 0 ? "muted" : "warning",
    row: { kind: "wipe", value: "all" },
  })
  if (data.busy === true) {
    lines.push({ text: "", tone: "muted" })
    lines.push({ text: truncate("the recorder is writing: try compacting again in a moment", width), tone: "warning" })
  }
  return lines
}

// ---------------------------------------------------------------------------
// Turns
// ---------------------------------------------------------------------------

export type LineFormatOptions = {
  labels?: Partial<LineLabels> | undefined
  fields?: Partial<LineFields> | undefined
  turnTotals?: TurnTotalsView | undefined
  /** `false` hides list-price estimates everywhere this line is rendered. */
  estimates?: boolean | undefined
}

/** The line's own view of a recorded turn, so both render identically. */
export function turnStats(turn: TurnUsage): TurnStats {
  return {
    endAt: turn.endAt,
    startAt: turn.promptAt ?? turn.endAt,
    promptAt: turn.promptAt,
    promptGapMs: turn.promptGapMs,
    providerID: turn.providerID,
    modelID: turn.modelID,
    variant: turn.variant,
    providerChanged: turn.providerChanged,
    modelChanged: turn.modelChanged,
    totals: turn.totals,
    latest: turn.latest,
    session: undefined,
    drops: turn.drops.map((drop) => ({ messageID: drop.messageID, tokens: drop.tokens, prevCached: 0, gapMs: drop.gapMs })),
    cacheDropTokens: turn.drops.reduce((sum, drop) => sum + drop.tokens, 0),
    cacheExpired: turn.drops.length > 0,
    steps: turn.steps,
  }
}

/**
 * A budget form of the turn line for a panel too narrow for the live line.
 * It always keeps the money and the identity, then adds the token volumes
 * while they fit. `turnsLines` uses the full line whenever it fits, so this
 * only changes the rows that would otherwise have their tail cut off.
 */
export function compactTurnLine(stats: TurnStats, width: number, options?: LineFormatOptions): string {
  const labels = { ...DEFAULT_LABELS, ...options?.labels }
  const fields = { ...DEFAULT_FIELDS, ...options?.fields }
  const estimates = options?.estimates !== false
  const headParts: string[] = []
  if (fields.clock && stats.endAt !== undefined) headParts.push(formatClock(stats.endAt))
  if (stats.providerID !== undefined) {
    let identity = stats.providerID
    if (fields.model && stats.modelID !== undefined) identity += `/${stats.modelID}`
    if (fields.variant && stats.variant) identity += ` ${stats.variant}`
    headParts.push(identity)
  }
  let head = headParts.join(" ")
  const totals = options?.turnTotals === "sum" ? stats.totals : stats.latest
  const display = displayTotals(totals)
  const money = fields.cost ? formatMoney(stats.totals.cost, estimates ? stats.totals.listCost : 0, labels.estimate) : undefined
  const cost = money === undefined ? undefined : `${labels.cost} ${money}`.trim()
  const warning =
    fields.cacheExpiry && stats.cacheExpired
      ? `⚠ ${labels.cacheExpired} (−${formatTokens(stats.cacheDropTokens)}${stats.drops.length > 1 ? ` ×${stats.drops.length}` : ""})`
      : undefined
  // Money and the cache warning are the facts that must survive; the tokens
  // are added only while the line still fits.
  let suffix = [warning, cost].filter((part): part is string => part !== undefined).join(" · ")
  if (suffix !== "" && suffix.length + 3 > width) suffix = cost ?? suffix
  head = truncate(head, Math.max(0, width - (suffix === "" ? 0 : suffix.length + 3)))
  if (!fields.turn || stats.totals.steps === 0) return [head, suffix].filter((part) => part !== "").join(" · ")
  const input =
    display.prompt === display.input
      ? `${labels.input} ${formatTokens(display.input)}`
      : `${labels.input} ${formatTokens(display.input)} (${formatTokens(display.prompt)})`
  const volumes = [
    input,
    `${labels.cached} ${formatTokens(display.cached)}`,
    `${labels.output} ${formatTokens(display.output)}`,
    ...(fields.reasoning ? [`${labels.reasoning} ${formatTokens(display.reasoning)}`] : []),
  ]
  let numbers = ""
  for (const volume of volumes) {
    const next = numbers === "" ? volume : `${numbers}, ${volume}`
    if ([head, next, suffix].filter((part) => part !== "").join(" · ").length > width) break
    numbers = next
  }
  return [head, numbers, suffix].filter((part) => part !== "").join(" · ")
}

/**
 * Per-prompt history: one line per finished turn, rendered by the same
 * formatter as the live line (without the session segment, which would repeat
 * the same totals on every row). A narrow panel uses `compactTurnLine` rather
 * than cutting the money off the end of the line.
 */
/**
 * Chart block for the turns view and the Session insights panel: one stacked
 * column per finished turn (cached/fresh/write) with the shared loss marker.
 */
export function turnsChartLines(rows: readonly TurnUsage[], width: number): PanelLine[] {
  if (rows.length < 2) return []
  const ordered = [...rows].sort(
    (left, right) => (left.endAt ?? left.promptAt ?? 0) - (right.endAt ?? right.promptAt ?? 0),
  )
  const losses = ordered
    .map((turn, index) => (turn.drops.length > 0 ? index : -1))
    .filter((index) => index >= 0)
  const columns: ChartColumn[] = ordered.map((turn) => {
    const display = displayTotals(turn.totals)
    const fresh = Math.max(0, display.prompt - display.cached - display.cacheWrite)
    return {
      total: Math.max(0, display.prompt),
      segments: [
        { value: display.cached, tone: "success" as PanelTone },
        { value: fresh, tone: "accent" as PanelTone },
        { value: display.cacheWrite, tone: "muted" as PanelTone },
      ],
    }
  })
  const chart = chartColumns(columns, { width, height: 3, losses })
  if (chart.lines.length === 0) return []
  const lines: PanelLine[] = [
    { text: "", tone: "muted" },
    richLine(
      truncateRich(
        [
          part("tokens per turn", HEADER_TONE),
          part(` · ${count(rows.length, "turn")}`, "muted"),
          ...(losses.length > 0
            ? [part(` · ${losses.length} ${losses.length === 1 ? "cache loss" : "cache losses"}`, "warning")]
            : []),
        ],
        width,
      ),
    ),
    ...chart.lines,
  ]
  const middle = Math.floor(ordered.length / 2)
  lines.push(
    ...chartAxis(
      chart.layout,
      [
        { index: 0, text: "#1" },
        ...(ordered.length > 2 ? [{ index: middle, text: `#${middle + 1}` }] : []),
        { index: ordered.length - 1, text: `#${ordered.length}` },
      ],
      width,
    ),
  )
  lines.push(
    ...packParts(
      [
        legendItem("cached", "success"),
        legendItem("fresh", "accent"),
        legendItem("write", "muted"),
        ...(losses.length > 0 ? [lossLegendItem()] : []),
      ],
      width,
    ),
  )
  return lines
}

/**
 * Full turns view: a compact aggregate summary, the per-turn chart and the
 * history cards. Used by Usage insights (TUI and Desktop) and `/usage-insights
 * turns`; the Session insights panel builds its session summary and history with
 * the same helpers.
 */
export function turnsViewLines(
  rows: readonly TurnUsage[],
  width: number,
  options?: LineFormatOptions & { sessionTitles?: Map<string, string> | undefined },
): PanelLine[] {
  const losses = rows.filter((turn) => turn.drops.length > 0).length
  const lines: PanelLine[] = []
  if (rows.length === 0) {
    lines.push({ text: truncate("no finished turns for this range", width), tone: "muted" })
    return lines
  }
  lines.push(
    richLine(
      truncateRich(
        [
          part("turns", HEADER_TONE),
          part(` · ${count(rows.length, "turn")} · newest first`, "muted"),
          ...(losses > 0 ? [part(` · ${losses} with a cache loss`, "warning")] : []),
        ],
        width,
      ),
    ),
  )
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
  const aggregate: Overview = {
    ...totals,
    sessions: 0,
    prompts: 0,
    firstAt: undefined,
    lastAt: undefined,
    cacheHitRatio: undefined,
    tps: undefined,
    requestTps: undefined,
    ttft: undefined,
  }
  pushScope(lines, aggregate, "session", width, options?.estimates !== false)
  lines.push(...turnsChartLines(rows, width))
  lines.push({ text: "", tone: "muted" })
  lines.push(...turnsLines(rows.slice(0, 60), width, { ...options, intro: false }))
  return lines
}

/**
 * Per-prompt history: each turn is the live-line row (without the repeated
 * session segment) followed by its graphical rate/hit row. A narrow panel uses
 * `compactTurnLine` rather than cutting the money off the end.
 */
export function turnsLines(
  rows: readonly TurnUsage[],
  width: number,
  options?: LineFormatOptions & { sessionTitles?: Map<string, string> | undefined; intro?: boolean | undefined },
): PanelLine[] {
  const lines: PanelLine[] = []
  const warning = rows.filter((turn) => turn.drops.length > 0).length
  if (options?.intro !== false) {
    lines.push({
      text: truncate(
        `${count(rows.length, "turn")} · newest first${warning > 0 ? ` · ${count(warning, "turn")} with a cache loss` : ""}`,
        width,
      ),
      tone: "muted",
    })
  }
  const showSession = options?.sessionTitles !== undefined
  for (const turn of rows) {
    const stats = turnStats(turn)
    const line = formatLine(stats, {
      ...options,
      fields: { ...options?.fields, session: false },
    })
    const title = showSession ? `${truncate(options!.sessionTitles!.get(turn.sessionID) ?? turn.sessionID, 18)}  ` : ""
    const available = Math.max(0, width - title.length)
    const text = `${title}${line.length <= available ? line : compactTurnLine(stats, available, { ...options, fields: { ...options?.fields, session: false } })}`
    lines.push({
      text: truncate(text, width),
      tone: turn.drops.length > 0 || turn.providerChanged ? "warning" : "base",
      row: { kind: "turn", value: turn.sessionID },
    })
    const display = displayTotals(options?.turnTotals === "sum" ? turn.totals : turn.latest)
    const hit = display.prompt > 0 ? display.cached / display.prompt : undefined
    const barWidth = Math.min(10, Math.max(4, width - 22))
    const items: PanelPart[][] = [
      [part("hit ", "muted"), ...meterBar(hit, barWidth, hitTone(hit)), part(` ${formatPercent(hit)}`, hitTone(hit))],
    ]
    if (turn.tps !== undefined) items.push([part(`${formatRateValue(turn.tps)} tps`, "muted")])
    if (turn.requestTps !== undefined) items.push([part(`${formatRateValue(turn.requestTps)} rtps`, "muted")])
    if (turn.ttft !== undefined) items.push([part(`${formatMs(turn.ttft)} ttft`, "muted")])
    if (turn.drops.length > 0) items.push(lossLegendItem())
    lines.push(...packParts(items, Math.max(12, width - 2), { firstIndent: "  ", indent: "  " }))
  }
  if (rows.length === 0) lines.push({ text: truncate("no finished turns for this range", width), tone: "muted" })
  return lines
}

/**
 * The accumulated usage of one session for the Session insights summary. It uses
 * the same composition bar and complete stats as the Overview, so the numbers
 * reconcile with the live line and the header badge.
 */
export function sessionSummaryLines(
  usage: Overview,
  budget = 34,
  estimates = true,
  turns?: readonly TurnUsage[],
): PanelLine[] {
  const lines: PanelLine[] = [{ text: truncate("session", budget), tone: HEADER_TONE }]
  pushScope(lines, usage, "session", budget, estimates)
  if (turns !== undefined && turns.length > 0) {
    const losses = turns.filter((turn) => turn.drops.length > 0).length
    lines.push(
      ...packParts(
        [
          stat("shown turns", formatCount(turns.length)),
          ...(losses > 0 ? [lossLegendItem().map((item) => ({ ...item, text: item.text.replace("cache loss", `${losses} shown ${losses === 1 ? "turn" : "turns"} with a cache loss`) }))] : []),
        ],
        budget,
      ),
    )
  }
  lines.push({ text: "", tone: "muted" })
  return lines
}

/**
 * The Session insights history: compact cards of three text rows plus a
 * composition bar and the shared warning line, keeping the provider/model,
 * steps, duration, Δ, tokens, rates, hit and cost of each turn.
 */
export function turnHistoryLines(rows: readonly TurnUsage[], options?: LineFormatOptions & { budget?: number | undefined }): PanelLine[] {
  const budget = options?.budget ?? 34
  const labels = { ...DEFAULT_LABELS, ...options?.labels }
  const fields = { ...DEFAULT_FIELDS, ...options?.fields }
  const estimates = options?.estimates !== false
  const lines: PanelLine[] = []
  for (const turn of rows) {
    const display = displayTotals(options?.turnTotals === "sum" ? turn.totals : turn.latest)
    const clock = turn.endAt !== undefined ? formatClock(turn.endAt).slice(0, 5) : "--:--"
    const provider = turn.providerID ?? "unknown"
    let identity = provider
    if (fields.model && turn.modelID !== undefined) identity += `/${turn.modelID}`
    if (fields.variant && turn.variant !== undefined && turn.variant !== "") identity += ` ${turn.variant}`
    const changed = [turn.providerChanged ? labels.providerChanged : undefined, turn.modelChanged ? labels.modelChanged : undefined]
      .filter((value): value is string => value !== undefined)

    const headerItems: PanelPart[][] = []
    if (fields.clock) headerItems.push([part(clock, "muted")])
    headerItems.push([part(identity, turn.providerChanged ? "warning" : "base")])
    if (turn.steps > 0 && fields.turn) {
      headerItems.push([part(`${turn.steps} ${turn.steps === 1 ? "step" : "steps"}`, "muted")])
    }
    if (turn.durationMs !== undefined) headerItems.push([part(formatMs(turn.durationMs), "muted")])
    if (fields.cost) {
      const cost = estimates
        ? formatMoney(turn.totals.cost, turn.totals.listCost, labels.estimate) ?? formatCost(turn.totals.cost)
        : formatCost(turn.totals.cost)
      headerItems.push([part(cost, "base")])
    }
    for (const label of changed) headerItems.push([part(label, "warning")])
    lines.push(...packParts(headerItems, budget))

    const hit = display.prompt > 0 ? display.cached / display.prompt : undefined
    const barWidth = Math.min(24, Math.max(3, budget - 12))
    if (barWidth >= 3) {
      lines.push(
        richLine(
          truncateRich(
            [
              part("  ", "muted"),
              ...meterBar(hit, barWidth, hitTone(hit)),
              part(` hit ${formatPercent(hit)}`, hitTone(hit)),
            ],
            budget,
          ),
        ),
      )
    }

    const inputPart: PanelPart[] = [
      part(`${labels.input} `, "muted"),
      part(formatTokens(display.input), "base"),
      ...(display.prompt !== display.input ? [part(` (${formatTokens(display.prompt)})`, "muted")] : []),
    ]
    const tokenItems: PanelPart[][] = [
      inputPart,
      stat(labels.cached, formatTokens(display.cached)),
      ...(display.cacheWrite > 0 ? [stat("write", formatTokens(display.cacheWrite))] : []),
      stat(labels.output, formatTokens(display.output)),
      ...(fields.reasoning && display.reasoning > 0 ? [stat(labels.reasoning, formatTokens(display.reasoning))] : []),
    ]
    lines.push(...packParts(tokenItems, budget, { firstIndent: "  ", indent: "  " }))

    const rateItems: PanelPart[][] = []
    if (turn.tps !== undefined) rateItems.push([part(`${formatRateValue(turn.tps)} tps`, "muted")])
    if (turn.requestTps !== undefined) rateItems.push([part(`${formatRateValue(turn.requestTps)} rtps`, "muted")])
    if (turn.ttft !== undefined) rateItems.push([part(`${formatMs(turn.ttft)} ttft`, "muted")])
    if (turn.promptGapMs !== undefined) rateItems.push([part(`Δ ${formatGap(turn.promptGapMs)}`, "muted")])
    if (rateItems.length > 0) lines.push(...packParts(rateItems, budget, { firstIndent: "  ", indent: "  " }))

    if (fields.cacheExpiry && turn.drops.length > 0) {
      const dropped = turn.drops.reduce((sum, drop) => sum + drop.tokens, 0)
      const gap = turn.drops[0]?.gapMs
      lines.push(
        richLine(
          truncateRich(
            [
              part("  ", "muted"),
              part(
                `⚠ ${labels.cacheExpired} (−${formatTokens(dropped)}${turn.drops.length > 1 ? ` ×${turn.drops.length}` : ""})`,
                "warning",
              ),
              ...(gap !== undefined ? [part(` · ${formatGap(gap)} idle`, "muted")] : []),
            ],
            budget,
          ),
          { tone: "warning" },
        ),
      )
    }
    lines.push({ text: "", tone: "muted" })
  }
  if (rows.length === 0) lines.push({ text: "no finished turns yet", tone: "muted" })
  else if (lines[lines.length - 1]?.text === "") lines.pop()
  return lines
}
