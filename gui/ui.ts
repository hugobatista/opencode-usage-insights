import ui from "@opencode/ui"
import type { PanelLine, PanelPart, PanelTone } from "./lib/panel-data"
import {
  formatCountdown,
  formatRenewal,
  meterSeverity,
  quotaChart,
  quotaStatus,
  type GoMeter,
  type QuotaFetch,
} from "./lib/quota"

/** Semantic token for a panel line tone. */
export function toneColor(tone: PanelTone | undefined): Color {
  if (tone === "muted") return "text-muted"
  if (tone === "warning") return "status-warning"
  if (tone === "danger") return "status-danger"
  if (tone === "accent") return "accent"
  if (tone === "success") return "status-success"
  return "text-base"
}

function partsOf(line: PanelLine): readonly PanelPart[] {
  if (line.parts !== undefined && line.parts.length > 0) return line.parts
  return [{ text: line.text, ...(line.tone !== undefined ? { tone: line.tone } : {}) }]
}

function lineRich(line: PanelLine): UiNode {
  return ui.rich(
    partsOf(line).map((part) => ({
      text: part.text,
      color: toneColor(part.tone ?? line.tone),
      mono: true,
    })),
    {
      mono: true,
      size: 12,
      lineHeight: 18,
      noWrap: true,
      wrap: false,
      selectable: false,
    },
  )
}

export function renderPanelLine(line: PanelLine, key: string, onDrill?: () => void): UiNode {
  if (onDrill === undefined) {
    return ui.box({ key, w: "full", minH: 18, px: 1, gap: 0 }, [lineRich(line)])
  }
  return ui.box(
    {
      key,
      w: "full",
      minH: 18,
      px: 1,
      gap: 0,
      radius: 3,
      hover: "surface-hover",
      press: "surface-press",
      cursor: "pointer",
      role: "button",
      label: line.text,
      onPress: () => onDrill(),
    },
    [lineRich(line)],
  )
}

export function renderLines(
  lines: readonly PanelLine[],
  version: string,
  onDrill?: (line: PanelLine) => void,
  keyPrefix = "line",
): UiNode {
  if (lines.length > 80) {
    return ui.virtualList({
      w: "full",
      grow: 1,
      minH: 0,
      count: lines.length,
      estimatedRowHeight: 18,
      version,
      scrollY: true,
      renderRow: (index) => {
        const line = lines[index]
        if (line === undefined) return ui.box({ h: 18 })
        return renderPanelLine(line, `${keyPrefix}-${index}`, line.row === undefined || onDrill === undefined ? undefined : () => onDrill(line))
      },
    })
  }
  return ui.col(
    { w: "full", grow: 1, minH: 0, gap: 0, px: 1, py: 1, scrollY: true },
    lines.map((line, index) =>
      renderPanelLine(line, `${keyPrefix}-${index}`, line.row === undefined || onDrill === undefined ? undefined : () => onDrill(line)),
    ),
  )
}

export function statusMessage(text: string, tone: "muted" | "danger" | "warning" = "muted", help?: string): UiNode {
  return ui.box({ w: "full", px: 2, py: 2, gap: 4 }, [
    ui.text(text, {
      size: 12,
      lineHeight: 18,
      color: tone === "danger" ? "status-danger" : tone === "warning" ? "status-warning" : "text-muted",
      ...(help !== undefined ? { help } : {}),
    }),
  ])
}

export function toolButton(
  text: string,
  onPress: () => void,
  options?: { readonly variant?: ButtonVariant; readonly disabled?: boolean; readonly key?: string; readonly help?: string },
): UiNode {
  return ui.button({
    ...(options?.key !== undefined ? { key: options.key } : {}),
    text,
    size: "small",
    variant: options?.variant ?? "neutral",
    ...(options?.disabled === true ? { disabled: true } : {}),
    ...(options?.help !== undefined ? { help: options.help } : {}),
    onPress: () => onPress(),
  })
}

function severityColor(severity: "normal" | "warning" | "danger"): Color {
  if (severity === "warning") return "status-warning"
  if (severity === "danger") return "status-danger"
  return "accent"
}

