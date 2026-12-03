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
import type { LineFields, LineLabels, TurnTotalsView } from "./core"
import { clampTurnsLimit } from "./limits"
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
import { costOf, priceTable, type PriceFn, type PriceTable } from "./pricing"
import { usageApi } from "./rpc-client"
import type { RuntimeMessage, RuntimeSessionInfo } from "./line"
import { badgeForSession, type GuiBadge, type GuiLineOptions } from "./gui/line"
import { UsageBadge } from "./gui/badge"
import css from "./gui/usage.css?inline"
import icon from "./gui/icons/usage.svg?raw"
import en from "./gui/i18n/en"

const UsagePanel = lazy(() => import("./gui/panel").then((module) => ({ default: module.UsagePanel })))
const TurnsPanel = lazy(() => import("./gui/turns").then((module) => ({ default: module.TurnsPanel })))

/**
 * OpenCode Desktop side of the plugin. The window has no Bun and no SQLite:
 * the line comes from the server-synced transcript plus a tiny `listCost` RPC,
 * and the panel and the turn history come from the server's worker-backed
 * service. The same RPC is used by the TUI.
 */

export type Options = {
  enabled?: boolean | undefined
  /** Server-side; the GUI reads the database through the RPC. */
  db?: string | undefined
  pricing?: "auto" | "off" | undefined
  maintenance?: boolean | undefined
  exposePaths?: boolean | undefined
  turnTotals?: TurnTotalsView | undefined
  fields?: Partial<LineFields> | undefined
  labels?: Partial<LineLabels> | undefined
  /** How many turns the Turns insights tab shows (default 8, clamped to 1–50). */
  sidebarTurns?: number | undefined
  /** Read the host's OpenCode Go allowance for the `go` view. */
  quota?: "auto" | "off" | undefined
  /** Full subscription label; defaults to OpenCode Go. */
  quotaName?: string | undefined
  panel?: boolean | undefined
}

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

export default Plugin.define({
  stores: { panel: PanelStore },
  icons: { usage: icon },
  i18n: { en },
  setup(ctx) {
    const options = (ctx.options ?? {}) as Options
    if (options.enabled === false) return

    const panelEnabled = options.panel !== false
    const pricing = options.pricing !== "off"
    const quotaEnabled = options.quota !== "off"
    const quotaName = options.quotaName
    const views: readonly PanelView[] = quotaEnabled ? CLIENT_VIEWS : PANEL_VIEWS
    const key = `${ctx.id}:usage`
    const limit = clampTurnsLimit(options.sidebarTurns ?? 8)

    const settings = createMemo(() => sanitizeSettings(ctx.stores.panel.value as Partial<PanelSettings>, views))
    const update = (mutation: (draft: PanelSettings) => void): void => {
      ctx.stores.panel.update((draft) => {
        mutation(draft as unknown as PanelSettings)
      })
    }

    const lineOptions = (): GuiLineOptions => ({
      labels: options.labels,
      fields: options.fields,
      turnTotals: options.turnTotals,
      estimates: pricing,
    })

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

    const listCost = createLatest(
      () => {
        if (!pricing) return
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
      (target, signal) => usageApi(target.client, { directory: target.directory }).listCost({ sessionID: target.id }, signal),
    )

    function listCostFor(session: MountedSession): number {
      const current = ctx.sessions.current()
      if (current?.key !== session.key) return 0
      return listCost.latest?.cost ?? 0
    }

    let priceCache: { key: string; table: PriceTable; at: number } | undefined
    function priceFor(session: MountedSession): PriceFn | undefined {
      if (!pricing) return undefined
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
            info: () => session.server.data.session.get(session.id) as unknown as RuntimeSessionInfo | undefined,
            listCost: listCostFor(session),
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
      const parsed = parseArgs(input, views)
      if (parsed.view !== undefined || parsed.range !== undefined) {
        update((draft) => {
          if (parsed.view !== undefined) {
            draft.view = parsed.view
            draft.sort = defaultSort(parsed.view)
          }
          if (parsed.range !== undefined) draft.range = parsed.range
        })
      }
      openPanel(session, undefined, (input ?? "").trim() === "")
    }

    ctx.add(Style, css)

    if (panelEnabled) {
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
      ctx.add(Command, () => command("usage-insights", "usage-insights"))
      // The GUI slash type has no aliases: a hidden second command keeps
      // `/insights` working without a duplicate palette entry.
      ctx.add(Command, () => command("insights", "insights", true))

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

      ctx.add(Panel, {
        id: "usage",
        region: "side",
        width: 520,
        mobile: {
          get title() {
            return ctx.t("panel.title")
          },
          order: 50,
          kind: "tab",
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
                limit={limit}
                quotaEnabled={quotaEnabled}
                quotaName={quotaName}
              />
            </Suspense>
          ) : (
            <Suspense fallback={<div data-slot="oui-loading">{ctx.t("panel.loading")}</div>}>
              <UsagePanel
                session={props.session}
                settings={settings}
                update={update}
                refresh={refresh}
                bump={bumpRefresh}
                pricing={pricing}
                maintenance={options.maintenance !== false}
                views={views}
                quotaEnabled={quotaEnabled}
                quotaName={quotaName}
              />
            </Suspense>
          ),
      })

      ctx.add(MenuItem, (): MenuItemItem => {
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

      ctx.add(MenuItem, (): MenuItemItem => {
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
    }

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
      render: (input) => (
        <UsageBadge
          view={() => badgeForMounted(input.session)}
          icon={ctx.icons.usage}
          compact={input.compact}
          panelEnabled={panelEnabled}
          open={() => openTurns(input.session)}
        />
      ),
    })
  },
})
