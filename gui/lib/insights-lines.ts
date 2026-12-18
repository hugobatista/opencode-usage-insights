import { formatCost, formatMoney, formatTokens } from "./core"
import { barCell, richLine, textOf } from "./graph"
import {
  count,
  fitTable,
  fitRichTable,
  formatCount,
  formatPercent,
  formatTableRow,
  hitBarCell,
  richTable,
  richTableRow,
  shareBarCell,
  truncate,
  type PanelLine,
  type PanelTone,
  type RichTableColumn,
} from "./panel-data"
import { billedTokens } from "./usage"
import type {
  AgentUsage,
  ContextStats,
  ConversationUsage,
  Recommendation,
  SourceAttribution,
  StartCostRow,
} from "./types"

const HEADER: PanelTone = "accent"

function money(usage: { cost: number; listCost: number }, estimates: boolean): string {
  const shown = estimates ? formatMoney(usage.cost, usage.listCost) : undefined
  return shown ?? formatCost(usage.cost)
}

function promptOf(usage: { input: number; cached: number; cacheWrite: number }): number {
  return usage.input + usage.cached + usage.cacheWrite
}

export function agentsLines(rows: readonly AgentUsage[], width: number, limit = 40, estimates = true): PanelLine[] {
  const totalPrompt = rows.reduce((sum, row) => sum + promptOf(row.usage), 0)
  return richTable(
    rows,
    [
      { header: "agent", width: 12, max: 32, cell: (row) => row.agent },
      { header: "steps", width: 6, align: "right", cell: (row) => formatCount(row.usage.steps) },
      { header: "sess", width: 5, align: "right", priority: 5, cell: (row) => formatCount(row.sessions) },
      { header: "prompt", width: 7, max: 10, align: "right", priority: 2, cell: (row) => formatTokens(promptOf(row.usage)) },
      { header: "cached", width: 7, max: 10, align: "right", priority: 3, cell: (row) => formatTokens(row.usage.cached) },
      {
        header: "hit",
        width: 12,
        max: 15,
        align: "right",
        priority: 4,
        cell: (row, column) => {
          const prompt = promptOf(row.usage)
          return hitBarCell(prompt > 0 ? row.usage.cached / prompt : undefined, column)
        },
      },
      { header: "out", width: 7, max: 9, align: "right", priority: 6, cell: (row) => formatTokens(row.usage.output + row.usage.reasoning) },
      { header: "cost", width: 8, max: 9, align: "right", priority: 1, cell: (row) => money(row.usage, estimates) },
      {
        header: "share",
        width: 11,
        max: 13,
        align: "right",
        priority: 7,
        cell: (row, column) => shareBarCell(totalPrompt > 0 ? promptOf(row.usage) / totalPrompt : undefined, column),
      },
    ],
    width,
    {
      limit,
      empty: "no usage recorded for this range",
      more: (remaining) => `… ${count(remaining, "more agent")} · narrow the range`,
    },
  )
}

function basename(path: string): string {
  if (path === "") return ""
  const parts = path.replace(/[\\/]+$/, "").split(/[\\/]/)
  return parts[parts.length - 1] || path
}

function titleOf(title: string): string {
  return title.trim() || "Untitled"
}

