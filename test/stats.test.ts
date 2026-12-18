import { Database } from "bun:sqlite"
import { describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import {
  SCHEMA_VERSION,
  exportNdjson,
  importNdjson,
  openStatsDb,
  recordCompaction,
  recordPrompt,
  recordStep,
  recordUsage,
  upsertSession,
  type StepRecord,
} from "../server/stats/db"
import {
  cacheDropsOf,
  cachePairs,
  latencyOf,
  periodEnd,
  periodStart,
  periodsOf,
  stepRows,
  ttlEvidenceOf,
} from "../server/stats/aggregates"
import {
  cacheHitRatio,
  filterOptions,
  modelKey,
  models,
  otherUsageRows,
  overview,
  percentile,
  sessionTotalsOf,
  sessionUsageOf,
  sessions,
  timeline,
  turns,
  type Range,
} from "../server/stats/queries"

function freshDb(): Database {
  return openStatsDb(":memory:")
}

const s1Steps: StepRecord[] = [
  {
    messageID: "a1",
    sessionID: "s1",
    providerID: "opencode",
    modelID: "m1",
    createdAt: 1_000_000,
    streamedAt: 1_000_300,
    completedAt: 1_001_200,
    cacheRead: 100_000,
    cacheWrite: 1_200,
    input: 500,
    output: 200,
    cost: 0.01,
    finish: "stop",
  },
  { messageID: "a2", sessionID: "s1", providerID: "opencode", modelID: "m1", createdAt: 1_010_000, streamedAt: 1_010_200, completedAt: 1_011_000, cacheRead: 99_000, input: 300, output: 100, cost: 0.005 },
  { messageID: "a3", sessionID: "s1", providerID: "opencode", modelID: "m1", createdAt: 2_000_000, streamedAt: 2_000_400, completedAt: 2_001_000, cacheRead: 50_000, input: 400, output: 150, cost: 0.006 },
  { messageID: "a4", sessionID: "s1", providerID: "opencode", modelID: "m1", createdAt: 2_600_000, streamedAt: 2_600_200, completedAt: 2_610_000, cacheRead: 0, input: 1_000, output: 800, reasoning: 100, cost: 0.02 },
]

const s2Steps: StepRecord[] = [
  { messageID: "b1", sessionID: "s2", providerID: "github-copilot", modelID: "m2", createdAt: 1_500_000, streamedAt: 1_500_300, completedAt: 1_505_000, cacheRead: 20_000, input: 100, output: 50, cost: 0.001 },
  { messageID: "b2", sessionID: "s2", providerID: "github-copilot", modelID: "m2", createdAt: 1_506_000, streamedAt: 1_506_200, completedAt: 1_507_000, cacheRead: 19_500, input: 200, output: 100, cost: 0.002 },
  { messageID: "b3", sessionID: "s2", providerID: "github-copilot", modelID: "m2", createdAt: 1_509_000, streamedAt: 1_509_300, completedAt: 1_510_000, cacheRead: 25_000, input: 50, output: 20, cost: 0.0005 },
]

function seed(): Database {
  const db = freshDb()
  upsertSession(db, { sessionID: "s1", title: "Session one", directory: "/tmp/s1", startedAt: 900_000 })
  upsertSession(db, { sessionID: "s2", parentID: "s1", directory: "/tmp/s1" })
  const prompts: [string, string, number][] = [
    ["s1", "p1", 900_000],
    ["s1", "p2", 1_005_000],
    ["s1", "p3", 1_990_000],
    ["s1", "p4", 2_500_000],
    ["s2", "p5", 1_400_000],
  ]
  for (const [sessionID, messageID, createdAt] of prompts) recordPrompt(db, { sessionID, messageID, createdAt })
  for (const step of [...s1Steps, ...s2Steps]) recordStep(db, step)
  recordCompaction(db, { sessionID: "s1", at: 2_500_000 })
  return db
}

describe("stats db", () => {
  test("creates the schema in memory", () => {
    const db = freshDb()
    const tables = db.query("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[]
    expect(tables.map((t) => t.name)).toEqual(expect.arrayContaining(["compactions", "meta", "prompts", "sessions", "steps"]))
    // Only what a view reads is created.
    expect(tables.map((t) => t.name)).not.toContain("http_responses")
  })

  test("recordStep is idempotent by message id", () => {
    const db = freshDb()
    recordStep(db, { messageID: "a1", sessionID: "s1", input: 10, output: 1, createdAt: 5 })
    recordStep(db, { messageID: "a1", sessionID: "s1", input: 20, output: 2, createdAt: 6 })
    const rows = db.query("SELECT message_id, input_tokens, output_tokens, created_at FROM steps").all() as Record<string, unknown>[]
    expect(rows).toEqual([{ message_id: "a1", input_tokens: 20, output_tokens: 2, created_at: 6 }])
  })

  test("recordStep keeps the provider and the model when re-recorded empty", () => {
    const db = freshDb()
    recordStep(db, { messageID: "a1", sessionID: "s1", providerID: "opencode-go", modelID: "m1" })
    recordStep(db, { messageID: "a1", sessionID: "s1", input: 5 })
    const row = db.query("SELECT input_tokens, provider_id, model_id FROM steps").get() as Record<string, unknown>
    expect(row).toEqual({ input_tokens: 5, provider_id: "opencode-go", model_id: "m1" })
  })

  test("drops the columns and tables no view reads", () => {
    const db = freshDb()
    const columns = (db.query("PRAGMA table_info(steps)").all() as { name: string }[]).map((column) => column.name)
    for (const gone of ["provider_state", "upstream", "upstream_source", "upstream_model", "tps", "router", "parent_id"]) {
      expect(columns).not.toContain(gone)
    }
    const sessionColumns = (db.query("PRAGMA table_info(sessions)").all() as { name: string }[]).map((column) => column.name)
    expect(sessionColumns).not.toContain("updated_at")
    const tables = (db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((row) => row.name)
    expect(tables).not.toContain("http_responses")
    db.close()
  })

  test("recordPrompt is idempotent per session", () => {
    const db = freshDb()
    recordPrompt(db, { sessionID: "s1", messageID: "p1", createdAt: 1 })
    recordPrompt(db, { sessionID: "s1", messageID: "p1", createdAt: 2 })
    recordPrompt(db, { sessionID: "s2", messageID: "p1", createdAt: 3 })
    const count = db.query("SELECT COUNT(*) AS n FROM prompts").get() as { n: number }
    expect(count.n).toBe(2)
  })

  test("upsertSession keeps existing values when new ones are missing", () => {
    const db = freshDb()
    upsertSession(db, { sessionID: "s1", title: "First", directory: "/tmp" })
    upsertSession(db, { sessionID: "s1" })
    const row = db.query("SELECT title, directory FROM sessions").get() as Record<string, unknown>
    expect(row).toEqual({ title: "First", directory: "/tmp" })
  })

  test("export/import round-trips every table", () => {
    const source = seed()
    const dump = exportNdjson(source)
    expect(dump.split("\n").filter(Boolean)).toHaveLength(15)

    const target = freshDb()
    const imported = importNdjson(target, dump)
    expect(imported).toBe(15)
    for (const table of ["sessions", "prompts", "steps", "compactions"]) {
      const before = source.query(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }
      const after = target.query(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }
      expect(after.n).toBe(before.n)
    }
    // Importing twice is harmless.
    importNdjson(target, dump)
    const steps = target.query("SELECT COUNT(*) AS n FROM steps").get() as { n: number }
    expect(steps.n).toBe(7)
  })
})

describe("stats queries", () => {
  test("overview aggregates the whole store", () => {
    const usage = overview(seed())
    expect(usage).toMatchObject({
      steps: 7,
      sessions: 2,
      prompts: 5,
      input: 2_550,
      cached: 313_500,
      cacheWrite: 1_200,
      output: 1_420,
      reasoning: 100,
    })
    expect(usage.cost).toBeCloseTo(0.0445, 10)
    expect(usage.firstAt).toBe(1_000_000)
    expect(usage.lastAt).toBe(2_610_000)
    // The ratio counts the whole prompt: reads + fresh input + writes.
    expect(usage.cacheHitRatio).toBeCloseTo(313_500 / (313_500 + 2_550 + 1_200), 10)
  })

  test("overview counts the prompts of the session it was asked about", () => {
    const db = seed()
    // s1 has four prompts, s2 one; a session block must not show the global
    // count, and the range still applies on top of the session.
    expect(overview(db, undefined, { sessionID: "s1" }).prompts).toBe(4)
    expect(overview(db, undefined, { sessionID: "s2" }).prompts).toBe(1)
    expect(overview(db, { from: 0, to: 1_600_000 }, { sessionID: "s1" }).prompts).toBe(2)
    db.close()
  })

  test("overview reports the weighted streaming rate", () => {
    const db = freshDb()
    recordStep(db, { messageID: "r1", sessionID: "s", output: 100, createdAt: 0, streamedAt: 1_000, completedAt: 1_100 })
    recordStep(db, { messageID: "r2", sessionID: "s", output: 300, reasoning: 100, createdAt: 2_000, streamedAt: 3_000, completedAt: 3_100 })
    // A step with no streaming window contributes neither tokens nor time.
    recordStep(db, { messageID: "r3", sessionID: "s", output: 50 })
    // (100 + 400) tokens over (1s + 1s): the weighted rate, not the mean of rates.
    expect(overview(db).tps).toBeCloseTo(250, 6)
    // No step has a first token, so the request rate is the same fallback.
    expect(overview(db).requestTps).toBeCloseTo(250, 6)
    expect(overview(db).ttft).toBeUndefined()
    db.close()
  })

  test("overview separates the decode and request rates and reports TTFT", () => {
    const db = freshDb()
    recordStep(db, { messageID: "d1", sessionID: "s", output: 100, createdAt: 0, firstTokenAt: 500, streamedAt: 1_500, completedAt: 1_600 })
    recordStep(db, { messageID: "d2", sessionID: "s", output: 200, createdAt: 2_000, streamedAt: 3_000, completedAt: 3_100 })
    // Decode: 300 tokens over 1s + 1s. Request: 300 over 1.5s + 1s.
    expect(overview(db).tps).toBeCloseTo(150, 6)
    expect(overview(db).requestTps).toBeCloseTo(120, 6)
    // Only the step with a first token contributes a TTFT.
    expect(overview(db).ttft).toBe(500)
    db.close()
  })

  test("overview has no rate when nothing streamed", () => {
    const db = freshDb()
    recordStep(db, { messageID: "r1", sessionID: "s", output: 50 })
    expect(overview(db).tps).toBeUndefined()
    db.close()
  })

  test("aggregates list-price estimates alongside charged money", () => {
    const db = freshDb()
    recordPrompt(db, { sessionID: "s", messageID: "p", createdAt: 0 })
    recordStep(db, {
      messageID: "e1",
      sessionID: "s",
      providerID: "opencode-go",
      modelID: "m",
      createdAt: 10,
      completedAt: 20,
      finish: "stop",
      input: 1_000,
      cost: 0,
      listCost: 0.01,
    })
    recordStep(db, {
      messageID: "e2",
      sessionID: "s",
      providerID: "opencode-go",
      modelID: "m",
      createdAt: 30,
      completedAt: 40,
      finish: "stop",
      input: 1_000,
      cost: 0.02,
    })
    expect(overview(db).listCost).toBeCloseTo(0.01, 10)
    expect(models(db)[0]!.totals.listCost).toBeCloseTo(0.01, 10)
    expect(sessions(db)[0]!.listCost).toBeCloseTo(0.01, 10)
    expect(turns(db)[0]!.totals.listCost).toBeCloseTo(0.01, 10)
    expect(turns(db)[0]!.latest.listCost).toBe(0)
    db.close()
  })

  test("sessionTotalsOf sums only the requested session", () => {
    const db = freshDb()
    recordStep(db, { messageID: "s1a", sessionID: "s1", cost: 0, listCost: 0.01, createdAt: 0 })
    recordStep(db, { messageID: "s1b", sessionID: "s1", cost: 0, listCost: 0.02, createdAt: 1 })
    recordStep(db, { messageID: "s2a", sessionID: "s2", cost: 0, listCost: 0.5, createdAt: 2 })
    expect(sessionTotalsOf(db, "s1").steps).toBe(2)
    expect(sessionTotalsOf(db, "s1").listCost).toBeCloseTo(0.03, 12)
    expect(sessionTotalsOf(db, "s2").listCost).toBeCloseTo(0.5, 12)
    const empty = {
      steps: 0,
      input: 0,
      cached: 0,
      cacheWrite: 0,
      output: 0,
      reasoning: 0,
      cost: 0,
      listCost: 0,
    }
    expect(sessionTotalsOf(db, "missing")).toEqual(empty)
    expect(sessionTotalsOf(db, "")).toEqual(empty)
    db.close()
  })

  test("sessionTotalsOf matches overview and includes non-step usage", () => {
    const db = freshDb()
    recordStep(db, { messageID: "a", sessionID: "s", cost: 0.01, input: 100, output: 10, createdAt: 0 })
    recordStep(db, { messageID: "b", sessionID: "s", cost: 0, listCost: 0.03, input: 50, output: 5, createdAt: 1 })
    recordUsage(db, { id: "u1", sessionID: "s", source: "compaction", at: 2, cost: 0.05 })
    const totals = sessionTotalsOf(db, "s")
    const summary = overview(db, undefined, { sessionID: "s" })
    expect(totals.steps).toBe(summary.steps)
    expect(totals.input).toBe(summary.input)
    expect(totals.cached).toBe(summary.cached)
    expect(totals.cacheWrite).toBe(summary.cacheWrite)
    expect(totals.output).toBe(summary.output)
    expect(totals.reasoning).toBe(summary.reasoning)
    expect(totals.cost).toBeCloseTo(summary.cost, 12)
    expect(totals.listCost).toBeCloseTo(summary.listCost, 12)
    expect(totals.cost).toBeCloseTo(0.06, 12)
    expect(totals.listCost).toBeCloseTo(0.03, 12)
    db.close()
  })

  test("overview respects the range", () => {
    const usage = overview(seed(), { from: 0, to: 1_600_000 })
    expect(usage).toMatchObject({ steps: 5, sessions: 2, prompts: 3, input: 1_150, cached: 263_500, output: 470 })
  })

  test("cacheHitRatio counts the whole prompt, cache writes included", () => {
    expect(cacheHitRatio({ input: 0, cached: 0, cacheWrite: 0 })).toBeUndefined()
    expect(cacheHitRatio({ input: 50, cached: 50, cacheWrite: 0 })).toBe(0.5)
    // A write is prompt the provider saw but did not reuse.
    expect(cacheHitRatio({ input: 50, cached: 50, cacheWrite: 100 })).toBe(0.25)
  })

  test("models names the providers behind each model", () => {
    const rows = models(seed())
    expect(rows).toHaveLength(2)
    const [first, second] = rows
    expect(first!.modelID).toBe("m1")
    expect(first!.totals.steps).toBe(4)
    expect(first!.totals.input).toBe(2_200)
    expect(first!.totals.cached).toBe(249_000)
    expect(first!.providers).toHaveLength(1)
    expect(first!.providers[0]!.providerID).toBe("opencode")
    expect(second!.modelID).toBe("m2")
    expect(second!.providers[0]!.providerID).toBe("github-copilot")
    expect(second!.totals.steps).toBe(3)
  })

  test("models ranks by every billed bucket, not only visible output", () => {
    const db = freshDb()
    recordStep(db, { messageID: "a", sessionID: "s", providerID: "p", modelID: "visible", input: 100, recordedAt: 1 })
    recordStep(db, { messageID: "b", sessionID: "s", providerID: "p", modelID: "thinking", reasoning: 200, recordedAt: 1 })
    recordStep(db, { messageID: "c", sessionID: "s", providerID: "p", modelID: "writing", cacheWrite: 300, recordedAt: 1 })
    // The old key summed input + cached + output only, which ranked a model
    // with heavy reasoning or cache writes below one with more visible output.
    expect(models(db).map((row) => row.modelID)).toEqual(["writing", "thinking", "visible"])
    db.close()
  })

  test("a step completed before it was created has a zero wall time", () => {
    const db = freshDb()
    recordStep(db, { messageID: "a", sessionID: "s", providerID: "p", modelID: "m", createdAt: 2_000, completedAt: 1_000, recordedAt: 1 })
    // A clock adjustment is not a negative latency, and a negative sample would
    // drag the p50/p90/p99 down.
    expect(latencyOf(stepRows(db)).wall.p50).toBe(0)
    db.close()
  })

  test("models groups the same model under every provider that ran it", () => {
    const db = seed()
    recordStep(db, { messageID: "a5", sessionID: "s1", providerID: "opencode-go", modelID: "m1", createdAt: 3_000_000, input: 10, output: 5, recordedAt: 3_000_000 })
    const rows = models(db)
    const m1 = rows.find((row) => row.modelID === "m1")!
    expect(m1.providers.map((provider) => provider.providerID).sort()).toEqual(["opencode", "opencode-go"])
    // The family stays one row: the providers are the split the view keeps.
    expect(rows.filter((row) => row.modelID === "m1")).toHaveLength(1)
  })

  test("timeline buckets usage by fixed windows", () => {
    const buckets = timeline(seed(), undefined, 100_000)
    expect(buckets.map((b) => b.at)).toEqual([1_000_000, 1_500_000, 2_000_000, 2_600_000])
    expect(buckets[0]).toMatchObject({ steps: 2, input: 800, cached: 199_000, output: 300 })
    expect(buckets[1]).toMatchObject({ steps: 3, input: 350, cached: 64_500, output: 170 })
    expect(buckets[2]).toMatchObject({ steps: 1, cached: 50_000 })
  })

  test("cacheDrops classifies reuse loss", () => {
    const db = seed()
    const drops = cacheDropsOf(db, cachePairs(db))
    expect(drops).toHaveLength(4)
    expect(drops.map((d) => d.messageID)).toEqual(["a2", "b2", "a3", "a4"])

    const byMessage = new Map(drops.map((d) => [d.messageID, d]))
    expect(byMessage.get("a2")).toMatchObject({ tokens: 1_000, gapMs: 9_700, reason: "unknown", sessionID: "s1" })
    expect(byMessage.get("a3")).toMatchObject({ tokens: 49_000, gapMs: 989_800, reason: "expired" })
    expect(byMessage.get("b2")).toMatchObject({ tokens: 500, gapMs: 5_700, reason: "unknown", sessionID: "s2" })
  })

  test("cacheDrops calls a loss after a compaction a compaction", () => {
    const db = seed()
    const drops = cacheDropsOf(db, cachePairs(db), { ttlHintMs: 600_000 })
    const a4 = drops.find((d) => d.messageID === "a4")!
    expect(a4).toMatchObject({ tokens: 50_000, gapMs: 599_600, reason: "compaction" })
  })

  test("cacheDrops respects the range on the loss itself", () => {
    const db = seed()
    const range: Range = { from: 500_000, to: 1_600_000 }
    const drops = cacheDropsOf(db, cachePairs(db, { range }))
    expect(drops.map((d) => d.messageID)).toEqual(["a2", "b2"])
  })

  test("cacheTtlEvidence bounds the provider cache TTL", () => {
    const db = seed()
    const evidence = ttlEvidenceOf(cachePairs(db))
    const m1 = evidence.find((row) => row.modelID === "m1")!
    expect(m1).toMatchObject({ providerID: "opencode", samples: 3, minDropGapMs: 9_700 })
    expect(m1.maxHitGapMs).toBeUndefined()

    const m2 = evidence.find((row) => row.modelID === "m2")!
    expect(m2).toMatchObject({ providerID: "github-copilot", samples: 2, maxHitGapMs: 2_800, minDropGapMs: 5_700 })
  })

  test("latency percentiles", () => {
    const db = seed()
    const report = latencyOf(stepRows(db))
    expect(report.wall).toEqual({ count: 7, p50: 1_000, p90: 10_000, p99: 10_000 })
    expect(report.stream).toEqual({ count: 7, p50: 300, p90: 400, p99: 400 })
    expect(report.tps.count).toBe(7)
    // Throughput is measured over the streaming window (request to last
    // chunk), not over the tool calls a step made after it.
    expect(report.tps.p50!).toBeCloseTo(500, 6)
    expect(report.tps.p90!).toBeCloseTo(4_500, 6)
  })

  test("percentile uses nearest rank", () => {
    expect(percentile([], 50)).toBeUndefined()
    expect(percentile([7], 50)).toBe(7)
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 50)).toBe(5)
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 90)).toBe(9)
    expect(percentile([10, 1, 5], 100)).toBe(10)
  })

  test("sessions summarises the newest sessions first", () => {
    const rows = sessions(seed())
    expect(rows.map((row) => row.sessionID)).toEqual(["s1", "s2"])
    expect(rows[0]).toMatchObject({
      title: "Session one",
      directory: "/tmp/s1",
      steps: 4,
      input: 2_200,
      cached: 249_000,
      output: 1_250,
      prompts: 4,
      providers: ["opencode"],
      models: ["m1"],
      firstAt: 1_000_000,
      lastAt: 2_610_000,
    })
    expect(rows[1]).toMatchObject({ sessionID: "s2", steps: 3, prompts: 1, providers: ["github-copilot"], models: ["m2"] })
  })

  test("sessions respects the limit and range", () => {
    const rows = sessions(seed(), { range: { from: 1_400_000, to: 1_600_000 }, limit: 1 })
    expect(rows).toHaveLength(1)
    expect(rows[0]!.sessionID).toBe("s2")
    expect(rows[0]!.steps).toBe(3)
    expect(rows[0]!.prompts).toBe(1)
  })

  test("sessions counts only the prompts that fall in the range", () => {
    // s1 has four prompts; only p4 (2.5m) is in this window.
    const s1 = sessions(seed(), { range: { from: 2_000_000, to: 2_700_000 } }).find((row) => row.sessionID === "s1")!
    expect(s1.steps).toBe(2)
    expect(s1.prompts).toBe(1)
  })

  test("sessions applies a session filter without an ambiguous column", () => {
    const rows = sessions(seed(), { filters: { sessionID: "s1" } })
    expect(rows.map((row) => row.sessionID)).toEqual(["s1"])
    expect(rows[0]).toMatchObject({ title: "Session one", directory: "/tmp/s1", steps: 4, prompts: 4 })
    // A subagent keeps its parent when it is the only row in the selection.
    expect(sessions(seed(), { filters: { sessionID: "s2" } })[0]).toMatchObject({ parentID: "s1", steps: 3 })
  })

  test("sessions combines the session filter with the model and provider filters", () => {
    expect(sessions(seed(), { filters: { sessionID: "s1", provider: "opencode" } })[0]!.steps).toBe(4)
    expect(sessions(seed(), { filters: { sessionID: "s1", modelKey: modelKey("m1", undefined) } })[0]!.steps).toBe(4)
    // The filter columns belong to the joined session too: this must not throw,
    // it must simply match nothing.
    expect(sessions(seed(), { filters: { sessionID: "s1", provider: "github-copilot" } })).toEqual([])
  })

  test("sessionUsageOf applies the filters to the requested sessions", () => {
    const rows = sessionUsageOf(seed(), ["s1", "s2"], { modelID: "m2" })
    expect(rows.map((row) => row.sessionID)).toEqual(["s2"])
    expect(rows[0]!.steps).toBe(3)
  })

  test("filterOptions lists the models and the providers actually observed", () => {
    const options = filterOptions(seed())
    expect(options.providers.map((entry) => entry.value).sort()).toEqual(["github-copilot", "opencode"])
    expect(options.models.map((entry) => entry.value).sort()).toEqual(["m1", "m2"])
    expect(options.providers.find((entry) => entry.value === "opencode")!.steps).toBe(4)
  })
})

