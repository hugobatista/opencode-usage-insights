import type { Database } from "bun:sqlite"
import { basename } from "node:path"
import { clampPanelWidth, clampTurnsLimit, MAX_HISTORY_WIDTH } from "../gui/lib/limits"
import { buildPanel, buildPanelView, type PanelRequest } from "./panel-build"
import { sessionInsightsView } from "../gui/lib/view-build"
import { cleanNativeView } from "../gui/lib/view-model"
import {
  defaultSort,
  sessionSummaryLines,
  turnsChartLines,
  turnHistoryLines,
  sanitizePanelSettings,
  type LineFormatOptions,
  type UsagePanelSettings,
} from "../gui/lib/panel-data"
import { costOf, type PriceTable } from "../gui/lib/pricing"
import { openStatsDbWrite } from "./stats/db"
import { backfillFromHost, resolveHostDbPath } from "./stats/host-backfill"
import { fixedContextSamples, fixedContextSessionSample, sourceAttribution } from "./stats/insights"
import { contextCategoryOfSource, type ContextGrowthRow } from "../gui/lib/fixed-context"
import {
  backfillListCost,
  dbInfo,
  pruneOlderThan,
  vacuum,
  wipeAll,
  type BackfillResult,
  type DbInfo,
  type PruneResult,
  type WipeResult,
} from "./stats/maintenance"
import { filterOptions, overview, sessionTotalsOf, turns, type Filters } from "./stats/queries"
import { rangeFor } from "../gui/lib/panel-data"
import type {
  BackfillInput,
  FiltersOutput,
  HostBackfillOutput,
  PanelInput,
  PanelOutput,
  PruneInput,
  SessionTotalsInput,
  SessionTotalsOutput,
  SessionInsightsInput,
  SessionInsightsOutput,
  VacuumInput,
  VacuumOutput,
  WipeInput,
} from "./rpc"

/**
 * The database-facing half of the plugin. It runs on the server (in-process as
 * a fallback, or inside `stats-worker`) and is the only code that reads or
 * writes the SQLite file for the panel, sidebar and maintenance actions. The
 * TUI and the desktop GUI only see the validated RPC surface.
 */

const DAY = 24 * 60 * 60 * 1000
const MAX_DAYS = 3650

export type ServiceErrorCode = "busy" | "unavailable" | "disabled" | "invalid"

export class ServiceError extends Error {
  readonly code: ServiceErrorCode

  constructor(code: ServiceErrorCode, message: string) {
    super(message)
    this.name = "ServiceError"
    this.code = code
  }
}

export type ServiceOptions = {
  /** Database file path, for maintenance and for the `db` view. */
  path: string
  /** `false` hides list-price estimates and disables the backfill. */
  pricing: boolean
  /** `false` exposes read methods only. */
  maintenance: boolean
  /** `false` returns a redacted path instead of the absolute one. */
  exposePaths: boolean
  /** Formatting options shared by the panel and the turn history. */
  format: LineFormatOptions
  /** Server-side catalog for the historical backfill. */
  priceTable?: (() => PriceTable | undefined) | undefined
  /** Environment used to locate OpenCode's database for the host backfill. */
  env?: Record<string, string | undefined> | undefined
  /** Explicit host database path (tests or non-standard installs). */
  hostDbPath?: string | undefined
}

export type Service = ReturnType<typeof createService>

function clamp(value: number, minimum: number, maximum: number): number {
  if (!Number.isFinite(value)) return minimum
  return Math.min(maximum, Math.max(minimum, Math.round(value)))
}

/** The `session` range starts when the session was created, not when a step ran. */
function sessionStart(db: Database, sessionID: string): number | undefined {
  const session = db.query("SELECT started_at AS at FROM sessions WHERE session_id = ?").get(sessionID) as
    | { at: number | null }
    | null
  if (session?.at !== null && session?.at !== undefined) return session.at
  const step = db
    .query("SELECT MIN(COALESCE(created_at, recorded_at)) AS at FROM steps WHERE session_id = ?")
    .get(sessionID) as { at: number | null } | null
  return step?.at ?? undefined
}

