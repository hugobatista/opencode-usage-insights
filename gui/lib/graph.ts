import type { PanelLine, PanelPart, PanelRow, PanelTone } from "./panel-data"

/**
 * Text graphics shared by every view, in the TUI and in OpenCode Desktop.
 *
 * A panel line is monospace text with coloured runs (`parts`). These helpers
 * build the same primitives everywhere — stacked composition bars, mini bars
 * in tables, column charts and the cache-loss marker — so one view cannot
 * drift visually from another.
 */

export const BLOCK_FULL = "█"
export const BLOCK_TRACK = "░"
export const LOSS_MARK = "⚠"
export const LOSS_LEGEND = "⚠ cache loss"
const BLOCKS = "▁▂▃▄▅▆▇█"

/** The threshold where a cache hit reads as healthy (success) rather than warning. */
export const HIT_GOOD = 0.85

export function hitTone(hit: number | undefined): PanelTone {
  if (hit === undefined || !Number.isFinite(hit)) return "muted"
  return hit >= HIT_GOOD ? "success" : "warning"
}

/** Merge adjacent runs with the same tone and drop empty runs. */
export function mergeParts(parts: readonly PanelPart[]): PanelPart[] {
  const out: PanelPart[] = []
  for (const part of parts) {
    if (part.text === "") continue
    const last = out[out.length - 1]
    if (last !== undefined && last.tone === part.tone) last.text += part.text
    else out.push({ text: part.text, ...(part.tone !== undefined ? { tone: part.tone } : {}) })
  }
  return out
}

export function textOf(parts: readonly PanelPart[]): string {
  return parts.map((part) => part.text).join("")
}

/** One rich panel line. `text` is always the concatenation of its parts. */
export function richLine(
  parts: readonly PanelPart[],
  extra?: Omit<PanelLine, "text" | "parts">,
): PanelLine {
  const merged = mergeParts(parts)
  return { text: textOf(merged), ...(merged.length > 0 ? { parts: merged } : {}), ...extra }
}

export function plainLine(text: string, tone: PanelTone = "base", extra?: Omit<PanelLine, "text" | "tone">): PanelLine {
  return { text, tone, ...extra }
}

export function part(text: string, tone?: PanelTone): PanelPart {
  return { text, ...(tone !== undefined ? { tone } : {}) }
}

export function spaces(width: number, tone?: PanelTone): PanelPart {
  return part(" ".repeat(Math.max(0, width)), tone)
}

/** `label` muted and `value` in the requested tone, as one stat item. */
export function stat(label: string, value: string | readonly PanelPart[], valueTone: PanelTone = "base"): PanelPart[] {
  return [part(`${label} `, "muted"), ...(typeof value === "string" ? [part(value, valueTone)] : value)]
}

/** Slice rich parts to a character budget. */
export function sliceParts(parts: readonly PanelPart[], width: number): PanelPart[] {
  const out: PanelPart[] = []
  let left = Math.max(0, width)
  for (const item of parts) {
    if (left <= 0) break
    const text = item.text.slice(0, left)
    if (text === "") continue
    out.push({ ...item, text })
    left -= text.length
  }
  return out
}

/** Truncate rich parts to width, adding `…` in the last run when needed. */
export function truncateRich(parts: readonly PanelPart[], width: number): PanelPart[] {
  const text = textOf(parts)
  if (text.length <= width) return [...parts]
  if (width <= 1) return width === 1 ? [part("…")] : []
  const out = sliceParts(parts, width - 1)
  const tail = out[out.length - 1]
  if (tail !== undefined) tail.text += "…"
  else out.push(part("…"))
  return mergeParts(out)
}

function sliceRichOffset(parts: readonly PanelPart[], offset: number, width: number): PanelPart[] {
  let skip = Math.max(0, offset)
  let left = Math.max(0, width)
  const out: PanelPart[] = []
  for (const item of parts) {
    if (left <= 0) break
    if (skip >= item.text.length) {
      skip -= item.text.length
      continue
    }
    const text = item.text.slice(skip, skip + left)
    skip = 0
    if (text === "") continue
    out.push({ ...item, text })
    left -= text.length
  }
  return mergeParts(out)
}