describe("turns", () => {
  function seedTurns(): Database {
    const db = freshDb()
    upsertSession(db, { sessionID: "s1", title: "Turns", directory: "/tmp/s1", startedAt: 900 })
    recordPrompt(db, { sessionID: "s1", messageID: "p1", createdAt: 1_000 })
    // A synthetic system-reminder prompt with no steps: it opens no turn, so it
    // must not become the previous prompt for the next turn's gap.
    recordPrompt(db, { sessionID: "s1", messageID: "p1_synthetic", createdAt: 3_000 })
    recordPrompt(db, { sessionID: "s1", messageID: "p2", createdAt: 5_000 })
    recordPrompt(db, { sessionID: "s1", messageID: "p3", createdAt: 9_000 })
    // Turn 1: a tool call and the final answer.
    recordStep(db, { messageID: "a1", sessionID: "s1", providerID: "opencode", modelID: "m1", createdAt: 1_100, completedAt: 1_200, finish: "tool-calls", cacheRead: 1_000, input: 20, output: 10, recordedAt: 1_200 })
    recordStep(db, { messageID: "a2", sessionID: "s1", providerID: "opencode", modelID: "m1", createdAt: 1_500, completedAt: 1_600, finish: "stop", cacheRead: 900, input: 100, output: 50, recordedAt: 1_600 })
    // Turn 2: a single step, through another provider.
    recordStep(db, { messageID: "a3", sessionID: "s1", providerID: "opencode-go", modelID: "m1", createdAt: 5_100, completedAt: 5_200, finish: "stop", cacheRead: 200, input: 300, output: 60, recordedAt: 5_200 })
    // Turn 3: still running (asked for tools), so it is not history yet.
    recordStep(db, { messageID: "a4", sessionID: "s1", providerID: "opencode", modelID: "m1", createdAt: 9_100, completedAt: 9_200, finish: "tool-calls", cacheRead: 100, recordedAt: 9_200 })
    // Another session, to prove the session filter.
    recordPrompt(db, { sessionID: "s2", messageID: "p4", createdAt: 20_000 })
    recordStep(db, { messageID: "b1", sessionID: "s2", providerID: "deepseek", modelID: "deepseek-flash", createdAt: 20_100, completedAt: 20_200, finish: "stop", cacheRead: 50, input: 10, recordedAt: 20_200 })
    return db
  }

  test("groups steps at prompt boundaries, newest first, dropping the running turn", () => {
    const rows = turns(seedTurns())
    expect(rows.map((row) => [row.sessionID, row.steps, row.finish])).toEqual([
      ["s2", 1, "stop"],
      ["s1", 1, "stop"],
      ["s1", 2, "stop"],
    ])
    const single = rows.find((row) => row.promptAt === 5_000)!
    expect(single.promptGapMs).toBe(4_000)
    expect(single.endAt).toBe(5_200)
    expect(single.durationMs).toBe(100)
    expect(single.latest).toMatchObject({ input: 300, cached: 200, output: 60 })
    // The provider changed, so the previous turn's cache is not a comparable
    // reference: the cross-turn rule keeps the same identity scope as the line.
    expect(single.drops).toEqual([])
    const loop = rows.find((row) => row.promptAt === 1_000)!
    expect(loop.steps).toBe(2)
    expect(loop.promptGapMs).toBeUndefined()
    expect(loop.endAt).toBe(1_600)
    // First request to last completion: the tool-call gap between the steps is
    // part of the turn's wall time.
    expect(loop.durationMs).toBe(500)
    expect(loop.totals).toMatchObject({ input: 120, cached: 1_900, output: 60, steps: 2 })
    expect(loop.latest).toMatchObject({ input: 100, cached: 900 })
    expect(loop.drops).toEqual([{ messageID: "a2", tokens: 100, gapMs: 300 }])
  })

  test("flags a cache loss across the turn boundary", () => {
    const db = freshDb()
    upsertSession(db, { sessionID: "s1", title: "Turns", directory: "/tmp/s1", startedAt: 900 })
    recordPrompt(db, { sessionID: "s1", messageID: "p1", createdAt: 1_000 })
    recordPrompt(db, { sessionID: "s1", messageID: "p2", createdAt: 20_000 })
    recordStep(db, { messageID: "a1", sessionID: "s1", providerID: "opencode-go", modelID: "m1", createdAt: 1_100, streamedAt: 1_600, completedAt: 1_700, finish: "stop", cacheRead: 100_000, input: 20, output: 10, recordedAt: 1_700 })
    recordStep(db, { messageID: "a2", sessionID: "s1", providerID: "opencode-go", modelID: "m1", createdAt: 20_100, streamedAt: 20_200, completedAt: 20_300, finish: "stop", cacheRead: 5_000, input: 90_000, output: 60, recordedAt: 20_300 })
    const rows = turns(db, { sessionID: "s1" })
    expect(rows.find((row) => row.promptAt === 1_000)!.drops).toEqual([])
    // The idle gap is measured from the previous step's last streamed token, so
    // a slow tool call between the turns is part of the cache's idle time.
    expect(rows.find((row) => row.promptAt === 20_000)!.drops).toEqual([{ messageID: "a2", tokens: 95_000, gapMs: 18_500 }])
    db.close()
  })

  test("does not compare a turn with the last step of another session", () => {
    const db = freshDb()
    upsertSession(db, { sessionID: "s1", title: "One", directory: "/tmp/s1", startedAt: 900 })
    upsertSession(db, { sessionID: "s2", title: "Two", directory: "/tmp/s2", startedAt: 900 })
    recordPrompt(db, { sessionID: "s1", messageID: "p1", createdAt: 1_000 })
    recordPrompt(db, { sessionID: "s2", messageID: "p2", createdAt: 5_000 })
    recordStep(db, { messageID: "a1", sessionID: "s1", providerID: "opencode-go", modelID: "m1", createdAt: 1_100, streamedAt: 1_200, completedAt: 1_300, finish: "stop", cacheRead: 100_000, recordedAt: 1_300 })
    recordStep(db, { messageID: "b1", sessionID: "s2", providerID: "opencode-go", modelID: "m1", createdAt: 5_100, streamedAt: 5_200, completedAt: 5_300, finish: "stop", cacheRead: 1_000, recordedAt: 5_300 })
    const rows = turns(db)
    expect(rows.find((row) => row.sessionID === "s2")!.drops).toEqual([])
    db.close()
  })

  test("sees the cache loss from the step before a range", () => {
    const db = freshDb()
    upsertSession(db, { sessionID: "s1", title: "Turns", directory: "/tmp/s1", startedAt: 900 })
    recordPrompt(db, { sessionID: "s1", messageID: "p1", createdAt: 1_000 })
    recordPrompt(db, { sessionID: "s1", messageID: "p2", createdAt: 20_000 })
    recordStep(db, { messageID: "a1", sessionID: "s1", providerID: "opencode-go", modelID: "m1", createdAt: 1_100, streamedAt: 1_600, completedAt: 1_700, finish: "stop", cacheRead: 100_000, recordedAt: 1_700 })
    recordStep(db, { messageID: "a2", sessionID: "s1", providerID: "opencode-go", modelID: "m1", createdAt: 20_100, streamedAt: 20_200, completedAt: 20_300, finish: "stop", cacheRead: 5_000, recordedAt: 20_300 })
    const rows = turns(db, { range: { from: 15_000 } })
    // The boundary step is a reference, never a turn of the range.
    expect(rows.map((row) => row.promptAt)).toEqual([20_000])
    expect(rows[0]!.drops).toEqual([{ messageID: "a2", tokens: 95_000, gapMs: 18_500 }])
    // The session-scoped read has the same boundary.
    const scoped = turns(db, { sessionID: "s1", range: { from: 15_000 } })
    expect(scoped.map((row) => row.promptAt)).toEqual([20_000])
    expect(scoped[0]!.drops).toEqual([{ messageID: "a2", tokens: 95_000, gapMs: 18_500 }])
    db.close()
  })

  test("falls back to the prompt when the first step has no start stamp", () => {
    const db = freshDb()
    recordPrompt(db, { sessionID: "s", messageID: "p", createdAt: 1_000 })
    recordStep(db, { messageID: "a", sessionID: "s", completedAt: 3_000, finish: "stop" })
    expect(turns(db)[0]!.durationMs).toBe(2_000)
    db.close()
  })

  test("limit counts finished turns, not empty prompt rows", () => {
    const db = freshDb()
    // Six user turns, each preceded by an empty synthetic prompt at the same
    // moment. A fixed prompt window would let the synthetics consume the limit.
    for (let index = 0; index < 6; index += 1) {
      const base = 10_000 + index * 10_000
      recordPrompt(db, { sessionID: "s", messageID: `syn_${index}`, createdAt: base })
      recordPrompt(db, { sessionID: "s", messageID: `user_${index}`, createdAt: base + 100 })
      recordStep(db, {
        messageID: `a_${index}`,
        sessionID: "s",
        createdAt: base + 200,
        completedAt: base + 300,
        finish: "stop",
        input: 10,
      })
    }
    // A still-running newest turn is not history, but must not steal a slot.
    recordPrompt(db, { sessionID: "s", messageID: "running", createdAt: 80_000 })
    recordStep(db, { messageID: "running_a", sessionID: "s", createdAt: 80_100, completedAt: 80_200, finish: "tool-calls" })

    const rows = turns(db, { sessionID: "s", limit: 5 })
    expect(rows).toHaveLength(5)
    expect(rows.map((row) => row.promptAt)).toEqual([60_100, 50_100, 40_100, 30_100, 20_100])
    // The gap is to the previous turn (10 s), not to the synthetic 100 ms before.
    expect(rows[0]!.promptGapMs).toBe(10_000)
    db.close()
  })

  test("reports the turn's weighted rate over its steps", () => {
    const db = freshDb()
    recordPrompt(db, { sessionID: "s", messageID: "p1", createdAt: 0 })
    recordStep(db, { messageID: "t1", sessionID: "s", output: 100, createdAt: 100, streamedAt: 1_100, completedAt: 1_200, finish: "tool-calls" })
    recordStep(db, { messageID: "t2", sessionID: "s", output: 300, createdAt: 2_000, streamedAt: 2_600, completedAt: 2_700, finish: "stop" })
    // (100 + 300) tokens over (1000 + 600) ms: the turn's weighted rate.
    expect(turns(db)[0]!.tps).toBeCloseTo((400 / 1_600) * 1000, 6)
    expect(turns(db)[0]!.requestTps).toBeCloseTo((400 / 1_600) * 1000, 6)
    expect(turns(db)[0]!.ttft).toBeUndefined()
    db.close()
  })

  test("separates both turn rates and reports the first step's TTFT", () => {
    const db = freshDb()
    recordPrompt(db, { sessionID: "s", messageID: "p1", createdAt: 0 })
    recordStep(db, { messageID: "t1", sessionID: "s", output: 100, createdAt: 100, firstTokenAt: 600, streamedAt: 1_100, completedAt: 1_200, finish: "tool-calls" })
    recordStep(db, { messageID: "t2", sessionID: "s", output: 300, createdAt: 2_000, firstTokenAt: 2_200, streamedAt: 2_600, completedAt: 2_700, finish: "stop" })
    // Decode: 400 over 500 + 400 ms. Request: 400 over 1000 + 600 ms.
    const turn = turns(db)[0]!
    expect(turn.tps).toBeCloseTo((400 / 900) * 1000, 6)
    expect(turn.requestTps).toBeCloseTo((400 / 1_600) * 1000, 6)
    expect(turn.ttft).toBe(500)
    db.close()
  })

  test("has no rate for a turn that never streamed", () => {
    expect(turns(seedTurns())[0]!.tps).toBeUndefined()
  })

  test("marks where the provider or the model changed against the turn before", () => {
    const rows = turns(seedTurns())
    const single = rows.find((row) => row.promptAt === 5_000)!
    expect(single.providerID).toBe("opencode-go")
    expect(single.providerChanged).toBe(true)
    expect(single.modelChanged).toBe(false)
    const loop = rows.find((row) => row.promptAt === 1_000)!
    expect(loop.providerID).toBe("opencode")
    expect(loop.providerChanged).toBe(false)
    expect(loop.modelChanged).toBe(false)
  })

  test("filters by session, range and limit", () => {
    const db = seedTurns()
    expect(turns(db, { sessionID: "s1" })).toHaveLength(2)
    expect(turns(db, { sessionID: "s1", range: { from: 5_000 } }).map((row) => row.promptAt)).toEqual([5_000])
    expect(turns(db, { limit: 1 })).toHaveLength(1)
    expect(turns(db, { limit: 1 })[0]!.sessionID).toBe("s2")
  })
})

