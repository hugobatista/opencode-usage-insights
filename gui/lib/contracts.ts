/**
 * Pure RPC contracts shared by the server, the TUI and the Desktop GUI.
 *
 * These are JSON Schemas, ids, events and TypeScript types only: no host
 * imports. The host-bound `Rpc.define(...)` bindings live in `server/rpc.ts`,
 * `server/settings-rpc.ts` and `server/debug-rpc.ts`; the GUI calls the same ids over
 * `Server.RpcAsync` and `Server.OnEvent`.
 */
import { MAX_HISTORY_WIDTH, MAX_PANEL_WIDTH, MAX_TURNS } from "./limits"
import type { LineFormatOptions, PanelLine, PanelRow, UsagePanelSettings } from "./panel-data"
import type { DbInfo, FilterOption } from "./types"
import type { ContextGrowthRow, FixedContextSample } from "./fixed-context"
import type { NativeView } from "./view-model"
import { MAX_LABEL_LENGTH, MAX_QUOTA_NAME_LENGTH } from "./settings"

export type PanelInput = {
  sessionID: string
  settings: UsagePanelSettings
  detail?: PanelRow | undefined
  width: number
  busy?: boolean | undefined
  /** Also return the structured native view model for the Desktop GUI. */
  native?: boolean | undefined
}

export type PanelOutput = {
  lines: PanelLine[]
  /** Structured view model, only when the request asked for `native`. */
  view?: NativeView | undefined
  database?: DbInfo | undefined
  /** Agent+directory samples for the client-side fixed-context measurement. */
  fixedContext?: FixedContextSample[] | undefined
  /** Total steps in the period the samples cover. */
  fixedContextSteps?: number | undefined
  /** The open session, measured live separately from the range samples. */
  fixedContextSession?: FixedContextSample | undefined
  /** Growth/re-read attribution rolled up to the native context categories. */
  contextGrowth?: ContextGrowthRow[] | undefined
  contextGrowthTruncated?: boolean | undefined
}


export type HostBackfillOutput = {
  agentSteps: number
  prompts: number
  contextItems: number
}

export type SessionInsightsInput = {
  sessionID: string
  limit: number
  width: number
  /** Also return the structured native view model for the Desktop GUI. */
  native?: boolean | undefined
}

export type SessionInsightsOutput = {
  summary: PanelLine[]
  history: PanelLine[]
  /** Structured view model, only when the request asked for `native`. */
  view?: NativeView | undefined
}

export type SessionTotalsInput = {
  sessionID: string
}

export type SessionTotalsOutput = {
  steps: number
  input: number
  cached: number
  cacheWrite: number
  output: number
  reasoning: number
  cost: number
  listCost: number
}

export type FiltersOutput = {
  models: FilterOption[]
  providers: FilterOption[]
}

export type PruneInput = {
  days: number
  confirm: true
}

export type WipeInput = {
  confirm: true
}

export type VacuumInput = {
  confirm: true
}

export type BackfillInput = {
  confirm: true
}

export type VacuumOutput = {
  before: number
  after: number
  freed: number
}

export type RecordedEvent = {
  sessionID?: string | undefined
  at: number
}

export type UsageFormat = LineFormatOptions

const Tone = { type: "string", enum: ["base", "muted", "warning", "danger", "accent", "success"] } as const

const PanelRowSchema = {
  type: "object",
  properties: {
    kind: {
      type: "string",
      enum: [
        "model",
        "session",
        "conversation",
        "period",
        "provider",
        "turn",
        "prune",
        "wipe",
        "fixedContextRow",
        "recommendation",
        "backfill",
        "vacuum",
        "backfillHost",
      ],
    },
    value: { type: "string", maxLength: 500 },
    variant: { type: "string", maxLength: 2048 },
  },
  required: ["kind", "value"],
  additionalProperties: false,
} as const

const PanelPartSchema = {
  type: "object",
  properties: {
    text: { type: "string" },
    tone: Tone,
  },
  required: ["text"],
  additionalProperties: false,
} as const

