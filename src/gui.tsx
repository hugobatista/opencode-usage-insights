/** @jsxImportSource solid-js */
import {
  Command,
  MenuItem,
  Panel,
  Plugin,
  SettingsPage,
  Slot,
  Store,
  Style,
  createKeyed,
  createLatest,
  type Command as CommandItem,
  type MenuItem as MenuItemItem,
  type MountedSession,
  type PanelTab,
} from "@opencode/plugin/gui"
import { Schema } from "effect"
import { Suspense, createMemo, createSignal, lazy, onCleanup } from "solid-js"
import {
  CLIENT_VIEWS,
  DEFAULT_SETTINGS,
  PANEL_VIEWS,
  defaultSort,
  parseArgs,
  sanitizeSettings,
  type PanelSettings,
  type PanelView,
} from "./panel-data"
import type { Totals } from "./core"
import { costOf, priceTable, type PriceFn, type PriceTable } from "./pricing"
import { usageApi } from "./rpc-client"
import type { RuntimeMessage } from "./line"
import { badgeForSession, type GuiBadge, type GuiLineOptions } from "./gui/line"
import { SessionUsageBadge } from "./gui/badge"
import { UsageSettingsSections } from "./gui/settings-page"
import { createSettingsSync, type SettingsSync } from "./settings-client"
import {
  defaultSettingsEnvelope,
  defaultUsageSettings,
  mergeUsagePatches,
  mergeUsageSettings,
  resolveUsageSettings,
  type ServerPolicy,
  type UsageSettingsEnvelope,
  type UsageSettingsPatch,
} from "./settings"
import css from "./gui/usage.css?inline"
import icon from "./gui/icons/usage.svg?raw"
import en from "./gui/i18n/en"

const UsagePanel = lazy(() => import("./gui/panel").then((module) => ({ default: module.UsagePanel })))
const TurnsPanel = lazy(() => import("./gui/turns").then((module) => ({ default: module.TurnsPanel })))

/**
 * OpenCode Desktop side of the plugin. The window has no Bun and no SQLite:
 * the badge label comes from the recorded session totals, the tooltip from the
 * server-synced transcript, and the panel and the turn history from the
 * server's worker-backed service. The same RPC is used by the TUI.
 */

const PanelStore = Store.global(
  Schema.Struct({
    view: Schema.String,
    range: Schema.String,
    sort: Schema.String,
    sortDesc: Schema.Boolean,
    granularity: Schema.String,
    turnsScope: Schema.String,
    modelID: Schema.String,
    providerID: Schema.String,
  }),
  DEFAULT_SETTINGS,
)

const PRICE_TTL_MS = 5 * 60 * 1000
const REFRESH_THROTTLE_MS = 300
/** Text fields save after a short pause so typing does not hit the RPC. */
const SAVE_DEBOUNCE_MS = 200

