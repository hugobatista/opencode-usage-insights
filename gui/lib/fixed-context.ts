import { formatTokens } from "./core"
import {
  chartAxis,
  chartColumns,
  meterBar,
  packParts,
  part,
  richLine,
  stackedBar,
  textOf,
  truncateRich,
  type BarSegment,
  type ChartColumn,
} from "./graph"
import {
  count,
  fitRichTable,
  formatCount,
  formatPercent,
  formatTableRow,
  truncate,
  richTableRow,
  type PanelLine,
  type PanelPart,
  type PanelTone,
  type RichTableColumn,
} from "./panel-data"

/**
 * Context: the host's live contextUsage snapshot for the session, plus the
 * range-aggregated Setup & rules prefix measured on up to six agent/project
 * samples, and the local growth/re-read attribution rolled up to the same
 * native categories. Pure: no I/O, no SDK, no clock.
 */

export type FixedContextRowKey =
  | "shell"
  | "reasoning"
  | "files"
  | "compaction"
  | "chat"
  | "media"
  | "codemode"
  | "agents"
  | "notices"
  | "cm_catalog"
  | "skills"
  | "mcp"
  | "baseline"
  | "agents_global"
  | "agents_local"

export const CONTEXT_SESSION_KEYS: readonly FixedContextRowKey[] = [
  "shell",
  "reasoning",
  "files",
  "compaction",
  "chat",
  "media",
  "codemode",
  "agents",
  "notices",
]
export const CONTEXT_SETUP_KEYS: readonly FixedContextRowKey[] = [
  "cm_catalog",
  "skills",
  "mcp",
  "baseline",
  "agents_global",
  "agents_local",
]
export const FIXED_CONTEXT_ROW_KEYS: readonly FixedContextRowKey[] = [...CONTEXT_SESSION_KEYS, ...CONTEXT_SETUP_KEYS]

export const FIXED_CONTEXT_ROW_NAMES: Record<FixedContextRowKey, string> = {
  shell: "Shell",
  reasoning: "Thinking",
  files: "Files",
  compaction: "Checkpoint",
  chat: "Messages",
  media: "Images",
  codemode: "Code Mode",
  agents: "Sub-agents",
  notices: "Notices",
  cm_catalog: "Tool catalog",
  skills: "Skills",
  mcp: "MCP instructions",
  baseline: "System",
  agents_global: "AGENTS.md (global)",
  agents_local: "AGENTS.md (local)",
}

const CATEGORY_TONE: Record<FixedContextRowKey, PanelTone> = {
  shell: "success",
  reasoning: "warning",
  files: "accent",
  compaction: "muted",
  chat: "base",
  media: "accent",
  codemode: "success",
  agents: "accent",
  notices: "muted",
  cm_catalog: "success",
  skills: "accent",
  mcp: "base",
  baseline: "muted",
  agents_global: "accent",
  agents_local: "muted",
}

export type FixedContextRows = Record<FixedContextRowKey, number>
export type FixedContextName = {
  label: string
  tokens: number
  chars?: number | undefined
  refKind?: string | undefined
  refSource?: string | undefined
  toolName?: string | undefined
}
export type FixedContextSkillEntry = { id: string; name: string; description?: string | undefined; autoinvoke?: boolean | undefined }
export type FixedContextPromptPart = { label: string; source: string; tokens: number; chars?: number | undefined }
export type FixedContextBucketItem = {
  id?: string | undefined
  label: string
  tokens: number
  chars?: number | undefined
  ref?: {
    kind?: string | undefined
    source?: string | undefined
    messageID?: string | undefined
    partID?: string | undefined
    name?: string | undefined
    toolName?: string | undefined
  } | undefined
}
export type FixedContextBucket = { id: string; tokens: number; count?: number | undefined; items?: readonly FixedContextBucketItem[] | undefined }
export type FixedContextStep = {
  seq?: number | undefined
  messageID?: string | undefined
  prompt: number
  input: number
  output: number
  reasoning: number
  cacheRead: number
  cacheWrite: number
  delta: number
  primary?: FixedContextRowKey | undefined
  label?: string | undefined
}
export type FixedContextWindow = {
  measured: number
  limit: number
  compactionTrigger?: number | undefined
  reserve?: number | undefined
  lastOutput?: number | undefined
  lastReasoning?: number | undefined
  model?: string | undefined
}
export type FixedContextCache = {
  last?: { input: number; cacheRead: number; cacheWrite: number } | undefined
  session?: { input: number; cacheRead: number; cacheWrite: number } | undefined
  misses?: number | undefined
}
export type FixedContextUsage = {
  prompt?: {
    source?: string | undefined
    system?: readonly FixedContextPromptPart[] | undefined
    tools?: readonly FixedContextPromptPart[] | undefined
  } | undefined
  window?: Record<string, unknown> | undefined
  cache?: Record<string, unknown> | undefined
  media?: Record<string, unknown> | undefined
  buckets?: readonly FixedContextBucket[] | undefined
  steps?: readonly FixedContextStep[] | undefined
  throughSeq?: number | undefined
  compacted?: boolean | undefined
  compactionCount?: number | undefined
  estimatedTotal?: number | undefined
}
export type FixedContextSample = { agent: string; directory: string; sessionID: string; steps: number }

export type FixedContextMeasurement = {
  agent: string
  directory: string
  sessionID: string
  steps: number
  promptSource: "live" | "estimated"
  rows: FixedContextRows
  names: Partial<Record<FixedContextRowKey, FixedContextName[]>>
  counts: Partial<Record<FixedContextRowKey, number>>
  window?: FixedContextWindow | undefined
  cache?: FixedContextCache | undefined
  media?: { count: number; bytes: number } | undefined
  stepsDetail?: readonly FixedContextStep[] | undefined
  throughSeq?: number | undefined
  compacted?: boolean | undefined
  compactionCount?: number | undefined
  estimatedTotal?: number | undefined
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
  window?: FixedContextWindow | undefined
}

