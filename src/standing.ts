import { formatCost, formatTokens } from "./core"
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
import type { StandingRecordInput } from "./rpc"

/**
 * Standing context: the fixed prefix every request carries (agent prompt,
 * instruction files, tool schemas, skills catalog, OpenCode guidance). The host
 * measures it on one session per agent; this module normalises the answer,
 * aggregates several agent/project samples for display, fingerprints the
 * composition for change history and formats the same PanelLines for the TUI
 * and the Desktop. Pure: no I/O, no SDK, no clock.
 */

export type StandingRowKey = "agentPrompt" | "instructions" | "tools" | "skills" | "codemode" | "other"
export const STANDING_ROW_KEYS: readonly StandingRowKey[] = [
  "agentPrompt",
  "instructions",
  "tools",
  "skills",
  "codemode",
  "other",
]
export const STANDING_ROW_NAMES: Record<StandingRowKey, string> = {
  agentPrompt: "Agent prompt",
  instructions: "Instructions",
  tools: "Tools",
  skills: "Skills list",
  codemode: "OpenCode instructions",
  other: "Other",
}

export type StandingRows = Record<StandingRowKey, number>
export type StandingName = { label: string; tokens: number }
export type StandingSkillEntry = { id: string; name: string; description?: string | undefined; autoinvoke?: boolean | undefined }
export type StandingPromptPart = { label: string; source: string; tokens: number; chars?: number | undefined }
export type StandingUsage = {
  prompt?: {
    source?: string | undefined
    system?: readonly StandingPromptPart[] | undefined
    tools?: readonly StandingPromptPart[] | undefined
  } | undefined
  window?: { measured?: number | undefined; limit?: number | undefined; compactionTrigger?: number | undefined } | undefined
}
export type StandingSample = { agent: string; directory: string; sessionID: string; steps: number }

export type StandingMeasurement = {
  agent: string
  directory: string
  sessionID: string
  steps: number
  promptSource: string
  rows: StandingRows
  toolsCount: number
  skillsCount: number
  names: Partial<Record<StandingRowKey, StandingName[]>>
  knownMore: Partial<Record<StandingRowKey, number>>
  fingerprint: string
  window?: { measured: number; limit: number; compactionTrigger?: number | undefined } | undefined
}

export type StandingTableRow = {
  key: StandingRowKey
  name: string
  count?: number | undefined
  more?: number | undefined
  perRequest: number
  inPeriod: number
  share: number
  names: StandingName[]
}

export type StandingTable = {
  rows: StandingTableRow[]
  perRequest: number
  inPeriod: number
  agents: number
  coveredSteps: number
  totalSteps: number
  estimated: boolean
  window?: { measured: number; limit: number; compactionTrigger?: number | undefined } | undefined
}

const ZERO_ROWS = (): StandingRows => ({ agentPrompt: 0, instructions: 0, tools: 0, skills: 0, codemode: 0, other: 0 })

