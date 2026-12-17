import { Plugin } from "@opencode/plugin"
import type { Database } from "bun:sqlite"
import { UsageInsightsDebugRpc } from "./debug-rpc"
import { clearDebug, debugPath, debugSize, writeDebug } from "./debug"
import type { LineFormatOptions } from "./panel-data"
import { UsageInsights, type BackfillInput, type PanelInput, type PruneInput, type SessionTotalsInput, type TurnsInput, type VacuumInput, type WipeInput } from "./rpc"
import { UsageInsightsSettings } from "./settings-rpc"
import { costOf, priceTable, type PriceFn, type PriceTable } from "./pricing"
import { createRecorder, type RecorderEvent } from "./recorder"
import { createService, ServiceError, type ServiceOptions } from "./service"
import {
  defaultUsageSettings,
  mergeUsageSettings,
  sanitizeUsageSettings,
  serverPolicy,
  SETTINGS_STORAGE_KEY,
  type ServerPolicy,
  type UsageSettings,
  type UsageSettingsEnvelope,
  type UsageSettingsPatch,
} from "./settings"
import { openStatsDb } from "./stats/db"
import { resolveDbPath } from "./stats/paths"
import { StatsClient, StatsError, type StatsMethod } from "./stats-client"

/**
 * Server-side recorder. Subscribes to the session event stream and persists
 * every assistant step, prompt and lifecycle event into the stats database.
 *
 * The same setup also serves the usage RPC and the shared settings RPC. The
 * settings live in the server's plugin KV, not in `opencode.json(c)`: the TUI
 * and the Desktop edit the same object through the SDK and receive every
 * change live. A database that cannot open no longer prevents the settings
 * from being read or corrected.
 *
 * Everything the recorder stores comes from the event stream — the provider
 * and model a step ran as, the tokens and the timing. The plugin is
 * observational: it never rewrites prompts, requests or responses, registers
 * no hook on the request path, and a failure inside the recorder is swallowed
 * so a session can never be interrupted by its own telemetry.
 */

/** How long a loaded catalog is trusted before a background refresh. */
const PRICE_TTL_MS = 5 * 60 * 1000
/** Retry delay after a failed catalog load. */
const PRICE_RETRY_MS = 30 * 1000

/** Events whose write can change a panel or a turn history. */
const RECORDED_EVENTS = new Set([
  "session.created",
  // `session.renamed` and `session.moved` write the session row;
  // `session.updated` is not a recorder write.
  "session.renamed",
  "session.moved",
  "session.inbox.enqueued",
  "session.step.ended",
  "session.step.failed",
  "session.usage.recorded",
  "session.compaction.ended",
  "session.synthetic",
  "session.tool.success",
  "session.tool.failed",
  "session.skill.activated",
])

/**
 * Catalog prices for the recorder, loaded from the host and refreshed in the
 * background. The recorder never waits for the catalog: until it lands, steps
 * are recorded exactly as before and the maintenance action can fill them in.
 */
function createPriceSource(ctx: { model: { list: () => Promise<unknown> } }): {
  price: PriceFn
  table: () => PriceTable | undefined
  refresh: (force?: boolean) => void
} {
  let table: PriceTable | undefined
  let refreshing = false
  let lastAttempt = 0

  function refresh(force = false): void {
    if (refreshing) return
    const now = Date.now()
    const wait = table === undefined ? PRICE_RETRY_MS : PRICE_TTL_MS
    if (!force && now - lastAttempt < wait) return
    lastAttempt = now
    refreshing = true
    void (async () => {
      try {
        const payload = (await ctx.model.list()) as { data?: unknown } | unknown
        const models = Array.isArray(payload) ? payload : (payload as { data?: unknown } | null | undefined)?.data
        // An empty list is not a catalog: keep the previous table and retry.
        if (Array.isArray(models) && models.length > 0) table = priceTable(models as never)
      } catch {
        // A catalog that cannot be read keeps the previous table: recording is
        // more important than the estimate.
      } finally {
        refreshing = false
      }
    })()
  }

  return {
    price: (ref, tokens) => {
      refresh()
      return table === undefined ? undefined : costOf(table, ref, tokens)
    },
    table: () => table,
    refresh,
  }
}

function tryOpen(path: string): Database | undefined {
  try {
    return openStatsDb(path)
  } catch {
    return undefined
  }
}

type ErrorContext = {
  error: (type: "busy" | "unavailable" | "disabled" | "invalid", message: string) => unknown
}