export type ContextGrowthRow = {
  category: FixedContextRowKey
  count: number
  entered: number
  reread: number
}

export type FixedContextState = {
  measurements: readonly FixedContextMeasurement[]
  sessionMeasurement?: FixedContextMeasurement | undefined
  totalSteps: number
  loading: boolean
  unavailable: boolean
  error?: string | undefined
  growth?: readonly ContextGrowthRow[] | undefined
  growthTruncated?: boolean | undefined
}

const ZERO_ROWS = (): FixedContextRows =>
  Object.fromEntries(FIXED_CONTEXT_ROW_KEYS.map((key) => [key, 0])) as FixedContextRows

const finiteNonNegative = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0

const isContextKey = (value: unknown): value is FixedContextRowKey =>
  typeof value === "string" && (FIXED_CONTEXT_ROW_KEYS as readonly string[]).includes(value)

/** Map a local attribution source key to the native context category. */
export function contextCategoryOfSource(key: string): FixedContextRowKey {
  if (key === "shell") return "shell"
  if (key === "prompt") return "chat"
  if (key === "subagent result" || key === "background") return "agents"
  if (key === "notice") return "notices"
  if (key === "compaction") return "compaction"
  if (key === "skill" || key.startsWith("skill:")) return "skills"
  if (key === "reasoning") return "reasoning"
  if (key === "image" || key === "media") return "media"
  // Tool outputs and file reads/writes dominate between-step growth.
  return "files"
}

export const CONTEXT_TOP_ITEMS = 20

export const SKILL_OVERHEAD_CHARS = 433
export const SKILL_ENTRY_CHARS = 85