export function standingRowKeyOf(source: string): StandingRowKey {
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

export function standingUsageOf(raw: unknown): StandingUsage | undefined {
  if (raw === null || typeof raw !== "object") return undefined
  const value = raw as { data?: unknown; prompt?: unknown }
  const direct = value.prompt !== undefined ? value : value.data
  if (direct === null || typeof direct !== "object") return undefined
  const prompt = (direct as { prompt?: unknown }).prompt
  if (prompt === null || typeof prompt !== "object") return undefined
  const candidate = direct as StandingUsage
  return candidate
}

export function normalizeSkills(raw: unknown): StandingSkillEntry[] {
  const value = raw as { data?: unknown } | null | undefined
  const list = Array.isArray(raw) ? raw : Array.isArray(value?.data) ? value.data : []
  const out: StandingSkillEntry[] = []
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

/** Stable non-cryptographic 64-bit-ish fingerprint (two 32-bit hashes) of a string. */
export function hashText(text: string): string {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  const hex = (n: number) => (n >>> 0).toString(16).padStart(8, "0")
  return `${hex(h2)}${hex(h1)}`
}

function canonicalPart(part: StandingPromptPart): string {
  return `${part.source}\u001f${part.label}\u001f${Math.round(part.tokens)}\u001f${Math.round(part.chars ?? 0)}`
}

function canonicalSkills(skills: readonly StandingSkillEntry[]): string {
  return skills
    .filter((skill) => skill.autoinvoke !== false && (skill.description ?? "").trim() !== "")
    .map((skill) => `${skill.id}\u001f${skill.name}\u001f${skill.description?.length ?? 0}`)
    .sort()
    .join("\u001e")
}

/** Fingerprint the full in-memory composition; no label or path ever leaves the client. */
export function standingFingerprint(usage: StandingUsage, skills: readonly StandingSkillEntry[]): string {
  const systemParts = Array.isArray(usage.prompt?.system) ? usage.prompt.system : []
  const toolParts = Array.isArray(usage.prompt?.tools) ? usage.prompt.tools : []
  const system = [...systemParts].filter((part) => part !== null && typeof part === "object").map(canonicalPart).sort().join("\u001d")
  const tools = [...toolParts].filter((part) => part !== null && typeof part === "object").map(canonicalPart).sort().join("\u001d")
  return hashText(`${system}\u001c${tools}\u001c${canonicalSkills(skills)}`)
}

function skillSplit(sum: number, skills: readonly StandingSkillEntry[]): { names: StandingName[]; count: number } {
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
      .sort((a, b) => b.tokens - a.tokens)
      .slice(0, 3),
    count: valid.length,
  }
}

function topNames(map: Map<string, number>, limit = 3): StandingName[] {
  return [...map.entries()]
    .map(([label, tokens]) => ({ label, tokens }))
    .sort((a, b) => b.tokens - a.tokens || a.label.localeCompare(b.label))
    .slice(0, limit)
}

/** Normalise one host contextUsage answer into the six rows and a snapshot payload. */
export function standingOfSample(
  sample: StandingSample,
  usage: StandingUsage,
  skills: readonly StandingSkillEntry[] = [],
): StandingMeasurement {
  const rows = ZERO_ROWS()
  const namesByRow = new Map<StandingRowKey, Map<string, number>>()
  const addName = (key: StandingRowKey, label: string, tokens: number): void => {
    if (tokens <= 0 || label === "") return
    const map = namesByRow.get(key) ?? new Map<string, number>()
    map.set(label, (map.get(label) ?? 0) + tokens)
    namesByRow.set(key, map)
  }
  const systemParts = Array.isArray(usage.prompt?.system) ? usage.prompt.system : []
  for (const part of systemParts) {
    if (part === null || typeof part !== "object" || typeof part.label !== "string" || typeof part.source !== "string") continue
    const key = standingRowKeyOf(part.source)
    const tokens = finiteNonNegative(part.tokens)
    rows[key] += tokens
    if (key !== "tools" && key !== "skills") addName(key, part.label, tokens)
  }
  const rawTools = Array.isArray(usage.prompt?.tools) ? usage.prompt.tools : []
  const toolParts = rawTools.filter(
    (part): part is StandingPromptPart =>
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

  const names: Partial<Record<StandingRowKey, StandingName[]>> = {}
  const knownMore: Partial<Record<StandingRowKey, number>> = {}
  for (const key of STANDING_ROW_KEYS) {
    const map = namesByRow.get(key)
    if (map === undefined || map.size === 0) continue
    names[key] = topNames(map)
    if (map.size > 3) knownMore[key] = map.size - 3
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
    knownMore,
    fingerprint: standingFingerprint(usage, skills),
    ...(window !== undefined ? { window } : {}),
  }
}

/** Snapshot payload to send to the server: token counts, counts and fingerprint only. */
export function standingRecordOf(measurement: StandingMeasurement): StandingRecordInput {
  return {
    agent: measurement.agent,
    directory: measurement.directory,
    sessionID: measurement.sessionID,
    fingerprint: measurement.fingerprint,
    promptSource: measurement.promptSource,
    rows: { ...measurement.rows },
    toolsCount: measurement.toolsCount,
    skillsCount: measurement.skillsCount,
  }
}

/** Aggregate several agent/project measurements for the standing table. */
export function aggregateStanding(
  measurements: readonly StandingMeasurement[],
  totalSteps: number,
): StandingTable {
  const period = ZERO_ROWS()
  const items = new Map<StandingRowKey, Map<string, number>>()
  const counts: Array<Partial<Record<StandingRowKey, number>>> = []
  let coveredSteps = 0
  let perRequestTotal = 0
  let estimated = false
  let lead: StandingMeasurement | undefined
  for (const measurement of measurements) {
    coveredSteps += measurement.steps
    if (lead === undefined || measurement.steps > lead.steps) lead = measurement
    if (measurement.promptSource !== "live") estimated = true
    for (const key of STANDING_ROW_KEYS) {
      period[key] += measurement.rows[key] * measurement.steps
    }
    perRequestTotal +=
      STANDING_ROW_KEYS.reduce((sum, key) => sum + measurement.rows[key], 0) * measurement.steps
    const rowCounts: Partial<Record<StandingRowKey, number>> = {}
    for (const key of STANDING_ROW_KEYS) {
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
  const inPeriod = STANDING_ROW_KEYS.reduce((sum, key) => sum + period[key], 0)
  const leadCounts = counts.reduce<Partial<Record<StandingRowKey, number>>>((best, current) => {
    for (const key of STANDING_ROW_KEYS) {
      const value = current[key]
      if (value !== undefined && (best[key] === undefined || value > best[key]!)) best[key] = value
    }
    return best
  }, {})
  const rows: StandingTableRow[] = STANDING_ROW_KEYS.map((key) => {
    const names = topNames(items.get(key) ?? new Map())
    const count = leadCounts[key]
    const known = items.get(key)?.size ?? 0
    const more = count !== undefined ? Math.max(0, count - names.length) : known > names.length ? known - names.length : undefined
    return {
      key,
      name: STANDING_ROW_NAMES[key],
      ...(count !== undefined ? { count } : {}),
      ...(more !== undefined && more > 0 ? { more } : {}),
      perRequest: coveredSteps > 0 ? period[key] / coveredSteps : 0,
      inPeriod: period[key],
      share: inPeriod > 0 ? period[key] / inPeriod : 0,
      names,
    }
  })
    .filter((row) => row.inPeriod > 0)
    .sort((a, b) => b.inPeriod - a.inPeriod || STANDING_ROW_KEYS.indexOf(a.key) - STANDING_ROW_KEYS.indexOf(b.key))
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

function visibleLabel(key: StandingRowKey, label: string, hidden: boolean): string {
  if (key === "instructions") {
    if (hidden) return "•••"
    const base = label.replace(/[\\/]+$/, "").split(/[\\/]/).pop()
    return base !== undefined && base !== "" ? base : label
  }
  if (key === "agentPrompt") return label.replace(/^Agent prompt: /, "")
  return label
}

const HEADER: PanelTone = "accent"

/** Format the live standing section in place of the server's slot line. */
export function standingLines(
  state: {
    measurements: readonly StandingMeasurement[]
    totalSteps: number
    loading: boolean
    unavailable: boolean
    error?: string | undefined
    economics?: { promptTokens: number; cost: number } | undefined
    startCost?: readonly { agent: string; median: number; samples: number }[] | undefined
  },
  width: number,
  options: { hidden: boolean },
): PanelLine[] {
  const lines: PanelLine[] = [{ text: "what every request carries", tone: HEADER }]
  const push = (text: string, tone: PanelTone = "muted"): void => {
    lines.push({ text: truncate(text, width), tone })
  }
  const { measurements, totalSteps } = state
  if (measurements.length === 0) {
    if (state.loading) push("measuring…")
    else if (totalSteps === 0) push("no steps in this period")
    else if (state.error !== undefined && state.error !== "") push(`standing context unavailable: ${state.error}`, "warning")
    else if (state.unavailable) push("not available on this version of OpenCode")
    else push("standing context could not be measured")
    return lines
  }
  const table = aggregateStanding(measurements, totalSteps)
  const mark = table.estimated ? " ≈" : ""
  push(
    `measured on ${count(table.agents, "agent")}, ${formatPercent(totalSteps > 0 ? table.coveredSteps / totalSteps : 0, 0)} of the steps, as the context stands now`,
  )
  if (state.loading) push("refreshing…")
  if (state.error !== undefined && state.error !== "") push(`some samples failed: ${state.error}`, "warning")
  if (table.rows.length === 0) {
    push("no standing context reported for the samples")
    return lines
  }
  push(`≈ ${formatTokens(table.perRequest)} tokens per request${mark ? " (estimated)" : ""}`)
  if (table.window !== undefined && table.window.limit > 0) {
    const trigger =
      table.window.compactionTrigger !== undefined
        ? ` · compaction trigger ${formatTokens(table.window.compactionTrigger)}`
        : ""
    push(`window ${formatTokens(table.window.measured)} / ${formatTokens(table.window.limit)}${trigger}`)
  }
  if (state.economics !== undefined && state.economics.promptTokens > 0) {
    const share = table.inPeriod / state.economics.promptTokens
    const perRequest = state.economics.cost * (table.perRequest / state.economics.promptTokens)
    const periodCost = state.economics.cost * share
    push(
      `≈ ${formatPercent(share, 0)} of period prompt tokens` +
        (state.economics.cost > 0
          ? ` · ≈ ${formatCost(perRequest)}/request · ≈ ${formatCost(periodCost)} in period at the blended rate`
          : ""),
    )
  }
  const lead = [...measurements].sort((a, b) => b.steps - a.steps)[0]
  if (lead !== undefined && state.startCost !== undefined) {
    const observed = state.startCost.find((row) => row.agent === lead.agent)
    if (observed !== undefined && observed.samples > 0) {
      const standingPerRequest = STANDING_ROW_KEYS.reduce((sum, key) => sum + lead.rows[key], 0)
      push(
        `observed first-step median for ${lead.agent}: ${formatTokens(observed.median)} · standing prefix ≈ ${formatTokens(standingPerRequest)}`,
      )
    }
  }
  type View = { part: string; perRequest: string; inPeriod: string; share: string; key?: StandingRowKey }
  const columns = fitTable<View>(
    [
      { header: "part", width: 18, max: 32, cell: (row) => row.part },
      { header: "per request", width: 11, align: "right", cell: (row) => row.perRequest },
      { header: "in the period", width: 12, align: "right", priority: 1, cell: (row) => row.inPeriod },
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
    })
    const labelWidth = columns[0]?.width ?? 18
    row.names.forEach((entry, index) => {
      const branch = index === row.names.length - 1 && (row.more ?? 0) === 0 ? "└ " : "├ "
      const label = visibleLabel(row.key, entry.label, options.hidden)
      const text = `${" ".repeat(labelWidth > 2 ? 2 : 0)}${branch}${truncate(label, Math.max(4, width - labelWidth - 26))}  ${formatTokens(entry.tokens)}${mark}`
      lines.push({ text: truncate(text, width), tone: "muted" })
    })
    if ((row.more ?? 0) > 0) {
      lines.push({ text: truncate(`${" ".repeat(2)}└ +${row.more} more`, width), tone: "muted" })
    }
  }
  if (table.rows.some((row) => row.key === "skills" && row.count !== undefined)) {
    push("per skill, estimated from the size of its entry in the catalog; the fixed guidance is left out")
  }
  if (table.estimated) push("≈ host reported an estimated prompt composition")
  return lines
}
