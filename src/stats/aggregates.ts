/**
 * The analysis layer: the reports the panel and the CLI show.
 *
 * Two shapes, chosen by measurement rather than taste:
 *
 * 1. **Aggregates in SQLite** — totals, counts, distinct values. `coverageOf`
 *    and the filter pickers never move a row into JavaScript.
 * 2. **Narrow rows plus arithmetic in JS** — percentiles, pair rules, calendar
 *    buckets. SQLite's window functions cost about 17 µs per row per report
 *    here (a sort plus a materialisation), while reading the four to twelve
 *    columns a report actually needs costs 1–4 µs per row. The percentiles and
 *    the pair comparisons are therefore computed over lean projections: on the
 *    audit's 120k-step database a whole view costs a few hundred milliseconds,
 *    and on a normal one it is instant.
 *
 * The rules are not restated here. Cache reuse, idle gaps and the noise
 * threshold come from `core.ts` — the same functions the live line uses — so
 * the panel and the line can never disagree about what a cache loss is.
 * `test/reports.test.ts` holds every report to those rules.
 */

import type { Database } from "bun:sqlite"
import { cacheDrop, stepGap, tokensPerSecond, type AssistantMessage } from "../core"
import {
  buildWhere,
  DEFAULT_TTL_HINT_MS,
  latencyStats,
  MODEL_KEY_SEPARATOR,
  modelKey,
  modelLabel,
  percentile,
  type Filters,
  type LatencyStats,
  type OtherUsageRow,
  type Range,
  type Usage,
} from "./queries"

/** The step's own clock, the expression the `steps_at` index covers. */
export const STEP_AT = "COALESCE(created_at, recorded_at)"

type Options = { range?: Range | undefined; filters?: Filters | undefined }

// ---------------------------------------------------------------------------
// Lean projections
// ---------------------------------------------------------------------------

/**
 * Turn `null` into `undefined` in place, so a row costs one object and not two.
 * Every query aliases its columns to the field names they are read through;
 * only the optional ones have to be normalized.
 */
function normalize<Row>(rows: Row[], optional: readonly string[]): Row[] {
  for (const row of rows as unknown as Array<Record<string, unknown>>) {
    for (const key of optional) if (row[key] === null) row[key] = undefined
  }
  return rows
}

function groupBy<Value, Key>(items: readonly Value[], key: (item: Value) => Key): Map<Key, Value[]> {
  const groups = new Map<Key, Value[]>()
  for (const item of items) {
    const group = key(item)
    const list = groups.get(group)
    if (list !== undefined) list.push(item)
    else groups.set(group, [item])
  }
  return groups
}

/** One recorded step, as the reports read it. */
export type StepRow = {
  messageID: string
  sessionID: string
  providerID: string | undefined
  modelID: string | undefined
  variant: string | undefined
  input: number
  cached: number
  cacheWrite: number
  output: number
  reasoning: number
  cost: number
  listCost: number
  createdAt: number | undefined
  firstTokenAt: number | undefined
  streamedAt: number | undefined
  completedAt: number | undefined
  /** `COALESCE(created_at, recorded_at)`: the ordering time of the step. */
  at: number
  /** Set on the single step loaded before the range, as a reference. */
  boundary?: boolean | undefined
}

const STEP_COLUMNS = `message_id AS messageID, session_id AS sessionID, provider_id AS providerID,
       model_id AS modelID, variant,
       COALESCE(input_tokens, 0) AS input, COALESCE(cache_read, 0) AS cached, COALESCE(cache_write, 0) AS cacheWrite,
       COALESCE(output_tokens, 0) AS output, COALESCE(reasoning_tokens, 0) AS reasoning, COALESCE(cost, 0) AS cost,
       COALESCE(list_cost, 0) AS listCost,
       created_at AS createdAt, first_token_at AS firstTokenAt, streamed_at AS streamedAt,
       completed_at AS completedAt, ${STEP_AT} AS at`

const STEP_OPTIONAL = ["providerID", "modelID", "variant", "createdAt", "firstTokenAt", "streamedAt", "completedAt"] as const

/**
 * A step as the pair reports read it. Their projection leaves the generated
 * tokens out (nothing they compute sums them), and the type says so: an
 * aggregate that reads `output` cannot be handed a pair row by mistake.
 */
export type PairRow = Omit<StepRow, "output" | "reasoning">

/** The pair reports read no generated tokens: `output` and `reasoning` stay out. */
const PAIR_COLUMNS = STEP_COLUMNS.replace("COALESCE(output_tokens, 0) AS output, COALESCE(reasoning_tokens, 0) AS reasoning, ", "")

/** The steps of the range, narrow. Ordering is only paid for where it is read. */
export function stepRows(db: Database, options?: Options): StepRow[] {
  const filter = buildWhere(options?.range, options?.filters)
  const rows = db.query(`SELECT ${STEP_COLUMNS} FROM steps ${filter.where}`).all(...filter.params) as Array<Record<string, unknown>>
  return normalize(rows, STEP_OPTIONAL) as StepRow[]
}

