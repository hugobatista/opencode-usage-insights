import ui from "@opencode/ui"
import {
  forecastMonthly,
  formatRenewalCompact,
  meterSeverity,
  quotaStatus,
  type GoMeter,
  type QuotaFetch,
  type QuotaSeverity,
} from "./lib/quota"
import type { PanelRow } from "./lib/panel-data"
import type {
  NativeBand,
  NativeBlock,
  NativeLegend,
  NativeRow,
  NativeStat,
  NativeTableCell,
  NativeTableColumn,
  NativeTableRow,
  NativeTone,
  NativeView,
} from "./lib/view-model"

/**
 * Native Desktop renderer for the structured view model.
 *
 * The Desktop already draws its own Go allowance and Context panels with
 * `@opencode/ui`; this module gives the plugin's views the same vocabulary:
 * rounded cards, semantic colours, real spacing and rounded meters/charts.
 * The TUI keeps the monospace `renderLines` path.
 */

function textColor(tone: NativeTone | undefined): Color {
  switch (tone) {
    case "muted":
      return "text-muted"
    case "accent":
      return "accent"
    case "success":
      return "status-success"
    case "warning":
      return "status-warning"
    case "danger":
      return "status-danger"
    default:
      return "text-base"
  }
}

function fillColor(tone: NativeTone | undefined): Color {
  switch (tone) {
    case "muted":
      return "surface-4"
    case "accent":
      return "accent"
    case "success":
      return "status-success"
    case "warning":
      return "status-warning"
    case "danger":
      return "status-danger"
    default:
      return "text-weak"
  }
}

function calloutFill(tone: NativeTone | undefined): Color {
  switch (tone) {
    case "warning":
      return "status-warning-bg"
    case "danger":
      return "status-danger-bg"
    case "success":
      return "status-success-bg"
    case "accent":
      return "accent-subtle"
    default:
      return "surface-2"
  }
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(1, value))
}

function percentWidth(value: number): `${number}%` {
  return `${Math.round(clamp01(value) * 1000) / 10}%`
}

type RenderContext = {
  readonly onDrill?: ((row: PanelRow) => void) | undefined
  readonly widthPx: number
  readonly keyPrefix: string
}

function meter(ratio: number, tone: NativeTone | undefined, width: number, key: string): UiNode {
  const value = clamp01(ratio)
  return ui.box(
    {
      key,
      w: width,
      h: 6,
      radius: 999,
      fill: "surface-3",
      clip: true,
      role: "img",
      label: `${Math.round(value * 100)}%`,
    },
    value > 0
      ? [ui.box({ w: percentWidth(value), h: 6, radius: 999, fill: fillColor(tone ?? "accent") })]
      : [],
  )
}

function bandBar(band: NativeBand, key: string, width = 54): UiNode {
  const max = band.max > 0 && Number.isFinite(band.max) ? band.max : 1
  const p50 = clamp01((band.p50 ?? 0) / max)
  const p90 = Math.max(p50, clamp01((band.p90 ?? band.p50 ?? 0) / max))
  const p99 = Math.max(p90, clamp01((band.p99 ?? band.p90 ?? band.p50 ?? 0) / max))
  const tone = band.tone ?? "accent"
  const parts: UiNode[] = []
  if (p50 > 0) parts.push(ui.box({ w: percentWidth(p50), h: 6 }))
  if (p90 > p50) parts.push(ui.box({ w: percentWidth(p90 - p50), h: 6, fill: fillColor(tone) }))
  if (p99 > p90) parts.push(ui.box({ w: percentWidth(p99 - p90), h: 6, fill: fillColor(tone), opacity: 0.5 }))
  if (p50 > 0 && p90 === p50) {
    parts.push(ui.box({ w: 2, h: 6, fill: fillColor(tone) }))
  }
  return ui.box(
    {
      key,
      w: width,
      h: 6,
      radius: 999,
      fill: "surface-3",
      clip: true,
      role: "img",
      label: `p50 ${band.p50 ?? "–"}, p90 ${band.p90 ?? "–"}, p99 ${band.p99 ?? "–"}`,
    },
    [ui.row({ w: "full", h: 6, gap: 0, align: "center" }, parts)],
  )
}

function statNode(stat: NativeStat, key: string): UiNode {
  const fixed = stat.width !== undefined
  const children: UiNode[] = [
    ui.text(stat.label, {
      size: 10,
      lineHeight: 14,
      color: "text-muted",
      noWrap: true,
      ...(fixed ? { shrink: false } : {}),
    }),
  ]
  if (stat.meter !== undefined) {
    children.push(meter(stat.meter, stat.meterTone ?? stat.tone ?? "accent", stat.meterWidth ?? 34, `${key}-m`))
  }
  if (stat.band !== undefined) children.push(bandBar(stat.band, `${key}-b`))
  if (stat.text !== "") {
    children.push(
      ui.text(stat.text, {
        size: 11,
        lineHeight: 14,
        color: textColor(stat.tone ?? "base"),
        tabular: true,
        noWrap: true,
        ...(fixed ? { grow: 1, minW: 0, truncate: true } : {}),
      }),
    )
  }
  return ui.row(
    {
      key,
      gap: 3,
      align: "center",
      minW: 0,
      ...(fixed ? { w: stat.width, shrink: false } : {}),
      ...(stat.help !== undefined ? { help: stat.help } : {}),
    },
    children,
  )
}