const PanelLineSchema = {
  type: "object",
  properties: {
    text: { type: "string" },
    tone: Tone,
    parts: { type: "array", items: PanelPartSchema },
    hint: { type: "boolean" },
    row: PanelRowSchema,
    slot: { type: "string", enum: ["fixedContext", "contextGrowth"] },
  },
  required: ["text"],
  additionalProperties: false,
} as const

const UsagePanelSettingsSchema = {
  type: "object",
  properties: {
    view: { type: "string", enum: ["overview", "models", "tokens", "cache", "periods", "latency", "sessions", "turns", "db", "go"] },
    range: { type: "string", enum: ["session", "today", "7d", "30d", "all"] },
    sort: { type: "string", maxLength: 40 },
    sortDesc: { type: "boolean" },
    granularity: { type: "string", enum: ["day", "week", "month"] },
    turnsScope: { type: "string", enum: ["session", "all"] },
    dimension: { type: "string", enum: ["model", "provider", "agent"] },
    modelID: { type: "string", maxLength: 300 },
    providerID: { type: "string", maxLength: 300 },
  },
  required: ["view", "range", "sort", "sortDesc", "granularity", "turnsScope", "dimension", "modelID", "providerID"],
  additionalProperties: false,
} as const

const FixedContextSampleSchema = {
  type: "object",
  properties: {
    agent: { type: "string" },
    directory: { type: "string" },
    sessionID: { type: "string" },
    steps: { type: "number" },
  },
  required: ["agent", "directory", "sessionID", "steps"],
  additionalProperties: false,
} as const

const TableSizeSchema = {
  type: "object",
  properties: {
    name: { type: "string" },
    rows: { type: "number" },
  },
  required: ["name", "rows"],
  additionalProperties: false,
} as const

const DbInfoSchema = {
  type: "object",
  properties: {
    path: { type: "string" },
    bytes: { type: "number" },
    walBytes: { type: "number" },
    schemaVersion: { type: "number" },
    tables: { type: "array", items: TableSizeSchema },
    firstAt: { type: "number" },
    lastAt: { type: "number" },
    removable: {
      type: "array",
      items: {
        type: "object",
        properties: { days: { type: "number" }, steps: { type: "number" } },
        required: ["days", "steps"],
        additionalProperties: false,
      },
    },
    unpriced: { type: "number" },
  },
  required: ["path", "bytes", "schemaVersion", "tables", "removable", "unpriced"],
  additionalProperties: false,
} as const

const FilterOptionSchema = {
  type: "object",
  properties: { value: { type: "string" }, steps: { type: "number" } },
  required: ["value", "steps"],
  additionalProperties: false,
} as const

const PruneResultSchema = {
  type: "object",
  properties: {
    steps: { type: "number" },
    prompts: { type: "number" },
    compactions: { type: "number" },
    usage: { type: "number" },
    contextItems: { type: "number" },
  },
  required: ["steps", "prompts", "compactions", "usage", "contextItems"],
  additionalProperties: false,
} as const

const WipeResultSchema = {
  type: "object",
  properties: {
    steps: { type: "number" },
    prompts: { type: "number" },
    compactions: { type: "number" },
    usage: { type: "number" },
    contextItems: { type: "number" },
    sessions: { type: "number" },
  },
  required: ["steps", "prompts", "compactions", "usage", "contextItems", "sessions"],
  additionalProperties: false,
} as const

const HostBackfillResultSchema = {
  type: "object",
  properties: {
    agentSteps: { type: "number" },
    prompts: { type: "number" },
    contextItems: { type: "number" },
  },
  required: ["agentSteps", "prompts", "contextItems"],
  additionalProperties: false,
} as const

const BackfillResultSchema = {
  type: "object",
  properties: {
    candidates: { type: "number" },
    updated: { type: "number" },
  },
  required: ["candidates", "updated"],
  additionalProperties: false,
} as const

const VacuumResultSchema = {
  type: "object",
  properties: {
    before: { type: "number" },
    after: { type: "number" },
    freed: { type: "number" },
  },
  required: ["before", "after", "freed"],
  additionalProperties: false,
} as const

const NoInput = { type: "object", properties: {}, additionalProperties: false } as const

const ErrorSchema = {
  type: "object",
  properties: { message: { type: "string", maxLength: 500 } },
  additionalProperties: false,
} as const