/**
 * The steps of the range plus, for every session with a step inside it, the one
 * step before the range: the pair reports compare a step with the one that
 * preceded it, so the first step of a range has to see it.
 *
 * The boundary is one seek per session on the `(session_id, time)` index — a
 * few milliseconds for a far wider history — never the whole history of the
 * sessions in range.
 */
export function cachePairs(db: Database, options?: Options): PairRow[] {
  const filter = buildWhere(options?.range, options?.filters)
  const rows = normalize(
    db
      .query(`SELECT ${PAIR_COLUMNS} FROM steps ${filter.where} ORDER BY session_id, ${STEP_AT}, message_id`)
      .all(...filter.params) as Array<Record<string, unknown>>,
    STEP_OPTIONAL,
  ) as PairRow[]
  const from = options?.range?.from
  if (from === undefined || rows.length === 0) return rows
  const seek = db.query(
    `SELECT ${PAIR_COLUMNS} FROM steps
      WHERE session_id = ? AND COALESCE(created_at, recorded_at) < ?
      ORDER BY COALESCE(created_at, recorded_at) DESC, message_id DESC LIMIT 1`,
  )
  for (const sessionID of new Set(rows.map((row) => row.sessionID))) {
    const boundary = seek.get(sessionID, from) as Record<string, unknown> | null
    if (boundary === null) continue
    const step = normalize([boundary], STEP_OPTIONAL)[0] as PairRow
    step.boundary = true
    rows.push(step)
  }
  rows.sort((left, right) => {
    if (left.sessionID !== right.sessionID) return left.sessionID < right.sessionID ? -1 : 1
    if (left.at !== right.at) return left.at - right.at
    return left.messageID < right.messageID ? -1 : left.messageID > right.messageID ? 1 : 0
  })
  return rows
}

/** The same step in the message shape the shared pair rules are written for. */
function message(step: PairRow): AssistantMessage {
  return {
    type: "assistant",
    id: step.messageID,
    ...(step.modelID === undefined
      ? {}
      : { model: { providerID: step.providerID ?? "", id: step.modelID, ...(step.variant === undefined ? {} : { variant: step.variant }) } }),
    tokens: { cache: { read: step.cached } },
    time: {
      ...(step.createdAt === undefined ? {} : { created: step.createdAt }),
      ...(step.streamedAt === undefined ? {} : { streamed: step.streamedAt }),
      ...(step.completedAt === undefined ? {} : { completed: step.completedAt }),
    },
  }
}

/** Consecutive steps of the same session, in order. */
function pairsOf(rows: readonly PairRow[]): Array<{ previous: PairRow; current: PairRow }> {
  const pairs: Array<{ previous: PairRow; current: PairRow }> = []
  for (let index = 1; index < rows.length; index += 1) {
    const previous = rows[index - 1]!
    const current = rows[index]!
    if (previous.sessionID !== current.sessionID) continue
    pairs.push({ previous, current })
  }
  return pairs
}

type Counted = { input: number; cached: number; cacheWrite: number; output: number; reasoning: number; cost: number; listCost: number }

/** The buckets the panel and the line agree on. */
function usageOf(steps: readonly Counted[]): Usage {
  const usage: Usage = { steps: 0, input: 0, cached: 0, cacheWrite: 0, output: 0, reasoning: 0, cost: 0, listCost: 0 }
  for (const step of steps) {
    usage.steps += 1
    usage.input += step.input
    usage.cached += step.cached
    usage.cacheWrite += step.cacheWrite
    usage.output += step.output
    usage.reasoning += step.reasoning
    usage.cost += step.cost
    usage.listCost += step.listCost
  }
  return usage
}

// ---------------------------------------------------------------------------
// Coverage
// ---------------------------------------------------------------------------

export type CoverageReport = {
  steps: number
  models: number
  /** Providers the steps ran through. A step whose provider is unknown is counted nowhere. */
  providers: number
  missingModel: number
  unsettled: number
  missingTps: number
  /**
   * Steps with a rate but no `firstToken`: their `tps` falls back to the
   * request window, and the share shows how much of `tps` is not true decode.
   */
  missingFirstToken: number
  firstAt: number | undefined
  lastAt: number | undefined
}

/**
 * What the panel cannot answer honestly: how many steps lack a model, and how
 * many never settled. A zero in the switch counts means "never switched" only
 * when this coverage is complete.
 */