function badgeNode(text: string, tone: NativeTone, key: string): UiNode {
  return ui.box(
    {
      key,
      px: 2,
      py: 1,
      radius: 999,
      shrink: false,
      fill: tone === "warning" ? "status-warning-bg" : tone === "danger" ? "status-danger-bg" : tone === "success" ? "status-success-bg" : "surface-2",
      align: "center",
    },
    [ui.text(text, { size: 10, lineHeight: 14, weight: "medium", color: textColor(tone), noWrap: true })],
  )
}

function legendNode(
  items: readonly NativeLegend[],
  keyPrefix: string,
): UiNode | undefined {
  if (items.length === 0) return undefined
  return ui.row(
    { w: "full", gap: 10, wrap: true, align: "center" },
    items.map((item, index) => {
      const tone = item.tone ?? "accent"
      const help = item.help !== undefined ? { help: item.help } : {}
      return ui.row(
        { key: `${keyPrefix}-${index}`, gap: 3, align: "center", ...help },
        item.loss === true
          ? [ui.text(`⚠ ${item.label}`, { size: 11, lineHeight: 15, color: "status-warning", weight: "medium", noWrap: true, ...help })]
          : [
              ui.box({ w: 7, h: 7, radius: 999, fill: fillColor(tone), ...help }),
              ui.text(item.label, { size: 11, lineHeight: 15, color: "text-muted", noWrap: true, ...help }),
            ],
      )
    }),
  )
}

function rowNode(row: NativeRow, index: number, context: RenderContext, card = false): UiNode {
  const key = `${context.keyPrefix}-r${index}`
  const titleChildren: UiNode[] = []
  if (row.swatch !== undefined) {
    titleChildren.push(ui.box({ w: 8, h: 8, radius: 999, fill: fillColor(row.swatch) }))
  }
  titleChildren.push(
    ui.text(row.title, {
      size: 12,
      lineHeight: 16,
      weight: card ? "semibold" : "medium",
      color: textColor(row.tone ?? "base"),
      noWrap: true,
      truncate: true,
      grow: 1,
      minW: 0,
      help: row.help ?? row.title,
    }),
  )
  // A warning badge sits before the trailing stats so the cost stays the last,
  // right-aligned figure on the title row.
  if (row.badge !== undefined) {
    titleChildren.push(badgeNode(row.badge, row.badgeTone ?? "warning", `${key}-badge`))
  }
  if (row.trailing !== undefined) {
    row.trailing.forEach((stat, statIndex) => {
      titleChildren.push(
        ui.text(stat.text, {
          key: `${key}-t${statIndex}`,
          size: 12,
          lineHeight: 16,
          weight: "semibold",
          color: textColor(stat.tone ?? "base"),
          tabular: true,
          noWrap: true,
          shrink: false,
          ...(stat.help !== undefined ? { help: stat.help } : {}),
        }),
      )
    })
  }
  const children: UiNode[] = [ui.row({ w: "full", gap: 6, align: "center", minW: 0 }, titleChildren)]
  if (row.subtitle !== undefined && row.subtitle !== "") {
    children.push(
      ui.text(row.subtitle, {
        size: 11,
        lineHeight: 15,
        color: "text-muted",
        wrap: true,
        ...(row.help !== undefined ? { help: row.help } : {}),
      }),
    )
  }
  if (row.statRows !== undefined && row.statRows.length > 0) {
    row.statRows.forEach((line, lineIndex) => {
      if (line.length === 0) return
      children.push(
        ui.row(
          { key: `${key}-l${lineIndex}`, w: "full", gap: 8, wrap: true, align: "center" },
          line.map((stat, statIndex) => statNode(stat, `${key}-s${lineIndex}-${statIndex}`)),
        ),
      )
    })
  } else if (row.stats !== undefined && row.stats.length > 0) {
    children.push(
      ui.row(
        { w: "full", gap: 8, wrap: true, align: "center" },
        row.stats.map((stat, statIndex) => statNode(stat, `${key}-s${statIndex}`)),
      ),
    )
  }
  if (row.note !== undefined && row.note !== "") {
    children.push(
      ui.text(row.note, {
        size: 11,
        lineHeight: 15,
        color: textColor(row.noteTone ?? "muted"),
        wrap: true,
      }),
    )
  }
  const clickable = row.row !== undefined && context.onDrill !== undefined
  const rowTarget = row.row
  return ui.col(
    {
      key,
      w: "full",
      ...(card
        ? {
            gap: 4,
            pad: 3,
            radius: 8,
            fill: "surface-1",
            border: "border-weak",
            borderWidth: 1,
          }
        : { gap: 3, px: 2, py: 2, radius: 5 }),
      ...(clickable
        ? {
            hover: "surface-hover",
            press: "surface-press",
            cursor: "pointer",
            role: "button",
            label: row.title,
            focusable: true,
            onPress: () => {
              if (rowTarget !== undefined) context.onDrill?.(rowTarget)
            },
          }
        : {}),
    },
    children,
  )
}

