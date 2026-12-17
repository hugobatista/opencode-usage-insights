import { formatTokens } from "./core"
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

/**
 * Fixed context: the fixed prefix every request carries (agent prompt,
 * instruction files, tool schemas, skills catalog, OpenCode guidance). The host
 * measures it on one session per agent; this module normalises the answer,
 * aggregates several agent/project samples for display and formats the same
 * PanelLines for the TUI and the Desktop. Pure: no I/O, no SDK, no clock.
 */

export type FixedContextRowKey = "agentPrompt" | "instructions" | "tools" | "skills" | "codemode" | "other"
export const FIXED_CONTEXT_ROW_KEYS: readonly FixedContextRowKey[] = [
  "agentPrompt",
  "instructions",
  "tools",
  "skills",
  "codemode",
  "other",
]
export const FIXED_CONTEXT_ROW_NAMES: Record<FixedContextRowKey, string> = {
  agentPrompt: "Agent prompt",
  instructions: "Instructions",
  tools: "Tools",
  skills: "Skills list",
  codemode: "OpenCode instructions",
  other: "Other",
}

export type FixedContextRows = Record<FixedContextRowKey, number>
export type FixedContextName = { label: string; tokens: number }
export type FixedContextSkillEntry = { id: string; name: string; description?: string | undefined; autoinvoke?: boolean | undefined }
export type FixedContextPromptPart = { label: string; source: string; tokens: number; chars?: number | undefined }
export type FixedContextUsage = {
  prompt?: {
    source?: string | undefined
    system?: readonly FixedContextPromptPart[] | undefined
    tools?: readonly FixedContextPromptPart[] | undefined
  } | undefined
  window?: { measured?: number | undefined; limit?: number | undefined; compactionTrigger?: number | undefined } | undefined
}
export type FixedContextSample = { agent: string; directory: string; sessionID: string; steps: number }

export type FixedContextMeasurement = {
  agent: string
  directory: string
  sessionID: string
  steps: number
  promptSource: string
  rows: FixedContextRows
  toolsCount: number
  skillsCount: number
  names: Partial<Record<FixedContextRowKey, FixedContextName[]>>
  window?: { measured: number; limit: number; compactionTrigger?: number | undefined } | undefined
}

export type FixedContextTableRow = {
  key: FixedContextRowKey
  name: string
  count?: number | undefined
  more?: number | undefined
  perRequest: number
  inPeriod: number
  share: number
  names: FixedContextName[]
  /** Every item observed in this row, sorted by weight (for the drill-down). */
  allNames: FixedContextName[]
}

export type FixedContextTable = {
  rows: FixedContextTableRow[]
  perRequest: number
  inPeriod: number
  agents: number
  coveredSteps: number
  totalSteps: number
  estimated: boolean
  window?: { measured: number; limit: number; compactionTrigger?: number | undefined } | undefined
}

const ZERO_ROWS = (): FixedContextRows => ({ agentPrompt: 0, instructions: 0, tools: 0, skills: 0, codemode: 0, other: 0 })

export function fixedContextRowKeyOf(source: string): FixedContextRowKey {
  if (source.startsWith("agent/") || source === "core/agent") return "agentPrompt"
  if (source === "core/instructions" || source === "core/cwd-instructions") return "instructions"
  if (source === "core/skill-guidance") return "skills"
  if (
    source === "core/codemode" ||
    source === "core/mcp-guidance" ||
    source === "core/system" ||
    source === "core/system-model"
  ) {
    return "codemode"
  }
  return "other"
}

const finiteNonNegative = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0

/** The fixed text of the skills list and what one catalog entry adds, in characters. */
export const SKILL_OVERHEAD_CHARS = 433
export const SKILL_ENTRY_CHARS = 85

export function fixedContextUsageOf(raw: unknown): FixedContextUsage | undefined {
  if (raw === null || typeof raw !== "object") return undefined
  const value = raw as { data?: unknown; prompt?: unknown }
  const direct = value.prompt !== undefined ? value : value.data
  if (direct === null || typeof direct !== "object") return undefined
  const prompt = (direct as { prompt?: unknown }).prompt
  if (prompt === null || typeof prompt !== "object") return undefined
  const candidate = direct as FixedContextUsage
  return candidate
}