export function coverageOf(db: Database, options?: Options): CoverageReport {
  const filter = buildWhere(options?.range, options?.filters)
  const row = db
    .query(
      `SELECT COUNT(*) AS steps,
              COUNT(DISTINCT CASE WHEN model_id IS NOT NULL THEN model_id || '#' || COALESCE(variant, '') END) AS models,
              COUNT(DISTINCT provider_id) AS providers,
              COALESCE(SUM(CASE WHEN model_id IS NULL THEN 1 ELSE 0 END), 0) AS missingModel,
              COALESCE(SUM(CASE WHEN completed_at IS NOT NULL OR finish IS NOT NULL THEN 0 ELSE 1 END), 0) AS unsettled,
              COALESCE(SUM(CASE WHEN (output_tokens + reasoning_tokens) > 0 AND created_at IS NOT NULL AND streamed_at IS NOT NULL AND streamed_at > created_at THEN 0 ELSE 1 END), 0) AS missingTps,
              COALESCE(SUM(CASE WHEN (output_tokens + reasoning_tokens) > 0 AND created_at IS NOT NULL AND streamed_at IS NOT NULL AND streamed_at > created_at AND first_token_at IS NULL THEN 1 ELSE 0 END), 0) AS missingFirstToken,
              MIN(${STEP_AT}) AS firstAt,
              MAX(${STEP_AT}) AS lastAt
         FROM steps ${filter.where}`,
    )
    .get(...filter.params) as {
    steps: number
    models: number
    providers: number
    missingModel: number
    unsettled: number
    missingTps: number
    missingFirstToken: number
    firstAt: number | null
    lastAt: number | null
  }
  return {
    steps: row.steps,
    models: row.models,
    providers: row.providers,
    missingModel: row.missingModel,
    unsettled: row.unsettled,
    missingTps: row.missingTps,
    missingFirstToken: row.missingFirstToken,
    firstAt: row.firstAt ?? undefined,
    lastAt: row.lastAt ?? undefined,
  }
}

// ---------------------------------------------------------------------------
// Latency
// ---------------------------------------------------------------------------

/** The steps a latency report is built from. It reads no generated tokens. */
type GroupedRow = StepRow

function groupedRows(db: Database, options?: Options): GroupedRow[] {
  const filter = buildWhere(options?.range, options?.filters)
  const rows = db.query(`SELECT ${STEP_COLUMNS} FROM steps ${filter.where}`).all(...filter.params) as Array<Record<string, unknown>>
  return normalize(rows, STEP_OPTIONAL) as StepRow[]
}

/** The measures a latency report is made of. */
function timingOf(step: StepRow): {
  wall: number | undefined
  stream: number | undefined
  ttft: number | undefined
  tps: number | undefined
  requestTps: number | undefined
} {
  // A clock adjustment can stamp a step as completed before it was created.
  // A negative wall time is not a latency; it would also drag the percentiles
  // down, so the window is clamped at zero.
  const wall =
    step.createdAt !== undefined && step.completedAt !== undefined
      ? Math.max(0, step.completedAt - step.createdAt)
      : undefined
  const stream =
    step.createdAt !== undefined && step.streamedAt !== undefined && step.streamedAt > step.createdAt ? step.streamedAt - step.createdAt : undefined
  // The first token is the start of the decode window. A step recorded before
  // the host emitted it has no TTFT, and its rate falls back to the request
  // window exactly as OpenCode does.
  const ttft =
    step.createdAt !== undefined && step.firstTokenAt !== undefined ? Math.max(0, step.firstTokenAt - step.createdAt) : undefined
  return {
    wall,
    stream,
    ttft,
    tps: tokensPerSecond(step.output + step.reasoning, step.firstTokenAt ?? step.createdAt, step.streamedAt),
    requestTps: tokensPerSecond(step.output + step.reasoning, step.createdAt, step.streamedAt),
  }
}

export type LatencyReport = {
  wall: LatencyStats
  stream: LatencyStats
  ttft: LatencyStats
  tps: LatencyStats
  requestTps: LatencyStats
}

/** The timings of the range: one read, shared by the overall report and the groups. */
export function timingRows(db: Database, options?: Options): GroupedRow[] {
  return groupedRows(db, options)
}

/** Overall wall, streaming, TTFT and throughput percentiles. */
export function latencyOf(rows: readonly StepRow[]): LatencyReport {
  const wall: number[] = []
  const stream: number[] = []
  const ttft: number[] = []
  const tps: number[] = []
  const requestTps: number[] = []
  for (const step of rows) {
    const timing = timingOf(step)
    if (timing.wall !== undefined) wall.push(timing.wall)
    if (timing.stream !== undefined) stream.push(timing.stream)
    if (timing.ttft !== undefined) ttft.push(timing.ttft)
    if (timing.tps !== undefined) tps.push(timing.tps)
    if (timing.requestTps !== undefined) requestTps.push(timing.requestTps)
  }
  return {
    wall: latencyStats(wall),
    stream: latencyStats(stream),
    ttft: latencyStats(ttft),
    tps: latencyStats(tps),
    requestTps: latencyStats(requestTps),
  }
}

export type LatencyGroupRow = {
  key: string
  label: string
  count: number
  usage: Usage
  wall: LatencyStats
  stream: LatencyStats
  ttft: LatencyStats
  tps: LatencyStats
  requestTps: LatencyStats
}

