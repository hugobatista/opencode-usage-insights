/** @jsxImportSource @opentui/solid */
import { TextAttributes, type RGBA } from "@opentui/core"
import type { Context, PanelInput } from "@opencode/plugin/tui/context"
import { For, Show, createEffect, createMemo, createRenderEffect, createSignal, onCleanup } from "solid-js"
import {
  DIMENSIONS,
  GRANULARITIES,
  RANGE_KEYS,
  defaultSort,
  filterSummary,
  formatCount,
  goQuotaLines,
  helpLines,
  keysFor,
  nextIn,
  nextSort,
  rangeLabel,
  sanitizeSettings,
  viewBar,
  type PanelLine,
  type PanelRow,
  type PanelSettings,
  type PanelView,
} from "../gui/lib/panel-data"
import { clampPanelWidth } from "../gui/lib/limits"
import { QUOTA_VIEW, type QuotaResource } from "../gui/lib/quota"
import { usageApi } from "./rpc-client"
import type { FiltersOutput, PanelInput as UsagePanelInput } from "../gui/lib/contracts"
import { createFixedContextClient } from "./fixed-context-client"
import {
  fixedContextLines,
  fixedContextRowDetailLines,
  type FixedContextMeasurement,
  type FixedContextRowKey,
  type FixedContextSample,
} from "../gui/lib/fixed-context"
import type { DbInfo } from "../gui/lib/types"
import { TuiPanelLine } from "./tui-line.tsx"

/**
 * The `/usage-insights` panel. One read-only view over the stats database at a time,
 * driven entirely from the keyboard: a cursor over the selectable lines,
 * Enter drills into the row under it, and the views, range, sort, bucket and
 * filters are part of the state the host persists between openings.
 *
 * The panel owns input while it is open, so every key lives in the layer this
 * component registers — the prompt is not involved.
 */

export type PanelDeps = {
  /** Bumped by the TUI when a step or an execution ends, so views re-read. */
  refresh?: (() => number) | undefined
  /**
   * Ask the TUI to rebuild every read view after a maintenance write. The
   * panel has its own tick; the sidebar observes the TUI's shared signal.
   */
  bump?: (() => void) | undefined
}

type Scroller = { scrollChildIntoView?: ((id: string) => void) | undefined }