const errors = {
  busy: ErrorSchema,
  unavailable: ErrorSchema,
  disabled: ErrorSchema,
  invalid: ErrorSchema,
} as const

// Structured native view model returned to OpenCode Desktop when
// `input.native` is true. The TUI and older clients keep reading `lines`.
const ViewToneSchema = {
  type: "string",
  enum: ["base", "muted", "accent", "success", "warning", "danger"],
} as const

const ViewMetricSchema = {
  type: "object",
  properties: {
    label: { type: "string" },
    text: { type: "string" },
    value: { type: "number" },
    tone: ViewToneSchema,
    help: { type: "string" },
  },
  required: ["label", "text"],
  additionalProperties: false,
} as const

const ViewSegmentSchema = {
  type: "object",
  properties: {
    value: { type: "number" },
    tone: ViewToneSchema,
    help: { type: "string" },
  },
  required: ["value"],
  additionalProperties: false,
} as const

const ViewLegendSchema = {
  type: "object",
  properties: {
    label: { type: "string" },
    tone: ViewToneSchema,
    loss: { type: "boolean" },
    help: { type: "string" },
  },
  required: ["label"],
  additionalProperties: false,
} as const

const ViewChartColumnSchema = {
  type: "object",
  properties: {
    label: { type: "string" },
    value: { type: "number" },
    tone: ViewToneSchema,
    segments: { type: "array", items: ViewSegmentSchema },
    loss: { type: "boolean" },
  },
  additionalProperties: false,
} as const

const ViewAxisLabelSchema = {
  type: "object",
  properties: {
    index: { type: "number" },
    text: { type: "string" },
  },
  required: ["index", "text"],
  additionalProperties: false,
} as const

const ViewBandSchema = {
  type: "object",
  properties: {
    p50: { type: "number" },
    p90: { type: "number" },
    p99: { type: "number" },
    max: { type: "number" },
    tone: ViewToneSchema,
  },
  required: ["max"],
  additionalProperties: false,
} as const

const ViewStatSchema = {
  type: "object",
  properties: {
    label: { type: "string" },
    text: { type: "string" },
    tone: ViewToneSchema,
    meter: { type: "number" },
    meterTone: ViewToneSchema,
    meterWidth: { type: "number" },
    width: { type: "number" },
    band: ViewBandSchema,
    help: { type: "string" },
  },
  required: ["label", "text"],
  additionalProperties: false,
} as const

const ViewRowSchema = {
  type: "object",
  properties: {
    key: { type: "string" },
    title: { type: "string" },
    subtitle: { type: "string" },
    swatch: ViewToneSchema,
    tone: ViewToneSchema,
    stats: { type: "array", items: ViewStatSchema },
    statRows: { type: "array", items: { type: "array", items: ViewStatSchema } },
    trailing: { type: "array", items: ViewStatSchema },
    note: { type: "string" },
    noteTone: ViewToneSchema,
    badge: { type: "string" },
    badgeTone: ViewToneSchema,
    loss: { type: "boolean" },
    help: { type: "string" },
    row: PanelRowSchema,
  },
  required: ["key", "title"],
  additionalProperties: false,
} as const

const ViewPairSchema = {
  type: "object",
  properties: {
    label: { type: "string" },
    value: { type: "string" },
    tone: ViewToneSchema,
    help: { type: "string" },
  },
  required: ["label", "value"],
  additionalProperties: false,
} as const

const ViewTableColumnSchema = {
  type: "object",
  properties: {
    key: { type: "string" },
    label: { type: "string" },
    align: { type: "string", enum: ["left", "right"] },
    grow: { type: "number" },
    hideBelow: { type: "number" },
    help: { type: "string" },
  },
  required: ["key", "label"],
  additionalProperties: false,
} as const

const ViewTableCellSchema = {
  type: "object",
  properties: {
    text: { type: "string" },
    tone: ViewToneSchema,
    swatch: ViewToneSchema,
    meter: { type: "number" },
    meterTone: ViewToneSchema,
    band: ViewBandSchema,
    badge: { type: "string" },
    badgeTone: ViewToneSchema,
    help: { type: "string" },
  },
  required: ["text"],
  additionalProperties: false,
} as const

