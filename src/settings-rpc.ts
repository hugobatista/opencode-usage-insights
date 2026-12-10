import { Rpc } from "@opencode/plugin/rpc"
import { MAX_LABEL_LENGTH, MAX_QUOTA_NAME_LENGTH } from "./settings"

/**
 * The shared settings RPC. It is separate from the usage-data RPC on purpose:
 * a database that cannot open must not take the settings editors with it.
 *
 * `get` returns the defaults when nothing is stored, `set` merges a partial
 * write, and `reset` removes the stored value. `updated` reaches every open
 * TUI and Desktop window so both surfaces follow a save immediately.
 */

const LineFields = {
  type: "object",
  properties: {
    clock: { type: "boolean" },
    delta: { type: "boolean" },
    model: { type: "boolean" },
    variant: { type: "boolean" },
    turn: { type: "boolean" },
    session: { type: "boolean" },
    reasoning: { type: "boolean" },
    cost: { type: "boolean" },
    cacheExpiry: { type: "boolean" },
  },
  additionalProperties: false,
} as const

const LineLabels = {
  type: "object",
  properties: {
    delta: { type: "string", maxLength: MAX_LABEL_LENGTH },
    turn: { type: "string", maxLength: MAX_LABEL_LENGTH },
    session: { type: "string", maxLength: MAX_LABEL_LENGTH },
    step: { type: "string", maxLength: MAX_LABEL_LENGTH },
    steps: { type: "string", maxLength: MAX_LABEL_LENGTH },
    input: { type: "string", maxLength: MAX_LABEL_LENGTH },
    cached: { type: "string", maxLength: MAX_LABEL_LENGTH },
    output: { type: "string", maxLength: MAX_LABEL_LENGTH },
    reasoning: { type: "string", maxLength: MAX_LABEL_LENGTH },
    cost: { type: "string", maxLength: MAX_LABEL_LENGTH },
    estimate: { type: "string", maxLength: MAX_LABEL_LENGTH },
    cacheExpired: { type: "string", maxLength: MAX_LABEL_LENGTH },
    providerChanged: { type: "string", maxLength: MAX_LABEL_LENGTH },
    modelChanged: { type: "string", maxLength: MAX_LABEL_LENGTH },
  },
  additionalProperties: false,
} as const

const Settings = {
  type: "object",
  properties: {
    enabled: { type: "boolean" },
    capture: { type: "boolean" },
    pricing: { type: "boolean" },
    turnTotals: { type: "string", enum: ["latest", "sum"] },
    fields: LineFields,
    labels: LineLabels,
    panel: { type: "boolean" },
    sidebar: { type: "boolean" },
    sidebarTurns: { type: "number", minimum: 1, maximum: 50 },
    quota: { type: "boolean" },
    quotaName: { type: "string", maxLength: MAX_QUOTA_NAME_LENGTH },
    debug: { type: "boolean" },
  },
  required: ["enabled", "capture", "pricing", "turnTotals", "fields", "labels", "panel", "sidebar", "sidebarTurns", "quota", "quotaName", "debug"],
  additionalProperties: false,
} as const

const Patch = {
  type: "object",
  properties: {
    enabled: { type: "boolean" },
    capture: { type: "boolean" },
    pricing: { type: "boolean" },
    turnTotals: { type: "string", enum: ["latest", "sum"] },
    // The nested objects remain partial: an editor can toggle one field or
    // rename one label without having to send every sibling.
    fields: LineFields,
    labels: LineLabels,
    panel: { type: "boolean" },
    sidebar: { type: "boolean" },
    sidebarTurns: { type: "number", minimum: 1, maximum: 50 },
    quota: { type: "boolean" },
    quotaName: { type: "string", maxLength: MAX_QUOTA_NAME_LENGTH },
    debug: { type: "boolean" },
  },
  additionalProperties: false,
} as const

const Policy = {
  type: "object",
  properties: {
    maintenance: { type: "boolean" },
    exposePaths: { type: "boolean" },
  },
  required: ["maintenance", "exposePaths"],
  additionalProperties: false,
} as const

const Envelope = {
  type: "object",
  properties: {
    settings: Settings,
    policy: Policy,
  },
  required: ["settings", "policy"],
  additionalProperties: false,
} as const

const Empty = { type: "object", properties: {}, additionalProperties: false } as const

const SetInput = {
  type: "object",
  properties: { patch: Patch },
  required: ["patch"],
  additionalProperties: false,
} as const

export const UsageInsightsSettings = Rpc.define({
  id: "usage-insights.settings",
  methods: {
    get: { input: Empty, output: Envelope },
    set: { input: SetInput, output: Envelope },
    reset: { input: Empty, output: Envelope },
  },
  events: {
    updated: { schema: Envelope },
  },
})