function rpcFailure(context: ErrorContext, error: unknown): unknown {
  if (error instanceof StatsError || error instanceof ServiceError) return context.error(error.code, error.message)
  return context.error("unavailable", "the usage database is unavailable")
}

function serviceOptionsFor(settings: UsageSettings, policy: ServerPolicy): Omit<ServiceOptions, "path" | "priceTable"> {
  return {
    pricing: settings.pricing,
    maintenance: policy.maintenance,
    exposePaths: policy.exposePaths,
    capture: settings.enabled && settings.capture,
    format: {
      labels: settings.labels,
      fields: settings.fields,
      turnTotals: settings.turnTotals,
      estimates: settings.pricing,
    } satisfies LineFormatOptions,
  }
}

export default Plugin.define({
  id: "usage-insights",
  async setup(ctx) {
    function warnLog(message: string): void {
      writeDebug("warn", message)
      console.warn(`[usage-insights] ${message}`)
    }

    // The old entry accepted an options object in `opencode.json(c)`. It is no
    // longer read; keep the warning so a stale configuration is not silent.
    if (Object.keys(ctx.options ?? {}).length > 0) {
      warnLog("plugin options in opencode.json(c) are no longer read; edit the settings in the TUI or Desktop instead")
    }

    const policy = serverPolicy()
    const path = resolveDbPath()
    const stored = await ctx.storage.get(SETTINGS_STORAGE_KEY).catch(() => {
      warnLog("could not read the shared settings; using the defaults")
      return undefined
    })
    let settings = sanitizeUsageSettings(stored)

    function debugLog(message: string, details?: Record<string, unknown>): void {
      if (!settings.debug) return
      let text: string | undefined
      if (details !== undefined) {
        try {
          text = JSON.stringify(details)
        } catch {
          text = "[unserializable details]"
        }
      }
      writeDebug("debug", message, text)
    }

    const source = createPriceSource(ctx)
    if (settings.enabled && settings.pricing) source.refresh(true)

    let runtime: { db: Database; stats: StatsClient; recorder: ReturnType<typeof createRecorder> } | undefined
    let serviceOptions = serviceOptionsFor(settings, policy)
    let nextOpenAttempt = 0

    /**
     * Open the database lazily and retry after a failure: a path that appears
     * later, or a file that was briefly locked at startup, should not require
     * a server restart. The recorder runs only while the database is open; the
     * event stream itself stays alive so a late open starts recording at once.
     */
    function ensureRuntime(): typeof runtime {
      if (runtime !== undefined) return runtime
      const now = Date.now()
      if (now < nextOpenAttempt) return undefined
      const db = tryOpen(path)
      if (db === undefined) {
        // A panel that is open while the database is unavailable must not
        // hammer the filesystem on every rebuild.
        nextOpenAttempt = now + 5000
        return undefined
      }
      try {
        db.exec("PRAGMA busy_timeout = 1000")
      } catch {
        // A database that cannot take the pragma is still usable.
      }
      const stats = new StatsClient({
        dbPath: path,
        options: serviceOptions,
        priceTable: () => source.table(),
        fallback: () =>
          createService(() => db, {
            ...serviceOptions,
            path,
            priceTable: () => source.table(),
          }),
        log: (message) => warnLog(message),
      })
      const recorder = createRecorder(db, {
        price: (ref, tokens) => (settings.pricing ? source.price(ref, tokens) : undefined),
      })
      runtime = { db, stats, recorder }
      return runtime
    }

    function applySettings(next: UsageSettings): void {
      const previous = settings
      settings = next
      // The line's price table is shared; a newly enabled estimate needs a
      // fresh catalog, while disabling only stops new list prices.
      if (next.enabled && next.pricing && !previous.pricing) source.refresh(true)

      // Client-only settings (panel, sidebar, quota, its label) do not change
      // what the worker computes. Restarting it for them would reject reads
      // that are in flight for no reason.
      const serverChanged =
        previous.pricing !== next.pricing ||
        previous.turnTotals !== next.turnTotals ||
        previous.capture !== next.capture ||
        previous.enabled !== next.enabled ||
        JSON.stringify(previous.fields) !== JSON.stringify(next.fields) ||
        JSON.stringify(previous.labels) !== JSON.stringify(next.labels)
      if (!serverChanged) return
      serviceOptions = serviceOptionsFor(settings, policy)
      runtime?.stats.reconfigure(serviceOptions)
    }

    const envelope = (): UsageSettingsEnvelope => ({ settings, policy })

    // The settings registration is needed to emit, but the handlers are built
    // before it exists. Calls cannot arrive until register resolves, so a late
    // binding is safe.
    let notifySettings: ((next: UsageSettingsEnvelope) => Promise<void>) | undefined
    const settingsRegistration = await ctx.rpc.register(UsageInsightsSettings, {
      get: async () => envelope(),
      set: async (input) => {
        const next = mergeUsageSettings(settings, (input as { patch: UsageSettingsPatch }).patch)
        await ctx.storage.set(SETTINGS_STORAGE_KEY, next as never)
        applySettings(next)
        debugLog("settings saved", { pricing: next.pricing, panel: next.panel, sidebar: next.sidebar, debug: next.debug })
        const saved = envelope()
        // The value is stored and applied; a failed fan-out must not report
        // the save as failed, or the client would revert to the old value.
        await notifySettings?.(saved).catch(() => {})
        return saved
      },
      reset: async () => {
        debugLog("settings reset")
        await ctx.storage.remove(SETTINGS_STORAGE_KEY)
        applySettings(defaultUsageSettings())
        const saved = envelope()
        await notifySettings?.(saved).catch(() => {})
        return saved
      },
    })
    notifySettings = (next) => settingsRegistration.events.emit("updated", next)

    await ctx.rpc.register(UsageInsightsDebugRpc, {
      info: async () => ({ path: debugPath(), bytes: debugSize() }),
      write: async (input) => {
        const value = input as { level?: unknown; message?: unknown; details?: unknown }
        if (value.level === "debug" || value.level === "warn" || value.level === "error") {
          if (typeof value.message === "string") {
            writeDebug(value.level, value.message, typeof value.details === "string" ? value.details : undefined)
          }
        }
        return {}
      },
      clear: async () => {
        clearDebug()
        return {}
      },
    })

    async function request<T>(method: StatsMethod, input: unknown, context: ErrorContext): Promise<T | unknown> {
      const current = ensureRuntime()
      if (current === undefined) return context.error("unavailable", "the usage database is unavailable")
      try {
        return await current.stats.request<T>(method, input)
      } catch (error) {
        return rpcFailure(context, error)
      }
    }

    const dataRegistration = await ctx.rpc
      .register(UsageInsights, {
        panel: (input, context) => request("panel", input as PanelInput, context),
        turns: (input, context) => request("turns", input as TurnsInput, context),
        sessionTotals: (input, context) => request("sessionTotals", input as SessionTotalsInput, context),
        filters: (_input, context) => request("filters", {}, context),
        dbInfo: (_input, context) => request("dbInfo", {}, context),
        prune: (input, context) => request("prune", input as PruneInput, context),
        wipe: (input, context) => request("wipe", input as WipeInput, context),
        vacuum: (input, context) => request("vacuum", input as VacuumInput, context),
        backfill: (input, context) => request("backfill", input as BackfillInput, context),
        recordStanding: (input, context) => request("recordStanding", input, context),
        backfillHost: (input, context) => request("backfillHost", input, context),
      })
      .catch(async (error: unknown) => {
        await settingsRegistration.dispose().catch(() => {})
        runtime?.stats.stop()
        runtime?.db.close()
        throw error
      })

    // Open the database at startup so the recorder follows the event stream
    // from the first session. A failure is retried by the next data request.
    ensureRuntime()

    const abort = new AbortController()
    const stream = (async () => {
      try {
        for await (const event of ctx.event.subscribe({ signal: abort.signal })) {
          try {
            // The event carries no model details: a catalog refresh is the only
            // way to pick up a price change.
            if (event.type === "model.updated" && settings.enabled && settings.pricing) source.refresh(true)
            if (settings.enabled && settings.capture) {
              runtime?.recorder.handleEvent(event as RecorderEvent)
              if (RECORDED_EVENTS.has(event.type)) {
                const data = (event as { data?: { sessionID?: unknown } }).data
                const sessionID = typeof data?.sessionID === "string" ? data.sessionID : undefined
                void dataRegistration.events
                  .emit("recorded", { at: Date.now(), ...(sessionID !== undefined ? { sessionID } : {}) })
                  .catch(() => {})
              }
            }
          } catch {
            // A malformed event must never break the stream.
          }
        }
      } catch {
        // Subscription closed (shutdown or transport error): nothing to do.
      }
    })()

    return async () => {
      abort.abort()
      await Promise.allSettled([dataRegistration.dispose(), settingsRegistration.dispose()])
      await stream
      runtime?.stats.stop()
      runtime?.db.close()
    }
  },
})
