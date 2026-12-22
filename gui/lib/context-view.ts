import { formatTokens } from "./core"
import {
  CONTEXT_SESSION_KEYS,
  CONTEXT_SETUP_KEYS,
  FIXED_CONTEXT_ROW_KEYS,
  FIXED_CONTEXT_ROW_NAMES,
  aggregateFixedContext,
  contextCacheHitOf,
  fixedContextCategoryTone,
  fixedContextRowExplanation,
  type ContextGrowthRow,
  type FixedContextMeasurement,
  type FixedContextName,
  type FixedContextRowKey,
  type FixedContextState,
  type FixedContextTable,
  type FixedContextTableRow,
} from "./fixed-context"
import {
  count,
  formatCount,
  formatPercent,
} from "./panel-data"
import {
  nativeTone,
  type NativeBlock,
  type NativeChartColumn,
  type NativeMetric,
  type NativePair,
  type NativeSegment,
  type NativeTableCell,
  type NativeTableColumn,
  type NativeTableRow,
  type NativeTone,
  type NativeView,
} from "./view-model"

const ITEM_LIMIT = 120

function categoryTone(key: FixedContextRowKey): NativeTone {
  return nativeTone(fixedContextCategoryTone(key))
}

function meterToneOf(key: FixedContextRowKey): NativeTone {
  const tone = categoryTone(key)
  return tone === "muted" || tone === "base" ? "accent" : tone
}

const CONTEXT_FIELDS: readonly NativeTableColumn[] = [
  { key: "part", label: "part", grow: 1.75, help: "Fixed context category." },
  { key: "perRequest", label: "per req", align: "right", grow: 1.2, help: "Tokens carried on every request before your message." },
  { key: "inPeriod", label: "in period", align: "right", grow: 1.35, help: "Tokens sent across the period: per request × covered steps." },
  { key: "reread", label: "re-read", align: "right", grow: 1.2, help: "Growth carried into later steps of the same chain (≈)." },
  { key: "share", label: "share", align: "right", grow: 1.55, help: "Share of the total fixed context." },
]

const LIVE_ITEM_FIELDS: readonly NativeTableColumn[] = [
  { key: "item", label: "item", grow: 2, help: "Item reported by the host for this category." },
  { key: "primary", label: "tokens", align: "right", grow: 1.05, help: "Tokens the host attributes to this item." },
  { key: "share", label: "share", align: "right", grow: 1.4, help: "Share of this category's tokens." },
  { key: "ref", label: "ref", grow: 1.15, hideBelow: 430, help: "Source reference reported by the host." },
]

const SETUP_ITEM_FIELDS: readonly NativeTableColumn[] = [
  { key: "item", label: "item", grow: 2, help: "Item in the fixed prefix sent with every request." },
  { key: "primary", label: "per request", align: "right", grow: 1.25, help: "Tokens this item adds to every request." },
  { key: "inPeriod", label: "in period", align: "right", grow: 1.15, help: "Tokens this item sent across the period." },
  { key: "share", label: "share", align: "right", grow: 1.4, help: "Share of the total fixed context." },
  { key: "ref", label: "ref", grow: 1.1, hideBelow: 520, help: "Source reference reported by the host." },
]

function shareCell(share: number | undefined, tone: NativeTone, digits = 0): NativeTableCell {
  return {
    text: formatPercent(share, digits),
    ...(share !== undefined ? { meter: Math.max(0, Math.min(1, share)), meterTone: tone } : {}),
  }
}

function contextTableRow(
  key: FixedContextRowKey,
  entry: { perRequest: string; inPeriod: string; reread: string; share: number | undefined },
): NativeTableRow {
  return {
    key,
    cells: [
      { text: FIXED_CONTEXT_ROW_NAMES[key], swatch: categoryTone(key) },
      { text: entry.perRequest },
      { text: entry.inPeriod },
      { text: entry.reread },
      shareCell(entry.share, meterToneOf(key), 0),
    ],
    row: { kind: "fixedContextRow", value: key },
  }
}

