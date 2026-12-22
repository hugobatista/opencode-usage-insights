/**
 * Shared data shapes for the usage views.
 *
 * These live inside the GUI manifest folder because the Desktop GUI imports the
 * formatters and contracts that use them, while the server and TUI share the
 * same declarations. They are structural, plain TypeScript types with no host
 * imports.
 */

export type Range = {
  from?: number | undefined
  to?: number | undefined
}

export type Usage = {
  steps: number
  input: number
  cached: number
  cacheWrite: number
  output: number
  reasoning: number
  cost: number
  /** List-price estimate for steps the host reported as costing nothing. */
  listCost: number
}

export type Overview = Usage & {
  sessions: number
  prompts: number
  /** Compaction/title money included in `cost`, when the range has any. */
  otherCost?: number | undefined
  firstAt: number | undefined
  lastAt: number | undefined
  cacheHitRatio: number | undefined
  /** Output-plus-reasoning tokens per second over the decode window. */
  tps: number | undefined
  /** The same tokens over the request window (`created → streamed`). */
  requestTps: number | undefined
  /** Median milliseconds from request dispatch to the first streamed token. */
  ttft: number | undefined
}

export type ProviderUsage = Usage & {
  providerID: string
  firstAt: number | undefined
  lastAt: number | undefined
}

export type ModelUsage = {
  modelID: string
  variant: string | undefined
  providers: ProviderUsage[]
  totals: Usage
}

export type LatencyStats = {
  count: number
  p50: number | undefined
  p90: number | undefined
  p99: number | undefined
}

export type LatencyReport = {
  /** Milliseconds from request to completed response. */
  wall: LatencyStats
  /** Milliseconds from request to the last streamed chunk (the streaming window). */
  stream: LatencyStats
  /** Milliseconds from request dispatch to the first streamed token. */
  ttft: LatencyStats
  /** Output-plus-reasoning tokens per second over the decode window. */
  tps: LatencyStats
  /** Output-plus-reasoning tokens per second over the request window (includes TTFT). */
  requestTps: LatencyStats
}

export type SessionUsage = Usage & {
  sessionID: string
  parentID: string | undefined
  title: string | undefined
  directory: string | undefined
  providers: string[]
  models: string[]
  prompts: number
  /** Compaction/title money included in `cost`, when the session has any. */
  otherCost?: number | undefined
  firstAt: number | undefined
  lastAt: number | undefined
  cacheHitRatio: number | undefined
}

export type TurnDrop = {
  messageID: string
  tokens: number
  gapMs: number | undefined
}

export type TurnUsage = {
  sessionID: string
  /** Creation time of the prompt that opened the turn, when it was recorded. */
  promptAt: number | undefined
  endAt: number | undefined
  /** Wall time of the turn's execution. */
  durationMs: number | undefined
  /** Time between the previous finished turn's prompt and this turn's prompt. */
  promptGapMs: number | undefined
  providerID: string | undefined
  modelID: string | undefined
  variant: string | undefined
  providerChanged: boolean
  modelChanged: boolean
  steps: number
  /** Raw buckets of the last step: the prompt the turn ended with. */
  latest: Usage
  /** Raw buckets summed over every step of the turn. */
  totals: Usage
  drops: TurnDrop[]
  /** Finish reason of the turn's last step. */
  finish: string | undefined
  tps: number | undefined
  requestTps: number | undefined
  ttft: number | undefined
}

export type FilterOption = { value: string; steps: number }

export type CoverageReport = {
  steps: number
  models: number
  /** Providers the steps ran through. A step whose provider is unknown is counted nowhere. */
  providers: number
  missingModel: number
  /** Steps with no provider id; excluded from `providers`. */
  missingProvider: number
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

export type TtlEvidenceRow = {
  providerID: string
  modelID: string
  samples: number
  /** Largest idle gap that still hit the cache. */
  maxHitGapMs: number | undefined
  /** Smallest idle gap after which reuse was lost. */
  minDropGapMs: number | undefined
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

export type TableSize = {
  name: string
  rows: number
}

export type DbInfo = {
  path: string
  /** Size of the database file, in bytes. */
  bytes: number
  /** Size of the write-ahead log, when one exists. */
  walBytes: number | undefined
  schemaVersion: number
  tables: TableSize[]
  /** Oldest and newest recorded step, the window the views can answer for. */
  firstAt: number | undefined
  lastAt: number | undefined
  /** Steps a prune at each cutoff would remove, for the panel to offer choices. */
  removable: Array<{ days: number; steps: number }>
  /** Steps at $0 with a model identity and no list-price estimate yet. */
  unpriced: number
}

export type PruneResult = {
  steps: number
  prompts: number
  compactions: number
  /** Compaction/title usage records deleted with the steps they belong to. */
  usage: number
  /** Context items deleted with the period. */
  contextItems: number
}

export type WipeResult = PruneResult & {
  /** Session headings, which a wipe removes with the history they describe. */
  sessions: number
}

export type BackfillResult = {
  /** Steps that matched the `cost = 0 AND list_cost IS NULL` condition. */
  candidates: number
  /** Steps a price was known for and written. */
  updated: number
}

export type AgentUsage = {
  agent: string
  usage: Usage
  sessions: number
  firstAt: number | undefined
  lastAt: number | undefined
}

export type ConversationUsage = {
  rootID: string
  title: string
  directory: string
  sessions: number
  subagents: number
  agents: string[]
  usage: Usage
  firstAt: number | undefined
  lastAt: number | undefined
  spanMs: number
}

export type ContextStats = {
  steps: number
  maxContext: number
  meanContext: number
  stepsOver300k: number
}

export type StartCostRow = { agent: string; median: number; samples: number }

export type SourceRow = { key: string; count: number; growth: number; downstream: number }
export type SourceAttribution = { rows: SourceRow[]; truncated: boolean }

export type Recommendation = {
  rule: string
  percent: number
  figure: string
  advice: string
  setting?: string | undefined
}
