import { DEFAULT_FIELDS, DEFAULT_LABELS, type LineFields, type LineLabels, type TurnTotalsView } from "./core"
import { clampTurnsLimit } from "./limits"
import { sanitizeText } from "./text"

/**
 * The settings shared by the server, the TUI and the desktop app.
 *
 * The server keeps the canonical object in its plugin storage and exposes it
 * over the settings RPC; every client edits the same value and receives the
 * update live. Nothing here is read from `opencode.json(c)`: that file only
 * declares the package, so the TUI and the Desktop can no longer disagree
 * about what the plugin is configured to do.
 */
export type UsageSettings = {
  /** Master switch: off hides the views and stops the recorder. */
  enabled: boolean
  /** Record new usage events. Off keeps the history and views available. */
  capture: boolean
  /** Price the steps the host reports as free, and show the estimates. */
  pricing: boolean
  /** How a turn counts prompt usage: its last step, or the sum of every step. */
  turnTotals: TurnTotalsView
  /** Telemetry line field toggles. */
  fields: LineFields
  /** Telemetry line label overrides. */
  labels: LineLabels
  /** Show the Usage insights and Session insights panels and their commands. */
  panel: boolean
  /** TUI only: show the session summary and recent turns in the sidebar. */
  sidebar: boolean
  /** How many turns the TUI sidebar and the Desktop Session insights panel show. */
  turnsShown: number
  /** Read the host's OpenCode Go allowance and show the `go` view. */
  quota: boolean
  /** Full subscription label; an empty string uses the host/provider default. */
  quotaName: string
  /** Write `[usage-insights]` diagnostic lines to the server log file. */
  debug: boolean
}

/**
 * A partial write. The client sends only what changed, so two windows editing
 * different sections cannot overwrite each other's values.
 */
export type UsageSettingsPatch = {
  enabled?: boolean | undefined
  capture?: boolean | undefined
  pricing?: boolean | undefined
  turnTotals?: TurnTotalsView | undefined
  fields?: Partial<LineFields> | undefined
  labels?: Partial<LineLabels> | undefined
  panel?: boolean | undefined
  sidebar?: boolean | undefined
  turnsShown?: number | undefined
  quota?: boolean | undefined
  quotaName?: string | undefined
  debug?: boolean | undefined
}

/**
 * Server policy that is not a user setting. It is read from the environment
 * (see `serverPolicy`) and returned read-only to the clients so the panel can
 * hide destructive actions that the server would reject anyway.
 */
export type ServerPolicy = {
  /** Allow prune, wipe, vacuum and backfill over the RPC. */
  maintenance: boolean
  /** Return the absolute database path in the `db` view. */
  exposePaths: boolean
}

/** The object every settings RPC method and event carries. */
export type UsageSettingsEnvelope = {
  settings: UsageSettings
  policy: ServerPolicy
}

/** The storage key in the plugin's server-side KV namespace. */
export const SETTINGS_STORAGE_KEY = "settings"

/** Longest label the line and the settings editors accept. */
export const MAX_LABEL_LENGTH = 80
/** Longest subscription label the allowance blocks accept. */
export const MAX_QUOTA_NAME_LENGTH = 120
/** The default history depth, shared with the previous option's default. */
export const DEFAULT_TURNS_SHOWN = 8

const TURN_TOTALS: readonly TurnTotalsView[] = ["latest", "sum"]

const FIELD_KEYS = Object.keys(DEFAULT_FIELDS) as (keyof LineFields)[]
const LABEL_KEYS = Object.keys(DEFAULT_LABELS) as (keyof LineLabels)[]

export const DEFAULT_SERVER_POLICY: ServerPolicy = {
  maintenance: true,
  exposePaths: false,
}

export const DEFAULT_USAGE_SETTINGS: UsageSettings = {
  enabled: true,
  capture: true,
  pricing: true,
  turnTotals: "latest",
  fields: { ...DEFAULT_FIELDS },
  labels: { ...DEFAULT_LABELS },
  panel: true,
  sidebar: true,
  turnsShown: DEFAULT_TURNS_SHOWN,
  quota: true,
  quotaName: "",
  debug: false,
}