function growthMapOf(rows: readonly ContextGrowthRow[] | undefined): Map<FixedContextRowKey, ContextGrowthRow> {
  const map = new Map<FixedContextRowKey, ContextGrowthRow>()
  for (const entry of rows ?? []) {
    const current = map.get(entry.category)
    if (current === undefined) map.set(entry.category, { ...entry })
    else {
      current.count += entry.count
      current.entered += entry.entered
      current.reread += entry.reread
    }
  }
  return map
}

function measuredOf(session: FixedContextMeasurement): number {
  return (
    session.window?.measured ??
    FIXED_CONTEXT_ROW_KEYS.reduce((sum, key) => sum + (session.rows[key] ?? 0), 0)
  )
}

function liveCategoryRows(
  session: FixedContextMeasurement,
  growth: ReadonlyMap<FixedContextRowKey, ContextGrowthRow>,
  setupRows: ReadonlyMap<FixedContextRowKey, FixedContextTableRow>,
  table: FixedContextTable | undefined,
): { sessionItems: NativeTableRow[]; setupItems: NativeTableRow[] } {
  const measured = measuredOf(session)
  const sessionItems: NativeTableRow[] = []
  for (const key of CONTEXT_SESSION_KEYS) {
    const live = session.rows[key] ?? 0
    const entry = growth.get(key)
    const grew = entry?.entered ?? 0
    const reread = entry?.reread ?? 0
    if (live <= 0 && grew <= 0 && reread <= 0) continue
    const share = measured > 0 && live > 0 ? live / measured : undefined
    sessionItems.push(
      contextTableRow(key, {
        perRequest: live > 0 ? formatTokens(live) : "–",
        inPeriod: grew > 0 ? `≈${formatTokens(grew)}` : "–",
        reread: reread > 0 ? `≈${formatTokens(reread)}` : "–",
        share,
      }),
    )
  }
  const setupKeys = new Set<FixedContextRowKey>([
    ...setupRows.keys(),
    ...CONTEXT_SETUP_KEYS.filter(
      (key) =>
        (session.rows[key] ?? 0) > 0 ||
        (growth.get(key)?.entered ?? 0) > 0 ||
        (growth.get(key)?.reread ?? 0) > 0,
    ),
  ])
  const setupItems: NativeTableRow[] = []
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
    const mark = estimated ? "≈" : ""
    const share = measured > 0 ? perRequest / measured : entry?.share
    setupItems.push(
      contextTableRow(key, {
        perRequest: perRequest > 0 ? `${mark}${formatTokens(perRequest)}` : "–",
        inPeriod: inPeriod > 0 ? `${grew > 0 || estimated ? "≈" : ""}${formatTokens(inPeriod)}` : "–",
        reread: reread > 0 ? `≈${formatTokens(reread)}` : "–",
        share,
      }),
    )
  }
  return { sessionItems, setupItems }
}

function aggregateSetupRows(
  table: FixedContextTable,
  growth: ReadonlyMap<FixedContextRowKey, ContextGrowthRow>,
): NativeTableRow[] {
  const mark = table.estimated ? "≈" : ""
  return table.rows.map((row) => {
    const growthEntry = growth.get(row.key)
    const reread = growthEntry?.reread ?? 0
    return contextTableRow(row.key, {
      perRequest: `${mark}${formatTokens(row.perRequest)}`,
      inPeriod: `${mark}${formatTokens(row.inPeriod + (growthEntry?.entered ?? 0))}`,
      reread: reread > 0 ? `≈${formatTokens(reread)}` : "–",
      share: row.share,
    })
  })
}