function chartNode(
  block: Extract<NativeBlock, { kind: "chart" }>,
  context: RenderContext,
  key: string,
): UiNode {
  const columns = block.columns
  const totals = columns.map((column) =>
    column.value !== undefined
      ? Math.max(0, column.value)
      : (column.segments ?? []).reduce((sum, segment) => sum + Math.max(0, segment.value), 0),
  )
  const maxValue = block.max !== undefined && block.max > 0 ? block.max : Math.max(1, ...totals)
  const children: UiNode[] = []
  if (block.title !== undefined || block.caption !== undefined || (block.lossCount ?? 0) > 0) {
    const left: UiNode[] = []
    const help = block.help !== undefined ? { help: block.help } : {}
    if (block.title !== undefined) {
      left.push(ui.text(block.title, { size: 12, lineHeight: 16, weight: "semibold", color: "text-strong", wrap: true, ...help }))
    }
    if (block.caption !== undefined) {
      left.push(ui.text(block.caption, { size: 11, lineHeight: 15, color: "text-muted", wrap: true, ...help }))
    }
    const header: UiNode[] = [ui.col({ gap: 1, grow: 1, minW: 0 }, left)]
    if ((block.lossCount ?? 0) > 0) {
      header.push(
        badgeNode(
          `⚠ ${block.lossCount} ${block.lossLabel ?? "cache loss"}`,
          "warning",
          `${key}-loss`,
        ),
      )
    }
    children.push(ui.row({ w: "full", gap: 8, align: "center", minW: 0 }, header))
  }
  // Many columns in a narrow native panel collapse to zero width. The view
  // builders already bucket series, and the renderer keeps spacing readable
  // for any remaining column count.
  const gap = columns.length > 20 ? 1 : columns.length > 8 ? 2 : 3
  const hasLoss = columns.some((column) => column.loss === true)
  const barsHeight = hasLoss ? 40 : 54
  const bars = columns.map((column, index) => {
    const total = totals[index] ?? 0
    const fraction = clamp01(total / maxValue)
    const barHeight = Math.max(2, Math.round(fraction * barsHeight))
    const columnChildren: UiNode[] = []
    const help = column.label !== undefined ? { help: column.label } : {}
    if (column.segments !== undefined && column.segments.length > 0) {
      const visible = column.segments.filter((segment) => segment.value > 0)
      if (visible.length === 0 || total <= 0) {
        columnChildren.push(ui.box({ w: "full", h: 2, radius: 1, fill: "surface-3", ...help }))
      } else {
        columnChildren.push(
          ui.col(
            { w: "full", h: barHeight, gap: 0, radius: 2, clip: true, ...help },
            visible.map((segment, segmentIndex) =>
              ui.box({
                key: `${key}-c${index}-s${segmentIndex}`,
                w: "full",
                h: percentWidth(segment.value / total),
                fill: fillColor(segment.tone ?? "accent"),
                ...help,
              }),
            ),
          ),
        )
      }
    } else if (column.value !== undefined) {
      columnChildren.push(
        total <= 0
          ? ui.box({ w: "full", h: 2, radius: 1, fill: "surface-3", ...help })
          : ui.box({
              w: "full",
              h: barHeight,
              radius: 2,
              fill: fillColor(column.tone ?? "accent"),
              ...help,
            }),
      )
    }
    return ui.col(
      {
        key: `${key}-c${index}`,
        grow: 1,
        minW: 0,
        h: barsHeight,
        justify: "end",
        hover: "surface-hover",
        ...(column.label !== undefined ? { help: column.label } : {}),
      },
      columnChildren,
    )
  })
  const barsRow = ui.row({ w: "full", h: barsHeight, gap, align: "end", minW: 0 }, bars)
  if (hasLoss) {
    // Loss markers sit in their own row above the bars so they never float at
    // different heights (or look detached when bars are absent).
    const markers = columns.map((column, index) =>
      ui.row(
        { key: `${key}-m${index}`, grow: 1, minW: 0, h: 12, align: "center", justify: "center" },
        column.loss === true
          ? [
              ui.text("⚠", {
                size: 8,
                lineHeight: 12,
                color: "status-warning",
                selectable: false,
                help: column.label ?? "cache loss in this column",
              }),
            ]
          : [],
      ),
    )
    children.push(
      ui.col({ w: "full", gap: 2 }, [
        ui.row({ w: "full", h: 12, gap, align: "center", minW: 0 }, markers),
        barsRow,
      ]),
    )
  } else {
    children.push(barsRow)
  }
  if (block.axis !== undefined && block.axis.length > 0) {
    const ordered = [...block.axis].sort((left, right) => left.index - right.index)
    const start = ordered[0]?.text ?? ""
    const end = ordered.length > 1 ? ordered[ordered.length - 1]!.text : ""
    const middle = ordered.length > 2 ? ordered[Math.floor(ordered.length / 2)]!.text : ""
    children.push(
      ui.row({ w: "full", justify: "between", gap: 4, align: "center" }, [
        ui.text(start, { size: 10, lineHeight: 14, color: "text-muted", tabular: true, noWrap: true }),
        ui.text(middle, { size: 10, lineHeight: 14, color: "text-muted", tabular: true, noWrap: true }),
        ui.text(end, { size: 10, lineHeight: 14, color: "text-muted", tabular: true, noWrap: true }),
      ]),
    )
  }
  const legend = block.legend === undefined ? undefined : legendNode(block.legend, `${key}-legend`)
  if (legend !== undefined) children.push(legend)
  return ui.col(
    {
      key,
      w: "full",
      gap: 6,
      pad: 3,
      radius: 8,
      fill: "surface-1",
      border: "border-weak",
      borderWidth: 1,
    },
    children,
  )
}