export type Dimension = "model" | "provider"

/** Wall, streaming, TTFT and throughput percentiles per group. */
export function latencyGroupsOf(rows: readonly StepRow[], by: Dimension): LatencyGroupRow[] {
  const key = (step: StepRow) => (by === "model" ? modelKey(step.modelID ?? "(unknown)", step.variant) : step.providerID ?? "(unknown)")
  const groups: LatencyGroupRow[] = []
  for (const [group, steps] of groupBy(rows, key)) {
    const wall: number[] = []
    const stream: number[] = []
    const ttft: number[] = []
    const tps: number[] = []
    const requestTps: number[] = []
    for (const step of steps) {
      const timing = timingOf(step)
      if (timing.wall !== undefined) wall.push(timing.wall)
      if (timing.stream !== undefined) stream.push(timing.stream)
      if (timing.ttft !== undefined) ttft.push(timing.ttft)
      if (timing.tps !== undefined) tps.push(timing.tps)
      if (timing.requestTps !== undefined) requestTps.push(timing.requestTps)
    }
    const { modelID, variant } = splitModelKey(group)
    groups.push({
      key: group,
      label: by === "model" ? (variant === undefined ? modelID : `${modelID} ${variant}`) : group,
      count: steps.length,
      usage: usageOf(steps),
      wall: latencyStats(wall),
      stream: latencyStats(stream),
      ttft: latencyStats(ttft),
      tps: latencyStats(tps),
      requestTps: latencyStats(requestTps),
    })
  }
  return groups.sort((left, right) => right.count - left.count || left.key.localeCompare(right.key))
}

// ---------------------------------------------------------------------------
// Cache reuse
// ---------------------------------------------------------------------------

export type CacheStats = {
  steps: number
  input: number
  cached: number
  cacheWrite: number
  /** The whole prompt the provider saw: `cached + input + cache_write`. */
  prompt: number
  /** Token-weighted reuse over the whole selection. */
  hit: number | undefined
  /** Median of the per-step reuse ratios: a few huge steps cannot hide a split pattern. */
  hitP50: number | undefined
}

const EMPTY_CACHE: CacheStats = { steps: 0, input: 0, cached: 0, cacheWrite: 0, prompt: 0, hit: undefined, hitP50: undefined }

/** Reuse of the prompt cache over a set of steps. */
function cacheStatsOfSteps(steps: readonly { input: number; cached: number; cacheWrite: number }[]): CacheStats {
  let input = 0
  let cached = 0
  let cacheWrite = 0
  const ratios: number[] = []
  for (const step of steps) {
    input += step.input
    cached += step.cached
    cacheWrite += step.cacheWrite
    const prompt = step.input + step.cached + step.cacheWrite
    if (prompt > 0) ratios.push(step.cached / prompt)
  }
  const prompt = input + cached + cacheWrite
  return { steps: steps.length, input, cached, cacheWrite, prompt, hit: prompt > 0 ? cached / prompt : undefined, hitP50: percentile(ratios, 50) }
}

/** Reuse of the prompt cache over the range, as one row. */
export function cacheStatsOf(db: Database, options?: Options): CacheStats {
  const rows = stepRows(db, options)
  return rows.length === 0 ? EMPTY_CACHE : cacheStatsOfSteps(rows)
}

export type CacheModelRow = {
  modelID: string
  variant: string | undefined
  cache: CacheStats
}

/**
 * Reuse of the prompt cache per model, most cached first, over the steps of the
 * range. A boundary step is not part of the range, so it is left out.
 */
export function cacheStatsByModel(rows: readonly PairRow[]): CacheModelRow[] {
  const out: CacheModelRow[] = []
  const inRange = rows.filter((row) => row.boundary !== true)
  for (const [, group] of groupBy(inRange, (row) => modelKey(row.modelID ?? "(unknown)", row.variant))) {
    out.push({ modelID: group[0]!.modelID ?? "(unknown)", variant: group[0]!.variant, cache: cacheStatsOfSteps(group) })
  }
  return out.sort((left, right) => right.cache.cached - left.cache.cached || left.modelID.localeCompare(right.modelID))
}

// ---------------------------------------------------------------------------
// Pairs: switches, cache survival, TTL, losses
// ---------------------------------------------------------------------------

export type SwitchRow = {
  modelID: string
  variant: string | undefined
  steps: number
  pairs: number
  /** Steps whose model, variant or provider differed from the step before. */
  changes: number
  /** Of those, the ones whose model (or variant) differed. */
  modelChanges: number
  /** Of those, the ones whose provider differed. */
  providerChanges: number
  /** Cache the changes cost: only a provider switch can forfeit a reusable cache. */
  cacheLost: number
  cacheLostEvents: number
}

export type SwitchReport = {
  rows: SwitchRow[]
  totals: { pairs: number; changes: number; cacheLost: number; cacheLostEvents: number }
}