function itemTableRows(
  items: readonly FixedContextName[],
  mode: "live" | "setup",
  coveredSteps: number,
  inPeriod: number,
  mark: string,
): NativeTableRow[] {
  const total = items.reduce((sum, item) => sum + item.tokens, 0)
  return items.slice(0, ITEM_LIMIT).map((item, index) => {
    const perRequest = coveredSteps > 0 ? item.tokens / coveredSteps : item.tokens
    const share = inPeriod > 0 ? item.tokens / inPeriod : total > 0 ? item.tokens / total : undefined
    const ref = [item.refKind, item.toolName ?? item.refSource]
      .filter((value) => value !== undefined && value !== "")
      .join(" ")
    const cells: NativeTableCell[] =
      mode === "live"
        ? [
            { text: item.label },
            { text: `${formatTokens(item.tokens)}${mark}` },
            shareCell(share, "accent", 1),
            { text: ref },
          ]
        : [
            { text: item.label },
            { text: `${formatTokens(perRequest)}${mark}` },
            { text: `${formatTokens(item.tokens)}${mark}` },
            shareCell(share, "accent", 1),
            { text: ref },
          ]
    return { key: `${item.label}#${index}`, cells }
  })
}

function percentOf(ratio: number | undefined): string {
  return formatPercent(ratio, 0)
}