function tableCellNode(
  cell: NativeTableCell,
  field: NativeTableColumn,
  row: NativeTableRow,
  key: string,
  gap: number,
): UiNode {
  const align = field.align ?? "left"
  const textAlign = align === "right" ? "end" : "start"
  const tone = cell.tone ?? row.tone ?? "base"
  const help = cell.help ?? field.help
  const helpProps = help !== undefined ? { help } : {}
  const children: UiNode[] = []
  if (cell.swatch !== undefined) {
    children.push(
      ui.box({ key: `${key}-sw`, w: 8, h: 8, radius: 999, shrink: false, fill: fillColor(cell.swatch), ...helpProps }),
    )
  }
  if (cell.meter !== undefined) {
    children.push(meter(cell.meter, cell.meterTone ?? cell.tone ?? "accent", 34, `${key}-m`))
  }
  if (cell.band !== undefined) children.push(bandBar(cell.band, `${key}-b`, 44))
  if (cell.text !== "") {
    children.push(
      ui.text(cell.text, {
        key: `${key}-t`,
        size: 11,
        lineHeight: 15,
        color: textColor(tone),
        tabular: true,
        noWrap: true,
        truncate: true,
        textAlign,
        minW: 0,
        ...(align === "left" ? { grow: 1 } : { shrink: true }),
        ...(row.emphasis === true ? { weight: "semibold" } : {}),
        ...helpProps,
      }),
    )
  }
  if (cell.badge !== undefined) children.push(badgeNode(cell.badge, cell.badgeTone ?? "warning", `${key}-badge`))
  if (children.length === 0) {
    children.push(ui.text("", { key: `${key}-e`, size: 11, lineHeight: 15, minW: 0, grow: 1 }))
  }
  return ui.row(
    {
      key,
      grow: field.grow ?? 1,
      minW: 0,
      gap,
      align: "center",
      justify: align === "right" ? "end" : "start",
      ...helpProps,
    },
    children,
  )
}