function meterView(label: string, meter: GoMeter, now: number): UiNode {
  const percent = Math.min(100, Math.max(0, Math.round(Number.isFinite(meter.percent) ? meter.percent : 0)))
  const severity = meterSeverity(meter)
  const reached = meter.limited || percent >= 100
  const countdown = formatCountdown(meter.resetsAt, now)
  const valueColor = severity === "normal" ? "text-muted" : severityColor(severity)
  const help = `${label} window: ${percent}% used, ${Math.max(0, 100 - percent)}% remaining · ${
    countdown === "due" ? "resets due" : `resets in ${countdown}`
  }`
  return ui.col({ w: "full", gap: 5, help }, [
    ui.row({ w: "full", gap: 4, justify: "between", align: "start", wrap: true, help }, [
      ui.text(label, { size: 12, lineHeight: 16, weight: "medium", help }),
      ui.text(
        `${reached ? "rate-limited" : `${percent}% used`} · ${countdown === "due" ? "resets due" : `resets in ${countdown}`}`,
        { size: 12, lineHeight: 16, color: valueColor, tabular: true, noWrap: true, help },
      ),
    ]),
    ui.row(
      {
        w: "full",
        h: 10,
        radius: 999,
        fill: "surface-3",
        clip: true,
        role: "img",
        label: `${label}: ${percent}% used`,
        help,
      },
      [ui.box({ w: `${percent}%`, h: 10, fill: severityColor(severity), radius: 999 })],
    ),
  ])
}

export type GoQuotaViewOptions = {
  readonly state: QuotaFetch | undefined
  readonly loading: boolean
  readonly error: string | undefined
  readonly name: string
  readonly now: number
  readonly openLabel: string
  readonly onOpen: (url: string) => void
}