export function conversationLines(
  rows: readonly ConversationUsage[],
  width: number,
  options: { limit?: number | undefined; estimates?: boolean | undefined; totalTokens: number },
): PanelLine[] {
  const limit = options.limit ?? 5
  const estimates = options.estimates !== false
  const lines: PanelLine[] = [{ text: "largest conversations", tone: HEADER }]
  if (rows.length === 0) {
    lines.push({ text: truncate("no conversations in this range", width), tone: "muted" })
    return lines
  }
  type View = {
    title: string
    dir: string
    sessions: string
    agents: string
    tokens: string
    share: number | undefined
    shareText: string
    cost: string
  }
  const viewOf = (row: ConversationUsage): View => {
    const tokens = billedTokens(row.usage)
    const share = options.totalTokens > 0 ? tokens / options.totalTokens : undefined
    return {
      title: titleOf(row.title),
      dir: basename(row.directory),
      sessions: row.subagents > 0 ? `${row.sessions} (${row.subagents} sub)` : formatCount(row.sessions),
      agents: row.agents.join(", "),
      tokens: formatTokens(tokens),
      share,
      shareText: formatPercent(share, 0),
      cost: money(row.usage, estimates),
    }
  }
  const columns: readonly RichTableColumn<View>[] = [
    { header: "title", width: 14, max: 36, cell: (row) => row.title },
    { header: "folder", width: 10, max: 20, priority: 4, cell: (row) => row.dir },
    { header: "sess", width: 5, align: "right", priority: 5, cell: (row) => row.sessions },
    { header: "agents", width: 10, max: 18, priority: 3, cell: (row) => row.agents },
    { header: "tokens", width: 7, max: 10, align: "right", cell: (row) => row.tokens },
    {
      header: "share",
      width: 11,
      max: 13,
      align: "right",
      priority: 2,
      cell: (row, column) => shareBarCell(row.share, column),
    },
    { header: "cost", width: 8, max: 9, align: "right", priority: 1, cell: (row) => row.cost },
  ]
  const fitted = fitRichTable(columns, width)
  if (fitted.length === 0) {
    lines.push({ text: truncate("no room for a table at this width", width), tone: "muted" })
    return lines
  }
  lines.push({
    text: formatTableRow(
      fitted.map((column) => column.header),
      fitted.map((column) => column.width),
      fitted.map((column) => column.align),
    ),
    tone: HEADER,
  })
  for (const row of rows.slice(0, limit)) {
    lines.push(
      richLine(richTableRow(fitted, viewOf(row)), {
        tone: "base",
        row: { kind: "conversation", value: row.rootID },
      }),
    )
  }
  if (rows.length > limit) lines.push({ text: truncate(`… ${count(rows.length - limit, "more conversation")}`, width), tone: "muted" })
  return lines
}

export function sourceLines(attribution: SourceAttribution, width: number): PanelLine[] {
  const lines: PanelLine[] = [
    { text: "what entered the context", tone: HEADER },
    { text: truncate("growth between steps, shared by item size and carried to later re-reads (≈ estimate)", width), tone: "muted" },
  ]
  if (attribution.truncated) {
    lines.push({ text: truncate("period too large to attribute without truncation", width), tone: "warning" })
    return lines
  }
  if (attribution.rows.length === 0) {
    lines.push({ text: truncate("no context growth attributed in this range", width), tone: "muted" })
    return lines
  }
  const totalDown = attribution.rows.reduce((sum, row) => sum + row.downstream, 0)
  type View = { source: string; count: string; entered: string; reread: string; share: string }
  const columns = fitTable<View>(
    [
      { header: "source", width: 14, max: 32, cell: (row) => row.source },
      { header: "count", width: 6, align: "right", priority: 3, cell: (row) => row.count },
      { header: "entered", width: 8, max: 10, align: "right", priority: 1, cell: (row) => row.entered },
      { header: "re-read", width: 8, max: 10, align: "right", priority: 2, cell: (row) => row.reread },
      { header: "share", width: 6, align: "right", priority: 4, cell: (row) => row.share },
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
    tone: HEADER,
  })
  const rows = [...attribution.rows].sort((a, b) => b.downstream - a.downstream || a.key.localeCompare(b.key)).slice(0, 20)
  for (const row of rows) {
    const view: View = {
      source: row.key.startsWith("skill:") ? `skill: ${row.key.slice(6)}` : row.key === "skill" ? "skill (unnamed)" : row.key,
      count: formatCount(row.count),
      entered: `≈${formatTokens(row.growth)}`,
      reread: `≈${formatTokens(row.downstream)}`,
      share: formatPercent(totalDown > 0 ? row.downstream / totalDown : undefined, 0),
    }
    lines.push({
      text: formatTableRow(
        columns.map((column) => column.cell(view)),
        columns.map((column) => column.width),
        columns.map((column) => column.align),
      ),
      tone: "base",
    })
  }
  if (attribution.rows.length > rows.length) {
    lines.push({ text: truncate(`… ${count(attribution.rows.length - rows.length, "more source")}`, width), tone: "muted" })
  }
  return lines
}