function tableNode(
  block: Extract<NativeBlock, { kind: "table" }>,
  context: RenderContext,
  key: string,
): UiNode {
  const gap = context.widthPx < 360 ? 5 : 8
  const visible = block.fields
    .map((field, index) => ({ field, index }))
    .filter(({ field }) => field.hideBelow === undefined || context.widthPx >= field.hideBelow)
  const shown = visible.length > 0 ? visible : block.fields.map((field, index) => ({ field, index })).slice(0, 1)
  const children: UiNode[] = []
  if (block.title !== undefined || block.caption !== undefined || block.badge !== undefined) {
    const header: UiNode[] = []
    const help = block.help !== undefined ? { help: block.help } : {}
    if (block.title !== undefined) {
      header.push(
        ui.text(block.title, {
          size: 12,
          lineHeight: 16,
          weight: "semibold",
          color: "text-strong",
          grow: 1,
          minW: 0,
          wrap: true,
          ...help,
        }),
      )
    }
    if (block.badge !== undefined) {
      header.push(badgeNode(block.badge, block.badgeTone ?? "warning", `${key}-badge`))
    }
    children.push(
      ui.col({ w: "full", gap: 2, px: 1, pt: 1 }, [
        ui.row({ w: "full", gap: 8, align: "center", minW: 0 }, header),
        ...(block.caption !== undefined
          ? [ui.text(block.caption, { size: 11, lineHeight: 15, color: "text-muted", wrap: true, ...help })]
          : []),
      ]),
    )
  }
  if (block.rows.length === 0) {
    if (block.empty !== undefined) {
      children.push(ui.text(block.empty, { size: 11, lineHeight: 16, color: "text-muted", wrap: true, px: 1, py: 1 }))
    }
  } else {
    children.push(
      ui.row(
        { w: "full", gap, align: "center", minW: 0, px: 1, pt: 1 },
        shown.map(({ field, index }, headerIndex) => {
          const align = field.align === "right" ? "end" : "start"
          const label = (labelKey: string, grow: number): UiNode =>
            ui.text(field.label, {
              key: labelKey,
              size: 10,
              lineHeight: 14,
              weight: "medium",
              color: "text-muted",
              grow,
              minW: 0,
              noWrap: true,
              truncate: true,
              textAlign: align,
              ...(field.help !== undefined ? { help: field.help } : {}),
            })
          const hasSwatch = block.rows.some((row) => row.cells[index]?.swatch !== undefined)
          return ui.row(
            { key: `${key}-h${headerIndex}`, grow: field.grow ?? 1, minW: 0, gap, align: "center" },
            hasSwatch
              ? [ui.box({ w: 8, shrink: false }), label(`${key}-ht${headerIndex}`, 1)]
              : [label(`${key}-ht${headerIndex}`, 1)],
          )
        }),
      ),
    )
    children.push(ui.divider({ w: "full", mx: 0, my: 1 }))
    children.push(
      ui.col(
        { w: "full", gap: 0 },
        block.rows.map((row, rowIndex) => {
          const rowKey = `${key}-r${rowIndex}`
          const rowChildren: UiNode[] = [
            ui.row(
              { w: "full", gap, align: "center", minW: 0 },
              shown.map(({ field, index }) =>
                tableCellNode(row.cells[index] ?? { text: "" }, field, row, `${rowKey}-c${index}`, gap),
              ),
            ),
          ]
          if (row.note !== undefined && row.note !== "") {
            rowChildren.push(
              ui.text(row.note, {
                size: 10,
                lineHeight: 14,
                color: textColor(row.noteTone ?? "muted"),
                wrap: true,
              }),
            )
          }
          const clickable = row.row !== undefined && context.onDrill !== undefined
          return ui.col(
            {
              key: rowKey,
              w: "full",
              gap: 2,
              px: 1,
              py: 1,
              radius: 4,
              ...(row.emphasis === true ? { fill: "surface-2" } : {}),
              ...(row.help !== undefined ? { help: row.help } : {}),
              ...(clickable
                ? {
                    hover: "surface-hover",
                    press: "surface-press",
                    cursor: "pointer",
                    role: "button",
                    label: row.cells[0]?.text ?? row.key,
                    focusable: true,
                    onPress: () => {
                      if (row.row !== undefined) context.onDrill?.(row.row)
                    },
                  }
                : {}),
            },
            rowChildren,
          )
        }),
      ),
    )
  }
  if (block.more !== undefined) {
    children.push(ui.text(block.more, { size: 11, lineHeight: 15, color: "text-muted", wrap: true, px: 1 }))
  }
  return ui.col(
    {
      key,
      w: "full",
      gap: 2,
      pad: 1,
      radius: 8,
      fill: "surface-1",
      border: "border-weak",
      borderWidth: 1,
    },
    children,
  )
}