export function Panel(props: {
  readonly input: PanelInput
  readonly ctx: Context
  readonly deps: PanelDeps
  readonly settings: PanelSettings
  readonly update: (mutation: (draft: PanelSettings) => void) => void
  readonly maintenance?: boolean | undefined
  /** The views this client offers (`go` is omitted when quota is off). */
  readonly views: readonly PanelView[]
  /** Live OpenCode Go allowance, shared with the sidebar. */
  readonly quota: QuotaResource
  /** Full subscription label shown above the meters. */
  readonly quotaName: string
}) {
  const [anchor, setAnchor] = createSignal<string | undefined>(undefined)
  const [detail, setDetail] = createSignal<PanelRow | undefined>(undefined)
  const [help, setHelp] = createSignal(false)
  const [tick, setTick] = createSignal(0)
  // Set when a vacuum could not take the write lock: the recorder is mid-write.
  const [busy, setBusy] = createSignal(false)
  const [lines, setLines] = createSignal<PanelLine[]>([])
  const [database, setDatabase] = createSignal<DbInfo | undefined>(undefined)
  const [loading, setLoading] = createSignal(false)
  const [error, setError] = createSignal<string | undefined>(undefined)
  const [fixedContext, setFixedContext] = createSignal<{
    measurements: FixedContextMeasurement[]
    sessionMeasurement?: FixedContextMeasurement | undefined
    loading: boolean
    unavailable: boolean
    error?: string | undefined
  }>({ measurements: [], loading: false, unavailable: false })
  const [fixedContextSession, setFixedContextSession] = createSignal<FixedContextSample | undefined>(undefined)
  const [contextGrowth, setContextGrowth] = createSignal<NonNullable<import("../gui/lib/contracts").PanelOutput["contextGrowth"]>>([])
  const [contextGrowthTruncated, setContextGrowthTruncated] = createSignal(false)
  const [fixedContextSteps, setFixedContextSteps] = createSignal(0)
  const [fixedContextRefresh, setFixedContextRefresh] = createSignal(0)
  const [fixedContextDetailKey, setFixedContextDetailKey] = createSignal<FixedContextRowKey | undefined>(undefined)
  let generation = 0
  let fixedContextGeneration = 0
  let fixedContextAbort: AbortController | undefined
  let lastFixedContextKey = ""
  let lastFixedContextScope = ""
  let scroller: Scroller | undefined
  onCleanup(() => fixedContextAbort?.abort())

  // The RPC schema rejects a width over the server's formatting budget. A
  // full-screen panel on a very wide terminal can exceed it, so clamp on the
  // client instead of relying on the service clamp, which runs after the
  // schema has already rejected the request.
  const width = (): number => clampPanelWidth(Math.max(60, props.input.width - 4))
  const view = (): PanelView => sanitizeSettings(props.settings, props.views).view
  const settings = (): PanelSettings => sanitizeSettings(props.settings, props.views)

  const api = () => usageApi(props.ctx.client, props.ctx.location)
  const fixedContextClient = createFixedContextClient(props.ctx.client)

  function runFixedContext(
    samples: readonly FixedContextSample[],
    sessionSample: FixedContextSample | undefined,
    clear: boolean,
  ): void {
    const current = ++fixedContextGeneration
    fixedContextAbort?.abort()
    const controller = new AbortController()
    fixedContextAbort = controller
    setFixedContext((previous) => ({
      measurements: clear ? [] : previous.measurements,
      ...(clear ? {} : previous.sessionMeasurement !== undefined ? { sessionMeasurement: previous.sessionMeasurement } : {}),
      loading: true,
      unavailable: false,
      error: undefined,
    }))
    void fixedContextClient.measure(samples, sessionSample, controller.signal).then((result) => {
      if (current !== fixedContextGeneration) return
      setFixedContext({
        measurements: result.measurements,
        ...(result.sessionMeasurement !== undefined ? { sessionMeasurement: result.sessionMeasurement } : {}),
        loading: false,
        unavailable: result.unavailable,
        error: result.error,
      })
    })
  }

  function maybeMeasureFixedContext(
    samples: readonly FixedContextSample[] | undefined,
    input: UsagePanelInput,
    explicitSession?: FixedContextSample | undefined,
  ): void {
    if (input.settings.view !== "tokens" || input.detail !== undefined || samples === undefined) return
    const sessionSample =
      explicitSession ??
      (input.sessionID !== ""
        ? { agent: "(session)", directory: samples[0]?.directory ?? "", sessionID: input.sessionID, steps: 0 }
        : undefined)
    const scope = `${JSON.stringify(samples)}|${JSON.stringify(sessionSample ?? null)}|${input.settings.range}|${input.sessionID}`
    const key = `${scope}|${fixedContextRefresh()}`
    if (key === lastFixedContextKey) return
    const clear = scope !== lastFixedContextScope
    lastFixedContextScope = scope
    lastFixedContextKey = key
    runFixedContext(samples, sessionSample, clear)
  }

  function errorMessage(cause: unknown): string {
    if (cause instanceof Error) return cause.message
    if (cause !== null && typeof cause === "object" && "message" in cause) return String((cause as { message: unknown }).message)
    return "usage service unavailable"
  }

  const rowKey = (row: PanelRow): string => `${row.kind}:${row.value}${row.variant !== undefined ? `#${row.variant}` : ""}`

  /**
   * What the file holds. Reading it stats the file and counts rows in every
   * table, so only the `db` view (and the prune confirmation) asks for it: the
   * other views must not pay for it on every rebuild.
   */
  const request = createMemo<UsagePanelInput | undefined>(() => {
    tick()
    props.deps.refresh?.()
    if (help() || view() === QUOTA_VIEW) return undefined
    const current = settings()
    return {
      sessionID: props.input.sessionID,
      settings: current,
      ...(detail() !== undefined ? { detail: detail() } : {}),
      width: width(),
      busy: busy(),
    }
  })

  createEffect(() => {
    const input = request()
    const current = ++generation
    if (input === undefined) {
      setLines(view() === QUOTA_VIEW ? [] : helpLines(width()))
      setDatabase(undefined)
      setError(undefined)
      setLoading(false)
      return
    }
    setLoading(true)
    void api()
      .panel(input)
      .then((result) => {
        if (current !== generation) return
        setLines(result.lines)
        setDatabase(result.database)
        setFixedContextSteps(result.fixedContextSteps ?? 0)
        setFixedContextSession(result.fixedContextSession)
        setContextGrowth(result.contextGrowth ?? [])
        setContextGrowthTruncated(result.contextGrowthTruncated === true)
        setError(undefined)
        maybeMeasureFixedContext(result.fixedContext, input, result.fixedContextSession ?? undefined)
      })
      .catch((cause: unknown) => {
        if (current !== generation) return
        setError(errorMessage(cause))
        if (lines().length === 0) setLines([])
      })
      .finally(() => {
        if (current === generation) setLoading(false)
      })
  })

  createEffect(() => {
    if (view() !== "tokens") setFixedContextDetailKey(undefined)
  })

  const content = createMemo<PanelLine[]>(() => {
    if (help()) return helpLines(width())
    if (view() === QUOTA_VIEW) {
      return goQuotaLines(props.quota.state(), {
        now: Date.now(),
        width: width(),
        loading: props.quota.loading(),
        error: props.quota.error(),
        name: props.quotaName,
      })
    }
    if (error() !== undefined && lines().length === 0) {
      return [{ text: `usage service unavailable: ${error()}`, tone: "warning" }]
    }
    const visible = (line: PanelLine): boolean =>
      props.maintenance !== false ||
      (line.row?.kind !== "prune" &&
        line.row?.kind !== "wipe" &&
        line.row?.kind !== "backfill" &&
        line.row?.kind !== "vacuum" &&
        line.row?.kind !== "backfillHost")
    const currentFixedContext = fixedContext()
    if (view() === "tokens" && fixedContextDetailKey() !== undefined) {
      return [
        ...fixedContextRowDetailLines(
          {
            measurements: currentFixedContext.measurements,
            ...(currentFixedContext.sessionMeasurement !== undefined
              ? { sessionMeasurement: currentFixedContext.sessionMeasurement }
              : {}),
            totalSteps: fixedContextSteps(),
            loading: currentFixedContext.loading,
            unavailable: currentFixedContext.unavailable,
            error: currentFixedContext.error,
            growth: contextGrowth(),
            growthTruncated: contextGrowthTruncated(),
          },
          fixedContextDetailKey()!,
          width(),
        ),
        { text: "", tone: "muted" },
        { text: "backspace returns · the header shows where you came from", tone: "muted", hint: true },
      ]
    }
    const shown = lines().filter(visible)
    if (!shown.some((line) => line.slot === "fixedContext")) return shown
    const replacement = fixedContextLines(
      {
        measurements: currentFixedContext.measurements,
        ...(currentFixedContext.sessionMeasurement !== undefined
          ? { sessionMeasurement: currentFixedContext.sessionMeasurement }
          : {}),
        totalSteps: fixedContextSteps(),
        loading: currentFixedContext.loading,
        unavailable: currentFixedContext.unavailable,
        error: currentFixedContext.error,
        growth: contextGrowth(),
        growthTruncated: contextGrowthTruncated(),
      },
      width(),
    )
    return shown.flatMap((line) => (line.slot === "fixedContext" ? replacement : line.slot === "contextGrowth" ? [] : [line]))
  })

  const header = createMemo<PanelLine[]>(() => {
    const current = settings()
    const rawFilters = filterSummary(current)
    const filters =
      current.view === "tokens" ? (rawFilters === undefined ? undefined : "filters not applied in this view") : rawFilters
    const where =
      detail() !== undefined || fixedContextDetailKey() !== undefined
        ? " · backspace returns"
        : current.view === QUOTA_VIEW
          ? ""
          : filters === undefined
            ? ""
            : ` · ${filters}`
    return [
      {
        text: `usage insights · ${current.view === QUOTA_VIEW ? `${props.quotaName} · live` : rangeLabel(current.range)}${where}`,
        tone: "accent",
      },
      viewBar(current.view, width(), props.views),
      { text: "", tone: "muted" },
    ]
  })

  const selectable = createMemo(() => {
    const list: Array<{ key: string; index: number; row: PanelRow }> = []
    const lines = content()
    for (let index = 0; index < lines.length; index += 1) {
      const row = lines[index]!.row
      if (row !== undefined) list.push({ key: rowKey(row), index, row })
    }
    return list
  })

  const cursor = createMemo(() => {
    const list = selectable()
    if (list.length === 0) return -1
    const key = anchor()
    const found = key === undefined ? -1 : list.findIndex((entry) => entry.key === key)
    return found === -1 ? 0 : found
  })

  createRenderEffect(() => {
    const list = selectable()
    const index = cursor()
    if (index < 0) return
    const entry = list[index]
    if (entry === undefined) return
    scroller?.scrollChildIntoView?.(`line-${entry.index}`)
  })

  function move(delta: number): void {
    const list = selectable()
    if (list.length === 0) return
    const next = Math.min(list.length - 1, Math.max(0, cursor() + delta))
    setAnchor(list[next]!.key)
  }

  function moveEdge(toEnd: boolean): void {
    const list = selectable()
    if (list.length === 0) return
    setAnchor(list[toEnd ? list.length - 1 : 0]!.key)
  }

  function drill(): void {
    const entry = selectable()[cursor()]
    if (entry === undefined) return
    if (entry.row.kind === "fixedContextRow") {
      setFixedContextDetailKey(entry.row.value as FixedContextRowKey)
      setAnchor(undefined)
      return
    }
    if (entry.row.kind === "backfill") {
      void backfillEstimates()
      return
    }
    if (entry.row.kind === "vacuum") {
      void compact()
      return
    }
    if (entry.row.kind === "prune") {
      void prune(Number.parseInt(entry.row.value, 10))
      return
    }
    if (entry.row.kind === "wipe") {
      void wipe()
      return
    }
    if (entry.row.kind === "backfillHost") {
      void backfillHost()
      return
    }
    setDetail(entry.row)
    setAnchor(undefined)
  }

  /**
   * True while the session is running. The recorder writes on the agent's own
   * event path, so a maintenance action that holds the write lock for a while
   * would make the agent wait: it is refused instead, before it is even offered.
   */
  function sessionRunning(): boolean {
    try {
      return props.ctx.data.session.status(props.input.sessionID) === "running"
    } catch {
      return false
    }
  }

  /** Delete the recorded usage older than `days`, after asking. */
  async function prune(days: number): Promise<void> {
    if (props.maintenance === false) {
      props.ctx.ui.toast.show({ message: "database maintenance is disabled", variant: "warning" })
      return
    }
    if (!Number.isFinite(days)) return
    if (sessionRunning()) {
      props.ctx.ui.toast.show({ message: "the session is running: prune again when it is idle", variant: "warning" })
      return
    }
    const info = database()
    const steps = info?.removable.find((option) => option.days === days)?.steps
    const confirmed = await props.ctx.ui.dialog.confirm({
      title: `Prune older than ${days} days`,
      message: `${steps === undefined ? "The recorded usage" : `${steps} of ${formatCount(info?.tables.find((table) => table.name === "steps")?.rows ?? 0)} steps`} would be deleted. This cannot be undone.`,
      label: { confirm: "Prune", cancel: "Keep" },
    })
    if (confirmed !== true) return
    try {
      const result = await api().prune({ days, confirm: true })
      props.ctx.ui.toast.show({
        message: `pruned ${result.steps} steps · ${result.prompts} prompts · ${result.compactions} compactions · ${result.usage} other usage · ${result.contextItems} context items`,
        variant: "success",
      })
    } catch (cause) {
      props.ctx.ui.toast.show({ message: errorMessage(cause), variant: "warning" })
    }
    setAnchor(undefined)
    setTick((value) => value + 1)
    // A batched prune can have committed some batches before failing; the
    // sidebar reads the same server database but has no tick of its own.
    props.deps.bump?.()
  }

  /** Delete every recorded row, after asking. */
  async function wipe(): Promise<void> {
    if (props.maintenance === false) {
      props.ctx.ui.toast.show({ message: "database maintenance is disabled", variant: "warning" })
      return
    }
    if (sessionRunning()) {
      props.ctx.ui.toast.show({ message: "the session is running: wipe again when it is idle", variant: "warning" })
      return
    }
    const info = database()
    const steps = info?.tables.find((table) => table.name === "steps")?.rows ?? 0
    const sessions = info?.tables.find((table) => table.name === "sessions")?.rows ?? 0
    const confirmed = await props.ctx.ui.dialog.confirm({
      title: "Wipe all recorded usage",
      message: `${formatCount(steps)} steps and ${formatCount(sessions)} sessions would be deleted, with their prompts, compactions and other usage. This cannot be undone.`,
      label: { confirm: "Wipe", cancel: "Keep" },
    })
    if (confirmed !== true) return
    try {
      const result = await api().wipe({ confirm: true })
      props.ctx.ui.toast.show({
        message: `wiped ${result.steps} steps · ${result.prompts} prompts · ${result.compactions} compactions · ${result.usage} other usage · ${result.contextItems} context items · ${result.sessions} sessions`,
        variant: "success",
      })
    } catch (cause) {
      props.ctx.ui.toast.show({ message: errorMessage(cause), variant: "warning" })
    }
    setAnchor(undefined)
    setTick((value) => value + 1)
    // A batched wipe can have committed some batches before failing.
    props.deps.bump?.()
  }

  /** Price the historical steps the host recorded at $0. */
  async function backfillEstimates(): Promise<void> {
    if (props.maintenance === false) {
      props.ctx.ui.toast.show({ message: "database maintenance is disabled", variant: "warning" })
      return
    }
    if (sessionRunning()) {
      props.ctx.ui.toast.show({ message: "the session is running: backfill again when it is idle", variant: "warning" })
      return
    }
    const info = database()
    if (info !== undefined && info.schemaVersion < 10) {
      props.ctx.ui.toast.show({ message: "the recorder must upgrade the database before estimates can be backfilled", variant: "warning" })
      return
    }
    const candidates = info?.unpriced ?? 0
    if (info !== undefined && candidates === 0) {
      props.ctx.ui.toast.show({ message: "every $0 step already has a list estimate" })
      return
    }
    const confirmed = await props.ctx.ui.dialog.confirm({
      title: "Backfill list-price estimates",
      message: `${formatCount(candidates)} steps recorded at $0 have no estimate. Those with a known catalog price will be filled using today's catalog; models the catalog no longer lists stay unknown.`,
      label: { confirm: "Backfill", cancel: "Cancel" },
    })
    if (confirmed !== true) return
    try {
      const result = await api().backfill({ confirm: true })
      props.ctx.ui.toast.show({
        message: `backfilled ${formatCount(result.updated)} of ${formatCount(result.candidates)} steps`,
        variant: result.updated === 0 ? "warning" : "success",
      })
    } catch (cause) {
      props.ctx.ui.toast.show({ message: errorMessage(cause), variant: "warning" })
    }
    setTick((value) => value + 1)
    // A backfill can have committed some batches before failing; re-read even
    // when the final result is unknown.
    props.deps.bump?.()
  }

  /** Import derived metadata and sizes from OpenCode's own database. */
  async function backfillHost(): Promise<void> {
    if (props.maintenance === false) {
      props.ctx.ui.toast.show({ message: "database maintenance is disabled", variant: "warning" })
      return
    }
    if (sessionRunning()) {
      props.ctx.ui.toast.show({ message: "the session is running: backfill again when it is idle", variant: "warning" })
      return
    }
    const confirmed = await props.ctx.ui.dialog.confirm({
      title: "Backfill from the OpenCode database",
      message: "Import the agent of known steps, prompt/notice sizes and tool-output sizes from OpenCode's database into this one. Only names, sizes and counts are copied; no prompts, responses or file paths are stored.",
      label: { confirm: "Backfill", cancel: "Cancel" },
    })
    if (confirmed !== true) return
    try {
      const result = await api().backfillHost({ confirm: true })
      props.ctx.ui.toast.show({
        message: `host backfill: ${result.agentSteps} step agents · ${result.prompts} prompts · ${result.contextItems} context items`,
        variant: "success",
      })
    } catch (cause) {
      props.ctx.ui.toast.show({ message: errorMessage(cause), variant: "warning" })
    }
    setTick((value) => value + 1)
    props.deps.bump?.()
  }

  /** Give the space a prune freed back to the filesystem. */
  async function compact(): Promise<void> {
    if (props.maintenance === false) {
      props.ctx.ui.toast.show({ message: "database maintenance is disabled", variant: "warning" })
      return
    }
    if (sessionRunning()) {
      props.ctx.ui.toast.show({ message: "the session is running: compact again when it is idle", variant: "warning" })
      return
    }
    const confirmed = await props.ctx.ui.dialog.confirm({
      title: "Compact the database",
      message: "SQLite rewrites the file to reclaim the space of deleted rows. It needs the recorder to be idle, and it can take a moment.",
      label: { confirm: "Compact", cancel: "Cancel" },
    })
    if (confirmed !== true) return
    try {
      const result = await api().vacuum({ confirm: true })
      setBusy(false)
      props.ctx.ui.toast.show({
        message: `compacted: ${(result.freed / 1_048_576).toFixed(1)} MB back`,
        variant: "success",
      })
    } catch (cause) {
      setBusy(true)
      props.ctx.ui.toast.show({ message: errorMessage(cause), variant: "warning" })
    }
    setTick((value) => value + 1)
  }

  function back(): void {
    if (fixedContextDetailKey() !== undefined) setFixedContextDetailKey(undefined)
    if (detail() === undefined) return
    setDetail(undefined)
    setAnchor(undefined)
  }

  async function pickFilter(kind: "model" | "provider"): Promise<void> {
    let all: FiltersOutput
    try {
      all = await api().filters()
    } catch (cause) {
      props.ctx.ui.toast.show({ message: errorMessage(cause), variant: "warning" })
      return
    }
    const list = kind === "model" ? all.models : all.providers
    const current = settings()
    const selected = kind === "model" ? current.modelID : current.providerID
    const value = await props.ctx.ui.dialog.select<string>({
      title: kind === "model" ? "Filter by model" : "Filter by provider",
      current: selected,
      options: [
        { title: `any · ${list.length} observed`, value: "" },
        ...list.map((entry) => ({ title: entry.value, value: entry.value, description: `${entry.steps} steps`, category: kind })),
      ],
    })
    if (value === undefined) return
    props.update((draft) => {
      if (kind === "model") draft.modelID = value
      else draft.providerID = value
    })
    setAnchor(undefined)
    setDetail(undefined)
  }

  const command = (id: string, title: string, bind: string, run: () => void) => ({ id, title, bind, run })

  props.ctx.keymap.layer(() => {
    return {
      commands: [
        command("usage-insights.cursor.up", "Move up", "up", () => move(-1)),
        command("usage-insights.cursor.down", "Move down", "down", () => move(1)),
        command("usage-insights.cursor.up.alt", "Move up", "k", () => move(-1)),
        command("usage-insights.cursor.down.alt", "Move down", "j", () => move(1)),
        command("usage-insights.page.up", "Page up", "pageup", () => move(-10)),
        command("usage-insights.page.down", "Page down", "pagedown", () => move(10)),
        command("usage-insights.first", "First row", "home", () => moveEdge(false)),
        command("usage-insights.last", "Last row", "end", () => moveEdge(true)),
        command("usage-insights.drill", "Open the selected row", "return", () => drill()),
        command("usage-insights.back", "Go back", "backspace", () => back()),
        command("usage-insights.view.next", "Next view", "]", () => {
          setHelp(false)
          props.update((draft) => {
            draft.view = nextIn(props.views, sanitizeSettings(draft, props.views).view, 1)
          })
        }),
        command("usage-insights.view.previous", "Previous view", "[", () => {
          setHelp(false)
          props.update((draft) => {
            draft.view = nextIn(props.views, sanitizeSettings(draft, props.views).view, -1)
          })
        }),
        command("usage-insights.range.next", "Next range", "t", () => props.update((draft) => {
          draft.range = nextIn(RANGE_KEYS, sanitizeSettings(draft).range, 1)
        })),
        command("usage-insights.range.previous", "Previous range", "shift+t", () => props.update((draft) => {
          draft.range = nextIn(RANGE_KEYS, sanitizeSettings(draft).range, -1)
        })),
        command("usage-insights.sort.cycle", "Cycle sort column", "s", () => props.update((draft) => {
          const state = sanitizeSettings(draft)
          draft.sort = nextSort(state.view, state.sort === "" ? defaultSort(state.view) : state.sort, 1)
        })),
        command("usage-insights.sort.reverse", "Reverse sort", "shift+s", () => props.update((draft) => {
          draft.sortDesc = !sanitizeSettings(draft).sortDesc
        })),
        command("usage-insights.dimension", "Next breakdown dimension", "d", () => props.update((draft) => {
          const state = sanitizeSettings(draft)
          draft.view = "models"
          draft.dimension = nextIn(DIMENSIONS, state.dimension, 1)
        })),
        command("usage-insights.bucket", "Next period bucket", "b", () => props.update((draft) => {
          draft.granularity = nextIn(GRANULARITIES, sanitizeSettings(draft).granularity, 1)
          draft.view = "periods"
        })),
        command("usage-insights.scope", "Toggle the turns scope", "a", () => props.update((draft) => {
          const state = sanitizeSettings(draft)
          draft.view = "turns"
          // This-session range pins one session; there is no wider scope to
          // switch to, and the footer does not advertise the key either.
          if (state.range === "session") return
          draft.turnsScope = state.turnsScope === "session" ? "all" : "session"
        })),
        command("usage-insights.filter.model", "Filter by model", "m", () => void pickFilter("model")),
        command("usage-insights.filter.provider", "Filter by provider", "p", () => void pickFilter("provider")),
        command("usage-insights.filter.clear", "Clear filters", "x", () => {
          props.update((draft) => {
            draft.modelID = ""
            draft.providerID = ""
          })
          setAnchor(undefined)
        }),
        command("usage-insights.refresh", "Refresh", "r", () => {
          setTick((value) => value + 1)
          setFixedContextRefresh((value) => value + 1)
          if (view() === QUOTA_VIEW) props.quota.refresh()
        }),
        command("usage-insights.backfill", "Backfill list-price estimates", "e", () => {
          if (view() === "db") void backfillEstimates()
        }),
        command("usage-insights.backfillHost", "Backfill metadata from OpenCode database", "i", () => {
          if (view() === "db") void backfillHost()
        }),
        command("usage-insights.vacuum", "Compact the database", "v", () => void compact()),
        command("usage-insights.help", "Help", "?", () => setHelp((open) => !open)),
        command("usage-insights.fullscreen", "Toggle full screen", "f", () => props.input.toggleFullscreen()),
        command("usage-insights.close", "Close usage panel", "escape", () => props.input.close()),
        ...props.views.map((name, index) =>
          command(`usage-insights.view.${name}`, `View ${name}`, String((index + 1) % 10), () => {
            setHelp(false)
            props.update((draft) => {
              draft.view = name
            })
          }),
        ),
      ],
    }
  })

  // The host paints the panel surface with `background.raised.base` (and
  // `background.base` full screen), so the cursor has to step up a rung: a
  // `raised.base` band would be invisible on the panel it sits on. `raised.high`
  // is the token the host itself uses for a selected row on a raised surface.
  const selectedBackground = (): RGBA => props.ctx.theme.background.raised.high
  const cursorIndex = (): number => cursor()

  return (
    <box flexDirection="column" paddingLeft={1} paddingRight={1}>
      {/* Everything lives inside the scrollbox: in the current OpenTUI build,
          text siblings placed before a scrollbox overlap its first rows. */}
      <scrollbox
        flexGrow={1}
        scrollY={true}
        ref={(target: unknown) => {
          scroller = target as Scroller
          // The scrollbox must not take focus: the layer above owns the keys,
          // and a focused scrollbox would swallow the arrows first.
          const focusable = target as { focusable?: boolean }
          if (focusable !== null && typeof focusable === "object") focusable.focusable = false
        }}
        verticalScrollbarOptions={{ visible: true }}
      >
        <For each={header()}>{(line) => <TuiPanelLine line={line} theme={props.ctx.theme} />}</For>
        <For each={content()}>
          {(line, index) => {
            const selected = () => index() === selectedLineIndex(content(), cursorIndex())
            return (
              <TuiPanelLine
                line={line}
                theme={props.ctx.theme}
                id={`line-${index()}`}
                bg={selected() ? selectedBackground() : undefined}
                attributes={selected() ? TextAttributes.BOLD : undefined}
              />
            )
          }}
        </For>
        <Show when={loading()}>
          <text fg={props.ctx.theme.text.muted}>loading…</text>
        </Show>
        <text fg={props.ctx.theme.text.muted}>{""}</text>
        <text fg={props.ctx.theme.text.muted}>{keysFor(view(), settings().range)}</text>
      </scrollbox>
    </box>
  )
}

/** Line index under the cursor, so the renderer can highlight exactly one row. */
function selectedLineIndex(lines: readonly PanelLine[], cursor: number): number {
  let seen = -1
  for (let index = 0; index < lines.length; index += 1) {
    if (lines[index]!.row === undefined) continue
    seen += 1
    if (seen === cursor) return index
  }
  return -1
}