/** Pack rich items into lines separated by ` · `, wrapping within `width`. */
export function packParts(
  items: readonly (readonly PanelPart[])[],
  width: number,
  options?: { separator?: string; indent?: string; firstIndent?: string; separatorTone?: PanelTone },
): PanelLine[] {
  const separator = options?.separator ?? " · "
  const sepTone = options?.separatorTone ?? "muted"
  const indent = options?.indent ?? ""
  const firstIndent = options?.firstIndent ?? ""
  const limit = Math.max(8, width)
  const lines: PanelLine[] = []
  let current: PanelPart[] = []
  let currentLength = 0
  let currentIndent = firstIndent

  const cleanItem = (parts: readonly PanelPart[]): PanelPart[] => {
    const merged = mergeParts(parts)
    if (merged.length > 0 && merged[0] !== undefined) {
      merged[0] = { ...merged[0], text: merged[0].text.replace(/^\s+/, "") }
    }
    return merged.filter((p) => p.text !== "")
  }

  const flush = (): void => {
    if (currentLength === 0) return
    const parts = mergeParts(current).filter((p) => p.text !== "")
    if (parts.length > 0) lines.push(richLine(parts))
    current = []
    currentLength = 0
    currentIndent = indent
  }

  for (const rawItem of items) {
    const item = cleanItem(rawItem)
    const itemLength = textOf(item).length
    if (itemLength === 0) continue
    const sepLength = currentLength > 0 ? separator.length : 0
    if (currentLength > 0 && currentIndent.length + currentLength + sepLength + itemLength <= limit) {
      current.push(part(separator, sepTone), ...item)
      currentLength += sepLength + itemLength
      continue
    }
    if (currentLength > 0) flush()
    if (currentIndent.length + itemLength <= limit) {
      if (currentIndent !== "") current.push(part(currentIndent, "muted"))
      current.push(...item)
      currentLength = currentIndent.length + itemLength
      continue
    }
    // An item larger than a line: emit it by character slices, preserving tones.
    let offset = 0
    while (offset < itemLength) {
      const prefix = offset === 0 ? firstIndent : indent
      const room = Math.max(1, limit - prefix.length)
      const piece = sliceRichOffset(item, offset, room)
      const length = textOf(piece).length
      if (length === 0) break
      const parts: PanelPart[] = []
      if (prefix !== "") parts.push(part(prefix, "muted"))
      parts.push(...piece)
      lines.push(richLine(parts))
      offset += length
      currentLength = 0
      currentIndent = indent
    }
  }
  flush()
  return lines.length > 0 ? lines : [plainLine("", "muted")]
}

/** Slice rich parts starting at a character offset, keeping each run's tone. */
export function sliceByText(parts: readonly PanelPart[], offset: number): PanelPart[] {
  const out: PanelPart[] = []
  let start = Math.max(0, offset)
  for (const item of parts) {
    if (start >= item.text.length) {
      start -= item.text.length
      continue
    }
    out.push({ ...item, text: item.text.slice(start) })
    start = 0
  }
  return mergeParts(out)
}

export type BarSegment = { value: number; tone: PanelTone; char?: string }

/**
 * A horizontal stacked bar. Segments fill their proportional share of `width`;
 * a `track` remainder (for meters whose parts do not sum to the whole) is drawn
 * with `░` in the muted tone.
 */