/** A fresh copy of the built-in settings, safe for an editor to mutate. */
export function defaultUsageSettings(): UsageSettings {
  return {
    ...DEFAULT_USAGE_SETTINGS,
    fields: { ...DEFAULT_USAGE_SETTINGS.fields },
    labels: { ...DEFAULT_USAGE_SETTINGS.labels },
  }
}

/** The default envelope, used before the first `get` answers or when it fails. */
export function defaultSettingsEnvelope(policy: ServerPolicy = DEFAULT_SERVER_POLICY): UsageSettingsEnvelope {
  return { settings: defaultUsageSettings(), policy: { ...policy } }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function sanitizeTurnsShown(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return clampTurnsLimit(value)
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return clampTurnsLimit(parsed)
  }
  return DEFAULT_TURNS_SHOWN
}

function sanitizeLabels(value: unknown): LineLabels {
  const labels = { ...DEFAULT_LABELS }
  if (!isRecord(value)) return labels
  for (const key of LABEL_KEYS) {
    const entry = value[key]
    if (typeof entry === "string") labels[key] = sanitizeText(entry, MAX_LABEL_LENGTH)
  }
  return labels
}

function sanitizeFields(value: unknown): LineFields {
  const fields = { ...DEFAULT_FIELDS }
  if (!isRecord(value)) return fields
  for (const key of FIELD_KEYS) {
    const entry = value[key]
    if (typeof entry === "boolean") fields[key] = entry
  }
  return fields
}

/**
 * Fills missing or invalid fields with defaults. The server uses it when it
 * reads storage and both clients use it on every RPC payload, so a partial or
 * older value can never break the line, the panel or an editor.
 */
export function sanitizeUsageSettings(value: unknown): UsageSettings {
  if (!isRecord(value)) return defaultUsageSettings()

  return {
    enabled: typeof value.enabled === "boolean" ? value.enabled : DEFAULT_USAGE_SETTINGS.enabled,
    capture: typeof value.capture === "boolean" ? value.capture : DEFAULT_USAGE_SETTINGS.capture,
    pricing: typeof value.pricing === "boolean" ? value.pricing : DEFAULT_USAGE_SETTINGS.pricing,
    turnTotals: TURN_TOTALS.includes(value.turnTotals as TurnTotalsView)
      ? (value.turnTotals as TurnTotalsView)
      : DEFAULT_USAGE_SETTINGS.turnTotals,
    fields: sanitizeFields(value.fields),
    labels: sanitizeLabels(value.labels),
    panel: typeof value.panel === "boolean" ? value.panel : DEFAULT_USAGE_SETTINGS.panel,
    sidebar: typeof value.sidebar === "boolean" ? value.sidebar : DEFAULT_USAGE_SETTINGS.sidebar,
    // `sidebarTurns` is the pre-refactor key kept in stored settings; read it
    // once so an upgrade does not reset the user's chosen depth.
    turnsShown: sanitizeTurnsShown(value.turnsShown ?? value.sidebarTurns),
    quota: typeof value.quota === "boolean" ? value.quota : DEFAULT_USAGE_SETTINGS.quota,
    quotaName:
      typeof value.quotaName === "string"
        ? sanitizeText(value.quotaName.trim(), MAX_QUOTA_NAME_LENGTH)
        : DEFAULT_USAGE_SETTINGS.quotaName,
    debug: typeof value.debug === "boolean" ? value.debug : DEFAULT_USAGE_SETTINGS.debug,
  }
}

export function sanitizeServerPolicy(value: unknown): ServerPolicy {
  if (!isRecord(value)) return { ...DEFAULT_SERVER_POLICY }
  return {
    maintenance: typeof value.maintenance === "boolean" ? value.maintenance : DEFAULT_SERVER_POLICY.maintenance,
    exposePaths: typeof value.exposePaths === "boolean" ? value.exposePaths : DEFAULT_SERVER_POLICY.exposePaths,
  }
}

/** Reads the `{ settings, policy }` envelope used by the RPC methods and event. */
export function sanitizeSettingsEnvelope(value: unknown): UsageSettingsEnvelope {
  return {
    settings: sanitizeUsageSettings(isRecord(value) ? value.settings : undefined),
    policy: sanitizeServerPolicy(isRecord(value) ? value.policy : undefined),
  }
}