function renderBlock(
  block: NativeBlock,
  context: RenderContext,
  key: string,
): UiNode | undefined {
  switch (block.kind) {
    case "heading":
      return ui.col(
        { key, w: "full", gap: 1, px: 1, pt: 1 },
        [
          ui.text(block.title, {
            size: 12,
            lineHeight: 16,
            weight: "semibold",
            color: textColor(block.tone ?? "base"),
            wrap: true,
            ...(block.help !== undefined ? { help: block.help } : {}),
          }),
          ...(block.caption !== undefined
            ? [
                ui.text(block.caption, {
                  size: 11,
                  lineHeight: 15,
                  color: "text-muted",
                  wrap: true,
                  ...(block.help !== undefined ? { help: block.help } : {}),
                }),
              ]
            : []),
        ],
      )
    case "metrics": {
      const cols = context.widthPx >= 560 ? 4 : context.widthPx >= 380 ? 3 : 2
      const children: UiNode[] = []
      if (block.title !== undefined) {
        children.push(
          ui.text(block.title, {
            size: 12,
            lineHeight: 16,
            weight: "semibold",
            color: "text-strong",
            wrap: true,
            ...(block.help !== undefined ? { help: block.help } : {}),
          }),
        )
      }
      children.push(
        ui.box(
          { w: "full", cols, gap: 8 },
          block.metrics.map((metric, index) => {
            const valueNode =
              metric.value !== undefined
                ? ui.metric({
                    value: metric.value,
                    text: metric.text,
                    size: 16,
                    lineHeight: 20,
                    weight: "semibold",
                    color: textColor(metric.tone ?? "base"),
                    ...(metric.help !== undefined ? { help: metric.help } : {}),
                  })
                : ui.text(metric.text, {
                    size: 16,
                    lineHeight: 20,
                    weight: "semibold",
                    color: textColor(metric.tone ?? "base"),
                    wrap: true,
                    ...(metric.help !== undefined ? { help: metric.help } : {}),
                  })
            return ui.col({ key: `${key}-m${index}`, gap: 1, minW: 0 }, [
              ui.text(metric.label, {
                size: 10,
                lineHeight: 14,
                color: "text-muted",
                noWrap: true,
                ...(metric.help !== undefined ? { help: metric.help } : {}),
              }),
              valueNode,
            ])
          }),
        ),
      )
      return ui.col(
        {
          key,
          w: "full",
          gap: 7,
          pad: 3,
          radius: 8,
          fill: "surface-1",
          border: "border-weak",
          borderWidth: 1,
        },
        children,
      )
    }
    case "composition": {
      const total = block.segments.reduce((sum, segment) => sum + Math.max(0, segment.value), 0)
      const children: UiNode[] = []
      const help = block.help !== undefined ? { help: block.help } : {}
      if (block.title !== undefined || block.ratioText !== undefined) {
        children.push(
          ui.row({ w: "full", gap: 8, justify: "between", align: "center", wrap: true, minW: 0 }, [
            ...(block.title !== undefined
              ? [
                  ui.text(block.title, {
                    size: 12,
                    lineHeight: 16,
                    weight: "semibold",
                    color: "text-strong",
                    grow: 1,
                    minW: 0,
                    wrap: true,
                    ...help,
                  }),
                ]
              : []),
            ...(block.ratioText !== undefined
              ? [
                  ui.text(block.ratioText, {
                    size: 12,
                    lineHeight: 16,
                    weight: "medium",
                    color: textColor(block.ratioTone ?? "base"),
                    tabular: true,
                    noWrap: true,
                    ...help,
                  }),
                ]
              : []),
          ]),
        )
      }
      children.push(
        ui.box(
          {
            w: "full",
            h: 10,
            radius: 999,
            fill: "surface-3",
            clip: true,
            role: "img",
            label: block.ratioText ?? block.title ?? "composition",
            ...help,
          },
          total > 0
            ? block.segments
                .filter((segment) => segment.value > 0)
                .map((segment) =>
                  ui.box({
                    w: percentWidth(Math.max(0, segment.value) / total),
                    h: 10,
                    fill: fillColor(segment.tone ?? "accent"),
                    ...(segment.help !== undefined ? { help: segment.help } : {}),
                  }),
                )
            : [],
        ),
      )
      if (block.caption !== undefined) {
        children.push(ui.text(block.caption, { size: 11, lineHeight: 15, color: "text-muted", wrap: true, ...help }))
      }
      const legend = block.legend === undefined ? undefined : legendNode(block.legend, `${key}-legend`)
      if (legend !== undefined) children.push(legend)
      return ui.col(
        {
          key,
          w: "full",
          gap: 7,
          pad: 3,
          radius: 8,
          fill: "surface-1",
          border: "border-weak",
          borderWidth: 1,
        },
        children,
      )
    }
    case "chart":
      return chartNode(block, context, key)
    case "rows": {
      const cards = block.cards === true
      const headerNodes: UiNode[] = []
      const help = block.help !== undefined ? { help: block.help } : {}
      if (block.title !== undefined || block.caption !== undefined || block.badge !== undefined) {
        const header: UiNode[] = []
        if (block.title !== undefined) {
          header.push(
            ui.text(block.title, {
              size: 12,
              lineHeight: 16,
              weight: "semibold",
              color: "text-strong",
              grow: 1,
              minW: 0,
              wrap: true,
              ...help,
            }),
          )
        }
        if (block.badge !== undefined) {
          header.push(badgeNode(block.badge, block.badgeTone ?? "warning", `${key}-badge`))
        }
        headerNodes.push(
          ui.col({ w: "full", gap: 2, px: 1, pt: 1 }, [
            ui.row({ w: "full", gap: 8, align: "center", minW: 0 }, header),
            ...(block.caption !== undefined
              ? [ui.text(block.caption, { size: 11, lineHeight: 15, color: "text-muted", wrap: true, ...help })]
              : []),
          ]),
        )
      }
      const body: UiNode[] = []
      if (block.items.length === 0) {
        if (block.empty !== undefined) {
          body.push(
            ui.text(block.empty, {
              size: 11,
              lineHeight: 16,
              color: "text-muted",
              wrap: true,
              px: 1,
              py: 1,
            }),
          )
        }
      } else if (cards) {
        body.push(
          ui.col(
            { w: "full", gap: 8 },
            block.items.map((row, index) =>
              rowNode(row, index, { ...context, keyPrefix: `${key}-r${index}` }, true),
            ),
          ),
        )
      } else {
        body.push(
          ui.col(
            { w: "full", gap: 1, px: 1, py: 1 },
            block.items.map((row, index) => rowNode(row, index, { ...context, keyPrefix: `${key}-r${index}` })),
          ),
        )
      }
      if (block.more !== undefined) {
        body.push(ui.text(block.more, { size: 11, lineHeight: 15, color: "text-muted", wrap: true, px: 1 }))
      }
      if (cards) {
        return ui.col({ key, w: "full", gap: 6 }, [...headerNodes, ...body])
      }
      return ui.col(
        {
          key,
          w: "full",
          gap: 2,
          pad: 1,
          radius: 8,
          fill: "surface-1",
          border: "border-weak",
          borderWidth: 1,
        },
        [...headerNodes, ...body],
      )
    }
    case "table":
      return tableNode(block, context, key)
    case "kv": {
      const children: UiNode[] = []
      const help = block.help !== undefined ? { help: block.help } : {}
      if (block.title !== undefined) {
        children.push(
          ui.text(block.title, {
            size: 12,
            lineHeight: 16,
            weight: "semibold",
            color: "text-strong",
            wrap: true,
            ...help,
          }),
        )
      }
      if (block.pairs.length > 0) {
        children.push(
          ui.row(
            { w: "full", gap: 10, wrap: true, align: "center" },
            block.pairs.map((pair, index) => {
              const pairHelp = pair.help !== undefined ? { help: pair.help } : {}
              return ui.row({ key: `${key}-p${index}`, gap: 3, align: "center", ...pairHelp }, [
                ui.text(pair.label, { size: 10, lineHeight: 15, color: "text-muted", noWrap: true, ...pairHelp }),
                ui.text(pair.value, {
                  size: 11,
                  lineHeight: 15,
                  color: textColor(pair.tone ?? "base"),
                  tabular: true,
                  wrap: true,
                  ...pairHelp,
                }),
              ])
            }),
          ),
        )
      }
      return ui.col(
        {
          key,
          w: "full",
          gap: 5,
          pad: 3,
          radius: 8,
          fill: "surface-1",
          border: "border-weak",
          borderWidth: 1,
        },
        children,
      )
    }
    case "text":
      return ui.text(block.text, {
        key,
        w: "full",
        px: 1,
        size: 11,
        lineHeight: 16,
        color: textColor(block.tone ?? "muted"),
        wrap: true,
        ...(block.help !== undefined ? { help: block.help } : {}),
      })
    case "callout": {
      const tone = block.tone ?? "warning"
      const marker = tone === "warning" || tone === "danger" ? "⚠" : "•"
      const children: UiNode[] = []
      const help = block.help !== undefined ? { help: block.help } : {}
      if (block.title !== undefined) {
        children.push(
          ui.text(block.title, {
            size: 12,
            lineHeight: 16,
            weight: "semibold",
            color: textColor(tone),
            wrap: true,
            ...help,
          }),
        )
      }
      children.push(ui.text(block.text, { size: 11, lineHeight: 16, color: textColor(tone), wrap: true, ...help }))
      return ui.row(
        {
          key,
          w: "full",
          gap: 6,
          pad: 2,
          radius: 6,
          fill: calloutFill(tone),
          border: textColor(tone),
          borderWidth: 1,
          align: "start",
        },
        [
          ui.text(marker, { size: 11, lineHeight: 16, color: textColor(tone), noWrap: true }),
          ui.col({ gap: 1, grow: 1, minW: 0 }, children),
        ],
      )
    }
    case "slot":
      return undefined
  }
}