export function stackedBar(
  segments: readonly BarSegment[],
  width: number,
  options?: { track?: boolean; trackChar?: string; emptyTone?: PanelTone },
): PanelPart[] {
  const total = segments.reduce((sum, segment) => sum + Math.max(0, segment.value), 0)
  const cells = Math.max(0, width)
  if (cells === 0) return []
  if (!(total > 0)) {
    return [part((options?.trackChar ?? BLOCK_TRACK).repeat(cells), options?.emptyTone ?? "muted")]
  }
  const raw = segments.map((segment) => ({ ...segment, raw: (Math.max(0, segment.value) / total) * cells }))
  const sizes = raw.map((segment) => Math.floor(segment.raw))
  let remaining = cells - sizes.reduce((sum, size) => sum + size, 0)
  const order = raw
    .map((segment, index) => ({ index, frac: segment.raw - Math.floor(segment.raw) }))
    .sort((left, right) => right.frac - left.frac || left.index - right.index)
  for (let i = 0; remaining > 0 && order.length > 0; i += 1, remaining -= 1) {
    const index = order[i % order.length]!.index
    sizes[index] = (sizes[index] ?? 0) + 1
  }
  // Ensure a non-zero segment is visible even when its share is under a cell.
  raw.forEach((segment, index) => {
    if (segment.value > 0 && sizes[index] === 0) {
      const donor = sizes.findIndex((size, other) => other !== index && size > 1)
      if (donor !== -1) {
        sizes[donor] = (sizes[donor] ?? 1) - 1
        sizes[index] = 1
      }
    }
  })
  const parts: PanelPart[] = []
  raw.forEach((segment, index) => {
    const size = sizes[index] ?? 0
    if (size > 0) parts.push(part((segment.char ?? BLOCK_FULL).repeat(size), segment.tone))
  })
  const used = sizes.reduce((sum, size) => sum + size, 0)
  if (options?.track === true && used < cells) {
    parts.push(part((options?.trackChar ?? BLOCK_TRACK).repeat(cells - used), "muted"))
  }
  return mergeParts(parts)
}

/** Fill a meter bar: `█` for the value, `░` for the track. */
export function meterBar(ratio: number | undefined, width: number, tone: PanelTone): PanelPart[] {
  const cells = Math.max(1, width)
  const value = ratio === undefined || !Number.isFinite(ratio) ? 0 : Math.max(0, Math.min(1, ratio))
  if (value <= 0) return [part(BLOCK_TRACK.repeat(cells), "muted")]
  const filled = Math.max(1, Math.min(cells, Math.round(value * cells)))
  const parts: PanelPart[] = [part(BLOCK_FULL.repeat(filled), tone)]
  if (filled < cells) parts.push(part(BLOCK_TRACK.repeat(cells - filled), "muted"))
  return parts
}

/** Legend items: coloured swatch + label, suitable for `packParts`. */
export function legendParts(items: readonly { label: string; tone: PanelTone; swatch?: string }[]): PanelPart[][] {
  return items.map((item) => [part(`${item.swatch ?? "■"} `, item.tone), part(item.label, "base")])
}

export function legendItem(label: string, tone: PanelTone, swatch = "■"): PanelPart[] {
  return [part(`${swatch} `, tone), part(label, "base")]
}

export function lossLegendItem(): PanelPart[] {
  return [part(`${LOSS_MARK} `, "warning"), part("cache loss", "warning")]
}

export type ChartColumn = {
  /** Total height of the column. */
  total: number
  /** Bottom-to-top segments; defaults to one `accent` segment equal to `total`. */
  segments?: readonly { value: number; tone: PanelTone }[] | undefined
}

export type ChartLayout = {
  count: number
  colWidth: number
  gap: number
  used: number
  center: (index: number) => number
  start: (index: number) => number
}

export type ChartOptions = {
  width: number
  height?: number
  max?: number
  /** One-based or zero-based indices of columns that lost cache reuse. */
  losses?: readonly number[]
  /** Shown above the chart in the warning tone when there are losses. */
  lossMark?: boolean
}

export type ChartResult = {
  lines: PanelLine[]
  layout: ChartLayout
}

function mergeColumns(columns: readonly ChartColumn[], losses: ReadonlySet<number>, maxCols: number): {
  columns: ChartColumn[]
  lossSet: Set<number>
} {
  if (columns.length <= maxCols) return { columns: [...columns], lossSet: new Set(losses) }
  const out: ChartColumn[] = []
  const lossSet = new Set<number>()
  // Aggregate adjacent columns into at most maxCols buckets, summing values.
  const bucket = Math.ceil(columns.length / maxCols)
  for (let start = 0; start < columns.length; start += bucket) {
    const group = columns.slice(start, start + bucket)
    const totals = group.reduce((sum, col) => sum + Math.max(0, col.total), 0)
    const segmentsMap = new Map<PanelTone, number>()
    for (const col of group) {
      const segments = col.segments ?? [{ value: col.total, tone: "accent" as PanelTone }]
      for (const segment of segments) {
        segmentsMap.set(segment.tone, (segmentsMap.get(segment.tone) ?? 0) + Math.max(0, segment.value))
      }
    }
    out.push({
      total: totals,
      segments: [...segmentsMap.entries()].map(([tone, value]) => ({ value, tone })),
    })
    for (let index = start; index < start + group.length; index += 1) {
      if (losses.has(index)) lossSet.add(out.length - 1)
    }
  }
  return { columns: out, lossSet }
}