describe("calendar periods", () => {
  test("starts and ends on the local day, ISO week and month boundaries", () => {
    const jan15 = new Date(2026, 0, 15).getTime()
    const jan12 = new Date(2026, 0, 12).getTime() // a Monday
    expect(periodStart(jan15, "month").key).toBe("2026-01")
    expect(periodEnd(jan15, "month")).toBe(new Date(2026, 1, 1).getTime())
    // 2026-01-01 is a Thursday, so 12 January is in ISO week 3.
    expect(periodStart(jan12, "week").key).toBe("2026-W03")
    expect(periodEnd(jan12, "week")).toBe(new Date(2026, 0, 19).getTime())
    expect(periodStart(jan15, "day").key).toBe("2026-01-15")
    expect(periodEnd(jan15, "day")).toBe(new Date(2026, 0, 16).getTime())
  })
})

describe("non-step usage", () => {
  test("adds compaction/title money to the overview, sessions and periods", () => {
    const db = freshDb()
    recordStep(db, {
      messageID: "a",
      sessionID: "s1",
      providerID: "p",
      modelID: "m",
      input: 100,
      cost: 0.1,
      createdAt: 1_000,
      completedAt: 1_001,
      finish: "stop",
      recordedAt: 1_000,
    })
    recordUsage(db, { id: "u1", sessionID: "s1", source: "compaction", at: 2_000, cost: 0.02 })
    recordUsage(db, { id: "u2", sessionID: "s1", source: "title", at: 3_000, cost: 0.01 })

    const total = overview(db)
    expect(total.cost).toBeCloseTo(0.13, 12)
    expect(total.otherCost).toBeCloseTo(0.03, 12)
    const session = sessions(db)[0]!
    expect(session.cost).toBeCloseTo(0.13, 12)
    expect(session.otherCost).toBeCloseTo(0.03, 12)
    const periods = periodsOf(stepRows(db), "day", otherUsageRows(db))
    expect(periods).toHaveLength(1)
    expect(periods[0]!.usage.cost).toBeCloseTo(0.13, 12)
    expect(periods[0]!.otherCost).toBeCloseTo(0.03, 12)
    // A model filter cannot attribute usage the host reports without a model:
    // the step cost stands alone rather than inventing an attribution.
    expect(overview(db, undefined, { modelID: "m" }).cost).toBeCloseTo(0.1, 12)

    db.close()
  })

  test("degrades when an older database has no usage table", () => {
    const db = freshDb()
    recordStep(db, { messageID: "a", sessionID: "s1", providerID: "p", modelID: "m", input: 100, cost: 0.1, createdAt: 1_000, completedAt: 1_001, finish: "stop", recordedAt: 1_000 })
    db.exec("DROP TABLE usage")
    expect(overview(db).cost).toBeCloseTo(0.1, 12)
    expect(sessions(db)[0]!.cost).toBeCloseTo(0.1, 12)
    expect(otherUsageRows(db)).toEqual([])
    db.close()
  })

  test("keeps a period that only has non-step usage", () => {
    const db = freshDb()
    recordUsage(db, { id: "u1", sessionID: "s1", source: "compaction", at: 1_000, cost: 0.02 })
    const periods = periodsOf([], "day", otherUsageRows(db))
    expect(periods).toHaveLength(1)
    expect(periods[0]!.steps).toBe(0)
    expect(periods[0]!.usage.cost).toBeCloseTo(0.02, 12)
    expect(periods[0]!.otherCost).toBeCloseTo(0.02, 12)
    db.close()
  })
})