const ViewTableRowSchema = {
  type: "object",
  properties: {
    key: { type: "string" },
    cells: { type: "array", items: ViewTableCellSchema },
    row: PanelRowSchema,
    tone: ViewToneSchema,
    note: { type: "string" },
    noteTone: ViewToneSchema,
    emphasis: { type: "boolean" },
    help: { type: "string" },
  },
  required: ["key", "cells"],
  additionalProperties: false,
} as const

const NativeBlockSchema = {
  type: "object",
  properties: {
    kind: {
      type: "string",
      enum: ["heading", "metrics", "composition", "chart", "rows", "kv", "table", "text", "callout", "slot"],
    },
    title: { type: "string" },
    caption: { type: "string" },
    tone: ViewToneSchema,
    ratio: { type: "number" },
    ratioText: { type: "string" },
    ratioTone: ViewToneSchema,
    segments: { type: "array", items: ViewSegmentSchema },
    legend: { type: "array", items: ViewLegendSchema },
    columns: { type: "array", items: ViewChartColumnSchema },
    max: { type: "number" },
    axis: { type: "array", items: ViewAxisLabelSchema },
    lossCount: { type: "number" },
    lossLabel: { type: "string" },
    badge: { type: "string" },
    badgeTone: ViewToneSchema,
    items: { type: "array", items: ViewRowSchema },
    cards: { type: "boolean" },
    empty: { type: "string" },
    more: { type: "string" },
    metrics: { type: "array", items: ViewMetricSchema },
    text: { type: "string" },
    pairs: { type: "array", items: ViewPairSchema },
    fields: { type: "array", items: ViewTableColumnSchema },
    rows: { type: "array", items: ViewTableRowSchema },
    help: { type: "string" },
    slot: { type: "string", enum: ["fixedContext"] },
  },
  required: ["kind"],
  additionalProperties: false,
} as const

const NativeViewSchema = {
  type: "object",
  properties: {
    title: { type: "string" },
    blocks: { type: "array", items: NativeBlockSchema },
  },
  required: ["blocks"],
  additionalProperties: false,
} as const