/**
 * Switches between consecutive steps of a session, by the two dimensions that
 * decide which cache holds the work: the model (with its variant) and the
 * provider.
 *
 * A switch is not by itself a fault — it is usually the user choosing another
 * model — so the report only names a cost where one is measurable: a provider
 * switch that leaves the model intact forfeits the cache the previous provider
 * held. A model switch has no measurable cost by definition, because two models
 * never share a cache to lose.
 */
export function switchesOf(rows: readonly PairRow[]): SwitchReport {
  const perModel = new Map<string, SwitchRow>()
  const totals = { pairs: 0, changes: 0, cacheLost: 0, cacheLostEvents: 0 }

  for (const { previous, current } of pairsOf(rows)) {
    if (previous.modelID === undefined || current.modelID === undefined) continue
    const key = modelKey(current.modelID, current.variant)
    const row = perModel.get(key) ?? {
      modelID: current.modelID,
      variant: current.variant,
      steps: 0,
      pairs: 0,
      changes: 0,
      modelChanges: 0,
      providerChanges: 0,
      cacheLost: 0,
      cacheLostEvents: 0,
    }
    row.steps += 1
    row.pairs += 1
    totals.pairs += 1

    const modelChanged = key !== modelKey(previous.modelID, previous.variant)
    const providerChanged = previous.providerID !== undefined && current.providerID !== undefined && previous.providerID !== current.providerID
    if (modelChanged) row.modelChanges += 1
    if (providerChanged) row.providerChanges += 1
    if (modelChanged || providerChanged) {
      row.changes += 1
      totals.changes += 1
      // The scope is the model alone: a provider switch forfeits the cache the
      // previous provider held, and that is the cost this report names.
      const lost = cacheDrop(message(previous), message(current), "model")
      if (lost !== undefined) {
        row.cacheLost += lost
        row.cacheLostEvents += 1
        totals.cacheLost += lost
        totals.cacheLostEvents += 1
      }
    }
    perModel.set(key, row)
  }

  return {
    rows: [...perModel.values()].sort((left, right) => right.changes - left.changes || right.steps - left.steps || left.modelID.localeCompare(right.modelID)),
    totals,
  }
}

export type GapBucket = {
  label: string
  samples: number
  /** Pairs that still reused the prompt cache. */
  retained: number
  drops: number
  lostTokens: number
  retainedRatio: number | undefined
}

export type ProviderReuseRow = {
  /** The provider, or `(unknown)` when a step ran without one. */
  provider: string
  samples: number
  retained: number
  drops: number
  lostTokens: number
  retainedRatio: number | undefined
}

export type GapReport = {
  buckets: GapBucket[]
  providers: ProviderReuseRow[]
  samples: number
}

/**
 * Idle-gap buckets. The cache cliff sits in the 15–60m window, so that hour is
 * split in four: the coarse buckets would fold a TTL boundary into one row.
 */
export const GAP_BUCKETS: ReadonlyArray<readonly [string, number, number | undefined]> = [
  ["<1m", 0, 60_000],
  ["1–5m", 60_000, 5 * 60_000],
  ["5–15m", 5 * 60_000, 15 * 60_000],
  ["15–20m", 15 * 60_000, 20 * 60_000],
  ["20–30m", 20 * 60_000, 30 * 60_000],
  ["30–45m", 30 * 60_000, 45 * 60_000],
  ["45–60m", 45 * 60_000, 60 * 60_000],
  ["1–6h", 60 * 60_000, 6 * 60 * 60_000],
  [">6h", 6 * 60 * 60_000, undefined],
]

function bucketFor(gapMs: number): number {
  const index = GAP_BUCKETS.findIndex(([, from, to]) => gapMs >= from && (to === undefined || gapMs < to))
  return index === -1 ? GAP_BUCKETS.length - 1 : index
}

/**
 * How long an idle gap the prompt cache survives, per gap bucket and per
 * provider. Only pairs of the same model are comparable, which is exactly the
 * set the cache rule already uses.
 */
