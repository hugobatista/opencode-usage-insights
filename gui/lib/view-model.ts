/**
 * Structured view models rendered natively by the Desktop GUI.
 *
 * The server still returns the same monospace `PanelLine` report for the TUI,
 * the CLI and old clients; when a client asks for `native`, the same query
 * result also fills one of these purely JSON view models. The Desktop composes
 * cards, bars and charts from `@opencode/ui` primitives instead of characters.
 */
import type { PanelRow } from "./panel-data"

export type NativeTone = "base" | "muted" | "accent" | "success" | "warning" | "danger"

export type NativeMetric = {
  label: string
  text: string
  value?: number | undefined
  tone?: NativeTone | undefined
  help?: string | undefined
}

export type NativeSegment = {
  value: number
  tone?: NativeTone | undefined
  /** Hover detail for this segment (tokens and share). */
  help?: string | undefined
}

export type NativeLegend = {
  label: string
  tone?: NativeTone | undefined
  /** Cache loss legend: rendered with the shared `⚠` marker in the warning tone. */
  loss?: boolean | undefined
  /** Hover explanation for the legend item. */
  help?: string | undefined
}

export type NativeChartColumn = {
  label?: string | undefined
  value?: number | undefined
  tone?: NativeTone | undefined
  segments?: readonly NativeSegment[] | undefined
  loss?: boolean | undefined
}

export type NativeAxisLabel = {
  index: number
  text: string
}

export type NativeBand = {
  p50?: number | undefined
  p90?: number | undefined
  p99?: number | undefined
  max: number
  tone?: NativeTone | undefined
}

export type NativeStat = {
  label: string
  text: string
  tone?: NativeTone | undefined
  /** Ratio 0..1 drawn as a rounded meter before the text. */
  meter?: number | undefined
  meterTone?: NativeTone | undefined
  /** Meter width in points; defaults to 34. */
  meterWidth?: number | undefined
  /** Fixed slot width in points so the same stat aligns across rows. */
  width?: number | undefined
  band?: NativeBand | undefined
  help?: string | undefined
}

export type NativeRow = {
  key: string
  title: string
  subtitle?: string | undefined
  /** Category colour for a leading swatch dot. */
  swatch?: NativeTone | undefined
  tone?: NativeTone | undefined
  stats?: readonly NativeStat[] | undefined
  /** Stats split into separate rows (turns use one row for tokens and one for rates). */
  statRows?: readonly (readonly NativeStat[])[] | undefined
  /** Prominent right-aligned stats on the title row (a turn's cost). */
  trailing?: readonly NativeStat[] | undefined
  note?: string | undefined
  noteTone?: NativeTone | undefined
  badge?: string | undefined
  badgeTone?: NativeTone | undefined
  /** Cache-loss rows keep the shared `⚠ cache loss` warning treatment. */
  loss?: boolean | undefined
  /** Hover explanation for the row, when the title alone is not enough. */
  help?: string | undefined
  row?: PanelRow | undefined
}

export type NativePair = {
  label: string
  value: string
  tone?: NativeTone | undefined
  help?: string | undefined
}

export type NativeTableColumn = {
  key: string
  label: string
  align?: "left" | "right" | undefined
  /** Relative width weight shared by the header and every row. */
  grow?: number | undefined
  /** Hide this secondary column when the panel is narrower than this many points. */
  hideBelow?: number | undefined
  /** Hover explanation for the column header (and cells without their own help). */
  help?: string | undefined
}

export type NativeTableCell = {
  text: string
  tone?: NativeTone | undefined
  /** Leading category colour dot. */
  swatch?: NativeTone | undefined
  /** Ratio 0..1 drawn as a rounded meter before the text. */
  meter?: number | undefined
  meterTone?: NativeTone | undefined
  /** Latency band drawn before the text. */
  band?: NativeBand | undefined
  /** Optional warning chip rendered after the text. */
  badge?: string | undefined
  badgeTone?: NativeTone | undefined
  /** Row-specific hover explanation; overrides the column help. */
  help?: string | undefined
}