export function normalizeSkills(raw: unknown): FixedContextSkillEntry[] {
  const value = raw as { data?: unknown } | null | undefined
  const list = Array.isArray(raw) ? raw : Array.isArray(value?.data) ? value.data : []
  const out: FixedContextSkillEntry[] = []
  for (const item of list) {
    if (item === null || typeof item !== "object") continue
    const entry = item as { id?: unknown; name?: unknown; description?: unknown; autoinvoke?: unknown }
    if (typeof entry.id !== "string" || typeof entry.name !== "string") continue
    out.push({
      id: entry.id,
      name: entry.name,
      ...(typeof entry.description === "string" ? { description: entry.description } : {}),
      ...(typeof entry.autoinvoke === "boolean" ? { autoinvoke: entry.autoinvoke } : {}),
    })
  }
  return out
}

function skillSplit(sum: number, skills: readonly FixedContextSkillEntry[]): { names: FixedContextName[]; count: number } {
  const valid = skills.filter(
    (skill) =>
      skill.autoinvoke !== false &&
      typeof skill.description === "string" &&
      skill.description.trim() !== "" &&
      (skill.id !== "" || skill.name !== ""),
  )
  if (valid.length === 0) return { names: [], count: 0 }
  const entries = valid.map((skill) => ({
    label: skill.id || skill.name,
    weight: skill.id.length + skill.name.length + (skill.description?.length ?? 0) + SKILL_ENTRY_CHARS,
  }))
  const total = SKILL_OVERHEAD_CHARS + entries.reduce((sum, entry) => sum + entry.weight, 0)
  return {
    names: entries
      .map((entry) => ({ label: entry.label, tokens: sum * (entry.weight / total) }))
      .sort((a, b) => b.tokens - a.tokens || a.label.localeCompare(b.label)),
    count: valid.length,
  }
}

function sortedNames(map: Map<string, number>): FixedContextName[] {
  return [...map.entries()]
    .map(([label, tokens]) => ({ label, tokens }))
    .sort((a, b) => b.tokens - a.tokens || a.label.localeCompare(b.label))
}

/** Normalise one host contextUsage answer into the six rows and a snapshot payload. */
export function fixedContextOfSample(
  sample: FixedContextSample,
  usage: FixedContextUsage,
  skills: readonly FixedContextSkillEntry[] = [],
): FixedContextMeasurement {
  const rows = ZERO_ROWS()
  const namesByRow = new Map<FixedContextRowKey, Map<string, number>>()
  const addName = (key: FixedContextRowKey, label: string, tokens: number): void => {
    if (tokens <= 0 || label === "") return
    const map = namesByRow.get(key) ?? new Map<string, number>()
    map.set(label, (map.get(label) ?? 0) + tokens)
    namesByRow.set(key, map)
  }
  const systemParts = Array.isArray(usage.prompt?.system) ? usage.prompt.system : []
  for (const part of systemParts) {
    if (part === null || typeof part !== "object" || typeof part.label !== "string" || typeof part.source !== "string") continue
    const key = fixedContextRowKeyOf(part.source)
    const tokens = finiteNonNegative(part.tokens)
    rows[key] += tokens
    if (key !== "tools" && key !== "skills") addName(key, part.label, tokens)
  }
  const rawTools = Array.isArray(usage.prompt?.tools) ? usage.prompt.tools : []
  const toolParts = rawTools.filter(
    (part): part is FixedContextPromptPart =>
      part !== null && typeof part === "object" && typeof part.label === "string" && typeof part.source === "string",
  )
  for (const part of toolParts) {
    const tokens = finiteNonNegative(part.tokens)
    rows.tools += tokens
    addName("tools", part.label, tokens)
  }
  const skillTotal = rows.skills
  const split = skillSplit(skillTotal, skills)
  if (split.count > 0) for (const entry of split.names) addName("skills", entry.label, entry.tokens)

  const names: Partial<Record<FixedContextRowKey, FixedContextName[]>> = {}
  for (const key of FIXED_CONTEXT_ROW_KEYS) {
    const map = namesByRow.get(key)
    if (map === undefined || map.size === 0) continue
    names[key] = sortedNames(map)
  }
  const promptSource = usage.prompt?.source === "live" ? "live" : "estimated"
  const window = usage.window
    ? {
        measured: finiteNonNegative(usage.window.measured),
        limit: finiteNonNegative(usage.window.limit),
        ...(typeof usage.window.compactionTrigger === "number" ? { compactionTrigger: usage.window.compactionTrigger } : {}),
      }
    : undefined
  return {
    agent: sample.agent,
    directory: sample.directory,
    sessionID: sample.sessionID,
    steps: sample.steps,
    promptSource,
    rows,
    toolsCount: toolParts.length,
    skillsCount: split.count,
    names,
    ...(window !== undefined ? { window } : {}),
  }
}