/** Native blocks for the merged Context section (live snapshot + Setup & rules + growth). */
export function contextBlocks(state: FixedContextState): NativeBlock[] {
  const { measurements, sessionMeasurement: session } = state
  if (session === undefined && measurements.length === 0) {
    if (state.loading) {
      return [{ kind: "table", title: "Context", fields: CONTEXT_FIELDS, rows: [], empty: "measuring…" }]
    }
    if (state.totalSteps === 0) {
      return [{ kind: "table", title: "Context", fields: CONTEXT_FIELDS, rows: [], empty: "no steps in this period" }]
    }
    if (state.error !== undefined && state.error !== "") {
      return [
        {
          kind: "table",
          title: "Context",
          fields: CONTEXT_FIELDS,
          rows: [],
          empty: `fixed context unavailable: ${state.error}`,
        },
      ]
    }
    if (state.unavailable) {
      return [
        {
          kind: "table",
          title: "Context",
          fields: CONTEXT_FIELDS,
          rows: [],
          empty: "not available on this version of OpenCode",
        },
      ]
    }
    return [
      { kind: "table", title: "Context", fields: CONTEXT_FIELDS, rows: [], empty: "fixed context could not be measured" },
    ]
  }

  const growthMap = growthMapOf(state.growth)
  const table =
    measurements.length > 0
      ? aggregateFixedContext(measurements, state.totalSteps)
      : session !== undefined
        ? aggregateFixedContext([session], state.totalSteps || session.steps || 1)
        : undefined
  const measured = session !== undefined ? measuredOf(session) : undefined
  const limit = session?.window?.limit
  const blocks: NativeBlock[] = []

  if (session !== undefined) {
    const cacheHit = contextCacheHitOf(session)
    const percent = limit !== undefined && limit > 0 ? (measured ?? 0) / limit : undefined
    const ratioTone: NativeTone = percent !== undefined && percent >= 0.9 ? "warning" : "base"
    const capacity = limit !== undefined && limit > 0 ? limit : (measured ?? 0)
    const segments: NativeSegment[] = FIXED_CONTEXT_ROW_KEYS.map((key) => {
      const value = session.rows[key] ?? 0
      const share = measured !== undefined && measured > 0 ? value / measured : undefined
      return {
        value,
        tone: categoryTone(key),
        help: `${FIXED_CONTEXT_ROW_NAMES[key]} · ${formatTokens(value)} · ${formatPercent(share, 0)} of live context`,
      }
    }).filter((segment) => segment.value > 0)
    const unused = Math.max(0, capacity - (measured ?? 0))
    if (unused > 0 && segments.length > 0) {
      segments.push({
        value: unused,
        tone: "muted",
        help: `unused window capacity · ${formatTokens(unused)}`,
      })
    }
    blocks.push({
      kind: "composition",
      title: "Live context",
      ratio: percent,
      ratioText:
        percent !== undefined
          ? `${percentOf(percent)} of window · ${formatTokens(measured ?? 0)} / ${formatTokens(limit ?? 0)}`
          : `${formatTokens(measured ?? 0)} tokens`,
      ratioTone,
      help: "The live context snapshot: fixed context categories plus unused window capacity.",
      segments,
      ...(cacheHit !== undefined
        ? {
            legend: [
              {
                label: `cache hit ${formatPercent(cacheHit, 2)}`,
                tone: cacheHit >= 0.85 ? "success" : "warning",
                help: "cached prompt tokens / whole prompt of the live snapshot",
              },
            ],
          }
        : {}),
    })
    const meta: NativePair[] = []
    if (session.window?.compactionTrigger !== undefined) {
      meta.push({
        label: "trigger",
        value: formatTokens(session.window.compactionTrigger),
        help: "context-window threshold that triggers compaction",
      })
    }
    if (session.window?.reserve !== undefined) {
      meta.push({
        label: "reserve",
        value: formatTokens(session.window.reserve),
        help: "window tokens kept in reserve before compaction",
      })
    }
    if (session.compactionCount !== undefined || session.compacted !== undefined) {
      meta.push({
        label: "compacted",
        value: `${formatCount(session.compactionCount ?? 0)}×`,
        help: "times the host compacted this session's context",
      })
    }
    if (session.estimatedTotal !== undefined && Math.abs(session.estimatedTotal - (measured ?? 0)) > 1) {
      meta.push({
        label: "total",
        value: `≈ ${formatTokens(session.estimatedTotal)}`,
        help: "host-estimated total prompt tokens (may differ from the measured breakdown)",
      })
    }
    if (session.window?.lastOutput !== undefined) {
      meta.push({
        label: "last out",
        value: formatTokens(session.window.lastOutput),
        help: "visible output tokens of the last step",
      })
    }
    if (session.window?.lastReasoning !== undefined) {
      meta.push({
        label: "last thinking",
        value: formatTokens(session.window.lastReasoning),
        help: "reasoning tokens of the last step",
      })
    }
    if (session.throughSeq !== undefined) {
      meta.push({
        label: "through",
        value: `#${session.throughSeq}`,
        help: "last step sequence included in this measurement",
      })
    }
    if (session.cache?.misses !== undefined) {
      meta.push({
        label: "cache misses",
        value: formatCount(session.cache.misses),
        help: "cache misses reported by the host for this session",
      })
    }
    if (session.media !== undefined) {
      meta.push({
        label: "media",
        value: `${formatCount(session.media.count)} · ${(session.media.bytes / 1024).toFixed(1)} KB`,
        help: "images and attachments included in the live context",
      })
    }
    if (session.window?.model !== undefined) {
      meta.push({ label: "model", value: session.window.model, help: "model that produced the measured context" })
    }
    if (meta.length > 0) {
      blocks.push({ kind: "kv", pairs: meta, help: "Live context metadata reported by the host." })
    }
  }

  if (state.loading) blocks.push({ kind: "text", text: "refreshing…" })
  if (state.error !== undefined && state.error !== "") {
    blocks.push({ kind: "callout", tone: "warning", text: `some samples failed: ${state.error}` })
  }
  if (state.unavailable && measurements.length === 0 && session === undefined) {
    blocks.push({ kind: "text", text: "not available on this version of OpenCode", tone: "warning" })
  }
  if (state.growthTruncated === true) {
    blocks.push({ kind: "text", text: "growth/re-read attribution was truncated for this range", tone: "warning" })
  }

  if (session !== undefined) {
    const { sessionItems, setupItems } = liveCategoryRows(
      session,
      growthMap,
      new Map((table?.rows ?? []).map((row) => [row.key, row])),
      table,
    )
    if (sessionItems.length > 0) blocks.push({ kind: "table", title: "Context", fields: CONTEXT_FIELDS, rows: sessionItems })
    if (setupItems.length > 0) {
      blocks.push({ kind: "table", title: "Setup & rules", fields: CONTEXT_FIELDS, rows: setupItems })
    }
  } else if (table !== undefined && table.rows.length > 0) {
    blocks.push({
      kind: "table",
      title: "Setup & rules",
      fields: CONTEXT_FIELDS,
      rows: aggregateSetupRows(table, growthMap),
    })
  }

  if (session?.stepsDetail !== undefined && session.stepsDetail.length > 1) {
    const steps = session.stepsDetail
    const positive = steps.map((step) => Math.max(0, step.delta))
    const maxDelta = Math.max(...positive)
    const useDelta = maxDelta > 0
    const bucket = steps.length > 28 ? Math.ceil(steps.length / 28) : 1
    const columns: NativeChartColumn[] = []
    for (let start = 0; start < steps.length; start += bucket) {
      const group = steps.slice(start, start + bucket)
      let total = 0
      let primary: FixedContextRowKey | undefined
      let primaryLabel: string | undefined
      for (let offset = 0; offset < group.length; offset += 1) {
        const step = group[offset]!
        total += useDelta ? positive[start + offset]! : Math.max(0, step.prompt)
        if (primary === undefined && step.primary !== undefined) {
          primary = step.primary
          primaryLabel = step.label ?? FIXED_CONTEXT_ROW_NAMES[step.primary]
        }
      }
      const firstSeq = group[0]!.seq ?? start + 1
      const lastSeq = group[group.length - 1]!.seq ?? start + group.length
      const span = group.length > 1 ? `#${firstSeq}–#${lastSeq}` : `#${firstSeq}`
      const parts = [
        span,
        ...(group.length > 1 ? [count(group.length, "step")] : []),
        useDelta ? `+${formatTokens(total)} added` : `${formatTokens(total)} context`,
        ...(primaryLabel !== undefined ? [`primary ${primaryLabel}`] : []),
      ]
      const detail = parts.join(" · ")
      columns.push({
        label: detail,
        segments: [
          {
            value: total,
            tone: primary !== undefined ? categoryTone(primary) : "accent",
            help: detail,
          },
        ],
      })
    }
    const first = steps[0]!.seq
    const last = steps[steps.length - 1]!.seq
    const middleStep = steps[Math.floor(steps.length / 2)]!
    blocks.push({
      kind: "chart",
      title: "Added over time",
      caption: `${count(steps.length, "step")}${useDelta && maxDelta > 0 ? ` · peak +${formatTokens(maxDelta)}` : ""}`,
      help: useDelta
        ? "Context growth added between steps, coloured by the primary item that grew."
        : "Context prompt size over the session's steps.",
      columns,
      axis: [
        { index: 0, text: first !== undefined ? `#${first}` : "#1" },
        ...(steps.length > 2
          ? [{ index: Math.floor(columns.length / 2), text: middleStep.seq !== undefined ? `#${middleStep.seq}` : "" }]
          : []),
        { index: columns.length - 1, text: last !== undefined ? `#${last}` : `#${steps.length}` },
      ],
    })
  }

  if (table !== undefined && measurements.length > 0) {
    const coverage = table.totalSteps > 0 ? table.coveredSteps / table.totalSteps : 0
    const metrics: NativeMetric[] = [
      {
        label: "agents",
        text: count(table.agents, "agent"),
        value: table.agents,
        help: "Agents sampled in this range.",
      },
      {
        label: "coverage",
        text: formatPercent(coverage, 0),
        value: coverage,
        help: "Share of steps in the range covered by the measured samples.",
      },
      {
        label: "per request",
        text: `≈ ${formatTokens(table.perRequest)}${table.estimated ? " (estimated)" : ""}`,
        value: table.perRequest,
        help: "tokens per request before your message",
      },
    ]
    blocks.push({ kind: "metrics", title: "Setup samples", metrics })
    if (session === undefined && table.window !== undefined && table.window.limit > 0) {
      const trigger =
        table.window.compactionTrigger !== undefined
          ? ` · compaction trigger ${formatTokens(table.window.compactionTrigger)}`
          : ""
      blocks.push({
        kind: "kv",
        pairs: [
          {
            label: "context window",
            value: `${formatTokens(table.window.measured)} / ${formatTokens(table.window.limit)}${trigger}`,
            help: "Measured fixed prefix / model context window, with the compaction trigger when the host reports it.",
          },
        ],
        help: "Context window reported by the host.",
      })
    }
  }
  if (state.growth !== undefined && state.growth.length > 0) {
    blocks.push({
      kind: "text",
      text: "in period ≈ = growth between steps attributed by item size; re-read ≈ = later steps that re-sent it; setup = fixed prefix × steps",
    })
  }
  if (table?.estimated === true || session?.promptSource === "estimated") {
    blocks.push({
      kind: "text",
      text: "≈ host reported an estimated prompt composition or range setup is weighted",
    })
  }
  if (state.loading) blocks.push({ kind: "text", text: "measuring…" })
  if (state.error !== undefined && state.error !== "" && measurements.length > 0) {
    blocks.push({ kind: "callout", tone: "warning", text: `some samples failed: ${state.error}` })
  }
  if ((table?.rows.length ?? 0) === 0 && session === undefined) {
    blocks.push({ kind: "text", text: "no fixed context reported for the samples" })
  }
  return blocks
}