describe("stats db migrations", () => {
  /** A database shaped like the release that still wrote the unused columns. */
  function legacyDb(path: string): void {
    const db = new Database(path)
    db.exec(`
      CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE sessions (session_id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT, title TEXT, started_at INTEGER, updated_at INTEGER);
      CREATE TABLE prompts (session_id TEXT NOT NULL, message_id TEXT NOT NULL, created_at INTEGER, PRIMARY KEY (session_id, message_id));
      CREATE TABLE events (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, kind TEXT NOT NULL, message_id TEXT, at INTEGER, data TEXT);
      CREATE TABLE http_responses (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, method TEXT, path TEXT, status INTEGER, headers TEXT);
      CREATE TABLE steps (
        message_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, parent_id TEXT, provider_id TEXT, model_id TEXT, variant TEXT,
        input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0, reasoning_tokens INTEGER NOT NULL DEFAULT 0,
        cache_read INTEGER NOT NULL DEFAULT 0, cache_write INTEGER NOT NULL DEFAULT 0, cost REAL NOT NULL DEFAULT 0,
        created_at INTEGER, streamed_at INTEGER, completed_at INTEGER, finish TEXT, provider_state TEXT,
        upstream TEXT, upstream_source TEXT, upstream_model TEXT, router TEXT, tps REAL, recorded_at INTEGER NOT NULL
      );
      CREATE INDEX steps_upstream ON steps(upstream);
    `)
    db.query("INSERT INTO meta (key, value) VALUES ('schema_version', '4')").run()
    db.query(
      `INSERT INTO steps (message_id, session_id, output_tokens, reasoning_tokens, created_at, streamed_at, completed_at, provider_state, upstream, upstream_source, upstream_model, tps, router, recorded_at)
       VALUES ('old_1', 's1', 100, 50, 500, 1000, 1500, '{"route":"go"}', 'DeepInfra', 'header:x-served-by', 'deepinfra/x', 300, 'orcarouter-dsv4.1flash', 1500)`,
    ).run()
    for (const kind of ["execution", "step-failed", "model-selected", "usage-recorded"]) {
      db.query("INSERT INTO events (session_id, kind, at) VALUES ('s1', $kind, 10)").run({ $kind: kind })
    }
    db.query("INSERT INTO events (session_id, kind, at, data) VALUES ('s1', 'compaction', 10, $data)").run({
      $data: JSON.stringify({
        reason: "auto",
        cost: 0.02,
        tokens: { input: 10, output: 2, reasoning: 1, cache: { read: 3, write: 4 } },
      }),
    })
    db.query("INSERT INTO http_responses (at, status, headers) VALUES (10, 200, '{\"server\":\"cloudflare\"}')").run()
    db.close()
  }

  test("an older database loses the dead columns and moves its events to compactions", () => {
    const directory = mkdtempSync(join(tmpdir(), "usage-insights-legacy-"))
    const path = join(directory, "usage.db")
    try {
      legacyDb(path)
      const db = openStatsDb(path)

      const columns = (db.query("PRAGMA table_info(steps)").all() as { name: string }[]).map((column) => column.name)
      for (const gone of ["provider_state", "upstream", "upstream_source", "upstream_model", "tps", "router", "parent_id"]) {
        expect(columns).not.toContain(gone)
      }
      const sessionColumns = (db.query("PRAGMA table_info(sessions)").all() as { name: string }[]).map((column) => column.name)
      expect(sessionColumns).not.toContain("updated_at")
      const compactionColumns = (db.query("PRAGMA table_info(compactions)").all() as { name: string }[]).map((column) => column.name)
      expect(compactionColumns).toEqual(expect.arrayContaining(["id", "session_id", "message_id", "at"]))
      const tables = (db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((row) => row.name)
      expect(tables).not.toContain("http_responses")
      expect(tables).not.toContain("events")
      const indexes = (db.query("SELECT name FROM sqlite_master WHERE type = 'index'").all() as { name: string }[]).map((row) => row.name)
      expect(indexes).not.toContain("steps_upstream")
      expect(indexes).not.toContain("steps_router")

      // The step survives with everything the views read.
      const row = db.query("SELECT message_id, output_tokens FROM steps").get() as Record<string, unknown>
      expect(row).toEqual({ message_id: "old_1", output_tokens: 100 })

      // The old event log moved to the compaction timeline.
      expect(db.query("SELECT session_id, message_id, at FROM compactions").all()).toEqual([
        { session_id: "s1", message_id: null, at: 10 },
      ])
      // Its cost and tokens were recovered before the payload was dropped.
      expect(db.query("SELECT source, cost, input_tokens, output_tokens FROM usage").all()).toEqual([
        { source: "compaction", cost: 0.02, input_tokens: 10, output_tokens: 2 },
      ])

      const version = (db.query("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string }).value
      expect(version).toBe(String(SCHEMA_VERSION))
      db.close()
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  test("keeps the timing a rate is derived from, without storing the rate", () => {
    const db = freshDb()
    recordStep(db, { messageID: "t1", sessionID: "s1", output: 300, reasoning: 100, streamedAt: 2_000, completedAt: 3_000 })
    const row = db.query("SELECT output_tokens, reasoning_tokens, streamed_at, completed_at FROM steps WHERE message_id = 't1'").get()
    expect(row).toEqual({ output_tokens: 300, reasoning_tokens: 100, streamed_at: 2_000, completed_at: 3_000 })
    // The rate is derived where it is shown, from the window above.
    const cached = db.query("SELECT streamed_at, completed_at FROM steps WHERE message_id = 't1'").get() as { streamed_at: number; completed_at: number }
    expect(((300 + 100) / (cached.completed_at - cached.streamed_at)) * 1000).toBe(400)
    db.close()
  })
})


describe("latency rates", () => {
  test("measures TTFT and both rates from the same step", () => {
    const db = freshDb()
    recordStep(db, { messageID: "l1", sessionID: "s", output: 100, createdAt: 0, firstTokenAt: 500, streamedAt: 1_500, completedAt: 2_000, finish: "stop" })
    recordStep(db, { messageID: "l2", sessionID: "s", output: 100, createdAt: 2_000, streamedAt: 3_000, completedAt: 3_500, finish: "stop" })
    const report = latencyOf(stepRows(db))
    expect(report.ttft.count).toBe(1)
    expect(report.ttft.p50).toBe(500)
    expect(report.tps.count).toBe(2)
    expect(report.tps.p50).toBe(100)
    expect(report.requestTps.count).toBe(2)
    db.close()
  })
})
