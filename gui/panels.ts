import ui from "@opencode/ui"
import { errorMessage } from "./lib/text"
import type { RpcOptions } from "./api"
import {
  apiUsage,
  fetchGoQuotaGui,
  fetchPriceTableGui,
  fetchSessionMessagesGui,
  measureFixedContextGui,
  priceFnFromTable,
} from "./api"
import type { PanelInput, PanelOutput, SessionInsightsInput, SessionInsightsOutput } from "./lib/contracts"
import type { PriceTable } from "./lib/pricing"
import type { QuotaFetch, QuotaSeverity } from "./lib/quota"
import { QUOTA_POLL_MS, QUOTA_VIEW, quotaSeverity } from "./lib/quota"
import type { Totals } from "./lib/core"
import type { RuntimeMessage } from "./lib/line"
import { badgeForSession, type GuiLineOptions } from "./lib/gui-line"
import {
  DIMENSIONS,
  GRANULARITIES,
  RANGE_KEYS,
  defaultSort,
  desktopViewOrder,
  filterSummary,
  formatCount,
  goSidebarLines,
  sanitizePanelSettings,
  sortKeys,
  type DimensionKey,
  type Granularity,
  type PanelLine,
  type PanelRow,
  type UsagePanelSettings,
  type PanelView,
  type RangeKey,
} from "./lib/panel-data"
import { MAX_HISTORY_WIDTH, panelColumns } from "./lib/limits"
import { resolveUsageSettings, type UsageSettingsEnvelope } from "./lib/settings"
import {
  fixedContextLines,
  fixedContextRowDetailLines,
  type FixedContextMeasurement,
  type FixedContextRowKey,
  type FixedContextState as FixedContextViewState,
} from "./lib/fixed-context"
import { renderGoQuotaView, renderLines, statusMessage, toolButton } from "./ui"
import { renderGoCompactView, renderNativeView } from "./native"
import { contextBlocks, contextRowDetailView } from "./lib/context-view"
import { replaceContextSlot, type NativeView } from "./lib/view-model"
import { VIEW_MENU_ID, type ViewPopoverService } from "./view-menu"

const WIDTH_SETTLE_SECONDS = 0.3
const LINE_GUTTER = 24
const MONO_CELL_WIDTH = 7.2
const FALLBACK_COLUMNS = 72
const PRICE_TTL_MS = 5 * 60 * 1000

export type PanelsDeps = {
  readonly server: ServerService
  readonly sessions: SessionsService
  readonly layout: LayoutService
  readonly system: SystemService
  readonly toast: ToastService
  readonly dialog: DialogService
  readonly i18n: I18nService
  readonly changed: ScriptSignal<any[]>
  readonly getEnvelope: () => UsageSettingsEnvelope
  readonly settingsLoaded: () => boolean
  readonly getPanelSettings: () => UsagePanelSettings
  readonly updatePanelSettings: (mutation: (draft: UsagePanelSettings) => void) => void
  readonly getViews: () => readonly PanelView[]
  readonly getQuotaName: () => string
  readonly refreshToken: () => number
  readonly bumpRefresh: () => void
  readonly openUsageInsights: (sessionId: string, view?: PanelView, toggle?: boolean) => void
  readonly openSessionInsights: (sessionId: string) => void
  /** Host popover service; absent on older hosts, which keep the native select. */
  readonly popover?: ViewPopoverService | undefined
}

type QuotaEntry = {
  readonly key: string
  readonly serverKey: string
  readonly directory: string
  state?: QuotaFetch
  loading: boolean
  queued: boolean
  lastAttemptAt?: number
  lastSeenAt?: number
  error?: string
}

type PriceEntry = {
  table?: PriceTable
  loading: boolean
  queued: boolean
  at?: number
}

type BadgeEntry = {
  readonly key: string
  readonly sessionID: string
  directory: string
  totals?: Totals
  totalsKey?: string
  totalsLoading: boolean
  totalsQueued: boolean
  messages?: RuntimeMessage[]
  messagesKey?: string
  messagesLoading: boolean
  messagesQueued: boolean
}

type WidthState = {
  initialized: boolean
  widthPx: number
  widthTarget: number
  timer?: TaskHandle
}

type FixedContextState = {
  measurements: FixedContextMeasurement[]
  sessionMeasurement?: FixedContextMeasurement | undefined
  loading: boolean
  unavailable: boolean
  error?: string
  generation: number
  key?: string
  scope?: string
  refresh: number
}

type UsagePanelState = WidthState & {
  sessionID: string
  directory: string
  detail?: PanelRow
  latest?: PanelOutput
  loadedKey?: string
  failedKey?: string
  loading: boolean
  queued: boolean
  error?: unknown
  busy: boolean
  fixedContext: FixedContextState
}

type SessionInsightsPanelState = WidthState & {
  sessionID: string
  latest?: SessionInsightsOutput
  loadedKey?: string
  failedKey?: string
  loading: boolean
  queued: boolean
  error?: unknown
}

export function estimateColumns(widthPx: number): number {
  if (!Number.isFinite(widthPx) || widthPx <= 0) return 0
  return panelColumns(widthPx - LINE_GUTTER, MONO_CELL_WIDTH)
}