function redact(info: DbInfo, exposePaths: boolean): DbInfo {
  if (exposePaths) return info
  return { ...info, path: basename(info.path) }
}

function filtersOf(settings: UsagePanelSettings): Filters {
  return {
    ...(settings.modelID !== "" ? { modelID: settings.modelID } : {}),
    ...(settings.providerID !== "" ? { provider: settings.providerID } : {}),
  }
}

function writeDb<T>(path: string, run: (db: Database) => T): T {
  let db: Database | undefined
  try {
    db = openStatsDbWrite(path)
    return run(db)
  } catch (error) {
    if (error instanceof ServiceError) throw error
    throw new ServiceError("busy", "the database is busy; try again in a moment")
  } finally {
    db?.close()
  }
}

export function createService(db: () => Database, options: ServiceOptions) {
  const settingsOf = (input: PanelInput): UsagePanelSettings => sanitizePanelSettings(input.settings)

  function infoOf(): DbInfo {
    return redact(dbInfo(db(), options.path), options.exposePaths)
  }

  function panel(input: PanelInput): PanelOutput {
    const settings = settingsOf(input)
    const database = settings.view === "db" ? infoOf() : undefined
    const width = clampPanelWidth(input.width)
    const filters = filtersOf(settings)
    const now = Date.now()
    const sessionStartAt = sessionStart(db(), input.sessionID)
    const request: PanelRequest = {
      db: db(),
      view: settings.view,
      range: settings.range,
      filters,
      granularity: settings.granularity,
      turnsScope: settings.turnsScope,
      sort: settings.sort === "" ? defaultSort(settings.view) : settings.sort,
      sortDesc: settings.sortDesc,
      sessionID: input.sessionID,
      sessionStart: sessionStartAt,
      now,
      format: { ...options.format, estimates: options.pricing },
      estimates: options.pricing,
      dimension: settings.dimension,
      ...(input.detail !== undefined ? { detail: input.detail } : {}),
      ...(database !== undefined ? { database } : {}),
      busy: input.busy === true,
      maintenance: options.maintenance,
      width,
    }
    const tokensRange = rangeFor(settings.range, now, sessionStartAt)
    const tokensSession = settings.range === "session" && input.sessionID !== "" ? input.sessionID : undefined
    const tokensFilter = tokensSession === undefined ? undefined : { sessionID: tokensSession }
    const fixedContextSteps =
      settings.view === "tokens" ? overview(db(), tokensRange, tokensFilter).steps : undefined
    const fixedContext =
      settings.view === "tokens"
        ? fixedContextSamples(db(), tokensRange, tokensSession, tokensSession === undefined ? input.sessionID : undefined)
        : undefined
    const fixedContextSession =
      settings.view === "tokens" && input.sessionID !== "" ? fixedContextSessionSample(db(), input.sessionID) : undefined
    let contextGrowth: ContextGrowthRow[] | undefined
    let contextGrowthTruncated: boolean | undefined
    if (settings.view === "tokens") {
      const attribution = sourceAttribution(db(), tokensRange, tokensFilter)
      const grouped = new Map<string, ContextGrowthRow>()
      for (const row of attribution.rows) {
        const category = contextCategoryOfSource(row.key)
        const current = grouped.get(category)
        if (current === undefined) {
          grouped.set(category, { category, count: row.count, entered: row.growth, reread: row.downstream })
        } else {
          current.count += row.count
          current.entered += row.growth
          current.reread += row.downstream
        }
      }
      contextGrowth = [...grouped.values()].sort((left, right) => right.reread - left.reread)
      contextGrowthTruncated = attribution.truncated
    }
    const built = input.native === true ? buildPanelView(request) : undefined
    return {
      lines: built?.lines ?? buildPanel(request),
      ...(built !== undefined ? { view: built.view } : {}),
      ...(database !== undefined ? { database } : {}),
      ...(fixedContext !== undefined ? { fixedContext } : {}),
      ...(fixedContextSteps !== undefined ? { fixedContextSteps } : {}),
      ...(fixedContextSession !== undefined ? { fixedContextSession } : {}),
      ...(contextGrowth !== undefined ? { contextGrowth } : {}),
      ...(contextGrowthTruncated !== undefined ? { contextGrowthTruncated } : {}),
    }
  }

  function sessionInsights(input: SessionInsightsInput): SessionInsightsOutput {
    const handle = db()
    const width = clamp(input.width, 20, MAX_HISTORY_WIDTH)
    const limit = clampTurnsLimit(input.limit)
    const rows = turns(handle, { sessionID: input.sessionID, limit })
    const chart = turnsChartLines(rows, width)
    const usage = overview(handle, undefined, { sessionID: input.sessionID })
    const summary = [
      ...sessionSummaryLines(usage, width, options.pricing, rows),
      ...(chart[0]?.text === "" ? chart.slice(1) : chart),
    ]
    const history = turnHistoryLines(rows, {
      ...options.format,
      estimates: options.pricing,
      budget: width,
    })
    return {
      summary,
      history,
      ...(input.native === true
        ? {
            view: cleanNativeView(
              sessionInsightsView(usage, rows, { ...options.format, estimates: options.pricing }),
            ),
          }
        : {}),
    }
  }

  function sessionTotals(input: SessionTotalsInput): SessionTotalsOutput {
    return sessionTotalsOf(db(), input.sessionID)
  }

  function filters(): FiltersOutput {
    return filterOptions(db())
  }

  function requireMaintenance(): void {
    if (!options.maintenance) throw new ServiceError("disabled", "database maintenance is disabled")
  }

  function requireConfirm(confirm: boolean | undefined): void {
    if (confirm !== true) throw new ServiceError("invalid", "confirmation is required")
  }

  function prune(input: PruneInput): PruneResult {
    requireMaintenance()
    requireConfirm(input.confirm)
    const days = clamp(input.days, 1, MAX_DAYS)
    return writeDb(options.path, (handle) => pruneOlderThan(handle, Date.now() - days * DAY))
  }

  function wipe(input: WipeInput): WipeResult {
    requireMaintenance()
    requireConfirm(input.confirm)
    return writeDb(options.path, (handle) => wipeAll(handle))
  }

  function compact(input: VacuumInput): VacuumOutput {
    requireMaintenance()
    requireConfirm(input.confirm)
    return writeDb(options.path, (handle) => vacuum(handle, options.path))
  }

  function backfill(input: BackfillInput, table?: PriceTable | undefined): BackfillResult {
    if (!options.pricing) throw new ServiceError("disabled", "list-price estimates are turned off")
    requireMaintenance()
    requireConfirm(input.confirm)
    const prices = table ?? options.priceTable?.()
    if (prices === undefined) throw new ServiceError("unavailable", "the model catalog is unavailable")
    return writeDb(options.path, (handle) => backfillListCost(handle, (ref, tokens) => costOf(prices, ref, tokens)))
  }

  function backfillHost(input: { confirm: true }): HostBackfillOutput {
    requireMaintenance()
    requireConfirm(input.confirm)
    const hostPath = options.hostDbPath ?? resolveHostDbPath(options.env ?? process.env)
    if (hostPath === undefined) throw new ServiceError("unavailable", "OpenCode database not found")
    let handle: Database | undefined
    try {
      handle = openStatsDbWrite(options.path)
      return backfillFromHost(handle, hostPath)
    } catch (error) {
      if (error instanceof ServiceError) throw error
      throw new ServiceError("unavailable", error instanceof Error ? error.message : String(error))
    } finally {
      handle?.close()
    }
  }

  return {
    panel,
    sessionInsights,
    sessionTotals,
    filters,
    dbInfo: infoOf,
    prune,
    wipe,
    compact,
    backfill,
    backfillHost,
  }
}
