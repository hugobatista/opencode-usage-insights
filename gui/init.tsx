import plugin from "@opencode/plugin"
import { apiSettings, apiUsage } from "./api"
import { createPanels } from "./panels"
import { createSettingsPage } from "./settings-page"
import type { UsageSettingsEnvelope, UsageSettingsPatch } from "./lib/settings"
import {
  defaultSettingsEnvelope,
  defaultUsageSettings,
  mergeUsagePatches,
  mergeUsageSettings,
  resolveUsageSettings,
} from "./lib/settings"
import {
  CLIENT_VIEWS,
  DEFAULT_SETTINGS,
  PANEL_VIEWS,
  defaultSort,
  desktopViewOrder,
  parseArgs,
  sanitizeSettings,
  type PanelSettings,
  type PanelView,
} from "./lib/panel-data"
import { quotaNameOf } from "./lib/quota"
import { errorMessage } from "./lib/text"
import { VIEW_MENU_ID, renderViewMenu, type ViewPopoverService } from "./view-menu"

const SAVE_DEBOUNCE_SECONDS = 0.2
const REFRESH_THROTTLE_MS = 300

module.exports = plugin.defineWindow((ctx) => {
  const Layout = ctx.GetService("Layout")
  const Sessions = ctx.GetService("Sessions")
  const Servers = ctx.GetService("Servers")
  const Server = ctx.GetService("Server")
  const Store = ctx.GetService("Store")
  const Models = ctx.GetService("Models")
  const I18n = ctx.GetService("I18n")
  const Dialog = ctx.GetService("Dialog")
  const Toast = ctx.GetService("Toast")
  const System = ctx.GetService("System")
  let Popover: ViewPopoverService | undefined
  try {
    Popover = ctx.GetService("Popover") as unknown as ViewPopoverService
  } catch {
    Popover = undefined
  }
  const hasViewPopover = Popover !== undefined && typeof ctx.AddPopover === "function"

  const changed = ctx.CreateSignal()
  const panelStore = Store.Value("panel", DEFAULT_SETTINGS)

  function t(key: string, args?: Record<string, any>): string {
    return I18n.T(key, args)
  }

  // -------------------------------------------------------------------------
  // Panel UI settings (plain JSON store, validated by the shared sanitiser)
  // -------------------------------------------------------------------------

  panelStore.Changed.Connect(() => {
    changed.Fire()
  })

  function views(): readonly PanelView[] {
    const settings = getEnvelope().settings
    return settings.enabled && settings.quota ? CLIENT_VIEWS : PANEL_VIEWS
  }

  function getPanelSettings(): PanelSettings {
    return sanitizeSettings(panelStore.Get() as Partial<PanelSettings>, views())
  }

  function updatePanelSettings(mutation: (draft: PanelSettings) => void): void {
    const draft = sanitizeSettings({ ...(panelStore.Get() as Partial<PanelSettings>) }, views())
    mutation(draft)
    panelStore.Set({ ...draft })
    changed.Fire()
  }

  // -------------------------------------------------------------------------
  // Shared settings state (server is the single source of truth)
  // -------------------------------------------------------------------------

  let envelope: UsageSettingsEnvelope = defaultSettingsEnvelope()
  let lastPanelEnabled = envelope.settings.enabled && envelope.settings.panel
  let settingsLoaded = false
  let settingsError: string | undefined
  let firstSettings = true
  let settingsGeneration = 0
  let lastServerKey = ""
  let saveTimer: TaskHandle | undefined
  let pendingPatch: UsageSettingsPatch | undefined
  let saving = false
  let currentWrite: Promise<void> | undefined
  let resetQueued = false
  let skippedSettingsEvent = false

  function getEnvelope(): UsageSettingsEnvelope {
    return envelope
  }

  const settingsApi = apiSettings(Server)
  const usageApi = apiUsage(Server)

  function settingsTarget(serverKey = lastServerKey): { server: string } | undefined {
    return serverKey !== "" ? { server: serverKey } : undefined
  }

  // -------------------------------------------------------------------------
  // Refresh throttle (recorded events and writes)
  // -------------------------------------------------------------------------

  let refreshValue = 0
  let refreshTimer: TaskHandle | undefined
  let lastRefreshAt = -Infinity

  function getRefreshToken(): number {
    return refreshValue
  }

  function bumpRefresh(): void {
    const now = System.Now()
    const wait = lastRefreshAt + REFRESH_THROTTLE_MS - now
    if (wait <= 0) {
      lastRefreshAt = now
      refreshValue += 1
      changed.Fire()
      return
    }
    if (refreshTimer !== undefined) return
    refreshTimer = task.delay(wait / 1000, () => {
      refreshTimer = undefined
      lastRefreshAt = System.Now()
      refreshValue += 1
      changed.Fire()
    })
  }

  // -------------------------------------------------------------------------
  // Navigation helpers
  // -------------------------------------------------------------------------

  function panelEnabled(): boolean {
    const settings = getEnvelope().settings
    return settings.enabled && settings.panel
  }

  function openTurns(sessionId: string): void {
    Layout.OpenPanel("turns", { sessionId, mode: "select" })
  }

  function openUsage(sessionId: string, view?: PanelView, toggle = false): void {
    if (view !== undefined) {
      updatePanelSettings((draft) => {
        draft.view = view
        draft.sort = defaultSort(view)
        draft.sortDesc = true
      })
    }
    if (toggle) {
      const state = Layout.PanelState("usage", sessionId)
      if (state === "visible" || state === "selected") {
        Layout.ClosePanel("usage", { sessionId })
        return
      }
    }
    Layout.OpenPanel("usage", { sessionId, mode: "select" })
  }

  function runCommand(input?: string): void {
    const session = Sessions.Routed()
    if (session === null || session === undefined) {
      Toast.Error(t("command.title"), t("command.noSession"))
      return
    }
    const parsed = parseArgs(input, views())
    if (parsed.view !== undefined || parsed.range !== undefined || parsed.dimension !== undefined) {
      updatePanelSettings((draft) => {
        if (parsed.view !== undefined) {
          draft.view = parsed.view
          draft.sort = defaultSort(parsed.view)
        }
        if (parsed.range !== undefined) draft.range = parsed.range
        if (parsed.dimension !== undefined) draft.dimension = parsed.dimension
      })
    }
    openUsage(session.id, undefined, (input ?? "").trim() === "")
  }

  function currentServerKey(): string {
    const routed = Sessions.Routed()
    return routed?.serverId ?? Servers.Current() ?? ""
  }

  function getServerName(): string | undefined {
    const key = currentServerKey()
    if (key === "") return undefined
    try {
      return Servers.List().find((entry) => entry.key === key)?.name
    } catch {
      return undefined
    }
  }

  function getQuotaName(): string {
    const explicit = resolveUsageSettings(getEnvelope().settings).quotaName
    let providerName: string | undefined
    try {
      for (const entry of Models.List()) {
        if (entry.providerId === "opencode-go" && typeof entry.providerName === "string" && entry.providerName !== "") {
          providerName = entry.providerName
          break
        }
      }
    } catch {
      providerName = undefined
    }
    return quotaNameOf(explicit, providerName)
  }

  // -------------------------------------------------------------------------
  // Contributions registry (so dynamic visibility can be refreshed)
  // -------------------------------------------------------------------------

  const contributions: Contribution[] = []
  let settingsPage: ReturnType<typeof createSettingsPage> | undefined

  function refreshContributions(): void {
    for (const contribution of contributions) {
      try {
        contribution.Refresh()
      } catch {
        // A host that does not support refreshing a contribution keeps its last state.
      }
    }
  }

  function refreshPanelContributionsIfChanged(): void {
    const enabled = panelEnabled()
    if (enabled === lastPanelEnabled) return
    lastPanelEnabled = enabled
    refreshContributions()
  }

  // -------------------------------------------------------------------------
  // Settings sync
  // -------------------------------------------------------------------------

  function applyEnvelope(next: UsageSettingsEnvelope, bump: boolean): void {
    envelope = next
    settingsError = undefined
    settingsLoaded = true
    firstSettings = false
    changed.Fire()
    settingsPage?.syncEditors()
    refreshPanelContributionsIfChanged()
    if (bump) bumpRefresh()
  }

  function reloadSettings(): void {
    const generation = ++settingsGeneration
    const serverKey = lastServerKey
    task.spawn(async () => {
      try {
        const next = await settingsApi.get(settingsTarget(serverKey))
        if (generation !== settingsGeneration) return
        const wasFirst = firstSettings
        applyEnvelope(next, !wasFirst)
      } catch (cause) {
        if (generation !== settingsGeneration) return
        settingsError = errorMessage(cause)
        settingsLoaded = true
        firstSettings = false
        changed.Fire()
        refreshPanelContributionsIfChanged()
      }
    })
  }

  function resetForServer(previousServerKey: string): void {
    settingsGeneration += 1
    if (saveTimer !== undefined) {
      saveTimer.cancel()
      saveTimer = undefined
    }
    const pending = pendingPatch
    pendingPatch = undefined
    if (pending !== undefined) {
      // A debounced edit for the server we are leaving still belongs to it;
      // queue it behind any write already in flight so patches keep their order.
      const waitFor = currentWrite
      task.spawn(async () => {
        if (waitFor !== undefined) await waitFor.catch(() => {})
        try {
          await settingsApi.set(pending, settingsTarget(previousServerKey))
        } catch {
          // The user has already left that server; a failed late save is not actionable here.
        }
      })
    }
    resetQueued = false
    skippedSettingsEvent = false
    envelope = defaultSettingsEnvelope()
    settingsLoaded = false
    settingsError = undefined
    firstSettings = true
    changed.Fire()
    settingsPage?.syncEditors(true)
    refreshPanelContributionsIfChanged()
  }

  function scheduleSave(): void {
    if (saveTimer !== undefined) saveTimer.cancel()
    saveTimer = task.delay(SAVE_DEBOUNCE_SECONDS, () => {
      saveTimer = undefined
      flushSave()
    })
  }

  function flushSave(): void {
    if (saving) return
    const patch = pendingPatch
    pendingPatch = undefined
    if (patch === undefined) {
      if (skippedSettingsEvent) {
        skippedSettingsEvent = false
        reloadSettings()
      }
      return
    }
    saving = true
    const generation = settingsGeneration
    const serverKey = lastServerKey
    const toastTitle = t("command.settings.title")
    let operation: Promise<void>
    operation = (async () => {
      try {
        const saved = await settingsApi.set(patch, settingsTarget(serverKey))
        if (generation === settingsGeneration) applyEnvelope(saved, true)
      } catch (cause) {
        if (generation === settingsGeneration) {
          const message = errorMessage(cause)
          settingsError = message
          Toast.Error(toastTitle, message)
          changed.Fire()
        }
      } finally {
        saving = false
        if (currentWrite === operation) currentWrite = undefined
        if (resetQueued) {
          resetQueued = false
          pendingPatch = undefined
          void performReset()
          return
        }
        if (pendingPatch !== undefined) scheduleSave()
        else if (skippedSettingsEvent) {
          skippedSettingsEvent = false
          reloadSettings()
        }
      }
    })()
    currentWrite = operation
    task.spawn(async () => {
      await operation
    })
  }

  function updateSettings(patch: UsageSettingsPatch): void {
    envelope = {
      ...envelope,
      settings: mergeUsageSettings(envelope.settings, patch),
    }
    pendingPatch = mergeUsagePatches(pendingPatch, patch)
    changed.Fire()
    refreshPanelContributionsIfChanged()
    scheduleSave()
  }

  async function resetSettings(): Promise<void> {
    if (saveTimer !== undefined) {
      saveTimer.cancel()
      saveTimer = undefined
    }
    if (saving) {
      resetQueued = true
      pendingPatch = undefined
      return
    }
    await performReset()
  }

  async function performReset(): Promise<void> {
    saving = true
    pendingPatch = undefined
    skippedSettingsEvent = false
    envelope = { ...envelope, settings: defaultUsageSettings() }
    changed.Fire()
    settingsPage?.syncEditors(true)
    refreshPanelContributionsIfChanged()
    const generation = settingsGeneration
    const serverKey = lastServerKey
    const toastTitle = t("command.settings.title")
    let operation: Promise<void>
    operation = (async () => {
      try {
        const saved = await settingsApi.reset(settingsTarget(serverKey))
        if (generation === settingsGeneration) {
          applyEnvelope(saved, true)
          settingsPage?.syncEditors(true)
        }
      } catch (cause) {
        if (generation === settingsGeneration) {
          const message = errorMessage(cause)
          settingsError = message
          Toast.Error(toastTitle, message)
          changed.Fire()
        }
      } finally {
        saving = false
        if (currentWrite === operation) currentWrite = undefined
        if (resetQueued) {
          resetQueued = false
          void performReset()
          return
        }
        if (pendingPatch !== undefined) scheduleSave()
        else if (skippedSettingsEvent) {
          skippedSettingsEvent = false
          reloadSettings()
        }
      }
    })()
    currentWrite = operation
    task.spawn(async () => {
      await operation
    })
    await operation
  }

  function refreshSettings(): void {
    reloadSettings()
  }

  // -------------------------------------------------------------------------
  // Panels and settings page
  // -------------------------------------------------------------------------

  const panels = createPanels({
    server: Server,
    sessions: Sessions,
    layout: Layout,
    system: System,
    toast: Toast,
    dialog: Dialog,
    i18n: I18n,
    changed,
    getEnvelope,
    settingsLoaded: () => settingsLoaded,
    getPanelSettings,
    updatePanelSettings,
    getViews: views,
    getQuotaName,
    refreshToken: getRefreshToken,
    bumpRefresh,
    openUsage,
    openTurns,
    ...(hasViewPopover ? { popover: Popover } : {}),
  })

  if (hasViewPopover && Popover !== undefined) {
    const popover = Popover
    ctx.AddPopover({
      id: VIEW_MENU_ID,
      title: t("panel.view"),
      width: 240,
      render: () =>
        renderViewMenu({
          views: desktopViewOrder(views()),
          current: getPanelSettings().view,
          title: t("panel.view"),
          labelOf: (view) => t(`view.${view}`),
          onPick: (view) => {
            updatePanelSettings((draft) => {
              draft.view = view
              draft.sort = defaultSort(view)
              draft.sortDesc = true
            })
            popover.Close()
            changed.Fire()
          },
        }),
    })
  }

  settingsPage = createSettingsPage({
    server: Server,
    i18n: I18n,
    system: System,
    dialog: Dialog,
    toast: Toast,
    changed,
    createEditor: (initial) => ctx.CreateEditor(initial),
    getEnvelope,
    updateSettings,
    resetSettings,
    refreshSettings,
    getServerName,
    getSettingsError: () => settingsError,
  })

  settingsPage.syncEditors(true)

  // -------------------------------------------------------------------------
  // Shared events
  // -------------------------------------------------------------------------

  usageApi.onRecorded(() => bumpRefresh())
  settingsApi.onUpdated((next) => {
    if (saving || saveTimer !== undefined) {
      skippedSettingsEvent = true
      return
    }
    if (JSON.stringify(next) === JSON.stringify(envelope)) return
    applyEnvelope(next, true)
  })

  Server.OnEvent("session.status").Connect(() => {
    changed.Fire()
  })
  Server.OnEvent("session.idle").Connect(() => {
    changed.Fire()
  })
  Server.OnEvent("model.updated").Connect(() => {
    panels.invalidatePriceTables()
  })

  Server.Connected.Connect((connected) => {
    if (connected) reloadSettings()
  })

  function followServer(): void {
    const key = currentServerKey()
    if (key === lastServerKey) return
    const previous = lastServerKey
    lastServerKey = key
    resetForServer(previous)
    reloadSettings()
  }

  Sessions.RoutedChanged.Connect(followServer)
  Servers.Changed.Connect(() => {
    changed.Fire()
    followServer()
  })
  Models.Changed.Connect(() => {
    panels.invalidatePriceTables()
  })

  I18n.Changed.Connect(() => {
    changed.Fire()
    refreshContributions()
  })

  // -------------------------------------------------------------------------
  // Contributions
  // -------------------------------------------------------------------------

  contributions.push(
    ctx.AddCommand({
      id: "settings",
      title: t("command.settings.title"),
      description: t("command.settings.description"),
      group: t("command.group"),
      run: () => Layout.OpenSettings("usage-insights"),
    }),
  )

  contributions.push(
    ctx.AddCommand({
      id: "usage",
      title: t("command.title"),
      description: t("command.description"),
      group: t("command.group"),
      section: "session",
      slash: { name: "usage-insights", arguments: true },
      enabled: () => panelEnabled(),
      run: (input) => {
        runCommand(input)
      },
    }),
  )

  contributions.push(
    ctx.AddCommand({
      id: "insights",
      title: t("command.title"),
      description: t("command.description"),
      group: t("command.group"),
      section: "session",
      hidden: true,
      slash: { name: "insights", arguments: true },
      enabled: () => panelEnabled(),
      run: (input) => {
        runCommand(input)
      },
    }),
  )

  contributions.push(
    ctx.AddPanel({
      id: "usage",
      title: t("panel.title"),
      description: t("command.description"),
      icon: "usage",
      width: 520,
      order: 50,
      fallback: true,
      mobile: { title: t("panel.title"), order: 50, kind: "tab", icon: "usage", cached: true },
      enabled: () => panelEnabled(),
      render: (view, props) => panels.renderUsagePanel(view, props),
    }),
  )

  contributions.push(
    ctx.AddPanel({
      id: "turns",
      title: t("panel.turns"),
      icon: "usage",
      width: 520,
      order: 51,
      mobile: { title: t("panel.turns"), order: 51, kind: "tab", icon: "usage", cached: true },
      enabled: () => panelEnabled(),
      render: (view, props) => panels.renderTurnsPanel(view, props),
    }),
  )

  contributions.push(
    ctx.AddMenuItem({
      menu: "session.panel",
      id: "usage",
      title: t("panel.title"),
      icon: "usage",
      order: 50,
      when: () => panelEnabled(),
      opened: (sessionId) => Layout.PanelState("usage", sessionId) !== "closed",
      run: (target) => {
        const sessionId = target ?? Sessions.Routed()?.id
        if (sessionId !== undefined) openUsage(sessionId)
      },
    }),
  )

  contributions.push(
    ctx.AddMenuItem({
      menu: "session.panel",
      id: "turns",
      title: t("panel.turns"),
      icon: "usage",
      order: 51,
      when: () => panelEnabled(),
      opened: (sessionId) => Layout.PanelState("turns", sessionId) !== "closed",
      run: (target) => {
        const sessionId = target ?? Sessions.Routed()?.id
        if (sessionId !== undefined) openTurns(sessionId)
      },
    }),
  )

  contributions.push(
    ctx.AddSlot({
      id: "usage-badge",
      at: "session.header",
      order: 90,
      render: (view, props) => {
        const sessionId = props.sessionId
        if (sessionId === undefined || sessionId === "") return null
        return panels.renderBadgeSlot(view, sessionId, props.directory ?? "", props.compact === true, () => openTurns(sessionId))
      },
    }),
  )

  const settingEntries = (
    [
      { id: "usage-settings-pricing", key: "pricing", keywords: "pricing estimates cost" },
      { id: "usage-settings-panel", key: "panel", keywords: "panel command surface" },
      { id: "usage-settings-sidebar", key: "sidebar", keywords: "sidebar history turns" },
      { id: "usage-settings-quota", key: "quota", keywords: "go allowance quota forecast" },
      { id: "usage-settings-maintenance", key: "maintenance", keywords: "maintenance prune wipe vacuum backfill server policy" },
      { id: "usage-settings-db", key: "db", keywords: "database path sqlite server policy" },
      { id: "usage-settings-reset", key: "reset", keywords: "reset defaults restore" },
      {
        id: "settings-usage-tps",
        titleKey: "settings.tps.title",
        descriptionKey: "settings.tps.description",
        keywords: "tps tokens per second throughput decode ttft",
      },
      {
        id: "settings-usage-rtps",
        titleKey: "settings.rtps.title",
        descriptionKey: "settings.rtps.description",
        keywords: "rtps request tps throughput ttft",
      },
      { id: "settings-usage-formulas", titleKey: "settings.formulas", keywords: "formula tps rtps ttft" },
    ] as const
  ).map((entry) => {
    const key = "key" in entry ? entry.key : undefined
    const title = "titleKey" in entry ? t(entry.titleKey) : t(`usageSettings.${key}`)
    const description =
      "descriptionKey" in entry ? t(entry.descriptionKey) : key === undefined ? undefined : t(`usageSettings.${key}.description`)
    return {
      id: entry.id,
      title,
      ...(description !== undefined ? { description } : {}),
      keywords: entry.keywords,
    }
  })

  contributions.push(
    ctx.AddSettingsPage({
      id: "usage-insights",
      title: t("settings.title"),
      description: t("settings.description"),
      icon: "usage",
      entries: settingEntries,
      render: (view, props) => settingsPage?.renderPage(view, props) ?? null,
    }),
  )

  // -------------------------------------------------------------------------
  // Wiring and polling
  // -------------------------------------------------------------------------

  lastServerKey = currentServerKey()
  panels.start()
  reloadSettings()
})