/** Aggregate several agent/project measurements for the fixed-context table. */
export function aggregateFixedContext(
  measurements: readonly FixedContextMeasurement[],
  totalSteps: number,
): FixedContextTable {
  const period = ZERO_ROWS()
  const items = new Map<FixedContextRowKey, Map<string, number>>()
  const counts: Array<Partial<Record<FixedContextRowKey, number>>> = []
  let coveredSteps = 0
  let perRequestTotal = 0
  let estimated = false
  let lead: FixedContextMeasurement | undefined
  for (const measurement of measurements) {
    coveredSteps += measurement.steps
    if (lead === undefined || measurement.steps > lead.steps) lead = measurement
    if (measurement.promptSource !== "live") estimated = true
    for (const key of FIXED_CONTEXT_ROW_KEYS) {
      period[key] += measurement.rows[key] * measurement.steps
    }
    perRequestTotal +=
      FIXED_CONTEXT_ROW_KEYS.reduce((sum, key) => sum + measurement.rows[key], 0) * measurement.steps
    const rowCounts: Partial<Record<FixedContextRowKey, number>> = {}
    for (const key of FIXED_CONTEXT_ROW_KEYS) {
      const own = measurement.names[key]
      if (own !== undefined) {
        const map = items.get(key) ?? new Map<string, number>()
        for (const entry of own) map.set(entry.label, (map.get(entry.label) ?? 0) + entry.tokens * measurement.steps)
        items.set(key, map)
      }
      if (measurement.toolsCount > 0) rowCounts.tools = measurement.toolsCount
      if (measurement.skillsCount > 0) rowCounts.skills = measurement.skillsCount
    }
    counts.push(rowCounts)
  }
  const inPeriod = FIXED_CONTEXT_ROW_KEYS.reduce((sum, key) => sum + period[key], 0)
  const leadCounts = counts.reduce<Partial<Record<FixedContextRowKey, number>>>((best, current) => {
    for (const key of FIXED_CONTEXT_ROW_KEYS) {
      const value = current[key]
      if (value !== undefined && (best[key] === undefined || value > best[key]!)) best[key] = value
    }
    return best
  }, {})
  const rows: FixedContextTableRow[] = FIXED_CONTEXT_ROW_KEYS.map((key) => {
    const allNames = sortedNames(items.get(key) ?? new Map())
    const names = allNames.slice(0, 3)
    const baseCount = leadCounts[key]
    const count =
      baseCount === undefined ? undefined : key === "tools" || key === "skills" ? Math.max(baseCount, allNames.length) : baseCount
    const more = count !== undefined ? Math.max(0, count - names.length) : Math.max(0, allNames.length - names.length)
    return {
      key,
      name: FIXED_CONTEXT_ROW_NAMES[key],
      ...(count !== undefined ? { count } : {}),
      ...(more > 0 ? { more } : {}),
      perRequest: coveredSteps > 0 ? period[key] / coveredSteps : 0,
      inPeriod: period[key],
      share: inPeriod > 0 ? period[key] / inPeriod : 0,
      names,
      allNames,
    }
  })
    .filter((row) => row.inPeriod > 0)
    .sort((a, b) => b.inPeriod - a.inPeriod || FIXED_CONTEXT_ROW_KEYS.indexOf(a.key) - FIXED_CONTEXT_ROW_KEYS.indexOf(b.key))
  return {
    rows,
    perRequest: coveredSteps > 0 ? perRequestTotal / coveredSteps : 0,
    inPeriod,
    agents: measurements.length,
    coveredSteps,
    totalSteps,
    estimated,
    ...(lead?.window !== undefined ? { window: lead.window } : {}),
  }
}