export function gapReportOf(rows: readonly PairRow[]): GapReport {
  const buckets: GapBucket[] = GAP_BUCKETS.map(([label]) => ({ label, samples: 0, retained: 0, drops: 0, lostTokens: 0, retainedRatio: undefined }))
  const providers = new Map<string, ProviderReuseRow>()
  let samples = 0

  for (const { previous, current } of pairsOf(rows)) {
    if (previous.modelID === undefined || current.modelID === undefined) continue
    if (modelKey(previous.modelID, previous.variant) !== modelKey(current.modelID, current.variant)) continue
    // A pair that switched provider is not a survival sample: the switch
    // tally owns that case, and a switch is not an idle gap.
    if ((previous.providerID ?? "") !== (current.providerID ?? "")) continue
    const gap = stepGap(message(previous), message(current))
    if (gap === undefined) continue
    const lost = cacheDrop(message(previous), message(current))
    const bucket = buckets[bucketFor(gap)]!
    bucket.samples += 1
    samples += 1
    if (lost === undefined) bucket.retained += 1
    else {
      bucket.drops += 1
      bucket.lostTokens += lost
    }

    const provider = current.providerID ?? previous.providerID ?? "(unknown)"
    const row = providers.get(provider) ?? { provider, samples: 0, retained: 0, drops: 0, lostTokens: 0, retainedRatio: undefined }
    row.samples += 1
    if (lost === undefined) row.retained += 1
    else {
      row.drops += 1
      row.lostTokens += lost
    }
    providers.set(provider, row)
  }

  for (const bucket of buckets) bucket.retainedRatio = bucket.samples > 0 ? bucket.retained / bucket.samples : undefined
  for (const row of providers.values()) row.retainedRatio = row.samples > 0 ? row.retained / row.samples : undefined
  return {
    buckets,
    providers: [...providers.values()].sort((left, right) => right.samples - left.samples || left.provider.localeCompare(right.provider)),
    samples,
  }
}

export type TtlEvidenceRow = {
  providerID: string
  modelID: string
  samples: number
  /** Largest idle gap that still hit the cache. */
  maxHitGapMs: number | undefined
  /** Smallest idle gap after which reuse was lost. */
  minDropGapMs: number | undefined
}

/**
 * Empirical bounds on the provider cache TTL: the longest idle gap that still
 * reused the cache, and the shortest gap that lost it. Comparing the two per
 * provider turns TTL guesses into observations.
 */
export function ttlEvidenceOf(rows: readonly PairRow[]): TtlEvidenceRow[] {
  const evidence = new Map<string, TtlEvidenceRow>()

  for (const { previous, current } of pairsOf(rows)) {
    if (previous.modelID === undefined || current.modelID === undefined) continue
    const key = `${current.providerID ?? ""}/${current.modelID}`
    const before = `${previous.providerID ?? ""}/${previous.modelID}#${previous.variant ?? ""}`
    const after = `${current.providerID ?? ""}/${current.modelID}#${current.variant ?? ""}`
    if (before !== after) continue

    const row = evidence.get(key) ?? {
      providerID: current.providerID ?? "(unknown)",
      modelID: current.modelID,
      samples: 0,
      maxHitGapMs: undefined,
      minDropGapMs: undefined,
    }
    row.samples += 1
    const gapMs = stepGap(message(previous), message(current))
    if (gapMs !== undefined) {
      const lost = cacheDrop(message(previous), message(current))
      if (lost === undefined) row.maxHitGapMs = row.maxHitGapMs === undefined ? gapMs : Math.max(row.maxHitGapMs, gapMs)
      else row.minDropGapMs = row.minDropGapMs === undefined ? gapMs : Math.min(row.minDropGapMs, gapMs)
    }
    evidence.set(key, row)
  }
  return [...evidence.values()].sort(
    (left, right) => right.samples - left.samples || `${left.providerID}/${left.modelID}`.localeCompare(`${right.providerID}/${right.modelID}`),
  )
}

export type DropReason = "compaction" | "expired" | "unknown"

export type CacheDropRow = {
  sessionID: string
  messageID: string
  providerID: string | undefined
  modelID: string | undefined
  variant: string | undefined
  at: number
  tokens: number
  gapMs: number | undefined
  prevCached: number
  reason: DropReason
}

/**
 * Cache reuse losses with a best-effort reason: a compaction in between, an
 * idle gap long enough to be provider-side expiry, or unknown.
 *
 * Compactions come from the `compactions` table: one query for the sessions in
 * play, never one per loss.
 */
export function cacheDropsOf(db: Database, rows: readonly PairRow[], options?: { ttlHintMs?: number }): CacheDropRow[] {
  const ttlHint = options?.ttlHintMs ?? DEFAULT_TTL_HINT_MS
  const losses: Array<{ previous: PairRow; current: PairRow; tokens: number; gapMs: number | undefined }> = []
  for (const { previous, current } of pairsOf(rows)) {
    // The model scope: a provider switch forfeits the cache the previous
    // provider held, which is a loss like any other.
    const tokens = cacheDrop(message(previous), message(current), "model")
    if (tokens === undefined) continue
    losses.push({ previous, current, tokens, gapMs: stepGap(message(previous), message(current)) })
  }
  if (losses.length === 0) return []

  const times = new Map<string, number[]>()
  const sessionIDs = [...new Set(losses.map((loss) => loss.current.sessionID))]
  const timeline = db
    .query(
      `SELECT session_id, at FROM compactions
        WHERE at IS NOT NULL AND session_id IN (${sessionIDs.map(() => "?").join(", ")})
        ORDER BY at`,
    )
    .all(...sessionIDs) as { session_id: string; at: number }[]
  for (const row of timeline) {
    const list = times.get(row.session_id)
    if (list !== undefined) list.push(row.at)
    else times.set(row.session_id, [row.at])
  }

  return losses
    .map((loss) => {
      const ended = loss.previous.completedAt ?? loss.previous.streamedAt ?? loss.previous.createdAt
      const compacted = (times.get(loss.current.sessionID) ?? []).some((time) => ended !== undefined && time >= ended && time <= loss.current.at)
      const reason: DropReason = compacted ? "compaction" : loss.gapMs !== undefined && loss.gapMs >= ttlHint ? "expired" : "unknown"
      return {
        sessionID: loss.current.sessionID,
        messageID: loss.current.messageID,
        providerID: loss.current.providerID,
        modelID: loss.current.modelID,
        variant: loss.current.variant,
        at: loss.current.at,
        tokens: loss.tokens,
        gapMs: loss.gapMs,
        prevCached: loss.previous.cached,
        reason,
      }
    })
    .sort((left, right) => left.at - right.at)
}