/**
 * A compact vertical column chart rendered as text rows. Heights use partial
 * block glyphs so a three-row chart still reads as bars. A stacked column keeps
 * its bottom-to-top segment colours; a loss marker row (`⚠`, warning) is the
 * same in every view that shows cache losses.
 */
export function chartColumns(input: readonly ChartColumn[], options: ChartOptions): ChartResult {
  const width = Math.max(1, options.width)
  const height = Math.max(1, options.height ?? 3)
  const lossInput = new Set(options.losses ?? [])
  let { columns, lossSet } = mergeColumns(input, lossInput, width)
  const count = columns.length
  const gap = count > 1 && count * 2 - 1 <= width ? 1 : 0
  const colWidth = Math.max(1, Math.min(4, Math.floor((width - (count - 1) * gap) / Math.max(1, count))))
  const used = Math.min(width, count * colWidth + Math.max(0, count - 1) * gap)
  const layout: ChartLayout = {
    count,
    colWidth,
    gap,
    used,
    start: (index) => index * (colWidth + gap),
    center: (index) => index * (colWidth + gap) + Math.floor(colWidth / 2),
  }
  const max = options.max ?? Math.max(0, ...columns.map((column) => column.total))
  if (count === 0 || max <= 0) return { lines: [], layout }
  const lines: PanelLine[] = []

  if (options.lossMark !== false && lossSet.size > 0) {
    const marks = Array.from({ length: used }, () => " ")
    for (const index of [...lossSet].sort((a, b) => a - b)) {
      const pos = Math.min(used - 1, layout.center(index))
      marks[pos] = LOSS_MARK
    }
    const text = marks.join("")
    const parts: PanelPart[] = []
    let cursor = 0
    for (let index = 0; index < text.length; index += 1) {
      if (text[index] === LOSS_MARK) {
        if (index > cursor) parts.push(part(text.slice(cursor, index), "muted"))
        parts.push(part(LOSS_MARK, "warning"))
        cursor = index + 1
      }
    }
    if (cursor < text.length) parts.push(part(text.slice(cursor), "muted"))
    lines.push(richLine(parts))
  }

  for (let row = height - 1; row >= 0; row -= 1) {
    const parts: PanelPart[] = []
    columns.forEach((column, index) => {
      if (index > 0 && gap > 0) parts.push(part(" ".repeat(gap), "muted"))
      const total = Math.max(0, column.total)
      const totalUnits = total <= 0 ? 0 : Math.max(1, Math.min(height * 8, Math.round((total / max) * height * 8)))
      const units = Math.max(0, Math.min(8, totalUnits - row * 8))
      if (units <= 0) {
        parts.push(part(" ".repeat(colWidth), "muted"))
        return
      }
      const glyph = BLOCKS[units - 1] ?? BLOCK_FULL
      const segments = (column.segments ?? [{ value: total, tone: "accent" as PanelTone }]).filter((segment) => segment.value > 0)
      let tone: PanelTone = segments[0]?.tone ?? "accent"
      const level = ((row * 8 + units / 2) / (height * 8)) * max
      let cumulative = 0
      for (const segment of segments) {
        cumulative += segment.value
        tone = segment.tone
        if (level <= cumulative) break
      }
      parts.push(part(glyph.repeat(colWidth), tone))
    })
    while (parts.length > 0 && parts[parts.length - 1]!.text.trim() === "") parts.pop()
    lines.push(richLine(parts))
  }
  return { lines, layout }
}