export function createPanels(deps: PanelsDeps) {
  const api = apiUsage(deps.server)
  const quotaEntries = new Map<string, QuotaEntry>()
  const priceEntries = new Map<string, PriceEntry>()
  const badgeEntries = new Map<string, BadgeEntry>()
  const usageStates = new Map<string, UsagePanelState>()
  const sessionInsightsStates = new Map<string, SessionInsightsPanelState>()

  function t(key: string, args?: Record<string, any>): string {
    return deps.i18n.T(key, args)
  }

  function notify(kind: "default" | "success" | "error", title: string, description?: string): void {
    if (kind === "error") deps.toast.Error(title, description)
    else if (kind === "success") deps.toast.Success(title, description)
    else deps.toast.Info(title, description)
  }

  function quotaActive(): boolean {
    const settings = deps.getEnvelope().settings
    return deps.settingsLoaded() && settings.enabled && settings.quota
  }

  function serverScope(): string {
    return deps.sessions.Routed()?.serverId ?? ""
  }

  function sessionServer(sessionId: string): string | undefined {
    const serverId = findSession(sessionId)?.serverId
    return serverId !== undefined && serverId !== "" ? serverId : undefined
  }

  function requestOptions(sessionId: string | undefined, directory: string): RpcOptions | undefined {
    const options: RpcOptions = {}
    if (sessionId !== undefined) {
      const server = sessionServer(sessionId)
      if (server !== undefined) options.server = server
    }
    if (directory !== "") options.directory = directory
    return Object.keys(options).length > 0 ? options : undefined
  }

  function quotaScope(sessionId: string | undefined): string {
    return (sessionId !== undefined ? sessionServer(sessionId) : undefined) ?? serverScope()
  }

  function quotaKey(serverKey: string, directory: string): string {
    return `${serverKey}\n${directory}`
  }

  // -------------------------------------------------------------------------
  // Quota state (one entry per server and workspace directory)
  // -------------------------------------------------------------------------

  function quotaEntryFor(serverKey: string, directory: string): QuotaEntry {
    const key = quotaKey(serverKey, directory)
    let entry = quotaEntries.get(key)
    if (entry === undefined) {
      entry = { key, serverKey, directory, loading: false, queued: false }
      quotaEntries.set(key, entry)
    }
    return entry
  }

  function ensureQuota(directory: string, enabled: boolean, force = false, sessionId?: string): QuotaEntry | undefined {
    if (!enabled) return undefined
    const entry = quotaEntryFor(quotaScope(sessionId), directory)
    const now = deps.system.Now()
    entry.lastSeenAt = now
    // Throttle on the last attempt, not the last success: after a failed refresh
    // a stale success timestamp would otherwise retry on every re-render and
    // hammer the endpoint while it is down.
    const stale = force || entry.lastAttemptAt === undefined || now - entry.lastAttemptAt >= QUOTA_POLL_MS
    if (stale && !entry.loading && !entry.queued) {
      entry.queued = true
      task.defer(() => {
        entry.queued = false
        void loadQuota(entry)
      })
    }
    return entry
  }

  async function loadQuota(entry: QuotaEntry): Promise<void> {
    if (entry.loading) return
    entry.loading = true
    try {
      const state = await fetchGoQuotaGui(
        deps.server,
        entry.directory === "" ? undefined : entry.directory,
        entry.serverKey !== "" ? { server: entry.serverKey } : undefined,
      )
      entry.state = state
      entry.error = undefined
    } catch (cause) {
      entry.error = errorMessage(cause)
    } finally {
      entry.lastAttemptAt = deps.system.Now()
      entry.loading = false
      deps.changed.Fire()
    }
  }

  function forceQuota(directory: string, sessionId?: string): void {
    if (!quotaActive()) return
    const entry = quotaEntryFor(quotaScope(sessionId), directory)
    entry.lastAttemptAt = undefined
    if (!entry.loading && !entry.queued) {
      entry.queued = true
      task.defer(() => {
        entry.queued = false
        void loadQuota(entry)
      })
    }
  }

  // -------------------------------------------------------------------------
  // Price catalog cache (for badge tooltip list estimates)
  // -------------------------------------------------------------------------

  function ensurePriceTable(directory: string, enabled: boolean, sessionId?: string): PriceEntry | undefined {
    if (!enabled) return undefined
    const serverKey = quotaScope(sessionId)
    const key = quotaKey(serverKey, directory)
    let entry = priceEntries.get(key)
    if (entry === undefined) {
      entry = { loading: false, queued: false }
      priceEntries.set(key, entry)
    }
    const now = deps.system.Now()
    const stale = entry.at === undefined || now - entry.at >= PRICE_TTL_MS
    if (stale && !entry.loading && !entry.queued) {
      const target = entry
      target.queued = true
      task.defer(() => {
        target.queued = false
        void loadPriceTable(target, directory, serverKey)
      })
    }
    return entry
  }

  async function loadPriceTable(entry: PriceEntry, directory: string, serverKey: string): Promise<void> {
    if (entry.loading) return
    entry.loading = true
    try {
      const table = await fetchPriceTableGui(
        deps.server,
        directory === "" ? undefined : directory,
        serverKey !== "" ? { server: serverKey } : undefined,
      )
      entry.table = table
      entry.at = deps.system.Now()
    } catch {
      // Keep the previous catalog; a failed refresh only drops estimates.
      entry.at = deps.system.Now()
    } finally {
      entry.loading = false
      deps.changed.Fire()
    }
  }

  function invalidatePriceTables(): void {
    for (const entry of priceEntries.values()) {
      entry.table = undefined
      entry.at = undefined
    }
    deps.changed.Fire()
  }

  // -------------------------------------------------------------------------
  // Session lookup and badge data
  // -------------------------------------------------------------------------

  function findSession(sessionId: string): Session | undefined {
    try {
      const routed = deps.sessions.Routed()
      if (routed?.id === sessionId) return routed
      const direct = deps.sessions.Get(sessionId)
      if (direct !== null && direct !== undefined) return direct
      return deps.sessions.List().find((session) => session.id === sessionId)
    } catch {
      return undefined
    }
  }

  function sessionStatusOf(session: Session | undefined): "idle" | "running" | undefined {
    if (session === undefined) return undefined
    if (session.busy) return "running"
    if (session.status !== undefined) return session.status === "idle" ? "idle" : "running"
    return "idle"
  }

  function isSessionRunning(sessionId: string): boolean {
    return sessionStatusOf(findSession(sessionId)) === "running"
  }

  function badgeEntryFor(sessionId: string, directory: string): BadgeEntry {
    const key = `${sessionId}\n${directory}`
    let entry = badgeEntries.get(key)
    if (entry === undefined) {
      entry = {
        key,
        sessionID: sessionId,
        directory,
        totalsLoading: false,
        totalsQueued: false,
        messagesLoading: false,
        messagesQueued: false,
      }
      badgeEntries.set(key, entry)
    } else if (entry.directory !== directory) {
      entry.directory = directory
    }
    return entry
  }

  async function loadBadgeTotals(entry: BadgeEntry, requestKey: string): Promise<void> {
    if (entry.totalsLoading) return
    entry.totalsLoading = true
    entry.totalsKey = requestKey
    try {
      const result = await api.sessionTotals({ sessionID: entry.sessionID }, requestOptions(entry.sessionID, entry.directory))
      entry.totals = result as Totals
    } catch {
      // The badge hides its session total until a later refresh succeeds.
    } finally {
      entry.totalsLoading = false
      deps.changed.Fire()
    }
  }

  async function loadBadgeMessages(entry: BadgeEntry, requestKey: string): Promise<void> {
    if (entry.messagesLoading) return
    entry.messagesLoading = true
    entry.messagesKey = requestKey
    try {
      const server = sessionServer(entry.sessionID)
      entry.messages = await fetchSessionMessagesGui(
        deps.server,
        entry.sessionID,
        server !== undefined ? { server } : undefined,
      )
    } catch {
      // The tooltip falls back to the session line when the transcript tail is unavailable.
    } finally {
      entry.messagesLoading = false
      deps.changed.Fire()
    }
  }

  function ensureBadge(entry: BadgeEntry, status: "idle" | "running" | undefined, session: Session | undefined, settings: UsageSettingsEnvelope["settings"]): void {
    if (settings.fields.cost === false) return
    const refreshKey = String(deps.refreshToken())
    if (!entry.totalsLoading && !entry.totalsQueued && entry.totalsKey !== refreshKey) {
      entry.totalsQueued = true
      const target = entry
      task.defer(() => {
        target.totalsQueued = false
        if (target.totalsKey !== refreshKey) void loadBadgeTotals(target, refreshKey)
      })
    }
    if (status === "running") return
    const messagesKey = `${refreshKey}|${session?.messagesVersion ?? ""}`
    if (
      !entry.messagesLoading &&
      !entry.messagesQueued &&
      entry.messagesKey !== messagesKey
    ) {
      entry.messagesQueued = true
      const target = entry
      task.defer(() => {
        target.messagesQueued = false
        if (target.messagesKey !== messagesKey && sessionStatusOf(findSession(target.sessionID)) !== "running") {
          void loadBadgeMessages(target, messagesKey)
        }
      })
    }
  }

  // -------------------------------------------------------------------------
  // Width observation (debounced replacement for DOM measurement)
  // -------------------------------------------------------------------------

  function observeWidth(state: WidthState, rawWidth: number | undefined): void {
    const next = typeof rawWidth === "number" && Number.isFinite(rawWidth) && rawWidth > 0 ? rawWidth : 0
    if (!state.initialized) {
      state.initialized = true
      state.widthPx = next
      state.widthTarget = next
      return
    }
    if (next === state.widthTarget) return
    state.widthTarget = next
    if (state.timer !== undefined) {
      state.timer.cancel()
      state.timer = undefined
    }
    if (next <= 0) return
    if (state.widthPx <= 0) {
      state.widthPx = next
      return
    }
    state.timer = task.delay(WIDTH_SETTLE_SECONDS, () => {
      state.timer = undefined
      if (state.widthTarget > 0 && state.widthTarget !== state.widthPx) {
        state.widthPx = state.widthTarget
        deps.changed.Fire()
      }
    })
  }

  // -------------------------------------------------------------------------
  // Usage panel
  // -------------------------------------------------------------------------

  function usageStateFor(sessionId: string, directory: string): UsagePanelState {
    let state = usageStates.get(sessionId)
    if (state === undefined) {
      state = {
        sessionID: sessionId,
        directory,
        initialized: false,
        widthPx: 0,
        widthTarget: 0,
        loading: false,
        queued: false,
        busy: false,
        fixedContext: {
          measurements: [],
          loading: false,
          unavailable: false,
          generation: 0,
          refresh: 0,
        },
      }
      usageStates.set(sessionId, state)
    } else if (directory !== "") {
      state.directory = directory
    }
    return state
  }

  async function loadUsagePanel(state: UsagePanelState, input: PanelInput, requestKey: string, directory: string): Promise<void> {
    if (state.loading) return
    state.loading = true
    try {
      const result = await api.panel(input, requestOptions(state.sessionID, directory))
      state.latest = result
      state.loadedKey = requestKey
      state.failedKey = undefined
      state.error = undefined
    } catch (cause) {
      state.error = cause
      state.failedKey = requestKey
    } finally {
      state.loading = false
      deps.changed.Fire()
    }
  }

  function scheduleUsagePanel(state: UsagePanelState, input: PanelInput, requestKey: string, directory: string): void {
    if (state.loading || state.queued) return
    if (requestKey === state.loadedKey || requestKey === state.failedKey) return
    state.queued = true
    const target = state
    task.defer(() => {
      target.queued = false
      if (target.loading) return
      if (requestKey === target.loadedKey || requestKey === target.failedKey) return
      void loadUsagePanel(target, input, requestKey, directory)
    })
  }

  function runFixedContext(
    state: UsagePanelState,
    samples: NonNullable<PanelOutput["fixedContext"]>,
    sessionSample: NonNullable<PanelOutput["fixedContextSession"]> | undefined,
    clear: boolean,
    directory: string,
  ): void {
    const current = ++state.fixedContext.generation
    state.fixedContext.loading = true
    state.fixedContext.unavailable = false
    state.fixedContext.error = undefined
    if (clear) {
      state.fixedContext.measurements = []
      state.fixedContext.sessionMeasurement = undefined
    }
    task.defer(() => {
      void measureFixedContextGui(
        deps.server,
        samples,
        sessionSample,
        requestOptions(state.sessionID, directory),
      )
        .then((result) => {
          if (current !== state.fixedContext.generation) return
          state.fixedContext = {
            ...state.fixedContext,
            measurements: result.measurements,
            ...(result.sessionMeasurement !== undefined ? { sessionMeasurement: result.sessionMeasurement } : {}),
            loading: false,
            unavailable: result.unavailable,
            error: result.error,
          }
          deps.changed.Fire()
        })
        .catch((cause) => {
          if (current !== state.fixedContext.generation) return
          state.fixedContext = {
            ...state.fixedContext,
            loading: false,
            unavailable: false,
            error: errorMessage(cause),
          }
          deps.changed.Fire()
        })
    })
  }

  function maybeMeasureFixedContext(
    state: UsagePanelState,
    view: PanelView,
    detail: PanelRow | undefined,
    range: string,
    sessionID: string,
    directory: string,
  ): void {
    if (view !== "tokens") return
    if (detail !== undefined && detail.kind !== "fixedContextRow") return
    const latest = state.latest
    const samples = latest?.fixedContext
    if (samples === undefined) return
    const sessionSample =
      latest?.fixedContextSession ??
      (sessionID !== "" ? { agent: "(session)", directory, sessionID, steps: 0 } : undefined)
    const scope = `${JSON.stringify(samples)}|${JSON.stringify(sessionSample ?? null)}|${range}|${sessionID}`
    const key = `${scope}|${state.fixedContext.refresh}`
    if (key === state.fixedContext.key || state.fixedContext.loading) return
    const clear = scope !== state.fixedContext.scope
    state.fixedContext.scope = scope
    state.fixedContext.key = key
    runFixedContext(state, samples, sessionSample, clear, directory)
  }

  function fixedContextStateOf(state: UsagePanelState): FixedContextViewState {
    const current = state.fixedContext
    return {
      measurements: current.measurements,
      ...(current.sessionMeasurement !== undefined ? { sessionMeasurement: current.sessionMeasurement } : {}),
      totalSteps: state.latest?.fixedContextSteps ?? 0,
      loading: current.loading,
      unavailable: current.unavailable,
      error: current.error,
      ...(state.latest?.contextGrowth !== undefined ? { growth: state.latest.contextGrowth } : {}),
      ...(state.latest?.contextGrowthTruncated !== undefined
        ? { growthTruncated: state.latest.contextGrowthTruncated }
        : {}),
    }
  }

  function panelLinesFor(state: UsagePanelState, view: PanelView, detail: PanelRow | undefined, columns: number, maintenance: boolean): PanelLine[] {
    const width = columns > 0 ? columns : FALLBACK_COLUMNS
    if (view === "tokens" && detail?.kind === "fixedContextRow") {
      return fixedContextRowDetailLines(fixedContextStateOf(state), detail.value as FixedContextRowKey, width)
    }
    const shown = (state.latest?.lines ?? []).filter(
      (line) =>
        line.hint !== true &&
        (maintenance ||
          (line.row?.kind !== "prune" &&
            line.row?.kind !== "wipe" &&
            line.row?.kind !== "backfill" &&
            line.row?.kind !== "vacuum" &&
            line.row?.kind !== "backfillHost")),
    )
    if (!shown.some((line) => line.slot === "fixedContext")) return shown
    const replacement = fixedContextLines(fixedContextStateOf(state), width)
    return shown.flatMap((line) => (line.slot === "fixedContext" ? replacement : line.slot === "contextGrowth" ? [] : [line]))
  }

  function updatePanel(mutation: (draft: UsagePanelSettings) => void): void {
    deps.updatePanelSettings(mutation)
  }

  /** Pick a view from any control, clearing drill-down state from every panel. */
  function selectView(view: PanelView): void {
    for (const state of usageStates.values()) {
      state.detail = undefined
    }
    updatePanel((draft) => {
      draft.view = view
      draft.sort = defaultSort(view)
      draft.sortDesc = true
    })
  }

  async function confirmAction(title: string, body: string, confirmLabel: string, destructive: boolean): Promise<boolean> {
    return deps.dialog.ConfirmAsync({
      title,
      body,
      confirmLabel,
      cancelLabel: t("panel.cancel"),
      ...(destructive ? { destructive: true } : {}),
    })
  }

  function drillRow(state: UsagePanelState, row: PanelRow, directory: string): void {
    if (row.kind === "prune") {
      void prune(state, Number.parseInt(row.value, 10), directory)
      return
    }
    if (row.kind === "wipe") {
      void wipe(state, directory)
      return
    }
    if (row.kind === "backfill") {
      void backfill(state, directory)
      return
    }
    if (row.kind === "vacuum") {
      void vacuum(state, directory)
      return
    }
    if (row.kind === "backfillHost") {
      void backfillHost(state, directory)
      return
    }
    state.detail = row
    deps.changed.Fire()
  }

  async function prune(state: UsagePanelState, days: number, directory: string): Promise<void> {
    if (isSessionRunning(state.sessionID)) {
      notify("error", t("panel.title"), t("panel.busy"))
      return
    }
    const info = state.latest?.database
    const steps = info?.removable.find((option) => option.days === days)?.steps
    const total = info?.tables.find((table) => table.name === "steps")?.rows ?? 0
    const confirmed = await confirmAction(
      t("panel.confirmPrune", { days }),
      t("panel.confirmPruneDetail", { steps: steps ?? 0, total }),
      t("panel.prune", { days }),
      true,
    )
    if (!confirmed) return
    try {
      const result = await api.prune({ days, confirm: true }, requestOptions(state.sessionID, directory))
      notify(
        "success",
        t("panel.pruned", {
          steps: result.steps,
          prompts: result.prompts,
          compactions: result.compactions,
          contextItems: result.contextItems,
        }),
      )
      state.busy = false
    } catch (cause) {
      state.busy = true
      notify("error", t("panel.title"), errorMessage(cause))
    }
    deps.bumpRefresh()
  }

  async function wipe(state: UsagePanelState, directory: string): Promise<void> {
    if (isSessionRunning(state.sessionID)) {
      notify("error", t("panel.title"), t("panel.busy"))
      return
    }
    const info = state.latest?.database
    const steps = info?.tables.find((table) => table.name === "steps")?.rows ?? 0
    const sessions = info?.tables.find((table) => table.name === "sessions")?.rows ?? 0
    const confirmed = await confirmAction(
      t("panel.confirmWipe"),
      t("panel.confirmWipeDetail", { steps, sessions }),
      t("panel.wipeConfirm"),
      true,
    )
    if (!confirmed) return
    try {
      const result = await api.wipe({ confirm: true }, requestOptions(state.sessionID, directory))
      notify(
        "success",
        t("panel.wiped", {
          steps: result.steps,
          prompts: result.prompts,
          compactions: result.compactions,
          usage: result.usage,
          contextItems: result.contextItems,
          sessions: result.sessions,
        }),
      )
      state.busy = false
    } catch (cause) {
      state.busy = true
      notify("error", t("panel.title"), errorMessage(cause))
    }
    deps.bumpRefresh()
  }

  async function backfill(state: UsagePanelState, directory: string): Promise<void> {
    const settings = deps.getEnvelope().settings
    if (!settings.pricing) {
      notify("default", t("panel.pricingOff"))
      return
    }
    if (isSessionRunning(state.sessionID)) {
      notify("error", t("panel.title"), t("panel.busy"))
      return
    }
    const info = state.latest?.database
    const count = info?.unpriced ?? 0
    if (info !== undefined && count === 0) {
      notify("default", t("panel.noUnpriced"))
      return
    }
    const confirmed = await confirmAction(
      t("panel.confirmBackfill"),
      t("panel.confirmBackfillDetail", { count }),
      t("panel.backfill"),
      false,
    )
    if (!confirmed) return
    try {
      const result = await api.backfill({ confirm: true }, requestOptions(state.sessionID, directory))
      notify("success", t("panel.backfilled", { updated: formatCount(result.updated), candidates: formatCount(result.candidates) }))
      state.busy = false
    } catch (cause) {
      state.busy = true
      notify("error", t("panel.title"), errorMessage(cause))
    }
    deps.bumpRefresh()
  }

  async function backfillHost(state: UsagePanelState, directory: string): Promise<void> {
    if (isSessionRunning(state.sessionID)) {
      notify("error", t("panel.title"), t("panel.busy"))
      return
    }
    const confirmed = await confirmAction(
      t("panel.confirmBackfillHost"),
      t("panel.confirmBackfillHostDetail"),
      t("panel.backfillHost"),
      false,
    )
    if (!confirmed) return
    try {
      const result = await api.backfillHost({ confirm: true }, requestOptions(state.sessionID, directory))
      notify(
        "success",
        t("panel.backfilledHost", {
          agents: formatCount(result.agentSteps),
          prompts: formatCount(result.prompts),
          items: formatCount(result.contextItems),
        }),
      )
      state.busy = false
    } catch (cause) {
      state.busy = true
      notify("error", t("panel.title"), errorMessage(cause))
    }
    deps.bumpRefresh()
  }

  async function vacuum(state: UsagePanelState, directory: string): Promise<void> {
    if (isSessionRunning(state.sessionID)) {
      notify("error", t("panel.title"), t("panel.busy"))
      return
    }
    const confirmed = await confirmAction(
      t("panel.confirmVacuum"),
      t("panel.confirmVacuumDetail"),
      t("panel.vacuum"),
      false,
    )
    if (!confirmed) return
    try {
      const result = await api.vacuum({ confirm: true }, requestOptions(state.sessionID, directory))
      notify("success", t("panel.vacuumed", { size: (result.freed / 1_048_576).toFixed(1) }))
      state.busy = false
    } catch (cause) {
      state.busy = true
      notify("error", t("panel.title"), errorMessage(cause))
    }
    deps.bumpRefresh()
  }

  async function copyDatabasePath(state: UsagePanelState): Promise<void> {
    const path = state.latest?.database?.path
    if (path === undefined) return
    try {
      deps.system.CopyText(path)
      notify("default", t("panel.title"), t("panel.pathCopied"))
    } catch (cause) {
      notify("error", t("panel.title"), errorMessage(cause))
    }
  }

  async function pickFilter(state: UsagePanelState, kind: "model" | "provider", directory: string): Promise<void> {
    let all: { models: Array<{ value: string; steps: number }>; providers: Array<{ value: string; steps: number }> }
    try {
      all = await api.filters(requestOptions(state.sessionID, directory))
    } catch (cause) {
      notify("error", t("panel.unavailable"), errorMessage(cause))
      return
    }
    const list = kind === "model" ? all.models : all.providers
    const label = kind === "model" ? t("panel.model") : t("panel.provider")
    const value = await deps.dialog.SelectAsync({
      title: label,
      options: [
        { value: "", label: kind === "model" ? t("panel.allModels") : t("panel.allProviders") },
        ...list.map((entry) => ({ value: entry.value, label: `${entry.value} · ${entry.steps}` })),
      ],
    })
    if (value === null || value === undefined) return
    updatePanel((draft) => {
      if (kind === "model") draft.modelID = value
      else draft.providerID = value
    })
    state.detail = undefined
    deps.changed.Fire()
  }

  function applyPanelListControls(
    state: UsagePanelState,
    view: PanelView,
    settings: UsagePanelSettings,
    directory: string,
  ): UiNode[] {
    const controls: UiNode[] = []
    const views = deps.getViews()
    if (deps.popover !== undefined) {
      const popover = deps.popover
      controls.push(
        ui.button({
          key: "usage-view",
          text: `${t(`view.${view}`)} ▾`,
          size: "small",
          variant: "neutral",
          help: `${t("panel.view")} · ${views.length} views`,
          onPress: () => {
            popover.Toggle({
              id: VIEW_MENU_ID,
              anchorKey: "usage-view",
              triggerKey: "usage-view",
              side: "bottom",
              align: "start",
              gap: 4,
            })
          },
        }),
      )
    } else {
      controls.push(
        ui.select({
          key: "usage-view",
          label: t("panel.view"),
          value: view,
          options: desktopViewOrder(views).map((name) => ({ value: name, label: t(`view.${name}`) })),
          onChange: (event) => {
            const next = event.value as PanelView | undefined
            if (next === undefined) return
            selectView(next)
          },
        }),
      )
    }
    if (view !== QUOTA_VIEW) {
      controls.push(
        ui.select({
          key: "usage-range",
          label: t("panel.range"),
          value: settings.range,
          options: RANGE_KEYS.map((key) => ({ value: key, label: t(`range.${key}`) })),
          onChange: (event) => {
            const value = event.value as RangeKey | undefined
            if (value === undefined) return
            updatePanel((draft) => {
              draft.range = value
            })
          },
        }),
      )
      const sortList = sortKeys(view)
      if (sortList.length > 0) {
        controls.push(
          ui.select({
            key: "usage-sort",
            label: t("panel.sort"),
            value: settings.sort === "" ? defaultSort(view) : settings.sort,
            options: sortList.map((key) => ({ value: key, label: t(`sort.${key}`) })),
            onChange: (event) => {
              const value = event.value
              if (value === undefined) return
              updatePanel((draft) => {
                draft.sort = value
              })
            },
          }),
        )
        controls.push(
          toolButton(
            settings.sortDesc ? "↓" : "↑",
            () => {
              updatePanel((draft) => {
                draft.sortDesc = !draft.sortDesc
              })
            },
            { variant: "ghost", key: "usage-direction", help: settings.sortDesc ? t("panel.descending") : t("panel.ascending") },
          ),
        )
      }
      if (view === "models") {
        controls.push(
          ui.select({
            key: "usage-dimension",
            label: t("panel.dimension"),
            value: settings.dimension,
            options: DIMENSIONS.map((value) => ({ value, label: t(`dimension.${value}`) })),
            onChange: (event) => {
              const value = event.value as DimensionKey | undefined
              if (value === undefined) return
              updatePanel((draft) => {
                draft.dimension = value
              })
            },
          }),
        )
      }
      if (view !== "tokens") {
        controls.push(
          toolButton(
            settings.modelID === "" ? t("panel.model") : settings.modelID,
            () => {
              void pickFilter(state, "model", directory)
            },
            { variant: "ghost", key: "usage-filter-model" },
          ),
        )
        controls.push(
          toolButton(
            settings.providerID === "" ? t("panel.provider") : settings.providerID,
            () => {
              void pickFilter(state, "provider", directory)
            },
            { variant: "ghost", key: "usage-filter-provider" },
          ),
        )
      }
      if (view === "turns" && settings.range !== "session") {
        controls.push(
          ui.select({
            key: "usage-scope",
            label: t("panel.scope"),
            value: settings.turnsScope,
            options: [
              { value: "session", label: t("panel.thisSession") },
              { value: "all", label: t("panel.allSessions") },
            ],
            onChange: (event) => {
              const value = event.value as "session" | "all" | undefined
              if (value === undefined) return
              updatePanel((draft) => {
                draft.turnsScope = value
              })
            },
          }),
        )
      }
      if (view === "periods") {
        controls.push(
          ui.select({
            key: "usage-granularity",
            label: t("panel.granularity"),
            value: settings.granularity,
            options: GRANULARITIES.map((value) => ({ value, label: t(`granularity.${value}`) })),
            onChange: (event) => {
              const value = event.value as Granularity | undefined
              if (value === undefined) return
              updatePanel((draft) => {
                draft.granularity = value
              })
            },
          }),
        )
      }
    }
    controls.push(
      toolButton(
        t("panel.refresh"),
        () => {
          deps.bumpRefresh()
          state.fixedContext.refresh += 1
          if (view === QUOTA_VIEW) forceQuota(state.directory, state.sessionID)
          deps.changed.Fire()
        },
        { variant: "ghost", key: "usage-refresh" },
      ),
    )
    return controls
  }

  function renderUsagePanel(view: View, props: PanelProps): UiNode | null | undefined {
    const state = usageStateFor(props.sessionId, props.directory)
    observeWidth(state, props.width)

    const settingsEnvelope = deps.getEnvelope()
    const settings = settingsEnvelope.settings
    const policy = settingsEnvelope.policy
    const views = deps.getViews()
    const panelSettings = sanitizePanelSettings({ ...deps.getPanelSettings() }, views)
    const viewName = panelSettings.view
    const columns = estimateColumns(state.widthPx)
    const revision = [
      deps.changed.Version(),
      deps.i18n.Locale().id,
      deps.refreshToken(),
      deps.settingsLoaded() ? "1" : "0",
      props.sessionId,
      props.active ? "1" : "0",
      props.placement,
      props.instance ?? "",
      props.compact === true ? "1" : "0",
      state.widthPx,
      state.busy ? "1" : "0",
      state.loadedKey ?? "",
      state.failedKey ?? "",
      state.detail?.kind ?? "",
      state.detail?.value ?? "",
      JSON.stringify(panelSettings),
      JSON.stringify(state.latest?.contextGrowth ?? []),
      state.fixedContext.sessionMeasurement?.sessionID ?? "",
    ].join("|")

    return view.Memo(`usage-panel:${props.sessionId}:${props.instance ?? ""}`, revision, () => {
      if (!settings.enabled || !settings.panel) return null
      const detail = state.detail
      const refreshKey = `${deps.refreshToken()}|${state.fixedContext.refresh}`
      let input: PanelInput | undefined
      let requestKey: string | undefined
      if (props.active && columns > 0 && viewName !== QUOTA_VIEW) {
        input = {
          sessionID: props.sessionId,
          settings: panelSettings,
          ...(detail !== undefined && detail.kind !== "fixedContextRow" ? { detail } : {}),
          width: columns,
          busy: state.busy,
          native: true,
        }
        requestKey = `${refreshKey}|${JSON.stringify(input)}`
        scheduleUsagePanel(state, input, requestKey, props.directory)
      }
      maybeMeasureFixedContext(state, viewName, detail, panelSettings.range, props.sessionId, props.directory)

      const quotaEnabled = quotaActive()
      const quotaName = deps.getQuotaName()
      const now = deps.system.Now()
      const quotaEntry =
        quotaEnabled && props.active && viewName === QUOTA_VIEW
          ? ensureQuota(props.directory, quotaEnabled, false, props.sessionId)
          : undefined
      const quotaState = quotaEntry?.state
      const quotaError = quotaEntry?.error
      const quotaLoading = quotaEntry?.loading === true

      const filterText = filterSummary(panelSettings)
      const filterLabel =
        filterText === undefined ? undefined : viewName === "tokens" ? "filters not applied in this view" : filterText
      const rangeLabel = t(`range.${panelSettings.range}`)
      const subtitle =
        viewName === QUOTA_VIEW
          ? `${quotaName} · live`
          : `${rangeLabel}${filterLabel !== undefined ? ` · ${filterLabel}` : ""}${state.loading ? " · …" : ""}`

      const titleRow = ui.row({ w: "full", gap: 8, justify: "between", align: "center", minW: 0 }, [
        ui.text(t("panel.title"), { size: 13, lineHeight: 18, weight: "semibold", noWrap: true }),
        ui.text(subtitle, { size: 11, lineHeight: 16, color: "text-muted", truncate: true, grow: 1, minW: 0 }),
      ])
      const controls = ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
        ...applyPanelListControls(state, viewName, panelSettings, props.directory),
      ])
      const header = ui.col({ w: "full", gap: 8, px: 3, pt: 3, pb: 2 }, [titleRow, controls])

      const lines = panelLinesFor(state, viewName, detail, columns, policy.maintenance)
      const nativeBody: NativeView | undefined =
        viewName === QUOTA_VIEW || state.latest === undefined
          ? undefined
          : detail !== undefined && detail.kind === "fixedContextRow"
            ? contextRowDetailView(fixedContextStateOf(state), detail.value as FixedContextRowKey)
            : state.latest.view !== undefined
              ? detail === undefined && viewName === "tokens"
                ? {
                    ...state.latest.view,
                    blocks: replaceContextSlot(state.latest.view.blocks, contextBlocks(fixedContextStateOf(state))),
                  }
                : state.latest.view
              : undefined
      const detailTitle = detail === undefined ? (lines[0]?.text ?? "") : (nativeBody?.title ?? lines[0]?.text ?? "")
      const bodyLines = detail === undefined ? lines : lines.slice(1)
      const detailHead =
        detail === undefined
          ? undefined
          : ui.row({ w: "full", gap: 8, align: "center", minW: 0, px: 3, py: 1 }, [
              toolButton(
                `← ${t("panel.back")}`,
                () => {
                  state.detail = undefined
                  deps.changed.Fire()
                },
                { variant: "ghost", key: "usage-back" },
              ),
              ui.text(detailTitle, { size: 11, lineHeight: 16, color: "text-muted", truncate: true, grow: 1, minW: 0 }),
            ])

      let body: UiNode
      if (viewName === QUOTA_VIEW) {
        body = ui.col({ w: "full", grow: 1, minH: 0, scrollY: true }, [
          renderGoQuotaView({
            state: quotaState,
            loading: quotaLoading || !deps.settingsLoaded(),
            error: quotaError,
            name: quotaName,
            now,
            openLabel: t("panel.go.open"),
            onOpen: (url) => {
              try {
                deps.system.OpenExternal(url)
              } catch {
                // Server-delivered plugins cannot open links while another server is active.
              }
            },
          }),
        ])
      } else if (state.latest === undefined) {
        const message =
          state.error !== undefined
            ? statusMessage(t("panel.unavailable"), "danger", errorMessage(state.error))
            : statusMessage(t("panel.loading"))
        body = ui.col({ w: "full", grow: 1, minH: 0, scrollY: true }, [message])
      } else if (nativeBody !== undefined) {
        body =
          nativeBody.blocks.length === 0
            ? ui.col({ w: "full", grow: 1, minH: 0, scrollY: true }, [statusMessage(t("panel.empty"))])
            : renderNativeView(nativeBody, {
                onDrill: (row) => drillRow(state, row, props.directory),
                widthPx: state.widthPx,
                keyPrefix: `usage-${viewName}${detail !== undefined ? `-${detail.kind}-${detail.value}` : ""}`,
              })
      } else if (lines.length === 0) {
        body = ui.col({ w: "full", grow: 1, minH: 0, scrollY: true }, [statusMessage(t("panel.empty"))])
      } else {
        body = renderLines(
          bodyLines,
          `${revision}|${state.latest.lines.length}|${state.fixedContext.loading ? "1" : "0"}|${state.fixedContext.measurements.length}`,
          (line) => {
            if (line.row !== undefined) drillRow(state, line.row, props.directory)
          },
          "usage",
        )
      }

      const footerButtons: UiNode[] = [
        toolButton(
          t("panel.openSessionInsights"),
          () => deps.openSessionInsights(props.sessionId),
          { variant: "neutral", key: "usage-open-session-insights" },
        ),
      ]
      const database = state.latest?.database
      if (viewName === "db" && policy.maintenance && database !== undefined) {
        const info = database
        for (const option of info.removable) {
          footerButtons.push(
            toolButton(
              t("panel.prune", { days: option.days }),
              () => {
                void prune(state, option.days, props.directory)
              },
              { variant: "danger", key: `usage-prune-${option.days}` },
            ),
          )
        }
        footerButtons.push(
          toolButton(
            `${t("panel.backfill")} (${formatCount(info.unpriced)})`,
            () => {
              void backfill(state, props.directory)
            },
            { variant: "neutral", disabled: !settings.pricing || info.unpriced === 0, key: "usage-backfill" },
          ),
        )
        footerButtons.push(
          toolButton(
            t("panel.backfillHost"),
            () => {
              void backfillHost(state, props.directory)
            },
            { variant: "neutral", key: "usage-backfill-host" },
          ),
        )
        footerButtons.push(
          toolButton(
            t("panel.vacuum"),
            () => {
              void vacuum(state, props.directory)
            },
            { variant: "neutral", key: "usage-vacuum" },
          ),
        )
        footerButtons.push(
          toolButton(
            t("panel.wipe"),
            () => {
              void wipe(state, props.directory)
            },
            { variant: "danger", key: "usage-wipe" },
          ),
        )
        footerButtons.push(
          toolButton(
            t("panel.copyPath"),
            () => {
              void copyDatabasePath(state)
            },
            { variant: "ghost-muted", key: "usage-copy-path" },
          ),
        )
      }
      const footer = ui.col({ w: "full", gap: 0 }, [
        ui.divider({ w: "full", mx: 0, my: 0 }),
        ui.row({ w: "full", gap: 6, pad: 3, wrap: true, align: "center" }, footerButtons),
      ])

      return ui.col({ w: "full", h: "full", minH: 0, fill: "bg-base", color: "text-base" }, [
        header,
        ui.divider({ w: "full", mx: 0, my: 0 }),
        ...(detailHead === undefined ? [] : [detailHead]),
        body,
        footer,
      ])
    })
  }

  // -------------------------------------------------------------------------
  // Session insights panel
  // -------------------------------------------------------------------------

  function sessionInsightsStateFor(sessionId: string): SessionInsightsPanelState {
    let state = sessionInsightsStates.get(sessionId)
    if (state === undefined) {
      state = {
        sessionID: sessionId,
        initialized: false,
        widthPx: 0,
        widthTarget: 0,
        loading: false,
        queued: false,
      }
      sessionInsightsStates.set(sessionId, state)
    }
    return state
  }

  async function loadSessionInsights(state: SessionInsightsPanelState, input: SessionInsightsInput, requestKey: string, directory: string): Promise<void> {
    if (state.loading) return
    state.loading = true
    try {
      const result = await api.sessionInsights(input, requestOptions(state.sessionID, directory))
      state.latest = result
      state.loadedKey = requestKey
      state.failedKey = undefined
      state.error = undefined
    } catch (cause) {
      state.error = cause
      state.failedKey = requestKey
    } finally {
      state.loading = false
      deps.changed.Fire()
    }
  }

  function scheduleSessionInsights(state: SessionInsightsPanelState, input: SessionInsightsInput, requestKey: string, directory: string): void {
    if (state.loading || state.queued) return
    if (requestKey === state.loadedKey || requestKey === state.failedKey) return
    state.queued = true
    const target = state
    task.defer(() => {
      target.queued = false
      if (target.loading) return
      if (requestKey === target.loadedKey || requestKey === target.failedKey) return
      void loadSessionInsights(target, input, requestKey, directory)
    })
  }

  function renderSessionInsightsPanel(view: View, props: PanelProps): UiNode | null | undefined {
    const state = sessionInsightsStateFor(props.sessionId)
    observeWidth(state, props.width)
    const settings = deps.getEnvelope().settings
    const resolved = resolveUsageSettings(settings)
    const columns = estimateColumns(state.widthPx)
    const historyWidth = Math.min(MAX_HISTORY_WIDTH, columns)
    const revision = [
      deps.changed.Version(),
      deps.i18n.Locale().id,
      deps.refreshToken(),
      deps.settingsLoaded() ? "1" : "0",
      props.sessionId,
      props.active ? "1" : "0",
      props.placement,
      props.instance ?? "",
      state.widthPx,
      resolved.turnsShown,
      state.loadedKey ?? "",
      state.failedKey ?? "",
    ].join("|")

    return view.Memo(`session-insights:${props.sessionId}:${props.instance ?? ""}`, revision, () => {
      if (!settings.enabled || !settings.panel) return null
      const refreshKey = String(deps.refreshToken())
      let requestKey: string | undefined
      if (props.active && historyWidth > 0) {
        const input: SessionInsightsInput = {
          sessionID: props.sessionId,
          limit: resolved.turnsShown,
          width: historyWidth,
          native: true,
        }
        requestKey = `${refreshKey}|${JSON.stringify(input)}`
        scheduleSessionInsights(state, input, requestKey, props.directory)
      }
      const quotaEnabled = quotaActive()
      const quotaEntry =
        quotaEnabled && props.active ? ensureQuota(props.directory, quotaEnabled, false, props.sessionId) : undefined
      const now = deps.system.Now()
      const quotaName = deps.getQuotaName()
      const latest = state.latest
      const quotaCard =
        quotaEntry?.state?.kind === "ok"
          ? renderGoCompactView({
              state: quotaEntry.state,
              loading: quotaEntry.loading,
              error: quotaEntry.error,
              name: quotaName,
              now,
              onPress: () => deps.openUsageInsights(props.sessionId, QUOTA_VIEW),
            })
          : undefined

      const header = ui.col({ w: "full", gap: 8, px: 3, pt: 3, pb: 2 }, [
        ui.row({ w: "full", gap: 8, justify: "between", align: "center", minW: 0 }, [
          ui.text(t("panel.sessionInsights"), { size: 13, lineHeight: 18, weight: "semibold", noWrap: true }),
          ui.text(state.loading ? "…" : "", { size: 11, lineHeight: 16, color: "text-muted", grow: 1, minW: 0 }),
        ]),
      ])
      let body: UiNode
      if (latest?.view !== undefined) {
        body = renderNativeView(latest.view, {
          widthPx: state.widthPx,
          keyPrefix: `session-insights-${props.sessionId}`,
          ...(quotaCard !== undefined ? { leading: [quotaCard] } : {}),
        })
      } else if (latest === undefined) {
        body = renderNativeView(
          {
            blocks: [
              {
                kind: "rows",
                items: [],
                empty: state.error !== undefined ? t("panel.unavailable") : t("panel.loading"),
              },
            ],
          },
          {
            widthPx: state.widthPx,
            keyPrefix: `session-insights-loading-${props.sessionId}`,
            ...(quotaCard !== undefined ? { leading: [quotaCard] } : {}),
          },
        )
      } else {
        // Older server without a native view: keep the line renderer.
        const quotaLines =
          quotaEntry?.state === undefined
            ? []
            : goSidebarLines(quotaEntry.state, now, columns > 0 ? columns : FALLBACK_COLUMNS, quotaName)
        const lines: PanelLine[] = [...quotaLines]
        const summary = latest.summary.filter((line) => line.hint !== true)
        const history = latest.history.filter((line) => line.hint !== true)
        if (lines.length > 0) lines.push({ text: "", tone: "muted" })
        lines.push(...summary)
        if (history.length > 0) {
          lines.push({ text: "", tone: "muted" })
          lines.push(...history)
        } else {
          lines.push({ text: "", tone: "muted" })
          lines.push({ text: t("panel.noTurns"), tone: "muted" })
        }
        body = renderLines(
          lines,
          `${revision}|${latest.history.length}|${latest.summary.length}|${quotaLines.length}`,
          undefined,
          "session-insights",
        )
      }
      const footer = ui.col({ w: "full", gap: 0 }, [
        ui.divider({ w: "full", mx: 0, my: 0 }),
        ui.row({ w: "full", gap: 6, pad: 3, wrap: true, align: "center" }, [
          toolButton(
            t("panel.openUsageInsights"),
            () => deps.openUsageInsights(props.sessionId),
            { variant: "neutral", key: "session-insights-open-usage" },
          ),
        ]),
      ])
      return ui.col({ w: "full", h: "full", minH: 0, fill: "bg-base", color: "text-base" }, [
        header,
        ui.divider({ w: "full", mx: 0, my: 0 }),
        body,
        footer,
      ])
    })
  }

  // -------------------------------------------------------------------------
  // Header badge
  // -------------------------------------------------------------------------

  function renderBadgeSlot(view: View, sessionId: string, directory: string, compact: boolean, open: () => void): UiNode | null | undefined {
    const entry = badgeEntryFor(sessionId, directory)
    const session = findSession(sessionId)
    const status = sessionStatusOf(session)
    const revision = [
      deps.changed.Version(),
      deps.i18n.Locale().id,
      deps.refreshToken(),
      deps.settingsLoaded() ? "1" : "0",
      sessionId,
      directory,
      compact ? "1" : "0",
      status ?? "",
      session?.version ?? "",
      session?.messagesVersion ?? "",
      entry.totalsKey ?? "",
      entry.messagesKey ?? "",
    ].join("|")

    return view.Memo(`usage-badge:${sessionId}:${directory}`, revision, () => {
      const settingsEnvelope = deps.getEnvelope()
      const settings = settingsEnvelope.settings
      if (!settings.enabled || settings.fields.cost === false) return null
      ensureBadge(entry, status, session, settings)
      const resolved = resolveUsageSettings(settings)
      const quotaEnabled = quotaActive()
      const quotaEntry = quotaEnabled ? ensureQuota(directory, quotaEnabled, false, sessionId) : undefined
      const severity: QuotaSeverity | undefined =
        quotaEntry?.state?.kind === "ok" ? quotaSeverity(quotaEntry.state.quota, deps.system.Now()) : undefined
      const needsPrices = settings.pricing && status !== "running"
      const priceEntry = ensurePriceTable(directory, needsPrices, sessionId)
      const priceFn = priceEntry?.table === undefined ? undefined : priceFnFromTable(priceEntry.table)
      const options: GuiLineOptions = {
        labels: resolved.format.labels,
        fields: resolved.format.fields,
        turnTotals: resolved.format.turnTotals,
        estimates: resolved.format.estimates,
      }
      const badge = badgeForSession(
        {
          status,
          messages: () => entry.messages ?? [],
          totals: () => entry.totals,
          price: () => priceFn,
        },
        options,
      )
      if (badge === undefined) return null
      const severityColor =
        severity === "warning" ? "status-warning" : severity === "danger" ? "status-danger" : "text-base"
      const content: UiNode = ui.row({ gap: 4, align: "center" }, [
        ui.icon("usage", { size: 12, color: severity === undefined ? "icon-base" : severityColor }),
        ...(compact
          ? []
          : [
              ui.text(badge.label, {
                size: 12,
                lineHeight: 16,
                weight: "semibold",
                color: severityColor,
                noWrap: true,
              }),
            ]),
      ])
      if (settings.panel) {
        return ui.box(
          {
            px: 1,
            py: 1,
            gap: 0,
            radius: 3,
            hover: "surface-hover",
            press: "surface-press",
            focusable: true,
            cursor: "pointer",
            role: "button",
            label: badge.title,
            help: badge.title,
            onPress: () => open(),
          },
          [content],
        )
      }
      return ui.box(
        {
          px: 1,
          py: 1,
          gap: 0,
          role: "img",
          label: badge.title,
          help: badge.title,
        },
        [content],
      )
    })
  }

  function start(): void {
    task.spawn(async () => {
      while (!task.signal.aborted) {
        await task.wait(QUOTA_POLL_MS / 1000)
        if (task.signal.aborted) return
        if (!quotaActive()) continue
        const now = deps.system.Now()
        for (const entry of [...quotaEntries.values()]) {
          if (entry.lastSeenAt === undefined || now - entry.lastSeenAt > QUOTA_POLL_MS * 2) continue
          if (entry.loading || entry.queued) continue
          void loadQuota(entry)
        }
      }
    })
  }

  return {
    renderUsagePanel,
    renderSessionInsightsPanel,
    renderBadgeSlot,
    selectView,
    start,
    invalidatePriceTables,
  }
}

export type PanelsController = ReturnType<typeof createPanels>