export default Plugin.define({
  stores: { panel: PanelStore },
  icons: { usage: icon },
  i18n: { en },
  setup(ctx) {
    const [envelope, setEnvelope] = createSignal<UsageSettingsEnvelope>(defaultSettingsEnvelope())
    const [settingsError, setSettingsError] = createSignal<string | undefined>(undefined)
    // The first `get` separates the built-in defaults from the server's value;
    // do not poll the Go endpoint against the defaults while it is in flight.
    const [settingsLoaded, setSettingsLoaded] = createSignal(false)
    const settings = createMemo(() => envelope().settings)
    const resolved = createMemo(() => resolveUsageSettings(settings()))
    const policy = createMemo<ServerPolicy>(() => envelope().policy)
    const panelEnabled = (): boolean => settings().enabled && settings().panel
    const pricing = (): boolean => settings().pricing
    const quotaEnabled = (): boolean => settings().enabled && settings().quota
    // The view stays available before the first load so a stored `go` view is
    // not reset to `overview`; only the poll waits for the server's value.
    const quotaReady = (): boolean => settingsLoaded() && quotaEnabled()
    const quotaName = (): string | undefined => resolved().quotaName
    const views = createMemo<readonly PanelView[]>(() => (quotaEnabled() ? CLIENT_VIEWS : PANEL_VIEWS))
    const limit = (): number => resolved().sidebarTurns
    const key = `${ctx.id}:usage`

    function builtinServer() {
      for (const id of ctx.servers.list()) {
        const server = ctx.servers.get(id)
        if (server?.builtin) return server
      }
      return undefined
    }

    // Settings are per server. Follow the server of the routed session, and
    // fall back to the app's own server on Home and before the app mounts.
    const settingsServer = () => ctx.sessions.current()?.server ?? builtinServer()
    const serverName = createMemo(() => settingsServer()?.name)

    let currentSync: SettingsSync | undefined
    let saveTimer: ReturnType<typeof setTimeout> | undefined
    let saveChain: Promise<void> = Promise.resolve()
    let pendingPatch: UsageSettingsPatch | undefined
    let pendingSync: SettingsSync | undefined
    let saveInFlight = 0
    let skippedSettingsEvent = false
    let firstSettings = true

    function updateSettings(patch: UsageSettingsPatch): void {
      // The local value updates first so the settings page and the badge react
      // immediately; the server response replaces it with the canonical copy.
      setEnvelope((current) => ({ ...current, settings: mergeUsageSettings(current.settings, patch) }))
      pendingPatch = mergeUsagePatches(pendingPatch, patch)
      pendingSync = currentSync
      clearTimeout(saveTimer)
      saveTimer = setTimeout(() => {
        saveTimer = undefined
        flushSave()
      }, SAVE_DEBOUNCE_MS)
    }

    function flushSave(): void {
      const patch = pendingPatch
      const target = pendingSync
      pendingPatch = undefined
      pendingSync = undefined
      if (patch === undefined) return
      const sync = target ?? currentSync
      if (sync === undefined) {
        setSettingsError("the settings service is unavailable")
        return
      }
      saveInFlight += 1
      saveChain = saveChain
        .then(() => sync.update(patch))
        .catch(() => {})
        .finally(() => {
          saveInFlight = Math.max(0, saveInFlight - 1)
          if (saveInFlight === 0 && pendingPatch === undefined && saveTimer === undefined && skippedSettingsEvent) {
            skippedSettingsEvent = false
            void sync.refresh()
          }
        })
    }

    function resetSettings(): void {
      clearTimeout(saveTimer)
      saveTimer = undefined
      pendingPatch = undefined
      pendingSync = undefined
      setEnvelope((current) => ({ ...current, settings: defaultUsageSettings() }))
      const sync = currentSync
      if (sync === undefined) {
        setSettingsError("the settings service is unavailable")
        return
      }
      saveInFlight += 1
      saveChain = saveChain
        .then(() => sync.reset())
        .catch(() => {})
        .finally(() => {
          saveInFlight = Math.max(0, saveInFlight - 1)
          if (saveInFlight === 0 && pendingPatch === undefined && saveTimer === undefined && skippedSettingsEvent) {
            skippedSettingsEvent = false
            void sync.refresh()
          }
        })
    }

    createKeyed(
      () => settingsServer(),
      (server) => {
        setEnvelope(defaultSettingsEnvelope())
        setSettingsError(undefined)
        setSettingsLoaded(false)
        firstSettings = true
        if (server === undefined) return
        let sync: SettingsSync
        sync = createSettingsSync({
          client: () => server.client,
          set: (next) => {
            // An old server's response or event must not overwrite the
            // settings of the server now routed.
            if (currentSync !== sync) return
            setEnvelope(next)
            setSettingsError(undefined)
            setSettingsLoaded(true)
            // The server formats the panel rows; a label or field change is
            // only visible after the next read. The first load is not a
            // change: bumping there would throttle the first write event.
            if (!firstSettings) bumpRefresh()
            firstSettings = false
          },
          canApply: () => saveInFlight === 0 && saveTimer === undefined,
          acceptEvent: (next) => {
            if (saveInFlight > 0 || saveTimer !== undefined) {
              skippedSettingsEvent = true
              return false
            }
            return JSON.stringify(next) !== JSON.stringify(envelope())
          },
          onLoadError: (message) => {
            if (currentSync !== sync) return
            setSettingsError(message)
            setSettingsLoaded(true)
            firstSettings = false
          },
          onSaveError: (message) => {
            if (currentSync !== sync) return
            setSettingsError(message)
            ctx.toast.show({
              title: ctx.t("command.settings.title"),
              description: message,
              variant: "error",
            })
          },
        })
        currentSync = sync
        sync.connect()
        const off = (() => {
          try {
            return server.data.on("server.connected", () => sync.connect())
          } catch {
            return () => {}
          }
        })()
        onCleanup(() => {
          off()
          if (currentSync === sync) currentSync = undefined
          // A patch queued for this server must still reach it after the user
          // routed another session. The response is ignored by the guard above.
          if (saveTimer !== undefined) {
            clearTimeout(saveTimer)
            saveTimer = undefined
            flushSave()
          }
          // A new server's first load must not wait for the old server's queue.
          saveInFlight = 0
          skippedSettingsEvent = false
          void saveChain.finally(() => sync.stop())
        })
      },
    )

    const update = (mutation: (draft: PanelSettings) => void): void => {
      ctx.stores.panel.update((draft) => {
        mutation(draft as unknown as PanelSettings)
      })
    }
    const panelSettings = createMemo(() => sanitizeSettings(ctx.stores.panel.value as Partial<PanelSettings>, views()))

    const lineOptions = (): GuiLineOptions => resolved().format

    const [refresh, setRefresh] = createSignal(0)
    let refreshTimer: ReturnType<typeof setTimeout> | undefined
    let lastRefresh = 0

    function bumpRefresh(): void {
      const now = Date.now()
      const wait = lastRefresh + REFRESH_THROTTLE_MS - now
      if (wait <= 0) {
        lastRefresh = now
        setRefresh((value) => value + 1)
        return
      }
      if (refreshTimer !== undefined) return
      refreshTimer = setTimeout(() => {
        refreshTimer = undefined
        lastRefresh = Date.now()
        setRefresh((value) => value + 1)
      }, wait)
    }
    onCleanup(() => {
      if (refreshTimer !== undefined) clearTimeout(refreshTimer)
      if (saveTimer !== undefined) clearTimeout(saveTimer)
      saveTimer = undefined
    })

    // The server emits `recorded` after a write. Re-read the panel and the
    // session estimate only after that event, not on every transcript delta.
    // Follow the current session's server: a remote session's RPC events do
    // not arrive on the desktop sidecar.
    createKeyed(
      () => ctx.sessions.current()?.server.client ?? ctx.servers.get("sidecar")?.client ?? ctx.client,
      (client) =>
        onCleanup(
          (() => {
            try {
              return usageApi(client).onRecorded(() => bumpRefresh())
            } catch {
              return () => {}
            }
          })(),
        ),
    )

    // The badge label is the recorded session total, the same aggregate the
    // panel shows. Read it after a write, never on every streamed delta, and
    // keep the result tied to its session: a source switch must not flash the
    // previous session's total.
    const sessionTotals = createLatest(
      () => {
        if (resolved().format.fields.cost === false) return
        const session = ctx.sessions.current()
        if (!session) return
        return {
          key: session.key,
          client: session.server.client,
          id: session.id,
          directory: session.directory,
          refresh: refresh(),
        }
      },
      (target, signal) =>
        usageApi(target.client, { directory: target.directory })
          .sessionTotals({ sessionID: target.id }, signal)
          .then((value) => ({ key: target.key, value })),
    )

    function sessionTotalsFor(session: MountedSession): Totals | undefined {
      const current = ctx.sessions.current()
      if (current?.key !== session.key) return undefined
      const latest = sessionTotals.latest
      if (latest === undefined || latest.key !== session.key) return undefined
      return latest.value
    }

    let priceCache: { key: string; table: PriceTable; at: number } | undefined
    function priceFor(session: MountedSession): PriceFn | undefined {
      if (!pricing()) return undefined
      const cacheKey = `${session.server.id}\n${session.location?.directory ?? session.directory}`
      const now = Date.now()
      if (priceCache === undefined || priceCache.key !== cacheKey || now - priceCache.at >= PRICE_TTL_MS) {
        try {
          const models = session.server.data.location.model.list(session.location)
          if (models !== undefined && models.length > 0) {
            priceCache = { key: cacheKey, table: priceTable(models as never), at: now }
          }
        } catch {
          // Keep the previous table, exactly like the TUI line.
        }
      }
      if (priceCache === undefined || priceCache.key !== cacheKey) return undefined
      const table = priceCache.table
      return (ref, tokens) => costOf(table, ref, tokens)
    }

    createKeyed(
      () => ctx.sessions.current()?.server.data ?? ctx.servers.get("sidecar")?.data,
      (data) => onCleanup(data.on("model.updated", () => {
        priceCache = undefined
      })),
    )

    function badgeForMounted(session: MountedSession): GuiBadge | undefined {
      try {
        return badgeForSession(
          {
            status: session.server.data.session.status(session.id),
            messages: () => session.server.data.session.message.list(session.id) as unknown as RuntimeMessage[],
            totals: () => sessionTotalsFor(session),
            price: () => priceFor(session),
          },
          lineOptions(),
        )
      } catch {
        return undefined
      }
    }

    function openTurns(session: MountedSession): void {
      ctx.layout.open(`${ctx.id}:turns`, session, { tab: "select" })
    }

    function openPanel(session: MountedSession, view?: PanelView, toggle = false): void {
      if (view !== undefined) {
        update((draft) => {
          draft.view = view
          draft.sort = defaultSort(view)
          draft.sortDesc = true
        })
      }
      if (toggle) {
        const state = ctx.layout.state(key, session)
        if (state === "visible" || state === "active") {
          ctx.layout.close(key, session)
          return
        }
      }
      ctx.layout.open(key, session, { tab: "select" })
    }

    function runCommand(input?: string): void {
      const session = ctx.sessions.current()
      if (!session) {
        ctx.toast.show({ title: ctx.t("command.title"), description: ctx.t("command.noSession"), variant: "error" })
        return
      }
      const parsed = parseArgs(input, views())
      if (parsed.view !== undefined || parsed.range !== undefined || parsed.dimension !== undefined) {
        update((draft) => {
          if (parsed.view !== undefined) {
            draft.view = parsed.view
            draft.sort = defaultSort(parsed.view)
          }
          if (parsed.range !== undefined) draft.range = parsed.range
          if (parsed.dimension !== undefined) draft.dimension = parsed.dimension
        })
      }
      openPanel(session, undefined, (input ?? "").trim() === "")
    }

    ctx.add(Style, css)

    ctx.add(Command, () => ({
      id: "usage-insights.settings",
      title: ctx.t("command.settings.title"),
      description: ctx.t("command.settings.description"),
      group: ctx.t("command.group"),
      run: () => ctx.layout.settings("usage-insights"),
    }))

    const command = (id: string, name: string, hidden?: true): CommandItem => ({
      id,
      title: ctx.t("command.title"),
      description: ctx.t("command.description"),
      group: ctx.t("command.group"),
      section: "session",
      ...(hidden === true ? { hidden: true as const } : {}),
      slash: { name, arguments: true },
      run: (input) => runCommand(input),
    })
    ctx.add(Command, () => (panelEnabled() ? command("usage-insights", "usage-insights") : undefined))
    // The GUI slash type has no aliases: a hidden second command keeps
    // `/insights` working without a duplicate palette entry.
    ctx.add(Command, () => (panelEnabled() ? command("insights", "insights", true) : undefined))

    const usageTab: PanelTab = {
      id: "usage",
      get title() {
        return ctx.t("panel.title")
      },
      closable: "hover",
      fallback: true,
    }
    const turnsTab: PanelTab = {
      id: "turns",
      get title() {
        return ctx.t("panel.turns")
      },
      closable: "hover",
    }

    ctx.add(Panel, () =>
      panelEnabled()
        ? {
            id: "usage",
            region: "side" as const,
            width: 520,
            mobile: {
              get title() {
                return ctx.t("panel.title")
              },
              order: 50,
              kind: "tab" as const,
              icon: ctx.icons.usage,
              cached: true,
            },
            list: (input) =>
              input.open
                .map((id) => (id === "usage" ? usageTab : id === "turns" ? turnsTab : undefined))
                .filter((tab): tab is PanelTab => tab !== undefined),
            render: (props) =>
              props.tab.id === "turns" ? (
                <Suspense fallback={<div data-slot="oui-loading">{ctx.t("panel.loading")}</div>}>
                  <TurnsPanel
                    session={props.session}
                    refresh={refresh}
                    limit={limit()}
                    quotaEnabled={quotaReady()}
                    quotaName={quotaName()}
                  />
                </Suspense>
              ) : (
                <Suspense fallback={<div data-slot="oui-loading">{ctx.t("panel.loading")}</div>}>
                  <UsagePanel
                    session={props.session}
                    settings={panelSettings}
                    update={update}
                    refresh={refresh}
                    bump={bumpRefresh}
                    pricing={pricing()}
                    maintenance={policy().maintenance}
                    views={views()}
                    quotaEnabled={quotaReady()}
                    quotaName={quotaName()}
                  />
                </Suspense>
              ),
          }
        : undefined,
    )

    ctx.add(MenuItem, (): MenuItemItem | undefined => {
      if (!panelEnabled()) return undefined
      const session = ctx.sessions.current()
      return {
        menu: "session.panel",
        id: "usage",
        title: ctx.t("panel.title"),
        icon: ctx.icons.usage,
        opened: session !== undefined && ctx.layout.state(key, session) !== "closed",
        run: () => {
          const current = ctx.sessions.current()
          if (current) openPanel(current)
        },
      }
    })

    ctx.add(MenuItem, (): MenuItemItem | undefined => {
      if (!panelEnabled()) return undefined
      const session = ctx.sessions.current()
      return {
        menu: "session.panel",
        id: "turns",
        title: ctx.t("panel.turns"),
        icon: ctx.icons.usage,
        opened: session !== undefined && ctx.layout.state(`${ctx.id}:turns`, session) !== "closed",
        run: () => {
          const current = ctx.sessions.current()
          if (current) openTurns(current)
        },
      }
    })

    // The rates are the one thing a reader cannot infer from the numbers, so
    // the settings page documents both windows and the fallback beside them.
    ctx.add(SettingsPage, {
      id: "usage-insights",
      get title() {
        return ctx.t("settings.title")
      },
      get entries() {
        return [
          {
            id: "usage-settings-pricing",
            title: ctx.t("usageSettings.pricing"),
            description: ctx.t("usageSettings.pricing.description"),
            keywords: "pricing estimates cost",
          },
          {
            id: "usage-settings-panel",
            title: ctx.t("usageSettings.panel"),
            description: ctx.t("usageSettings.panel.description"),
            keywords: "panel command surface",
          },
          {
            id: "usage-settings-sidebar",
            title: ctx.t("usageSettings.sidebar"),
            description: ctx.t("usageSettings.sidebar.description"),
            keywords: "sidebar history turns",
          },
          {
            id: "usage-settings-quota",
            title: ctx.t("usageSettings.quota"),
            description: ctx.t("usageSettings.quota.description"),
            keywords: "go allowance quota forecast",
          },
          {
            id: "usage-settings-maintenance",
            title: ctx.t("usageSettings.maintenance"),
            description: ctx.t("usageSettings.maintenance.description"),
            keywords: "maintenance prune wipe vacuum backfill server policy",
          },
          {
            id: "usage-settings-db",
            title: ctx.t("usageSettings.db"),
            description: ctx.t("usageSettings.db.description"),
            keywords: "database path sqlite server policy",
          },
          {
            id: "usage-settings-reset",
            title: ctx.t("usageSettings.reset"),
            description: ctx.t("usageSettings.reset.description"),
            keywords: "reset defaults restore",
          },
          {
            id: "settings-usage-tps",
            title: ctx.t("settings.tps.title"),
            description: ctx.t("settings.tps.description"),
            keywords: "tps tokens per second throughput decode ttft",
          },
          {
            id: "settings-usage-rtps",
            title: ctx.t("settings.rtps.title"),
            description: ctx.t("settings.rtps.description"),
            keywords: "rtps request tps throughput ttft",
          },
          {
            id: "settings-usage-formulas",
            title: ctx.t("settings.formulas"),
            keywords: "formula tps rtps ttft",
          },
        ]
      },
      render: () => (
        <ctx.ui.SettingsLayout title={ctx.t("settings.title")} description={ctx.t("settings.description")}>
          <UsageSettingsSections
            settings={settings}
            policy={policy}
            serverName={serverName}
            update={updateSettings}
            reset={resetSettings}
            refresh={() => {
              if (currentSync === undefined) setSettingsError("the settings service is unavailable")
              else void currentSync.refresh(true)
            }}
            error={settingsError}
          />
          <ctx.ui.SettingsSection title={ctx.t("settings.rates")}>
            <ctx.ui.SettingsRow
              id="settings-usage-tps"
              title={ctx.t("settings.tps.title")}
              description={ctx.t("settings.tps.description")}
            />
            <ctx.ui.SettingsRow
              id="settings-usage-rtps"
              title={ctx.t("settings.rtps.title")}
              description={ctx.t("settings.rtps.description")}
            />
            <ctx.ui.SettingsRow
              id="settings-usage-ttft"
              title={ctx.t("settings.ttft.title")}
              description={ctx.t("settings.ttft.description")}
            />
          </ctx.ui.SettingsSection>
          <ctx.ui.SettingsSection title={ctx.t("settings.formulas")} footer={<span>{ctx.t("settings.note")}</span>}>
            <ctx.ui.SettingsRow id="settings-usage-formulas" title={ctx.t("settings.formulas")} />
            <ctx.ui.Code content={ctx.t("settings.formula.tps")} language="text" />
            <ctx.ui.Code content={ctx.t("settings.formula.rtps")} language="text" />
            <ctx.ui.Code content={ctx.t("settings.formula.ttft")} language="text" />
          </ctx.ui.SettingsSection>
        </ctx.ui.SettingsLayout>
      ),
    })

    ctx.add(Slot, {
      at: "session.header",
      order: 90,
      render: (input) =>
        settings().enabled ? (
          <SessionUsageBadge
            session={input.session}
            view={() => badgeForMounted(input.session)}
            icon={ctx.icons.usage}
            compact={input.compact}
            panelEnabled={settings().panel}
            quotaEnabled={quotaReady()}
            open={() => openTurns(input.session)}
          />
        ) : null,
    })
  },
})
