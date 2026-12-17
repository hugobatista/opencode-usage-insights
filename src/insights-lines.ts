import { formatCost, formatMoney, formatTokens } from "./core"
import {
  count,
  fitTable,
  formatCount,
  formatPercent,
  formatTableRow,
  truncate,
  type PanelLine,
  type PanelTone,
} from "./panel-data"
import {
  billedTokens,
  type AgentUsage,
  type ContextStats,
  type ConversationUsage,
  type Recommendation,
  type SourceAttribution,
  type SourceRow,
  type StandingGroupHistory,
  type StandingSnapshot,
  type StartCostRow,
} from "./stats/insights"

const HEADER: PanelTone = "accent"

function money(usage: { cost: number; listCost: number }, estimates: boolean): string {
  const shown = estimates ? formatMoney(usage.cost, usage.listCost) : undefined
  return shown ?? formatCost(usage.cost)
}

function promptOf(usage: { input: number; cached: number; cacheWrite: number }): number {
  return usage.input + usage.cached + usage.cacheWrite
}

function hitOf(usage: { input: number; cached: number; cacheWrite: number }): string {
  const prompt = promptOf(usage)
  return prompt > 0 ? formatPercent(usage.cached / prompt, 0) : "–"
}

export function agentsLines(rows: readonly AgentUsage[], width: number, limit = 40, estimates = true): PanelLine[] {
  type View = {
    agent: string
    steps: string
    sessions: string
    prompt: string
    cached: string
    hit: string
    output: string
    cost: string
  }
  const columns = fitTable<View>(
    [
      { header: "agent", width: 12, max: 32, cell: (row) => row.agent },
      { header: "steps", width: 6, align: "right", cell: (row) => row.steps },
      { header: "sess", width: 5, align: "right", priority: 5, cell: (row) => row.sessions },
      { header: "prompt", width: 7, max: 10, align: "right", priority: 2, cell: (row) => row.prompt },
      { header: "cached", width: 7, max: 10, align: "right", priority: 3, cell: (row) => row.cached },
      { header: "hit", width: 6, max: 7, align: "right", priority: 4, cell: (row) => row.hit },
      { header: "out", width: 7, max: 9, align: "right", priority: 6, cell: (row) => row.output },
      { header: "cost", width: 8, max: 9, align: "right", priority: 1, cell: (row) => row.cost },
    ],
    width,
  )
  if (columns.length === 0) return [{ text: truncate("no room for a table at this width", width), tone: "muted" }]
  const lines: PanelLine[] = [
    {
      text: formatTableRow(
        columns.map((column) => column.header),
        columns.map((column) => column.width),
        columns.map((column) => column.align),
      ),
      tone: HEADER,
    },
  ]
  for (const row of rows.slice(0, limit)) {
    const view: View = {
      agent: row.agent,
      steps: formatCount(row.usage.steps),
      sessions: formatCount(row.sessions),
      prompt: formatTokens(promptOf(row.usage)),
      cached: formatTokens(row.usage.cached),
      hit: hitOf(row.usage),
      output: formatTokens(row.usage.output + row.usage.reasoning),
      cost: money(row.usage, estimates),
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
  if (rows.length > limit) {
    lines.push({ text: truncate(`… ${count(rows.length - limit, "more agent")} · narrow the range`, width), tone: "muted" })
  }
  if (rows.length === 0) lines.push({ text: truncate("no usage recorded for this range", width), tone: "muted" })
  return lines
}

function basename(path: string): string {
  if (path === "") return ""
  const parts = path.replace(/[\\/]+$/, "").split(/[\\/]/)
  return parts[parts.length - 1] || path
}

function maskDirectory(directory: string, hidden: boolean): string {
  if (directory === "") return ""
  return hidden ? "[hidden]" : basename(directory)
}

function maskTitle(title: string, hidden: boolean): string {
  if (hidden) return "[hidden]"
  return title.trim() || "Untitled"
}

export function conversationLines(
  rows: readonly ConversationUsage[],
  width: number,
  options: { hidden: boolean; limit?: number | undefined; estimates?: boolean | undefined; totalTokens: number },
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
    share: string
    cost: string
  }
  const columns = fitTable<View>(
    [
      { header: "title", width: 14, max: 36, cell: (row) => row.title },
      { header: "folder", width: 10, max: 20, priority: 4, cell: (row) => row.dir },
      { header: "sess", width: 5, align: "right", priority: 5, cell: (row) => row.sessions },
      { header: "agents", width: 10, max: 18, priority: 3, cell: (row) => row.agents },
      { header: "tokens", width: 7, max: 10, align: "right", cell: (row) => row.tokens },
      { header: "share", width: 6, align: "right", priority: 2, cell: (row) => row.share },
      { header: "cost", width: 8, max: 9, align: "right", priority: 1, cell: (row) => row.cost },
    ],
    width,
  )
  if (columns.length === 0) {
    lines.push({ text: truncate("no room for a table at this width", width), tone: "muted" })
    return lines
  }
  lines.push({
    text: formatTableRow(
      columns.map((column) => column.header),
      columns.map((column) => column.width),
      columns.map((column) => column.align),
    ),
    tone: HEADER,
  })
  for (const row of rows.slice(0, limit)) {
    const tokens = billedTokens(row.usage)
    const view: View = {
      title: maskTitle(row.title, options.hidden),
      dir: maskDirectory(row.directory, options.hidden),
      sessions: row.subagents > 0 ? `${row.sessions} (${row.subagents} sub)` : formatCount(row.sessions),
      agents: row.agents.join(", "),
      tokens: formatTokens(tokens),
      share: formatPercent(options.totalTokens > 0 ? tokens / options.totalTokens : undefined, 0),
      cost: money(row.usage, estimates),
    }
    lines.push({
      text: formatTableRow(
        columns.map((column) => column.cell(view)),
        columns.map((column) => column.width),
        columns.map((column) => column.align),
      ),
      tone: "base",
      row: { kind: "conversation", value: row.rootID },
    })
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
      source: row.key,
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

/** Placeholder replaced by the TUI/Desktop with the live standing table. */
export function standingSlotLine(): PanelLine {
  return {
    text: "standing context is measured live by the TUI and Desktop client",
    tone: "muted",
    slot: "standing",
  }
}

const ROW_LABEL: Record<keyof StandingSnapshot["rows"], string> = {
  agentPrompt: "agent prompt",
  instructions: "instructions",
  tools: "tools",
  skills: "skills",
  codemode: "OpenCode instructions",
  other: "other",
}

function dayLabel(ms: number): string {
  const date = new Date(ms)
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
  return `${String(date.getUTCDate()).padStart(2, "0")} ${months[date.getUTCMonth()]}`
}

export function standingHistoryLines(groups: readonly StandingGroupHistory[], width: number, hidden: boolean): PanelLine[] {
  const visible = groups.filter((group) => group.changed)
  if (visible.length === 0) return []
  const lines: PanelLine[] = [{ text: "", tone: "muted" }, { text: "standing history", tone: HEADER }]
  for (const group of visible) {
    const label = [group.agent, group.directory === "" ? "" : maskDirectory(group.directory, hidden)].filter((part) => part !== "").join(" · ")
    lines.push({ text: truncate(label, width), tone: "base", row: { kind: "standing", value: group.agent, ...(group.directory !== "" ? { variant: group.directory } : {}) } })
    const when = group.baseline === undefined ? "first measurement" : `since ${dayLabel(group.baseline.firstAt)}`
    const delta = group.deltas
      .slice()
      .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))
      .slice(0, 4)
      .map((entry) => `${ROW_LABEL[entry.key]} ${entry.delta > 0 ? "+" : "−"}${formatTokens(Math.abs(entry.delta))}`)
      .join(" · ")
    const line =
      delta === "" && group.baseline !== undefined && group.baseline.fingerprint === group.latest.fingerprint
        ? `  ${when}: total ${formatTokens(group.latest.total)} · composition changed and returned`
        : `  ${when}: total ${formatTokens(group.baseline?.total ?? 0)} → ${formatTokens(group.latest.total)} (${
            group.totalDelta >= 0 ? "+" : "−"
          }${formatTokens(Math.abs(group.totalDelta))})${delta === "" ? "" : ` · ${delta}`}`
    lines.push({ text: truncate(line, width), tone: "muted" })
  }
  return lines
}

export function standingDetailLines(group: StandingGroupHistory, width: number, hidden: boolean): PanelLine[] {
  const lines: PanelLine[] = []
  const label = [group.agent, group.directory === "" ? "" : maskDirectory(group.directory, hidden)].filter((part) => part !== "").join(" · ")
  lines.push({ text: `standing ${label}`, tone: "accent" })
  type View = {
    when: string
    total: string
    delta: string
    agent: string
    instr: string
    tools: string
    skills: string
    opencode: string
    other: string
  }
  const columns = fitTable<View>(
    [
      { header: "when", width: 7, cell: (row) => row.when },
      { header: "total", width: 7, max: 10, align: "right", cell: (row) => row.total },
      { header: "delta", width: 7, max: 9, align: "right", priority: 5, cell: (row) => row.delta },
      { header: "agent", width: 6, max: 9, align: "right", priority: 2, cell: (row) => row.agent },
      { header: "instr", width: 6, max: 9, align: "right", priority: 3, cell: (row) => row.instr },
      { header: "tools", width: 6, max: 9, align: "right", cell: (row) => row.tools },
      { header: "skills", width: 6, max: 9, align: "right", priority: 4, cell: (row) => row.skills },
      { header: "opencode", width: 8, max: 10, align: "right", priority: 6, cell: (row) => row.opencode },
      { header: "other", width: 6, max: 9, align: "right", priority: 7, cell: (row) => row.other },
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
  const list = group.snapshots
  let previous: StandingSnapshot | undefined
  for (const snapshot of list) {
    const delta = previous === undefined ? "" : `${snapshot.total - previous.total >= 0 ? "+" : "−"}${formatTokens(Math.abs(snapshot.total - previous.total))}`
    const view: View = {
      when: dayLabel(snapshot.firstAt),
      total: formatTokens(snapshot.total),
      delta,
      agent: formatTokens(snapshot.rows.agentPrompt),
      instr: formatTokens(snapshot.rows.instructions),
      tools: formatTokens(snapshot.rows.tools),
      skills: formatTokens(snapshot.rows.skills),
      opencode: formatTokens(snapshot.rows.codemode),
      other: formatTokens(snapshot.rows.other),
    }
    lines.push({
      text: formatTableRow(
        columns.map((column) => column.cell(view)),
        columns.map((column) => column.width),
        columns.map((column) => column.align),
      ),
      tone: "base",
    })
    previous = snapshot
  }
  if (group.latest.toolsCount > 0 || group.latest.skillsCount > 0) {
    lines.push({
      text: truncate(`counts at latest: tools ${group.latest.toolsCount} · skills ${group.latest.skillsCount}`, width),
      tone: "muted",
    })
  }
  return lines
}

export function startCostLines(rows: readonly StartCostRow[], width: number): PanelLine[] {
  const lines: PanelLine[] = [{ text: "cost to start a session", tone: HEADER }]
  if (rows.length === 0) {
    lines.push({ text: truncate("no session started in this period", width), tone: "muted" })
    return lines
  }
  type View = { agent: string; median: string; samples: string }
  const columns = fitTable<View>(
    [
      { header: "agent", width: 14, max: 32, cell: (row) => row.agent },
      { header: "median tokens", width: 13, align: "right", cell: (row) => row.median },
      { header: "new sessions", width: 12, align: "right", priority: 1, cell: (row) => row.samples },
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
  for (const row of rows) {
    const view: View = {
      agent: row.agent,
      median: formatTokens(row.median),
      samples: formatCount(row.samples),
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
  return lines
}

export function recommendationsLines(rows: readonly Recommendation[], width: number): PanelLine[] {
  const lines: PanelLine[] = [{ text: "what to do", tone: HEADER }]
  if (rows.length === 0) {
    lines.push({ text: truncate("nothing stands out in this range", width), tone: "muted" })
    return lines
  }
  rows.forEach((row, index) => {
    lines.push({ text: truncate(`${index + 1}. ${row.figure}`, width), tone: "base" })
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