export type NativeTableRow = {
  key: string
  cells: readonly NativeTableCell[]
  row?: PanelRow | undefined
  tone?: NativeTone | undefined
  note?: string | undefined
  noteTone?: NativeTone | undefined
  emphasis?: boolean | undefined
  help?: string | undefined
}

export type NativeBlock =
  | { kind: "heading"; title: string; caption?: string | undefined; tone?: NativeTone | undefined; help?: string | undefined }
  | { kind: "metrics"; title?: string | undefined; metrics: readonly NativeMetric[]; help?: string | undefined }
  | {
      kind: "composition"
      title?: string | undefined
      ratio?: number | undefined
      ratioText?: string | undefined
      ratioTone?: NativeTone | undefined
      caption?: string | undefined
      segments: readonly NativeSegment[]
      legend?: readonly NativeLegend[] | undefined
      help?: string | undefined
    }
  | {
      kind: "chart"
      title?: string | undefined
      caption?: string | undefined
      columns: readonly NativeChartColumn[]
      max?: number | undefined
      legend?: readonly NativeLegend[] | undefined
      axis?: readonly NativeAxisLabel[] | undefined
      lossCount?: number | undefined
      lossLabel?: string | undefined
      help?: string | undefined
    }
  | {
      kind: "rows"
      title?: string | undefined
      caption?: string | undefined
      badge?: string | undefined
      badgeTone?: NativeTone | undefined
      items: readonly NativeRow[]
      /** Render each item as its own separated card instead of one list card. */
      cards?: boolean | undefined
      empty?: string | undefined
      more?: string | undefined
      help?: string | undefined
    }
  | { kind: "kv"; title?: string | undefined; pairs: readonly NativePair[]; help?: string | undefined }
  | {
      kind: "table"
      title?: string | undefined
      caption?: string | undefined
      badge?: string | undefined
      badgeTone?: NativeTone | undefined
      fields: readonly NativeTableColumn[]
      rows: readonly NativeTableRow[]
      empty?: string | undefined
      more?: string | undefined
      help?: string | undefined
    }
  | { kind: "text"; text: string; tone?: NativeTone | undefined; help?: string | undefined }
  | { kind: "callout"; title?: string | undefined; text: string; tone?: NativeTone | undefined; help?: string | undefined }
  | { kind: "slot"; slot: "fixedContext" }

/** A whole native panel body. `title` is the drill-down header when set. */
export type NativeView = {
  title?: string | undefined
  blocks: readonly NativeBlock[]
}

export const LOSS_BADGE = "⚠ cache loss"

export function nativeTone(tone: string | undefined): NativeTone {
  switch (tone) {
    case "muted":
    case "accent":
    case "success":
    case "warning":
    case "danger":
      return tone
    default:
      return "base"
  }
}

export function lossLegend(label = "cache loss"): NativeLegend {
  return {
    label,
    tone: "warning",
    loss: true,
    help: "cache loss: cached prompt tokens the provider no longer read from the prompt cache",
  }
}

/** Shared hover explanations for the three prompt-token segments. */
export const PROMPT_LEGEND_HELP = {
  cached: "prompt tokens read from the provider prompt cache",
  fresh: "prompt tokens sent fresh (not cached)",
  write: "prompt tokens written into the provider prompt cache",
} as const

export function lossBadge(reason: string): string {
  return `⚠ ${reason}`
}

/** Strip `undefined` optional fields so the RPC payload is plain JSON. */
export function cleanNativeView(view: NativeView): NativeView {
  return JSON.parse(JSON.stringify(view)) as NativeView
}

/** Replace a fixed-context slot block with client-built context blocks. */
export function replaceContextSlot(
  blocks: readonly NativeBlock[],
  replacement: readonly NativeBlock[],
): NativeBlock[] {
  const out: NativeBlock[] = []
  for (const block of blocks) {
    if (block.kind === "slot" && block.slot === "fixedContext") out.push(...replacement)
    else out.push(block)
  }
  return out
}