// ---------------------------------------------------------------------------
// Providers
// ---------------------------------------------------------------------------

export type ProviderSummary = {
  /** The provider, or undefined for steps recorded without one. */
  provider: string | undefined
  /** Models this provider served. */
  models: string[]
  share: number
  usage: Usage
  cache: CacheStats
  tps: number | undefined
  requestTps: number | undefined
  ttft: number | undefined
  wall: number | undefined
  firstAt: number | undefined
  lastAt: number | undefined
}

export type ProviderRow = ProviderSummary & {
  modelID: string
  variant: string | undefined
}

/** The numbers of one group of steps. */
function groupValues(steps: readonly StepRow[]): {
  cache: CacheStats
  tps: number | undefined
  requestTps: number | undefined
  ttft: number | undefined
  wall: number | undefined
} {
  const wall: number[] = []
  const tps: number[] = []
  const requestTps: number[] = []
  const ttft: number[] = []
  for (const step of steps) {
    const timing = timingOf(step)
    if (timing.wall !== undefined) wall.push(timing.wall)
    if (timing.tps !== undefined) tps.push(timing.tps)
    if (timing.requestTps !== undefined) requestTps.push(timing.requestTps)
    if (timing.ttft !== undefined) ttft.push(timing.ttft)
  }
  return {
    cache: cacheStatsOfSteps(steps),
    tps: latencyStats(tps).p50,
    requestTps: latencyStats(requestTps).p50,
    ttft: latencyStats(ttft).p50,
    wall: latencyStats(wall).p50,
  }
}

const MODEL_LIST_SEPARATOR = "\u0000"

/** Split `modelKey` back into its model and optional variant. */
function splitModelKey(key: string): { modelID: string; variant: string | undefined } {
  const separator = key.indexOf(MODEL_KEY_SEPARATOR)
  if (separator === -1) return { modelID: key, variant: undefined }
  const variant = key.slice(separator + 1)
  return { modelID: key.slice(0, separator), variant: variant === "" ? undefined : variant }
}

function providerOf(steps: readonly StepRow[], models: string): Omit<ProviderSummary, "provider"> & { provider: string | undefined } {
  const values = groupValues(steps)
  // A long-lived provider can hold a million steps. Spreading that into
  // `Math.min`/`Math.max` exceeds the call-stack argument limit, so the bounds
  // are folded instead.
  let firstAt: number | undefined
  let lastAt: number | undefined
  for (const step of steps) {
    if (firstAt === undefined || step.at < firstAt) firstAt = step.at
    if (lastAt === undefined || step.at > lastAt) lastAt = step.at
  }
  return {
    provider: steps[0]!.providerID,
    models: models.split(MODEL_LIST_SEPARATOR),
    share: 0,
    usage: usageOf(steps),
    cache: values.cache,
    tps: values.tps,
    requestTps: values.requestTps,
    ttft: values.ttft,
    wall: values.wall,
    firstAt,
    lastAt,
  }
}

const modelNames = (steps: readonly StepRow[]): string =>
  [...new Set(steps.map((step) => modelKey(step.modelID ?? "(unknown)", step.variant)))]
    .map((key) => {
      const { modelID, variant } = splitModelKey(key)
      return modelLabel(modelID, variant)
    })
    .join(MODEL_LIST_SEPARATOR)

/** One row per provider, over every model it served. */
export function providerSummaryOf(rows: readonly StepRow[]): ProviderSummary[] {
  const out: ProviderSummary[] = []
  for (const steps of groupBy(rows, (step) => step.providerID ?? "").values()) {
    const summary = providerOf(steps, modelNames(steps))
    out.push({ ...summary, share: rows.length === 0 ? 0 : steps.length / rows.length })
  }
  return out.sort((left, right) => right.usage.steps - left.usage.steps || (left.provider ?? "").localeCompare(right.provider ?? ""))
}