export function renderGoQuotaView(options: GoQuotaViewOptions): UiNode {
  const quota = options.state?.kind === "ok" ? options.state.quota : undefined
  if (quota === undefined) {
    if (options.error !== undefined) {
      return statusMessage(`Go quota unavailable: ${options.error}`, "danger")
    }
    if (options.state?.kind === "none") {
      const body =
        options.state.reason === "console"
          ? "Connect OpenCode Console with /connect to see your Go allowance."
          : "This workspace has no active OpenCode Go subscription."
      return ui.col({ w: "full", px: 3, py: 3, gap: 6 }, [
        ui.text("OpenCode Go", { size: 13, lineHeight: 18, weight: "semibold" }),
        ui.text(options.name, { size: 12, lineHeight: 18, color: "text-strong" }),
        ui.text(body, { size: 12, lineHeight: 18, color: "text-muted", wrap: true }),
      ])
    }
    return statusMessage("Reading OpenCode Go quota…")
  }

  const now = options.now
  const chart = quotaChart(quota.monthly, now)
  const status = quotaStatus(quota)
  const current = chart.current
  const projectedPercent = chart.projectedPercent
  const projectionWidth = Math.max(0, Math.min(100 - current, chart.forecast - current))
  const noUsage = quota.monthly.percent === 0
  const average = chart.available && !chart.reached && quota.monthly.percent > 0 ? chart.ratePerDay.toFixed(1) : undefined
  const renewal = formatRenewal(quota.monthly.resetsAt)
  const renewalCountdown = formatCountdown(quota.monthly.resetsAt, now)
  const workspace = quota.workspace?.name ?? quota.workspace?.id ?? "workspace"
  const forecastValue = chart.reached
    ? "Monthly limit reached"
    : noUsage
      ? "No monthly usage yet"
      : !chart.available
        ? "Too early in the cycle"
        : `~${projectedPercent}% at reset · ${Math.max(0, 100 - projectedPercent)}% headroom`
  const forecastNote = chart.reached
    ? "The monthly allowance is used up."
    : noUsage
      ? "The monthly cycle has no usage yet."
      : !chart.available
        ? "The cycle is too young for a reliable average pace."
        : chart.over && chart.exhaustAt !== undefined
          ? `At this pace the allowance runs out around ${formatRenewal(chart.exhaustAt)}.`
          : "Based on the average pace since the monthly cycle started."

  const header = ui.row({ w: "full", gap: 10, justify: "between", align: "center" }, [
    ui.row({ gap: 6, align: "center", grow: 1, minW: 0 }, [
      ui.text(options.name, { size: 13, lineHeight: 18, weight: "semibold", color: "text-base" }),
      ui.text(`· ${workspace}`, { size: 12, lineHeight: 18, color: "text-muted", truncate: true, grow: 1, minW: 0 }),
    ]),
    ui.box({ px: 2, py: 1, radius: 999, fill: "surface-1" }, [
      ui.text(status, { size: 11, lineHeight: 16, color: status === "active" ? "text-muted" : "status-danger" }),
    ]),
  ])

  const forecastHelp =
    "Now = current monthly usage; forecast = projected percentage at reset from the cycle's average pace; headroom = 100% - forecast."
  const forecast = ui.col({ w: "full", gap: 7, pad: 3, border: "border-weak", borderWidth: 1, radius: 8, fill: "surface-1" }, [
    ui.row({ w: "full", gap: 4, justify: "between", align: "center", wrap: true, help: forecastHelp }, [
      ui.text("Forecast at renewal", { size: 12, lineHeight: 16, weight: "semibold", help: forecastHelp }),
      ui.text(forecastValue, {
        size: 12,
        lineHeight: 16,
        color: chart.severity === "normal" ? "text-muted" : severityColor(chart.severity),
        tabular: true,
        wrap: true,
        help: forecastHelp,
      }),
    ]),
    ui.row(
      {
        w: "full",
        h: 10,
        radius: 999,
        fill: "surface-3",
        clip: true,
        role: "img",
        label: `Monthly forecast: ${current}% now, ~${projectedPercent}% at reset`,
        help: forecastHelp,
      },
      [
        ui.box({ w: `${current}%`, h: 10, fill: chart.reached ? "status-danger" : "accent" }),
      ...(projectionWidth > 0
        ? [
            ui.box({
              w: `${projectionWidth}%`,
              h: 10,
              fill: chart.over ? "status-danger" : "status-warning",
              opacity: 0.55,
            }),
          ]
        : []),
      ],
    ),
    ui.row({ w: "full", gap: 6, wrap: true, help: forecastHelp }, [
      ui.text(`Now ${current}%`, { size: 11, lineHeight: 15, color: "text-muted", tabular: true, help: forecastHelp }),
      ui.text(`Forecast ~${projectedPercent}%`, { size: 11, lineHeight: 15, color: "text-muted", tabular: true, help: forecastHelp }),
      ui.text(`${Math.max(0, 100 - projectedPercent)}% headroom`, { size: 11, lineHeight: 15, color: "text-muted", tabular: true, help: forecastHelp }),
    ]),
    ...(average !== undefined
      ? [ui.text(`Averaging ${average}% a day`, { size: 12, lineHeight: 16, color: "text-muted", tabular: true, help: "Average monthly-cycle usage pace since the cycle started." })]
      : []),
    ui.text(
      chart.reached
        ? `Renews ${renewal}`
        : `Renews ${renewal} · ${renewalCountdown === "due" ? "renewal due" : `in ${renewalCountdown}`}`,
      { size: 12, lineHeight: 16, color: "text-base", tabular: true, wrap: true, help: "Monthly allowance reset reported by the host." },
    ),
    ui.text(forecastNote, { size: 11, lineHeight: 15, color: "text-muted", wrap: true, help: forecastHelp }),
  ])

  const footer: UiNode[] = []
  const usageUrl = quota.workspace?.usageURL
  if (usageUrl !== undefined && usageUrl !== "") {
    footer.push(toolButton(options.openLabel, () => options.onOpen(usageUrl)))
  }
  if (options.loading) {
    footer.push(ui.text("Refreshing…", { size: 11, lineHeight: 15, color: "text-muted" }))
  }
  if (options.error !== undefined) {
    footer.push(ui.text(`Refresh failed: ${options.error}`, { size: 11, lineHeight: 15, color: "status-warning", wrap: true }))
  }

  return ui.col({ w: "full", pad: 3, gap: 14, color: "text-base" }, [
    header,
    ui.col({ w: "full", gap: 10 }, [
      meterView("Rolling", quota.rolling, now),
      meterView("Weekly", quota.weekly, now),
      meterView("Monthly", quota.monthly, now),
    ]),
    forecast,
    ...(footer.length > 0 ? [ui.row({ w: "full", gap: 10, align: "center", wrap: true }, footer)] : []),
  ])
}