export function fixedContextUsageOf(raw: unknown): FixedContextUsage | undefined {
  if (raw === null || typeof raw !== "object") return undefined
  const value = raw as { data?: unknown; prompt?: unknown; buckets?: unknown; window?: unknown }
  let direct: unknown = value
  if (value.data !== null && typeof value.data === "object" && value.prompt === undefined && value.buckets === undefined) {
    direct = value.data
  }
  if (direct === null || typeof direct !== "object") return undefined
  const record = direct as FixedContextUsage
  // Accept a response with any of the fields contextUsage documents.
  if (
    record.prompt === undefined &&
    record.window === undefined &&
    record.buckets === undefined &&
    record.cache === undefined &&
    record.steps === undefined
  ) {
    return undefined
  }
  return record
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

function sortedNames(map: Map<string, FixedContextName>): FixedContextName[] {
  return [...map.values()].sort((a, b) => b.tokens - a.tokens || a.label.localeCompare(b.label))
}

/** Legacy hosts without buckets: derive the setup categories from prompt/system+tools. */
function applyLegacyPrompt(rows: FixedContextRows, names: Map<FixedContextRowKey, Map<string, FixedContextName>>, usage: FixedContextUsage, skills: readonly FixedContextSkillEntry[]): void {
  const add = (key: FixedContextRowKey, label: string, tokens: number): void => {
    if (!(tokens > 0) || label === "") return
    rows[key] += tokens
    const map = names.get(key) ?? new Map<string, FixedContextName>()
    const existing = map.get(label)
    if (existing !== undefined) existing.tokens += tokens
    else map.set(label, { label, tokens })
    names.set(key, map)
  }
  const systemParts = Array.isArray(usage.prompt?.system) ? usage.prompt.system : []
  for (const part of systemParts) {
    if (part === null || typeof part !== "object" || typeof part.label !== "string" || typeof part.source !== "string") continue
    const tokens = finiteNonNegative(part.tokens)
    const source = part.source
    if (source.startsWith("agent/") || source === "core/agent") add("baseline", part.label, tokens)
    else if (source === "core/instructions" || source === "core/cwd-instructions") add("agents_local", part.label, tokens)
    else if (source === "core/skill-guidance") {
      // The old host reported only the aggregate skills guidance; split its
      // tokens by the catalog entries below instead of naming the guidance.
      rows.skills += tokens
    }
    else if (source === "core/mcp-guidance") add("mcp", part.label, tokens)
    else if (source === "core/system" || source === "core/system-model" || source === "core/codemode") add("baseline", part.label, tokens)
    else add("baseline", part.label, tokens)
  }
  const rawTools = Array.isArray(usage.prompt?.tools) ? usage.prompt.tools : []
  for (const tool of rawTools) {
    if (tool === null || typeof tool !== "object" || typeof tool.label !== "string") continue
    add("cm_catalog", tool.label, finiteNonNegative(tool.tokens))
  }
  if (rows.skills > 0 && (names.get("skills")?.size ?? 0) === 0) {
    const split = skillSplit(rows.skills, skills)
    if (split.count > 0) names.set("skills", new Map(split.names.map((entry) => [entry.label, entry])))
  }
}

function normalizeWindow(raw: unknown): FixedContextWindow | undefined {
  if (raw === null || typeof raw !== "object") return undefined
  const record = raw as Record<string, unknown>
  const measured = finiteNonNegative(record.measured)
  const limit = finiteNonNegative(record.limit)
  if (!(measured > 0) && !(limit > 0)) return undefined
  const model = record.model !== null && typeof record.model === "object" ? record.model as { id?: unknown; providerID?: unknown } : undefined
  const modelLabel =
    model !== undefined && typeof model.id === "string"
      ? `${typeof model.providerID === "string" ? `${model.providerID}/` : ""}${model.id}`
      : undefined
  return {
    measured,
    limit,
    ...(typeof record.compactionTrigger === "number" ? { compactionTrigger: finiteNonNegative(record.compactionTrigger) } : {}),
    ...(typeof record.reserve === "number" ? { reserve: finiteNonNegative(record.reserve) } : {}),
    ...(typeof record.lastOutput === "number" ? { lastOutput: finiteNonNegative(record.lastOutput) } : {}),
    ...(typeof record.lastReasoning === "number" ? { lastReasoning: finiteNonNegative(record.lastReasoning) } : {}),
    ...(modelLabel !== undefined ? { model: modelLabel } : {}),
  }
}

function normalizeCache(raw: unknown): FixedContextCache | undefined {
  if (raw === null || typeof raw !== "object") return undefined
  const record = raw as Record<string, unknown>
  const numbers = (value: unknown): { input: number; cacheRead: number; cacheWrite: number } | undefined => {
    if (value === null || typeof value !== "object") return undefined
    const entry = value as Record<string, unknown>
    return {
      input: finiteNonNegative(entry.input),
      cacheRead: finiteNonNegative(entry.cacheRead),
      cacheWrite: finiteNonNegative(entry.cacheWrite),
    }
  }
  const last = numbers(record.last)
  const session = numbers(record.session)
  if (last === undefined && session === undefined) return undefined
  return {
    ...(last !== undefined ? { last } : {}),
    ...(session !== undefined ? { session } : {}),
    ...(typeof record.misses === "number" ? { misses: finiteNonNegative(record.misses) } : {}),
  }
}

function normalizeSteps(raw: unknown): FixedContextStep[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: FixedContextStep[] = []
  for (const item of raw) {
    if (item === null || typeof item !== "object") continue
    const entry = item as Record<string, unknown>
    const prompt = finiteNonNegative(entry.prompt)
    const input = finiteNonNegative(entry.input)
    const cacheRead = finiteNonNegative(entry.cacheRead)
    const cacheWrite = finiteNonNegative(entry.cacheWrite)
    if (prompt <= 0 && input <= 0 && cacheRead <= 0 && cacheWrite <= 0) {
      if (entry.delta === undefined) continue
    }
    out.push({
      ...(typeof entry.seq === "number" ? { seq: finiteNonNegative(entry.seq) } : {}),
      ...(typeof entry.messageID === "string" ? { messageID: entry.messageID } : {}),
      prompt: prompt > 0 ? prompt : input + cacheRead + cacheWrite,
      input,
      output: finiteNonNegative(entry.output),
      reasoning: finiteNonNegative(entry.reasoning),
      cacheRead,
      cacheWrite,
      delta: typeof entry.delta === "number" && Number.isFinite(entry.delta) ? entry.delta : 0,
      ...(isContextKey(entry.primary) ? { primary: entry.primary } : {}),
      ...(typeof entry.label === "string" ? { label: entry.label } : {}),
    })
  }
  return out
}

/** Normalise one host contextUsage answer into the snapshot payload. */
export function fixedContextOfSample(
  sample: FixedContextSample,
  usage: FixedContextUsage,
  skills: readonly FixedContextSkillEntry[] = [],
): FixedContextMeasurement {
  const rows = ZERO_ROWS()
  const names = new Map<FixedContextRowKey, Map<string, FixedContextName>>()
  const counts: Partial<Record<FixedContextRowKey, number>> = {}
  const rawBuckets: readonly FixedContextBucket[] = Array.isArray(usage.buckets) ? usage.buckets : []
  if (rawBuckets.length > 0) {
    for (const bucket of rawBuckets) {
      if (bucket === null || typeof bucket !== "object" || !isContextKey(bucket.id)) continue
      const items: readonly FixedContextBucketItem[] = Array.isArray(bucket.items) ? bucket.items : []
      const itemTokens = items.reduce((sum, item) => sum + finiteNonNegative(item?.tokens), 0)
      const tokens = finiteNonNegative(bucket.tokens) || itemTokens
      rows[bucket.id] += tokens
      if (typeof bucket.count === "number" && Number.isFinite(bucket.count)) {
        counts[bucket.id] = Math.max(counts[bucket.id] ?? 0, Math.trunc(bucket.count))
      }
      if (items.length > 0) {
        const map = names.get(bucket.id) ?? new Map<string, FixedContextName>()
        for (const item of items) {
          if (item === null || typeof item !== "object" || typeof item.label !== "string" || item.label === "") continue
          const entryTokens = finiteNonNegative(item.tokens)
          const label = item.label
          const ref = item.ref
          const existing = map.get(label)
          const addChars = typeof item.chars === "number" ? finiteNonNegative(item.chars) : undefined
          if (existing !== undefined) {
            existing.tokens += entryTokens
            if (addChars !== undefined) existing.chars = (existing.chars ?? 0) + addChars
          } else {
            map.set(label, {
              label,
              tokens: entryTokens,
              ...(addChars !== undefined ? { chars: addChars } : {}),
              ...(ref?.kind !== undefined ? { refKind: ref.kind } : {}),
              ...(ref?.source !== undefined ? { refSource: ref.source } : {}),
              ...(ref?.toolName !== undefined ? { toolName: ref.toolName } : {}),
            })
          }
        }
        names.set(bucket.id, map)
      }
    }
  } else {
    applyLegacyPrompt(rows, names, usage, skills)
  }
  if (rows.skills > 0 && (names.get("skills")?.size ?? 0) === 0 && skills.length > 0) {
    const split = skillSplit(rows.skills, skills)
    if (split.count > 0) {
      names.set("skills", new Map(split.names.map((entry) => [entry.label, entry])))
      counts.skills = Math.max(counts.skills ?? 0, split.count)
    }
  }
  const normalizedNames: Partial<Record<FixedContextRowKey, FixedContextName[]>> = {}
  for (const key of FIXED_CONTEXT_ROW_KEYS) {
    const map = names.get(key)
    if (map === undefined || map.size === 0) continue
    normalizedNames[key] = sortedNames(map)
  }
  const promptSource: "live" | "estimated" = usage.prompt?.source === "live" ? "live" : "estimated"
  const window = normalizeWindow(usage.window)
  const cache = normalizeCache(usage.cache)
  const mediaRaw = usage.media !== null && typeof usage.media === "object" ? usage.media as Record<string, unknown> : undefined
  const media = mediaRaw === undefined ? undefined : {
    count: finiteNonNegative(mediaRaw.count),
    bytes: finiteNonNegative(mediaRaw.bytes),
  }
  const stepsDetail = normalizeSteps(usage.steps)
  return {
    agent: sample.agent,
    directory: sample.directory,
    sessionID: sample.sessionID,
    steps: sample.steps,
    promptSource,
    rows,
    names: normalizedNames,
    counts,
    ...(window !== undefined ? { window } : {}),
    ...(cache !== undefined ? { cache } : {}),
    ...(media !== undefined && (media.count > 0 || media.bytes > 0) ? { media } : {}),
    ...(stepsDetail !== undefined && stepsDetail.length > 0 ? { stepsDetail } : {}),
    ...(typeof usage.throughSeq === "number" ? { throughSeq: finiteNonNegative(usage.throughSeq) } : {}),
    ...(typeof usage.compacted === "boolean" ? { compacted: usage.compacted } : {}),
    ...(typeof usage.compactionCount === "number" ? { compactionCount: finiteNonNegative(usage.compactionCount) } : {}),
    ...(typeof usage.estimatedTotal === "number" ? { estimatedTotal: finiteNonNegative(usage.estimatedTotal) } : {}),
  }
}

/** Ratio of reused cached prompt tokens in the current host snapshot. */
export function contextCacheHitOf(measurement: FixedContextMeasurement): number | undefined {
  const cache = measurement.cache?.session ?? measurement.cache?.last
  if (cache === undefined) return undefined
  const prompt = cache.input + cache.cacheRead + cache.cacheWrite
  return prompt > 0 ? cache.cacheRead / prompt : undefined
}

/** Aggregate the setup categories across several agent/project samples. */
export function aggregateFixedContext(
  measurements: readonly FixedContextMeasurement[],
  totalSteps: number,
): FixedContextTable {
  const period = ZERO_ROWS()
  const items = new Map<FixedContextRowKey, Map<string, FixedContextName>>()
  const counts: Array<Partial<Record<FixedContextRowKey, number>>> = []
  let coveredSteps = 0
  let perRequestTotal = 0
  let estimated = false
  let window: FixedContextWindow | undefined
  let leadSteps = -1
  for (const measurement of measurements) {
    coveredSteps += measurement.steps
    if (measurement.promptSource !== "live") estimated = true
    if (measurement.window !== undefined && (window === undefined || measurement.steps > leadSteps)) {
      window = measurement.window
      leadSteps = measurement.steps
    }
    const rowTotal = CONTEXT_SETUP_KEYS.reduce((sum, key) => sum + measurement.rows[key], 0)
    perRequestTotal += rowTotal * measurement.steps
    for (const key of CONTEXT_SETUP_KEYS) period[key] += measurement.rows[key] * measurement.steps
    for (const key of CONTEXT_SETUP_KEYS) {
      const own = measurement.names[key]
      if (own !== undefined) {
        const map = items.get(key) ?? new Map<string, FixedContextName>()
        for (const entry of own) {
          const existing = map.get(entry.label)
          const add = entry.tokens * measurement.steps
          if (existing !== undefined) existing.tokens += add
          else map.set(entry.label, { ...entry, tokens: add })
        }
        items.set(key, map)
      }
      if (measurement.counts[key] !== undefined) {
        const entry: Partial<Record<FixedContextRowKey, number>> = {}
        entry[key] = measurement.counts[key]
        counts.push(entry)
      }
    }
  }
  const inPeriod = CONTEXT_SETUP_KEYS.reduce((sum, key) => sum + period[key], 0)
  const leadCounts = counts.reduce<Partial<Record<FixedContextRowKey, number>>>((best, current) => {
    for (const key of FIXED_CONTEXT_ROW_KEYS) {
      const value = current[key]
      if (value !== undefined && (best[key] === undefined || value > best[key]!)) best[key] = value
    }
    return best
  }, {})
  const rows: FixedContextTableRow[] = CONTEXT_SETUP_KEYS.map((key) => {
    const allNames = sortedNames(items.get(key) ?? new Map())
    const names = allNames.slice(0, 3)
    const baseCount = leadCounts[key]
    const count = baseCount === undefined ? undefined : Math.max(baseCount, allNames.length)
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
    .sort((a, b) => b.inPeriod - a.inPeriod || CONTEXT_SETUP_KEYS.indexOf(a.key) - CONTEXT_SETUP_KEYS.indexOf(b.key))
  return {
    rows,
    perRequest: coveredSteps > 0 ? perRequestTotal / coveredSteps : 0,
    inPeriod,
    agents: measurements.length,
    coveredSteps,
    totalSteps,
    estimated,
    ...(window !== undefined ? { window } : {}),
  }
}

export function fixedContextRowExplanation(key: FixedContextRowKey): string {
  return ROW_EXPLANATION[key] ?? ""
}

export function fixedContextCategoryTone(key: FixedContextRowKey): PanelTone {
  return CATEGORY_TONE[key]
}

const ROW_EXPLANATION: Record<FixedContextRowKey, string> = {
  shell: "shell tool output and commands in the live context",
  reasoning: "model thinking kept in the live context (hidden reasoning blocks)",
  files: "file reads, edits and other tool output kept in the live context",
  compaction: "checkpoint summaries created by compaction",
  chat: "user and assistant messages kept in the live context",
  media: "images and media parts attached to the session",
  codemode: "code mode instructions and results kept in the live context",
  agents: "sub-agent results kept in the live context",
  notices: "system notices injected into the conversation",
  cm_catalog: "tool definitions and schemas made available to the agent",
  skills: "skills catalog advertised to the agent and skill content loaded into context",
  mcp: "MCP server instructions carried by every request",
  baseline: "base system prompt written by OpenCode",
  agents_global: "global AGENTS.md instructions carried by every request",
  agents_local: "project AGENTS.md instructions carried by every request",
}

function itemsTable(
  items: readonly FixedContextName[],
  width: number,
  mode: "live" | "setup",
  coveredSteps: number,
  inPeriod: number,
  mark: string,
): PanelLine[] {
  if (items.length === 0) return [{ text: truncate("no item detail reported for this row", width), tone: "muted" }]
  type View = { item: string; primary: string; secondary: string; share: string; ref: string }
  const columns: readonly RichTableColumn<View>[] = [
    { header: "item", width: 20, max: 56, cell: (row) => row.item },
    { header: mode === "live" ? "tokens" : "per request", width: 11, align: "right", cell: (row) => row.primary },
    { header: "in period", width: 10, align: "right", priority: 1, cell: (row) => row.secondary },
    { header: "share", width: 7, align: "right", priority: 2, cell: (row) => row.share },
    { header: "ref", width: 8, max: 14, priority: 3, cell: (row) => row.ref },
  ]
  const total = items.reduce((sum, item) => sum + item.tokens, 0)
  const lines: PanelLine[] = []
  const fitted = fitRichTable(columns, width)
  if (fitted.length === 0) return [{ text: truncate("no room for a table at this width", width), tone: "muted" }]
  lines.push({
    text: formatTableRow(fitted.map((column) => column.header), fitted.map((column) => column.width), fitted.map((column) => column.align)),
    tone: "accent",
  })
  for (const item of items.slice(0, 120)) {
    const perRequest = coveredSteps > 0 ? item.tokens / coveredSteps : item.tokens
    const view: View = {
      item: item.label,
      primary: mode === "live" ? `${formatTokens(item.tokens)}${mark}` : `${formatTokens(perRequest)}${mark}`,
      secondary: mode === "live" ? "–" : `${formatTokens(item.tokens)}${mark}`,
      share: formatPercent(inPeriod > 0 ? item.tokens / inPeriod : total > 0 ? item.tokens / total : undefined, 1),
      ref: [item.refKind, item.toolName ?? item.refSource].filter((value) => value !== undefined && value !== "").join(" "),
    }
    lines.push(richLine(richTableRow(fitted, view)))
  }
  if (items.length > 120) lines.push({ text: truncate(`… ${count(items.length - 120, "more item")}`, width), tone: "muted" })
  return lines
}

export function fixedContextRowDetailLines(
  state: FixedContextState,
  rowKey: FixedContextRowKey,
  width: number,
): PanelLine[] {
  const lines: PanelLine[] = [{ text: truncate(`context · ${FIXED_CONTEXT_ROW_NAMES[rowKey]}`, width), tone: "accent" }]
  const push = (text: string, tone: PanelTone = "muted"): void => {
    lines.push({ text: truncate(text, width), tone })
  }
  push(ROW_EXPLANATION[rowKey] ?? "")
  if (CONTEXT_SESSION_KEYS.includes(rowKey)) {
    const session = state.sessionMeasurement
    if (session === undefined) {
      push(state.loading ? "measuring the live context snapshot…" : "no live context snapshot for this session")
      return lines
    }
    const measured = session.window?.measured ?? CONTEXT_SESSION_KEYS.reduce((sum, key) => sum + session.rows[key], 0)
    const tokens = session.rows[rowKey] ?? 0
    const names = session.names[rowKey] ?? []
    const bucketCount = session.counts[rowKey] ?? names.length
    push(`${formatTokens(tokens)} tokens · ${formatPercent(measured > 0 ? tokens / measured : undefined, 1)} of the live context${bucketCount > 0 ? ` · ${count(bucketCount, "item")}` : ""}`)
    if (session.promptSource !== "live") push("host reported an estimated prompt composition (≈)")
    if (session.throughSeq !== undefined) push(`measured through step sequence #${session.throughSeq}`)
    if (rowKey === "media" && session.media !== undefined) {
      push(`${formatCount(session.media.count)} media ${session.media.count === 1 ? "part" : "parts"} · ${(session.media.bytes / 1024).toFixed(1)} KB reported by the host`)
    }
    if (names.length === 0) {
      push("the host reported tokens for this category without item labels")
      return lines
    }
    push("items are the host's per-category top items; tokens are as reported in the live context")
    lines.push(...itemsTable(names, width, "live", 1, tokens, session.promptSource === "live" ? "" : "≈"))
    return lines
  }
  if (state.measurements.length === 0) {
    if (state.loading) push("measuring fixed context for this period…")
    else if (state.error !== undefined && state.error !== "") push(`fixed context unavailable: ${state.error}`, "warning")
    else if (state.unavailable) push("not available on this version of OpenCode")
    else {
      const session = state.sessionMeasurement
      if (session !== undefined) {
        const tokens = session.rows[rowKey] ?? 0
        const names = session.names[rowKey] ?? []
        const measured = session.window?.measured ?? FIXED_CONTEXT_ROW_KEYS.reduce((sum, key) => sum + session.rows[key], 0)
        push(`${formatTokens(tokens)} tokens per request · ${formatPercent(measured > 0 ? tokens / measured : undefined, 1)} of the live context`)
        lines.push(...itemsTable(names, width, "live", 1, tokens, session.promptSource === "live" ? "" : "≈"))
        return lines
      }
      push("no fixed context samples for this period")
      return lines
    }
    return lines
  }
  const table = aggregateFixedContext(state.measurements, state.totalSteps)
  const row = table.rows.find((entry) => entry.key === rowKey)
  const growth = state.growth?.find((entry) => entry.category === rowKey)
  if (row === undefined && growth === undefined) {
    push(state.loading ? "measuring fixed context for this period…" : "no data for this row in the measured samples")
    return lines
  }
  const mark = table.estimated ? "≈" : ""
  push(
    `${formatTokens(row?.perRequest ?? 0)}${mark} per request · ${formatTokens((row?.inPeriod ?? 0) + (growth?.entered ?? 0))}${mark} in period · ${formatPercent(row?.share, 0)} of setup${row?.count !== undefined ? ` · ${count(row.count, "item")}` : ""}`,
  )
  push(`measured on ${count(table.agents, "agent")} covering ${formatPercent(table.totalSteps > 0 ? table.coveredSteps / table.totalSteps : 0, 0)} of steps in this range`)
  if (state.loading) push("refreshing…")
  if (state.error !== undefined && state.error !== "") push(`some samples failed: ${state.error}`, "warning")
  if (growth !== undefined && (growth.entered > 0 || growth.reread > 0)) {
    push(`≈${formatTokens(growth.entered)} grew in the range · ≈${formatTokens(growth.reread)} re-read later (${count(growth.count, "item")})`)
  }
  push("in period = fixed per request × covered steps; fixed items go on every request (mostly cache reads)")
  if ((row?.allNames.length ?? 0) === 0) {
    push("no item names reported for this row")
    return lines
  }
  lines.push(...itemsTable(row!.allNames, width, "setup", table.coveredSteps, row!.inPeriod, mark))
  return lines
}

function contextRowsFromLive(
  session: FixedContextMeasurement,
  growth: ReadonlyMap<FixedContextRowKey, ContextGrowthRow>,
  setupRows: ReadonlyMap<FixedContextRowKey, FixedContextTableRow>,
  table: FixedContextTable | undefined,
): { view: ContextRowView; row: FixedContextRowKey; group: "session" | "setup" }[] {
  type ContextRowView = {
    key: FixedContextRowKey
    name: string
    tone: PanelTone
    perRequest: string
    inPeriod: string
    reread: string
    share: number | undefined
    shareText: string
    labelWidth?: number
  }
  const measured =
    session.window?.measured ??
    FIXED_CONTEXT_ROW_KEYS.reduce((sum, key) => sum + session.rows[key], 0)
  const rows: { view: ContextRowView; row: FixedContextRowKey; group: "session" | "setup" }[] = []
  for (const key of CONTEXT_SESSION_KEYS) {
    const live = session.rows[key] ?? 0
    const entry = growth.get(key)
    const grew = entry?.entered ?? 0
    const reread = entry?.reread ?? 0
    if (live <= 0 && grew <= 0 && reread <= 0) continue
    rows.push({
      row: key,
      group: "session",
      view: {
        key,
        name: FIXED_CONTEXT_ROW_NAMES[key],
        tone: CATEGORY_TONE[key],
        perRequest: live > 0 ? formatTokens(live) : "–",
        inPeriod: grew > 0 ? `≈${formatTokens(grew)}` : "–",
        reread: reread > 0 ? `≈${formatTokens(reread)}` : "–",
        share: measured > 0 && live > 0 ? live / measured : undefined,
        shareText: formatPercent(measured > 0 && live > 0 ? live / measured : undefined, 0),
      },
    })
  }
  const setupKeys = new Set<FixedContextRowKey>([
    ...setupRows.keys(),
    ...CONTEXT_SETUP_KEYS.filter((key) => (session.rows[key] ?? 0) > 0 || (growth.get(key)?.entered ?? 0) > 0 || (growth.get(key)?.reread ?? 0) > 0),
  ])
  for (const key of CONTEXT_SETUP_KEYS) {
    if (!setupKeys.has(key)) continue
    const entry = setupRows.get(key)
    const live = session.rows[key] ?? 0
    const growthEntry = growth.get(key)
    const grew = growthEntry?.entered ?? 0
    const reread = growthEntry?.reread ?? 0
    const perRequest = entry !== undefined ? entry.perRequest : live
    const inPeriod = (entry?.inPeriod ?? 0) + grew
    const estimated = entry !== undefined ? table?.estimated === true : session.promptSource !== "live"
    const valueMark = estimated ? "≈" : ""
    rows.push({
      row: key,
      group: "setup",
      view: {
        key,
        name: FIXED_CONTEXT_ROW_NAMES[key],
        tone: CATEGORY_TONE[key],
        perRequest: perRequest > 0 ? `${valueMark}${formatTokens(perRequest)}` : "–",
        inPeriod: inPeriod > 0 ? `${grew > 0 || estimated ? "≈" : ""}${formatTokens(inPeriod)}` : "–",
        reread: reread > 0 ? `≈${formatTokens(reread)}` : "–",
        share: measured > 0 ? perRequest / measured : entry?.share,
        shareText: formatPercent(measured > 0 ? perRequest / measured : entry?.share, 0),
      },
    })
  }
  return rows
}

/** Format the merged Context section: live host composition + range setup + growth/re-read. */
export function fixedContextLines(state: FixedContextState, width: number): PanelLine[] {
  const lines: PanelLine[] = [{ text: truncate("context", width), tone: "accent" }]
  const push = (text: string, tone: PanelTone = "muted"): void => {
    lines.push({ text: truncate(text, width), tone })
  }
  const { measurements, sessionMeasurement: session } = state
  if (session === undefined && measurements.length === 0) {
    if (state.loading) push("measuring…")
    else if (state.totalSteps === 0) push("no steps in this period")
    else if (state.error !== undefined && state.error !== "") push(`fixed context unavailable: ${state.error}`, "warning")
    else if (state.unavailable) push("not available on this version of OpenCode")
    else push("fixed context could not be measured")
    return lines
  }
  const growthMap = new Map<FixedContextRowKey, ContextGrowthRow>()
  for (const entry of state.growth ?? []) {
    const current = growthMap.get(entry.category)
    if (current === undefined) growthMap.set(entry.category, { ...entry })
    else {
      current.count += entry.count
      current.entered += entry.entered
      current.reread += entry.reread
    }
  }
  const table = measurements.length > 0
    ? aggregateFixedContext(measurements, state.totalSteps)
    : session !== undefined
      ? aggregateFixedContext([session], state.totalSteps || session.steps || 1)
      : undefined
  const measured = session !== undefined
    ? session.window?.measured ?? FIXED_CONTEXT_ROW_KEYS.reduce((sum, key) => sum + session.rows[key], 0)
    : undefined
  const limit = session?.window?.limit

  if (session !== undefined) {
    const cacheHit = contextCacheHitOf(session)
    const percent = limit !== undefined && limit > 0 ? (measured ?? 0) / limit : undefined
    lines.push(
      richLine(
        truncateRich(
          [
            part(formatPercent(percent, 0), "base"),
            part(` · ${formatTokens(measured ?? 0)}${limit !== undefined && limit > 0 ? ` / ${formatTokens(limit)}` : ""}`, "muted"),
            ...(cacheHit !== undefined
              ? [part(` · cache hit ${formatPercent(cacheHit, 2)}`, cacheHit >= 0.85 ? "success" : "warning")]
              : []),
          ],
          width,
        ),
      ),
    )
    const segments: BarSegment[] = FIXED_CONTEXT_ROW_KEYS.map((key) => ({
      value: session.rows[key] ?? 0,
      tone: CATEGORY_TONE[key],
    })).filter((segment) => segment.value > 0)
    const capacity = limit !== undefined && limit > 0 ? limit : measured ?? 0
    const unused = Math.max(0, capacity - (measured ?? 0))
    if (unused > 0 && segments.length > 0) segments.push({ value: unused, tone: "muted", char: "░" })
    lines.push(richLine(stackedBar(segments, Math.max(8, Math.min(48, width - 2)), { track: segments.length === 0 })))
    const metaItems: PanelPart[][] = []
    if (session.window?.compactionTrigger !== undefined) metaItems.push([part(`trigger ${formatTokens(session.window.compactionTrigger)}`, "muted")])
    if (session.window?.reserve !== undefined) metaItems.push([part(`reserve ${formatTokens(session.window.reserve)}`, "muted")])
    if (session.compactionCount !== undefined || session.compacted !== undefined) {
      metaItems.push([part(`compacted ${formatCount(session.compactionCount ?? 0)}×`, "muted")])
    }
    if (session.estimatedTotal !== undefined && Math.abs(session.estimatedTotal - (measured ?? 0)) > 1) {
      metaItems.push([part(`≈ ${formatTokens(session.estimatedTotal)} total`, "muted")])
    }
    if (session.window?.lastOutput !== undefined || session.window?.lastReasoning !== undefined) {
      metaItems.push([
        part(
          `last out ${formatTokens(session.window.lastOutput ?? 0)} / thinking ${formatTokens(session.window.lastReasoning ?? 0)}`,
          "muted",
        ),
      ])
    }
    if (session.throughSeq !== undefined) metaItems.push([part(`through #${session.throughSeq}`, "muted")])
    if (session.cache?.misses !== undefined) metaItems.push([part(`cache misses ${formatCount(session.cache.misses)}`, "muted")])
    if (session.media !== undefined) metaItems.push([part(`media ${formatCount(session.media.count)} · ${(session.media.bytes / 1024).toFixed(1)} KB`, "muted")])
    if (session.window?.model !== undefined) metaItems.push([part(session.window.model, "muted")])
    if (metaItems.length > 0) lines.push(...packParts(metaItems, width))
  }
  if (state.loading) push("refreshing…")
  if (state.error !== undefined && state.error !== "") push(`some samples failed: ${state.error}`, "warning")
  if (state.unavailable && measurements.length === 0 && session === undefined) push("not available on this version of OpenCode", "warning")

  if (state.growthTruncated === true) push("growth/re-read attribution was truncated for this range", "warning")

  // Context composition table.
  if (session !== undefined) {
    const viewRows = contextRowsFromLive(
      session,
      growthMap,
      new Map((table?.rows ?? []).map((row) => [row.key, row])),
      table,
    )
    if (viewRows.length > 0) {
      const columns: readonly RichTableColumn<ContextRowView>[] = [
        {
          header: "part",
          width: 16,
          max: 28,
          cell: (row) => ({ text: row.name, parts: [part("■ ", row.tone), part(row.name, "base")] }),
        },
        { header: "per req", width: 8, max: 10, align: "right", priority: 1, cell: (row) => row.perRequest },
        { header: "in period", width: 9, max: 11, align: "right", priority: 2, cell: (row) => row.inPeriod },
        { header: "re-read", width: 9, max: 11, align: "right", priority: 3, cell: (row) => row.reread },
        {
          header: "share",
          width: 12,
          max: 14,
          align: "right",
          priority: 4,
          cell: (row, column) => {
            const barWidth = Math.max(1, column - row.shareText.length - 1)
            const tone = row.tone === "muted" || row.tone === "base" ? "accent" : row.tone
            const parts = [...meterBar(row.share, barWidth, tone), part(` ${row.shareText}`, "base")]
            return { text: textOf(parts), parts }
          },
        },
      ]
      const fitted = fitRichTable(columns, width)
      if (fitted.length === 0) {
        push("no room for a table at this width")
      } else {
        lines.push({
          text: formatTableRow(
            fitted.map((column) => column.header),
            fitted.map((column) => column.width),
            fitted.map((column) => column.align),
          ),
          tone: "accent",
        })
        let lastGroup: "session" | "setup" | undefined
        for (const entry of viewRows) {
          if (entry.group === "setup" && lastGroup !== "setup") {
            lines.push(richLine([part("setup & rules", "muted")]))
          }
          lastGroup = entry.group
          lines.push(
            richLine(richTableRow(fitted, entry.view), {
              tone: "base",
              row: { kind: "fixedContextRow", value: entry.row },
            }),
          )
        }
      }
    }
  } else if (table !== undefined && table.rows.length > 0) {
    const rows = table.rows.map((row) => ({
      row,
      view: {
        key: row.key,
        name: row.name,
        tone: CATEGORY_TONE[row.key],
        perRequest: `${table.estimated ? "≈" : ""}${formatTokens(row.perRequest)}`,
        inPeriod: `${table.estimated ? "≈" : ""}${formatTokens(row.inPeriod + (growthMap.get(row.key)?.entered ?? 0))}`,
        reread: (growthMap.get(row.key)?.reread ?? 0) > 0 ? `≈${formatTokens(growthMap.get(row.key)!.reread)}` : "–",
        share: row.share,
        shareText: formatPercent(row.share, 0),
      },
    }))
    const columns: readonly RichTableColumn<ContextRowView>[] = [
      { header: "part", width: 16, max: 28, cell: (row) => ({ text: row.name, parts: [part("■ ", row.tone), part(row.name, "base")] }) },
      { header: "per req", width: 8, max: 10, align: "right", priority: 1, cell: (row) => row.perRequest },
      { header: "in period", width: 9, max: 11, align: "right", priority: 2, cell: (row) => row.inPeriod },
      { header: "re-read", width: 9, max: 11, align: "right", priority: 3, cell: (row) => row.reread },
      { header: "share", width: 8, max: 10, align: "right", priority: 4, cell: (row) => row.shareText },
    ]
    const fitted = fitRichTable(columns, width)
    if (fitted.length > 0) {
      lines.push({
        text: formatTableRow(
          fitted.map((column) => column.header),
          fitted.map((column) => column.width),
          fitted.map((column) => column.align),
        ),
        tone: "accent",
      })
      for (const entry of rows) {
        lines.push(richLine(richTableRow(fitted, entry.view), { tone: "base", row: { kind: "fixedContextRow", value: entry.row.key } }))
      }
    }
  }

  if (session?.stepsDetail !== undefined && session.stepsDetail.length > 1) {
    const steps = session.stepsDetail
    const positive = steps.map((step) => Math.max(0, step.delta))
    const maxDelta = Math.max(...positive)
    const useDelta = maxDelta > 0
    const columns: ChartColumn[] = steps.map((step, index) => {
      const total = useDelta ? positive[index]! : Math.max(0, step.prompt)
      const tone = step.primary !== undefined ? CATEGORY_TONE[step.primary] : "accent"
      return { total, segments: [{ value: total, tone }] }
    })
    const chart = chartColumns(columns, { width, height: 2 })
    if (chart.lines.length > 0) {
      lines.push({ text: "", tone: "muted" })
      lines.push(
        richLine(
          truncateRich(
            [
              part("Added over time", "accent"),
              part(` · ${count(steps.length, "step")}${useDelta && maxDelta > 0 ? ` · peak +${formatTokens(maxDelta)}` : ""}`, "muted"),
            ],
            width,
          ),
        ),
      )
      lines.push(...chart.lines)
      const first = steps[0]!.seq
      const last = steps[steps.length - 1]!.seq
      lines.push(
        ...chartAxis(
          chart.layout,
          [
            { index: 0, text: first !== undefined ? `#${first}` : "#1" },
            ...(steps.length > 2
              ? [{ index: Math.floor(steps.length / 2), text: steps[Math.floor(steps.length / 2)]!.seq !== undefined ? `#${steps[Math.floor(steps.length / 2)]!.seq}` : "" }]
              : []),
            { index: steps.length - 1, text: last !== undefined ? `#${last}` : `#${steps.length}` },
          ],
          width,
        ),
      )
    }
  }

  if (table !== undefined && measurements.length > 0) {
    lines.push({ text: "", tone: "muted" })
    push(`setup & rules measured on ${count(table.agents, "agent")} covering ${formatPercent(table.totalSteps > 0 ? table.coveredSteps / table.totalSteps : 0, 0)} of the steps`)
    push(`≈ ${formatTokens(table.perRequest)} tokens per request before your message${table.estimated ? " (estimated)" : ""}`)
    if (session === undefined && table.window !== undefined && table.window.limit > 0) {
      const trigger = table.window.compactionTrigger !== undefined ? ` · compaction trigger ${formatTokens(table.window.compactionTrigger)}` : ""
      push(`context window ${formatTokens(table.window.measured)} / ${formatTokens(table.window.limit)}${trigger}`)
    }
  }
  if (state.growth !== undefined && state.growth.length > 0) {
    push("in period ≈ = growth between steps attributed by item size; re-read ≈ = later steps that re-sent it; setup = fixed prefix × steps")
  }
  if (table?.estimated === true || session?.promptSource === "estimated") {
    push("≈ host reported an estimated prompt composition or range setup is weighted")
  }
  if (state.loading) push("measuring…")
  if (state.error !== undefined && state.error !== "" && measurements.length > 0) push(`some samples failed: ${state.error}`, "warning")
  if ((table?.rows.length ?? 0) === 0 && session === undefined) push("no fixed context reported for the samples")
  return lines
}

type ContextRowView = {
  key: FixedContextRowKey
  name: string
  tone: PanelTone
  perRequest: string
  inPeriod: string
  reread: string
  share: number | undefined
  shareText: string
  labelWidth?: number
}