/** Axis labels placed under a chart layout (first, optional middle, last). */
export function chartAxis(
  layout: ChartLayout,
  labels: readonly { index: number; text: string }[],
  width: number,
): PanelLine[] {
  const line = Array.from({ length: Math.min(width, Math.max(0, layout.used)) }, () => " ")
  let lastEnd = -1
  for (const label of labels) {
    if (label.index < 0 || label.index >= layout.count) continue
    let start: number
    if (label.index === 0) start = 0
    else if (label.index === layout.count - 1) start = Math.max(0, layout.used - label.text.length)
    else start = layout.center(label.index) - Math.floor(label.text.length / 2)
    start = Math.max(0, Math.min(line.length - label.text.length, start))
    if (start <= lastEnd + 1 && lastEnd >= 0) continue
    for (let i = 0; i < label.text.length; i += 1) line[start + i] = label.text[i]!
    lastEnd = start + label.text.length - 1
  }
  const text = line.join("").replace(/\s+$/, "")
  return text === "" ? [] : [plainLine(text, "muted")]
}

/** A horizontal percentile range bar: dim before p50, solid p50→p90, tail to p99. */
export function rangeBarParts(
  p50: number | undefined,
  p90: number | undefined,
  p99: number | undefined,
  max: number,
  width: number,
  tone: PanelTone = "accent",
): PanelPart[] {
  const cells = Math.max(1, width)
  if (p50 === undefined || !(max > 0)) return [part("·".repeat(cells), "muted")]
  // Always leave at least one cell for the p50 mark, even when p50 == p90 == p99.
  const a = Math.max(0, Math.min(cells - 1, Math.round((p50 / max) * cells)))
  const b = Math.max(a + 1, Math.min(cells, p90 === undefined ? a + 1 : Math.round((p90 / max) * cells)))
  const c = Math.max(b, Math.min(cells, p99 === undefined ? b : Math.round((p99 / max) * cells)))
  const parts: PanelPart[] = []
  if (a > 0) parts.push(part("·".repeat(a), "muted"))
  parts.push(part("█".repeat(b - a), tone))
  if (c > b) parts.push(part("▒".repeat(c - b), "muted"))
  if (cells > c) parts.push(part("·".repeat(cells - c), "muted"))
  return mergeParts(parts)
}

/** A horizontal chart of one bar per item, rendered as text rows inside a table-like layout. */
export function barCell(ratio: number | undefined, text: string, width: number, tone?: PanelTone): PanelPart[] {
  const barWidth = Math.max(1, width - text.length - 1)
  const value = ratio === undefined || !Number.isFinite(ratio) ? undefined : Math.max(0, Math.min(1, ratio))
  const barTone = tone ?? (value === undefined ? "muted" : value >= HIT_GOOD ? "success" : "warning")
  return [...meterBar(value, barWidth, barTone), part(` ${text}`, tone ?? "base")]
}

/** Paint a value with the cache-hit threshold colour. */
export function hitParts(hit: number | undefined, text: string): PanelPart[] {
  return [part(text, hitTone(hit))]
}

/** A loss marker item for tables (same symbol and tone everywhere). */
export function lossTag(reason?: string): PanelPart[] {
  return [part(LOSS_MARK, "warning"), ...(reason === undefined || reason === "" ? [] : [part(` ${reason}`, "warning")])]
}

/** Assemble one rich row from already padded/truncated cell parts. */
export function joinCells(cells: readonly PanelPart[][], separator = " "): PanelPart[] {
  const out: PanelPart[] = []
  cells.forEach((cell, index) => {
    if (index > 0) out.push(part(separator, "muted"))
    out.push(...cell)
  })
  return mergeParts(out)
}

export function padParts(parts: readonly PanelPart[], width: number, align: "left" | "right" = "left"): PanelPart[] {
  const fitted = truncateRich(parts, width)
  const gap = Math.max(0, width - textOf(fitted).length)
  if (gap === 0) return fitted
  return align === "right" ? [spaces(gap), ...fitted] : [...fitted, spaces(gap)]
}

export function rowExtra(row: PanelRow | undefined): Pick<PanelLine, "row"> {
  return row === undefined ? {} : { row }
}