export type NativeRenderOptions = {
  readonly onDrill?: ((row: PanelRow) => void) | undefined
  readonly widthPx?: number | undefined
  readonly keyPrefix?: string | undefined
  /** Client-owned nodes shown before the server blocks (for example Go quota). */
  readonly leading?: readonly UiNode[] | undefined
}

export function renderNativeView(view: NativeView, options: NativeRenderOptions = {}): UiNode {
  const context: RenderContext = {
    ...(options.onDrill !== undefined ? { onDrill: options.onDrill } : {}),
    widthPx: options.widthPx ?? 360,
    keyPrefix: options.keyPrefix ?? "native",
  }
  const blocks: UiNode[] = []
  view.blocks.forEach((block, index) => {
    const node = renderBlock(block, context, `${context.keyPrefix}-b${index}`)
    if (node !== undefined) blocks.push(node)
  })
  return ui.col(
    { w: "full", grow: 1, minH: 0, gap: 10, px: 3, py: 2, scrollY: true },
    [...(options.leading ?? []), ...blocks],
  )
}

function severityColor(severity: QuotaSeverity): NativeTone {
  if (severity === "danger") return "danger"
  if (severity === "warning") return "warning"
  return "accent"
}

function goMeterNode(label: string, meter: GoMeter, key: string): UiNode {
  const percent = Math.min(100, Math.max(0, Math.round(Number.isFinite(meter.percent) ? meter.percent : 0)))
  const tone = severityColor(meterSeverity(meter))
  const help = `${label} allowance: ${percent}% used, ${Math.max(0, 100 - percent)}% remaining · resets ${formatRenewalCompact(meter.resetsAt)}`
  return ui.col(
    { key, w: "full", gap: 2, help },
    [
      ui.row({ w: "full", gap: 6, justify: "between", align: "center", help }, [
        ui.text(label, { size: 11, lineHeight: 14, color: "text-muted", noWrap: true, help }),
        ui.text(`${percent}%`, {
          size: 11,
          lineHeight: 14,
          color: textColor(tone === "accent" ? "base" : tone),
          tabular: true,
          noWrap: true,
          help,
        }),
      ]),
      ui.box(
        {
          w: "full",
          h: 6,
          radius: 999,
          fill: "surface-3",
          clip: true,
          role: "img",
          label: `${label}: ${percent}% used`,
          help,
        },
        [ui.box({ w: `${percent}%`, h: 6, radius: 999, fill: fillColor(tone) })],
      ),
    ],
  )
}