/** Placeholder replaced by the TUI/Desktop with the live fixed-context table. */
export function fixedContextSlotLine(): PanelLine {
  return {
    text: "fixed context is measured live by the TUI and Desktop client",
    tone: "muted",
    slot: "fixedContext",
  }
}


export function startCostLines(rows: readonly StartCostRow[], width: number): PanelLine[] {
  const lines: PanelLine[] = [{ text: "cost to start a session", tone: HEADER }]
  if (rows.length === 0) {
    lines.push({ text: truncate("no session started in this period", width), tone: "muted" })
    return lines
  }
  const maxMedian = Math.max(0, ...rows.map((row) => row.median))
  lines.push(
    ...richTable(
      rows,
      [
        { header: "agent", width: 14, max: 32, cell: (row) => row.agent },
        {
          header: "median tokens",
          width: 16,
          max: 22,
          align: "right",
          cell: (row, column) => {
            const parts = barCell(maxMedian > 0 ? row.median / maxMedian : undefined, formatTokens(row.median), column, "accent")
            return { text: textOf(parts), parts }
          },
        },
        { header: "new sessions", width: 12, align: "right", priority: 1, cell: (row) => formatCount(row.samples) },
      ],
      width,
    ),
  )
  return lines
}

export function recommendationsLines(rows: readonly Recommendation[], width: number): PanelLine[] {
  const lines: PanelLine[] = [{ text: "what to do", tone: HEADER }]
  if (rows.length === 0) {
    lines.push({ text: truncate("nothing stands out in this range", width), tone: "muted" })
    return lines
  }
  lines.push({ text: truncate("open a recommendation to see the affected items and the exact threshold", width), tone: "muted" })
  rows.forEach((row, index) => {
    lines.push({
      text: truncate(`${index + 1}. ${row.figure}`, width),
      tone: "base",
      row: { kind: "recommendation", value: row.rule },
    })
    const setting = row.setting === undefined ? "" : ` · setting ${row.setting}`
    lines.push({ text: truncate(`   ${row.advice}${setting}`, width), tone: "muted" })
  })
  return lines
}

export function tokensSummaryLines(data: {
  tokens: number
  steps: number
  conversations: number
  subagents: number
  cacheHit: number | undefined
  burn: { tokens: number; perHour: number }
  width: number
}): PanelLine[] {
  const { width } = data
  const cache = data.cacheHit === undefined ? "–" : formatPercent(data.cacheHit, 0)
  const lines: PanelLine[] = [
    { text: "tokens", tone: HEADER },
    {
      text: truncate(
        `${formatTokens(data.tokens)} tokens · ${formatCount(data.steps)} steps · ${formatCount(data.conversations)} conversations · ${formatCount(data.subagents)} sub-agents · cache ${cache}`,
        width,
      ),
      tone: "base",
    },
    {
      text: truncate(
        `last 5h ${formatTokens(data.burn.tokens)} tokens · ${formatTokens(data.burn.perHour)}/hour`,
        width,
      ),
      tone: "muted",
    },
  ]
  return lines
}

export function contextRowNote(context: ContextStats, width: number): PanelLine {
  return {
    text: truncate(
      `context mean ${formatTokens(context.meanContext)} · max ${formatTokens(context.maxContext)} · ${formatCount(context.stepsOver300k)} steps over 300k`,
      width,
    ),
    tone: "muted",
  }
}