export const usageContract = {
  id: "usage-insights",
  methods: {
    panel: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string", maxLength: 200 },
          settings: UsagePanelSettingsSchema,
          detail: PanelRowSchema,
          width: { type: "number", minimum: 20, maximum: MAX_PANEL_WIDTH },
          busy: { type: "boolean" },
          native: { type: "boolean" },
        },
        required: ["sessionID", "settings", "width"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          lines: { type: "array", items: PanelLineSchema },
          view: NativeViewSchema,
          database: DbInfoSchema,
          fixedContext: { type: "array", items: FixedContextSampleSchema },
          fixedContextSteps: { type: "number" },
          fixedContextSession: FixedContextSampleSchema,
          contextGrowth: {
            type: "array",
            items: {
              type: "object",
              properties: {
                category: { type: "string", maxLength: 40 },
                count: { type: "number" },
                entered: { type: "number" },
                reread: { type: "number" },
              },
              required: ["category", "count", "entered", "reread"],
              additionalProperties: false,
            },
          },
          contextGrowthTruncated: { type: "boolean" },
        },
        required: ["lines"],
        additionalProperties: false,
      },
      errors,
    },
    backfillHost: {
      input: {
        type: "object",
        properties: { confirm: { type: "boolean", enum: [true] } },
        required: ["confirm"],
        additionalProperties: false,
      },
      output: HostBackfillResultSchema,
      errors,
    },
    sessionInsights: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string", maxLength: 200 },
          limit: { type: "number", minimum: 1, maximum: MAX_TURNS },
          width: { type: "number", minimum: 20, maximum: MAX_HISTORY_WIDTH },
          native: { type: "boolean" },
        },
        required: ["sessionID", "limit", "width"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          summary: { type: "array", items: PanelLineSchema },
          history: { type: "array", items: PanelLineSchema },
          view: NativeViewSchema,
        },
        required: ["summary", "history"],
        additionalProperties: false,
      },
      errors,
    },
    sessionTotals: {
      input: {
        type: "object",
        properties: { sessionID: { type: "string", minLength: 1, maxLength: 200 } },
        required: ["sessionID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          steps: { type: "number" },
          input: { type: "number" },
          cached: { type: "number" },
          cacheWrite: { type: "number" },
          output: { type: "number" },
          reasoning: { type: "number" },
          cost: { type: "number" },
          listCost: { type: "number" },
        },
        required: ["steps", "input", "cached", "cacheWrite", "output", "reasoning", "cost", "listCost"],
        additionalProperties: false,
      },
      errors,
    },
    filters: {
      input: NoInput,
      output: {
        type: "object",
        properties: {
          models: { type: "array", items: FilterOptionSchema },
          providers: { type: "array", items: FilterOptionSchema },
        },
        required: ["models", "providers"],
        additionalProperties: false,
      },
      errors,
    },
    dbInfo: {
      input: NoInput,
      output: DbInfoSchema,
      errors,
    },
    prune: {
      input: {
        type: "object",
        properties: {
          days: { type: "number", minimum: 1, maximum: 3650 },
          confirm: { type: "boolean", enum: [true] },
        },
        required: ["days", "confirm"],
        additionalProperties: false,
      },
      output: PruneResultSchema,
      errors,
    },
    wipe: {
      input: {
        type: "object",
        properties: { confirm: { type: "boolean", enum: [true] } },
        required: ["confirm"],
        additionalProperties: false,
      },
      output: WipeResultSchema,
      errors,
    },
    vacuum: {
      input: {
        type: "object",
        properties: { confirm: { type: "boolean", enum: [true] } },
        required: ["confirm"],
        additionalProperties: false,
      },
      output: VacuumResultSchema,
      errors,
    },
    backfill: {
      input: {
        type: "object",
        properties: { confirm: { type: "boolean", enum: [true] } },
        required: ["confirm"],
        additionalProperties: false,
      },
      output: BackfillResultSchema,
      errors,
    },
  },
  events: {
    recorded: {
      schema: {
        type: "object",
        properties: {
          sessionID: { type: "string", maxLength: 200 },
          at: { type: "number" },
        },
        required: ["at"],
        additionalProperties: false,
      },
    },
  },
} as const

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
    turnsShown: { type: "number", minimum: 1, maximum: 50 },
    quota: { type: "boolean" },
    quotaName: { type: "string", maxLength: MAX_QUOTA_NAME_LENGTH },
    debug: { type: "boolean" },
  },
  required: ["enabled", "capture", "pricing", "turnTotals", "fields", "labels", "panel", "sidebar", "turnsShown", "quota", "quotaName", "debug"],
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
    turnsShown: { type: "number", minimum: 1, maximum: 50 },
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

const VersionOutput = {
  type: "object",
  properties: { version: { type: "string", maxLength: 40 } },
  required: ["version"],
  additionalProperties: false,
} as const

const SetInput = {
  type: "object",
  properties: { patch: Patch },
  required: ["patch"],
  additionalProperties: false,
} as const

export const settingsContract = {
  id: "usage-insights.settings",
  methods: {
    get: { input: Empty, output: Envelope },
    set: { input: SetInput, output: Envelope },
    reset: { input: Empty, output: Envelope },
    version: { input: Empty, output: VersionOutput },
  },
  events: {
    updated: { schema: Envelope },
  },
} as const

export type DebugInfo = {
  readonly path: string
  readonly bytes: number
}

const DebugWrite = {
  type: "object",
  properties: {
    level: { type: "string", enum: ["debug", "warn", "error"] },
    message: { type: "string" },
    details: { type: "string" },
  },
  required: ["level", "message"],
  additionalProperties: false,
} as const

const InfoOutput = {
  type: "object",
  properties: {
    path: { type: "string" },
    bytes: { type: "number" },
  },
  required: ["path", "bytes"],
  additionalProperties: false,
} as const

const DebugEmpty = { type: "object", additionalProperties: false } as const

/**
 * The shared debug contract: every surface reports lines to the server, which
 * owns the log file, and the settings page reads its path and clears it.
 */
export const debugContract = {
  id: "usage-insights.debug",
  methods: {
    info: { input: DebugEmpty, output: InfoOutput },
    write: { input: DebugWrite, output: DebugEmpty },
    clear: { input: DebugEmpty, output: DebugEmpty },
  },
  events: {},
} as const