/**
 * Compact native Go allowance card for the Desktop Session insights sidebar.
 * Mirrors `goSidebarLines` without characters: meters, forecast and renewal.
 */
export function renderGoCompactView(options: {
  state: QuotaFetch | undefined
  loading: boolean
  error?: string | undefined
  name: string
  now: number
  /** Clicking the card opens the `go` view in Usage insights. */
  onPress?: (() => void) | undefined
}): UiNode | undefined {
  if (options.state?.kind !== "ok") return undefined
  const quota = options.state.quota
  const forecast = forecastMonthly(quota.monthly, options.now)
  const status = quotaStatus(quota)
  let forecastText = "forecast too early"
  let forecastTone: NativeTone = "muted"
  if (forecast.reached || quota.monthly.limited) {
    forecastText = "monthly limit reached"
    forecastTone = "danger"
  } else if (forecast.available && quota.monthly.percent > 0) {
    forecastText = `~${Math.min(999, Math.round(forecast.projectedPercent))}% at reset · ${forecast.ratePerDay.toFixed(1)}%/day`
    forecastTone = forecast.severity === "normal" ? "muted" : forecast.severity === "danger" ? "danger" : "warning"
  } else if (forecast.available && quota.monthly.percent === 0) {
    forecastText = "forecast no usage yet"
  }
  const workspace = quota.workspace?.name ?? quota.workspace?.id ?? "workspace"
  return ui.col(
    {
      key: "go-compact",
      w: "full",
      gap: 7,
      pad: 3,
      radius: 8,
      fill: "surface-1",
      border: "border-weak",
      borderWidth: 1,
      ...(options.onPress !== undefined
        ? {
            hover: "surface-hover",
            press: "surface-press",
            cursor: "pointer",
            role: "button",
            focusable: true,
            label: "Open OpenCode Go in Usage insights",
            help: "open OpenCode Go in Usage insights",
            onPress: options.onPress,
          }
        : {}),
    },
    [
      ui.row({ w: "full", gap: 8, align: "center", justify: "between", minW: 0 }, [
        ui.row({ gap: 5, align: "center", grow: 1, minW: 0 }, [
          ui.text(options.name, { size: 12, lineHeight: 16, weight: "semibold", color: "accent", noWrap: true }),
          ui.text(`· ${workspace}`, { size: 11, lineHeight: 15, color: "text-muted", truncate: true, grow: 1, minW: 0 }),
        ]),
        ui.box({ px: 2, py: 1, radius: 999, fill: "surface-2" }, [
          ui.text(status, {
            size: 10,
            lineHeight: 14,
            color: status === "active" ? "text-muted" : "status-danger",
            noWrap: true,
          }),
        ]),
      ]),
      ui.col({ w: "full", gap: 6 }, [
        goMeterNode("5h", quota.rolling, "go-rolling"),
        goMeterNode("weekly", quota.weekly, "go-weekly"),
        goMeterNode("monthly", quota.monthly, "go-monthly"),
      ]),
      ui.text(forecastText, {
        size: 11,
        lineHeight: 15,
        color: textColor(forecastTone),
        weight: "medium",
        wrap: true,
        help: "Projected monthly usage at reset from the cycle's average pace.",
      }),
      ui.text(`renews ${formatRenewalCompact(quota.monthly.resetsAt)}`, {
        size: 10,
        lineHeight: 14,
        color: "text-muted",
        wrap: true,
        help: "Monthly allowance reset reported by the host.",
      }),
      ...(options.loading
        ? [ui.text("refreshing…", { size: 10, lineHeight: 14, color: "text-muted" })]
        : []),
      ...(options.error !== undefined && options.error !== ""
        ? [
            ui.text(`quota refresh failed: ${options.error}`, {
              size: 10,
              lineHeight: 14,
              color: "status-warning",
              wrap: true,
            }),
          ]
        : []),
    ],
  )
}
