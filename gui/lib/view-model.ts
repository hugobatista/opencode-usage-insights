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
}

export type NativeLegend = {
  label: string
  tone?: NativeTone | undefined
  /** Cache loss legend: rendered with the shared `⚠` marker in the warning tone. */
  loss?: boolean | undefined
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
  note?: string | undefined
  noteTone?: NativeTone | undefined
  badge?: string | undefined
  badgeTone?: NativeTone | undefined
  /** Cache-loss rows keep the shared `⚠ cache loss` warning treatment. */
  loss?: boolean | undefined
  row?: PanelRow | undefined
}

export type NativePair = {
  label: string
  value: string
  tone?: NativeTone | undefined
}

export type NativeBlock =
  | { kind: "heading"; title: string; caption?: string | undefined; tone?: NativeTone | undefined }
  | { kind: "metrics"; title?: string | undefined; metrics: readonly NativeMetric[] }
  | {
      kind: "composition"
      title?: string | undefined
      ratio?: number | undefined
      ratioText?: string | undefined
      ratioTone?: NativeTone | undefined
      caption?: string | undefined
      segments: readonly NativeSegment[]
      legend?: readonly NativeLegend[] | undefined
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
    }
  | {
      kind: "rows"
      title?: string | undefined
      caption?: string | undefined
      badge?: string | undefined
      badgeTone?: NativeTone | undefined
      items: readonly NativeRow[]
      empty?: string | undefined
      more?: string | undefined
    }
  | { kind: "kv"; title?: string | undefined; pairs: readonly NativePair[] }
  | { kind: "text"; text: string; tone?: NativeTone | undefined }
  | { kind: "callout"; title?: string | undefined; text: string; tone?: NativeTone | undefined }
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
  return { label, tone: "warning", loss: true }
}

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