export function contextRowDetailView(state: FixedContextState, rowKey: FixedContextRowKey): NativeView {
  const title = `context · ${FIXED_CONTEXT_ROW_NAMES[rowKey]}`
  const blocks: NativeBlock[] = []
  const explanation = fixedContextRowExplanation(rowKey)
  if (explanation !== "") blocks.push({ kind: "text", text: explanation })

  if (CONTEXT_SESSION_KEYS.includes(rowKey)) {
    const session = state.sessionMeasurement
    if (session === undefined) {
      blocks.push({
        kind: "text",
        text: state.loading ? "measuring the live context snapshot…" : "no live context snapshot for this session",
      })
      return { title, blocks }
    }
    const measured = measuredOf(session)
    const tokens = session.rows[rowKey] ?? 0
    const names = session.names[rowKey] ?? []
    const bucketCount = session.counts[rowKey] ?? names.length
    const ratio = measured > 0 ? tokens / measured : undefined
    const metrics: NativeMetric[] = [
      {
        label: "tokens",
        text: formatTokens(tokens),
        value: tokens,
        help: "Tokens in this category in the live context snapshot.",
      },
      {
        label: "of live context",
        text: formatPercent(ratio, 1),
        value: ratio,
        help: "Share of the measured live context.",
      },
    ]
    if (bucketCount > 0) {
      metrics.push({
        label: "items",
        text: count(bucketCount, "item"),
        value: bucketCount,
        help: "Items reported by the host for this category.",
      })
    }
    blocks.push({ kind: "metrics", metrics })
    if (session.promptSource !== "live") {
      blocks.push({ kind: "text", text: "host reported an estimated prompt composition (≈)" })
    }
    if (session.throughSeq !== undefined) {
      blocks.push({ kind: "text", text: `measured through step sequence #${session.throughSeq}` })
    }
    if (rowKey === "media" && session.media !== undefined) {
      blocks.push({
        kind: "text",
        text: `${formatCount(session.media.count)} media ${session.media.count === 1 ? "part" : "parts"} · ${(session.media.bytes / 1024).toFixed(1)} KB reported by the host`,
      })
    }
    if (names.length === 0) {
      blocks.push({ kind: "text", text: "the host reported tokens for this category without item labels" })
      return { title, blocks }
    }
    blocks.push({
      kind: "text",
      text: "items are the host's per-category top items; tokens are as reported in the live context",
    })
    const mark = session.promptSource === "live" ? "" : "≈"
    blocks.push({
      kind: "table",
      title: "Items",
      fields: LIVE_ITEM_FIELDS,
      rows: itemTableRows(names, "live", 1, tokens, mark),
      ...(names.length > ITEM_LIMIT ? { more: `… ${count(names.length - ITEM_LIMIT, "more item")}` } : {}),
    })
    return { title, blocks }
  }

  if (state.measurements.length === 0) {
    if (state.loading) {
      blocks.push({ kind: "text", text: "measuring fixed context for this period…" })
      return { title, blocks }
    }
    if (state.error !== undefined && state.error !== "") {
      blocks.push({ kind: "callout", tone: "warning", text: `fixed context unavailable: ${state.error}` })
      return { title, blocks }
    }
    if (state.unavailable) {
      blocks.push({ kind: "text", text: "not available on this version of OpenCode" })
      return { title, blocks }
    }
    const session = state.sessionMeasurement
    if (session !== undefined) {
      const tokens = session.rows[rowKey] ?? 0
      const names = session.names[rowKey] ?? []
      const measured = measuredOf(session)
      const ratio = measured > 0 ? tokens / measured : undefined
      blocks.push({
        kind: "metrics",
        metrics: [
          {
            label: "tokens per request",
            text: formatTokens(tokens),
            value: tokens,
            help: "Tokens in this category carried on every request.",
          },
          {
            label: "of live context",
            text: formatPercent(ratio, 1),
            value: ratio,
            help: "Share of the measured live context.",
          },
        ],
      })
      const mark = session.promptSource === "live" ? "" : "≈"
      blocks.push({
        kind: "table",
        title: "Items",
        fields: LIVE_ITEM_FIELDS,
        rows: itemTableRows(names, "live", 1, tokens, mark),
        ...(names.length > ITEM_LIMIT ? { more: `… ${count(names.length - ITEM_LIMIT, "more item")}` } : {}),
      })
      return { title, blocks }
    }
    blocks.push({ kind: "text", text: "no fixed context samples for this period" })
    return { title, blocks }
  }

  const table = aggregateFixedContext(state.measurements, state.totalSteps)
  const row = table.rows.find((entry) => entry.key === rowKey)
  const growth = state.growth?.find((entry) => entry.category === rowKey)
  if (row === undefined && growth === undefined) {
    blocks.push({
      kind: "text",
      text: state.loading ? "measuring fixed context for this period…" : "no data for this row in the measured samples",
    })
    return { title, blocks }
  }
  const mark = table.estimated ? "≈" : ""
  const metrics: NativeMetric[] = [
    {
      label: "per request",
      text: `${formatTokens(row?.perRequest ?? 0)}${mark}`,
      value: row?.perRequest ?? 0,
      help: "Tokens in this category carried on every request before your message.",
    },
    {
      label: "in period",
      text: `${formatTokens((row?.inPeriod ?? 0) + (growth?.entered ?? 0))}${mark}`,
      value: (row?.inPeriod ?? 0) + (growth?.entered ?? 0),
      help: "Tokens sent across the period: fixed per request × covered steps, plus growth.",
    },
    {
      label: "of setup",
      text: formatPercent(row?.share, 0),
      value: row?.share,
      help: "Share of the total fixed context across the measured samples.",
    },
  ]
  if (row?.count !== undefined) {
    metrics.push({
      label: "items",
      text: count(row.count, "item"),
      value: row.count,
      help: "Distinct items attributed to this category.",
    })
  }
  blocks.push({ kind: "metrics", metrics })
  const covered = table.totalSteps > 0 ? table.coveredSteps / table.totalSteps : 0
  blocks.push({
    kind: "text",
    text: `measured on ${count(table.agents, "agent")} covering ${formatPercent(covered, 0)} of steps in this range`,
  })
  if (state.loading) blocks.push({ kind: "text", text: "refreshing…" })
  if (state.error !== undefined && state.error !== "") {
    blocks.push({ kind: "callout", tone: "warning", text: `some samples failed: ${state.error}` })
  }
  if (growth !== undefined && (growth.entered > 0 || growth.reread > 0)) {
    blocks.push({
      kind: "text",
      text: `≈${formatTokens(growth.entered)} grew in the range · ≈${formatTokens(growth.reread)} re-read later (${count(growth.count, "item")})`,
    })
  }
  blocks.push({
    kind: "text",
    text: "in period = fixed per request × covered steps; fixed items go on every request (mostly cache reads)",
  })
  if ((row?.allNames.length ?? 0) === 0) {
    blocks.push({ kind: "text", text: "no item names reported for this row" })
    return { title, blocks }
  }
  const names = row!.allNames
  blocks.push({
    kind: "table",
    title: "Items",
    fields: SETUP_ITEM_FIELDS,
    rows: itemTableRows(names, "setup", table.coveredSteps, row!.inPeriod, mark),
    ...(names.length > ITEM_LIMIT ? { more: `… ${count(names.length - ITEM_LIMIT, "more item")}` } : {}),
  })
  return { title, blocks }
}