/** One row per model × provider: through which provider each model ran, and how much. */
export function providerBreakdownOf(rows: readonly StepRow[]): ProviderRow[] {
  const out: ProviderRow[] = []
  for (const [model, modelRows] of groupBy(rows, (step) => modelKey(step.modelID ?? "(unknown)", step.variant))) {
    for (const steps of groupBy(modelRows, (step) => step.providerID ?? "").values()) {
      const { modelID, variant } = splitModelKey(model)
      out.push({
        // One row per model, so its `models` field names that one model — in the
        // same label form the provider summary uses.
        ...providerOf(steps, modelNames(steps)),
        modelID,
        variant: variant === "" ? undefined : variant,
        share: steps.length / modelRows.length,
      })
    }
  }
  return out.sort((left, right) => right.usage.steps - left.usage.steps || right.cache.cached - left.cache.cached)
}

// ---------------------------------------------------------------------------
// Calendar periods
// ---------------------------------------------------------------------------

export type PeriodGranularity = "day" | "week" | "month"

export type PeriodRow = {
  key: string
  label: string
  /** Start of the bucket, local time. */
  at: number
  steps: number
  sessions: number
  usage: Usage
  cache: CacheStats
  /** Compaction/title money included in `usage.cost`, when the period has any. */
  otherCost?: number | undefined
}

/** ISO-8601 week number and its Monday, in local time. */
export function isoWeek(date: Date): { year: number; week: number; monday: Date } {
  const monday = new Date(date.getFullYear(), date.getMonth(), date.getDate())
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7))
  const thursday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 3)
  const firstThursday = new Date(thursday.getFullYear(), 0, 4)
  firstThursday.setDate(firstThursday.getDate() - ((firstThursday.getDay() + 6) % 7) + 3)
  const week = 1 + Math.round((thursday.getTime() - firstThursday.getTime()) / (7 * 24 * 60 * 60 * 1000))
  return { year: thursday.getFullYear(), week, monday }
}

/** Local end (exclusive) of the period that starts at `at`. */
export function periodEnd(at: number, granularity: PeriodGranularity): number {
  const date = new Date(at)
  if (granularity === "month") return new Date(date.getFullYear(), date.getMonth() + 1, 1).getTime()
  if (granularity === "week") return new Date(date.getFullYear(), date.getMonth(), date.getDate() + 7).getTime()
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1).getTime()
}

/** Key, label and local start of the period `at` falls in. */
export function periodStart(at: number, granularity: PeriodGranularity): { key: string; label: string; start: number } {
  const date = new Date(at)
  const pad = (value: number) => String(value).padStart(2, "0")
  if (granularity === "month") {
    const start = new Date(date.getFullYear(), date.getMonth(), 1)
    return { key: `${start.getFullYear()}-${pad(start.getMonth() + 1)}`, label: `${start.getFullYear()}-${pad(start.getMonth() + 1)}`, start: start.getTime() }
  }
  if (granularity === "week") {
    const { year, week, monday } = isoWeek(date)
    return { key: `${year}-W${pad(week)}`, label: `${year}-W${pad(week)}`, start: monday.getTime() }
  }
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate())
  const key = `${start.getFullYear()}-${pad(start.getMonth() + 1)}-${pad(start.getDate())}`
  return { key, label: key, start: start.getTime() }
}

/**
 * Totals per local calendar day, week or month, oldest first.
 *
 * `otherRows` are the host's non-step usage records (compaction and title
 * generations). Their cost is added to the bucket they fall in, because the
 * session's own total includes it; the token buckets stay step-based.
 */
export function periodsOf(
  rows: readonly StepRow[],
  granularity: PeriodGranularity,
  otherRows: readonly OtherUsageRow[] = [],
): PeriodRow[] {
  const byKey = new Map<string, PeriodRow>()
  for (const [key, steps] of groupBy(rows, (step) => periodStart(step.at, granularity).key)) {
    const period = periodStart(steps[0]!.at, granularity)
    byKey.set(key, {
      key,
      label: period.label,
      at: period.start,
      steps: steps.length,
      sessions: new Set(steps.map((step) => step.sessionID)).size,
      usage: usageOf(steps),
      cache: cacheStatsOfSteps(steps),
    })
  }
  for (const [key, group] of groupBy(otherRows, (row) => periodStart(row.at, granularity).key)) {
    const cost = group.reduce((sum, row) => sum + row.cost, 0)
    const existing = byKey.get(key)
    if (existing !== undefined) {
      existing.usage.cost += cost
      existing.otherCost = (existing.otherCost ?? 0) + cost
      continue
    }
    // A period with a compaction or title but no assistant step still has a
    // cost and a session: it must not disappear from the calendar.
    const period = periodStart(group[0]!.at, granularity)
    byKey.set(key, {
      key,
      label: period.label,
      at: period.start,
      steps: 0,
      sessions: new Set(group.map((row) => row.sessionID)).size,
      usage: { ...usageOf([]), cost },
      cache: cacheStatsOfSteps([]),
      otherCost: cost,
    })
  }
  return [...byKey.values()].sort((left, right) => left.at - right.at)
}