function visibleLabel(key: FixedContextRowKey, label: string): string {
  if (key === "instructions") {
    const base = label.replace(/[\\/]+$/, "").split(/[\\/]/).pop()
    return base !== undefined && base !== "" ? base : label
  }
  if (key === "agentPrompt") return label.replace(/^Agent prompt: /, "")
  return label
}

const ROW_EXPLANATION: Record<FixedContextRowKey, string> = {
  agentPrompt: "prompt the selected agent adds before the conversation starts",
  instructions: "instruction files carried by every request of this project",
  tools: "tool definitions and schemas made available to the agent",
  skills: "skills catalog advertised to the agent (per-skill figures are estimates from catalog entry size)",
  codemode: "guidance and base prompt written by OpenCode itself",
  other: "remaining system prompt parts reported by the host",
}

export function fixedContextRowDetailLines(
  state: {
    measurements: readonly FixedContextMeasurement[]
    totalSteps: number
    loading: boolean
    unavailable: boolean
    error?: string | undefined
  },
  rowKey: FixedContextRowKey,
  width: number,
): PanelLine[] {
  const lines: PanelLine[] = [{ text: `fixed context · ${FIXED_CONTEXT_ROW_NAMES[rowKey]}`, tone: "accent" }]
  const push = (text: string, tone: PanelTone = "muted"): void => {
    lines.push({ text: truncate(text, width), tone })
  }
  push(ROW_EXPLANATION[rowKey])
  if (state.measurements.length === 0) {
    if (state.loading) push("measuring fixed context for this period…")
    else if (state.error !== undefined && state.error !== "") push(`fixed context unavailable: ${state.error}`, "warning")
    else if (state.unavailable) push("not available on this version of OpenCode")
    else push("no fixed context samples for this period")
    return lines
  }
  const table = aggregateFixedContext(state.measurements, state.totalSteps)
  const row = table.rows.find((entry) => entry.key === rowKey)
  if (row === undefined) {
    push(state.loading ? "measuring fixed context for this period…" : "no data for this row in the measured samples")
    return lines
  }
  const mark = table.estimated ? " ≈" : ""
  const countLabel = row.count === undefined ? "" : ` · ${count(row.count, "item")}`
  push(
    `${formatTokens(row.perRequest)}${mark} tokens per request · ${formatTokens(row.inPeriod)}${mark} in period · ${formatPercent(row.share, 0)} of fixed context${countLabel}`,
  )
  push(`measured on ${count(table.agents, "agent")} covering ${formatPercent(table.totalSteps > 0 ? table.coveredSteps / table.totalSteps : 0, 0)} of steps in this range`)
  if (state.loading) push("refreshing…")
  if (state.error !== undefined && state.error !== "") push(`some samples failed: ${state.error}`, "warning")
  push("in period = per request × covered steps: fixed items go on every request (mostly cache reads)")
  push("share is of the total fixed context")
  if (rowKey === "skills") push("per-skill split is estimated from the size of each entry in the skills catalog; fixed guidance is left out")
  if (row.allNames.length === 0) {
    push("no item names reported for this row")
    return lines
  }
  type View = { item: string; perRequest: string; inPeriod: string; share: string }
  const columns = fitTable<View>(
    [
      { header: "item", width: 20, max: 56, cell: (view) => view.item },
      { header: "per request", width: 11, align: "right", cell: (view) => view.perRequest },
      { header: "in period", width: 10, align: "right", priority: 1, cell: (view) => view.inPeriod },
      { header: "share", width: 6, align: "right", priority: 2, cell: (view) => view.share },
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
  const limit = 120
  for (const entry of row.allNames.slice(0, limit)) {
    const perRequest = table.coveredSteps > 0 ? entry.tokens / table.coveredSteps : 0
    const view: View = {
      item: visibleLabel(rowKey, entry.label),
      perRequest: `${formatTokens(perRequest)}${mark}`,
      inPeriod: `${formatTokens(entry.tokens)}${mark}`,
      share: formatPercent(table.inPeriod > 0 ? entry.tokens / table.inPeriod : undefined, 1),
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
  if (row.allNames.length > limit) {
    push(`… ${count(row.allNames.length - limit, "more item")} not shown at this width/budget`)
  }
  return lines
}

const HEADER: PanelTone = "accent"

/** Format the live fixed-context section in place of the server's slot line. */
export function fixedContextLines(
  state: {
    measurements: readonly FixedContextMeasurement[]
    totalSteps: number
    loading: boolean
    unavailable: boolean
    error?: string | undefined
  },
  width: number,
): PanelLine[] {
  const lines: PanelLine[] = [{ text: "what every request carries", tone: HEADER }]
  const push = (text: string, tone: PanelTone = "muted"): void => {
    lines.push({ text: truncate(text, width), tone })
  }
  const { measurements, totalSteps } = state
  if (measurements.length === 0) {
    if (state.loading) push("measuring…")
    else if (totalSteps === 0) push("no steps in this period")
    else if (state.error !== undefined && state.error !== "") push(`fixed context unavailable: ${state.error}`, "warning")
    else if (state.unavailable) push("not available on this version of OpenCode")
    else push("fixed context could not be measured")
    return lines
  }
  const table = aggregateFixedContext(measurements, totalSteps)
  const mark = table.estimated ? " ≈" : ""
  push("fixed context: agent prompt, instructions, tools, skills, OpenCode guidance")
  push(
    `measured now on ${count(table.agents, "agent")} covering ${formatPercent(totalSteps > 0 ? table.coveredSteps / totalSteps : 0, 0)} of the steps`,
  )
  if (state.loading) push("refreshing…")
  if (state.error !== undefined && state.error !== "") push(`some samples failed: ${state.error}`, "warning")
  if (table.rows.length === 0) {
    push("no fixed context reported for the samples")
    return lines
  }
  push(`≈ ${formatTokens(table.perRequest)} tokens per request before your message${mark ? " (estimated)" : ""}`)
  if (table.window !== undefined && table.window.limit > 0) {
    const trigger =
      table.window.compactionTrigger !== undefined
        ? ` · compaction trigger ${formatTokens(table.window.compactionTrigger)}`
        : ""
    push(`context window ${formatTokens(table.window.measured)} / ${formatTokens(table.window.limit)}${trigger}`)
  }
  type View = { part: string; perRequest: string; inPeriod: string; share: string; key?: FixedContextRowKey }
  const columns = fitTable<View>(
    [
      { header: "part", width: 18, max: 32, cell: (row) => row.part },
      { header: "per request", width: 11, align: "right", cell: (row) => row.perRequest },
      { header: "in period", width: 10, align: "right", priority: 1, cell: (row) => row.inPeriod },
      { header: "share", width: 6, align: "right", priority: 2, cell: (row) => row.share },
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
  for (const row of table.rows) {
    const view: View = {
      part: row.count !== undefined ? `${row.name} (${row.count})` : row.name,
      perRequest: `${formatTokens(row.perRequest)}${mark}`,
      inPeriod: `${formatTokens(row.inPeriod)}${mark}`,
      share: formatPercent(row.share, 0),
    }
    lines.push({
      text: formatTableRow(
        columns.map((column) => column.cell(view)),
        columns.map((column) => column.width),
        columns.map((column) => column.align),
      ),
      tone: "base",
      row: { kind: "fixedContextRow", value: row.key },
    })
    row.names.forEach((entry, index) => {
      const branch = index === row.names.length - 1 && (row.more ?? 0) === 0 ? "└ " : "├ "
      const item: View = {
        part: `  ${branch}${visibleLabel(row.key, entry.label)}`,
        perRequest: `${formatTokens(table.coveredSteps > 0 ? entry.tokens / table.coveredSteps : 0)}${mark}`,
        inPeriod: `${formatTokens(entry.tokens)}${mark}`,
        share: formatPercent(table.inPeriod > 0 ? entry.tokens / table.inPeriod : undefined, 1),
      }
      lines.push({
        text: formatTableRow(
          columns.map((column) => column.cell(item)),
          columns.map((column) => column.width),
          columns.map((column) => column.align),
        ),
        tone: "muted",
      })
    })
    if ((row.more ?? 0) > 0) {
      lines.push({ text: truncate(`  └ +${row.more} more · open this row to see all`, width), tone: "muted" })
    }
  }
  if (table.rows.some((row) => row.key === "skills" && row.count !== undefined)) {
    push("per skill, estimated from the size of its entry in the catalog; the fixed guidance is left out")
  }
  if (table.estimated) push("≈ host reported an estimated prompt composition")
  return lines
}