/**
 * Merges a patch into the current value. Unknown or invalid entries are
 * dropped by the final sanitize; an invalid field never replaces a good one.
 */
export function mergeUsageSettings(current: UsageSettings, patch: UsageSettingsPatch): UsageSettings {
  const next = {
    ...current,
    ...(typeof patch.enabled === "boolean" ? { enabled: patch.enabled } : {}),
    ...(typeof patch.capture === "boolean" ? { capture: patch.capture } : {}),
    ...(typeof patch.pricing === "boolean" ? { pricing: patch.pricing } : {}),
    ...(TURN_TOTALS.includes(patch.turnTotals as TurnTotalsView) ? { turnTotals: patch.turnTotals } : {}),
    ...(isRecord(patch.fields) ? { fields: { ...current.fields, ...patch.fields } } : {}),
    ...(isRecord(patch.labels) ? { labels: { ...current.labels, ...patch.labels } } : {}),
    ...(typeof patch.panel === "boolean" ? { panel: patch.panel } : {}),
    ...(typeof patch.sidebar === "boolean" ? { sidebar: patch.sidebar } : {}),
    ...(patch.turnsShown !== undefined ? { turnsShown: patch.turnsShown } : {}),
    ...(typeof patch.quota === "boolean" ? { quota: patch.quota } : {}),
    ...(typeof patch.quotaName === "string" ? { quotaName: patch.quotaName } : {}),
    ...(typeof patch.debug === "boolean" ? { debug: patch.debug } : {}),
  }
  return sanitizeUsageSettings(next)
}

/** Combines two patches, merging the nested line objects instead of replacing them. */
export function mergeUsagePatches(a: UsageSettingsPatch | undefined, b: UsageSettingsPatch | undefined): UsageSettingsPatch {
  if (a === undefined) return b ?? {}
  if (b === undefined) return a
  return {
    ...a,
    ...b,
    ...(a.fields !== undefined || b.fields !== undefined
      ? { fields: { ...(a.fields ?? {}), ...(b.fields ?? {}) } }
      : {}),
    ...(a.labels !== undefined || b.labels !== undefined
      ? { labels: { ...(a.labels ?? {}), ...(b.labels ?? {}) } }
      : {}),
  }
}

/** The values a renderer derives from the settings. */
export type ResolvedUsageSettings = {
  format: {
    labels: LineLabels
    fields: LineFields
    turnTotals: TurnTotalsView
    estimates: boolean
  }
  turnsShown: number
  quotaName: string | undefined
}

/** Normalizes the raw settings for the line, the panel and the sidebar. */
export function resolveUsageSettings(settings: UsageSettings): ResolvedUsageSettings {
  return {
    format: {
      labels: settings.labels,
      fields: settings.fields,
      turnTotals: settings.turnTotals,
      estimates: settings.pricing,
    },
    turnsShown: clampTurnsLimit(settings.turnsShown),
    quotaName: settings.quotaName.trim() || undefined,
  }
}

/** A valid history depth typed in a settings editor. */
export function isValidTurnsShown(raw: string): boolean {
  const value = Number(raw)
  return raw.trim() !== "" && Number.isInteger(value) && value >= 1 && value <= 50
}

export function parseTurnsShown(raw: string): number | undefined {
  if (!isValidTurnsShown(raw)) return undefined
  return clampTurnsLimit(Number(raw))
}

const TRUE_VALUES = new Set(["1", "true", "on", "yes", "y"])
const FALSE_VALUES = new Set(["0", "false", "off", "no", "n"])

function envFlag(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value.trim() === "") return fallback
  const normalized = value.trim().toLowerCase()
  if (TRUE_VALUES.has(normalized)) return true
  if (FALSE_VALUES.has(normalized)) return false
  return fallback
}

/**
 * Server policy from the environment. These are deliberately not editable
 * over the RPC: `maintenance` is a safety switch for a server reachable from
 * another machine, and `exposePaths` controls whether filesystem paths leave
 * the server at all.
 */
export function serverPolicy(env: Record<string, string | undefined>): ServerPolicy {
  return {
    maintenance: envFlag(env.OPENCODE_USAGE_INSIGHTS_MAINTENANCE, true),
    exposePaths: envFlag(env.OPENCODE_USAGE_INSIGHTS_EXPOSE_PATHS, false),
  }
}
