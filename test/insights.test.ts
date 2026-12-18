import { describe, expect, test } from "bun:test"
import {
  agents,
  contextStats,
  conversations,
  last5hTokens,
  recommend,
  sourceAttribution,
  fixedContextSamples,
  startCost,
  type ContextStats,
} from "../server/stats/insights"
import {
  openStatsDb,
  recordCompaction,
  recordContextItem,
  recordPrompt,
  recordStep,
  upsertSession,
} from "../server/stats/db"
import { pruneOlderThan, wipeAll } from "../server/stats/maintenance"
import { migrate } from "../server/stats/migrate"

const BASE = 1_800_000_000_000
const MIN = 60_000

describe("by-agent, conversations and start cost", () => {
  function seeded() {
    const db = openStatsDb(":memory:")
    upsertSession(db, { sessionID: "root", title: "Root", directory: "/code/app", startedAt: BASE })
    upsertSession(db, { sessionID: "sub", parentID: "root", title: "Sub", directory: "/code/app", startedAt: BASE + MIN })
    upsertSession(db, { sessionID: "other", title: "Other", directory: "/code/docs", startedAt: BASE + 2 * MIN })
    recordStep(db, {
      messageID: "r1", sessionID: "root", agent: "build", input: 100, cacheRead: 900, cacheWrite: 0,
      output: 50, cost: 0.01, createdAt: BASE, completedAt: BASE + 1000,
    })
    recordStep(db, {
      messageID: "r2", sessionID: "root", agent: "plan", input: 200, cacheRead: 800, cacheWrite: 0,
      output: 100, cost: 0.02, createdAt: BASE + 2 * MIN, completedAt: BASE + 2 * MIN + 1000,
    })
    recordStep(db, {
      messageID: "s1", sessionID: "sub", agent: "build", input: 50, cacheRead: 450, cacheWrite: 0,
      output: 20, cost: 0.005, createdAt: BASE + MIN, completedAt: BASE + MIN + 1000,
    })
    recordStep(db, {
      messageID: "o1", sessionID: "other", agent: "build", input: 300, cacheRead: 700, cacheWrite: 0,
      output: 30, cost: 0.03, createdAt: BASE + 3 * MIN, completedAt: BASE + 3 * MIN + 1000,
    })
    return db
  }

  test("groups usage by the recorded agent", () => {
    const db = seeded()
    const rows = agents(db)
    expect(rows.map((row) => row.agent).sort()).toEqual(["build", "plan"])
    const build = rows.find((row) => row.agent === "build")!
    expect(build.usage.steps).toBe(3)
    expect(build.sessions).toBe(3)
    expect(build.usage.cost).toBeCloseTo(0.045, 6)
    db.close()
  })

  test("rolls subagent sessions into the root conversation", () => {
    const db = seeded()
    const rows = conversations(db)
    expect(rows).toHaveLength(2)
    const root = rows[0]!
    expect(root.rootID).toBe("root")
    expect(root.sessions).toBe(2)
    expect(root.subagents).toBe(1)
    expect(root.agents).toEqual(["build", "plan"])
    expect(root.usage.input + root.usage.cached + root.usage.output + root.usage.reasoning).toBe(2_670)
    expect(root.usage.cost).toBeCloseTo(0.035, 6)
    db.close()
  })

  test("computes the median first-step context per agent", () => {
    const db = seeded()
    const all = startCost(db)
    const build = all.find((row) => row.agent === "build")!
    // Three build sessions start at 1k, 1k (500+450+50), and 1k; plan starts at 1k.
    expect(build.median).toBe(1_000)
    expect(build.samples).toBe(3)
    expect(startCost(db, { from: BASE + 2 * MIN })).toEqual([{ agent: "build", median: 1_000, samples: 1 }])
    expect(startCost(db, undefined, { sessionID: "sub" })).toEqual([{ agent: "build", median: 500, samples: 1 }])
    db.close()
  })

  test("reports context stats and last-five-hours burn", () => {
    const db = seeded()
    const stats = contextStats(db)
    expect(stats.steps).toBe(4)
    expect(stats.maxContext).toBe(1_000)
    expect(stats.meanContext).toBe(875)
    expect(last5hTokens(db, BASE + 4 * MIN).tokens).toBe(3_700)
    expect(last5hTokens(db, BASE + 4 * MIN).perHour).toBe(740)
    db.close()
  })
})

describe("source attribution", () => {
  function seeded(withCompaction: boolean) {
    const db = openStatsDb(":memory:")
    upsertSession(db, { sessionID: "s1", startedAt: BASE })
    recordStep(db, { messageID: "m1", sessionID: "s1", agent: "build", input: 1_000, createdAt: BASE, output: 100 })
    recordStep(db, { messageID: "m2", sessionID: "s1", agent: "build", input: 3_000, createdAt: BASE + 1_000, output: 100 })
    recordStep(db, { messageID: "m3", sessionID: "s1", agent: "build", input: 4_450, createdAt: BASE + 2_000, output: 50 })
    recordPrompt(db, { sessionID: "s1", messageID: "p1", createdAt: BASE + 500, sizeChars: 100, kind: "prompt" })
    recordContextItem(db, { id: "t1", sessionID: "s1", at: BASE + 600, kind: "tool", name: "shell", sizeChars: 300 })
    recordContextItem(db, { id: "t2", sessionID: "s1", at: BASE + 1_500, kind: "tool", name: "read", sizeChars: 200 })
    if (withCompaction) recordCompaction(db, { sessionID: "s1", messageID: "c1", at: BASE + 1_800 })
    return db
  }

  test("shares growth by item size and counts later re-reads", () => {
    const db = seeded(false)
    const result = sourceAttribution(db)
    expect(result.truncated).toBe(false)
    const shell = result.rows.find((row) => row.key === "shell")!
    const prompt = result.rows.find((row) => row.key === "prompt")!
    const read = result.rows.find((row) => row.key === "read")!
    // m1 -> m2: growth = 3000 - 1000 - 100 = 1900 across 100 prompt + 300 shell.
    expect(shell.growth).toBeCloseTo(1_425, 6)
    expect(shell.downstream).toBeCloseTo(1_425, 6)
    expect(prompt.growth).toBeCloseTo(475, 6)
    expect(prompt.downstream).toBeCloseTo(475, 6)
    // m2 -> m3 is a separate window: read gets 4450 - 3000 - 100 = 1350 form a single step with 50 output? wait output of m2 is 100
    expect(read.growth).toBeGreaterThan(0)
    expect(read.downstream).toBe(0)
    db.close()
  })

  test("a compaction cuts the chain and removes later re-read cost", () => {
    const db = seeded(true)
    const result = sourceAttribution(db)
    const shell = result.rows.find((row) => row.key === "shell")!
    expect(shell.downstream).toBe(0)
    expect(result.rows.find((row) => row.key === "read")).toBeUndefined()
    db.close()
  })
})

describe("recommendations", () => {
  const context = (overrides: Partial<ContextStats> = {}): ContextStats => ({
    steps: 10,
    maxContext: 400_000,
    meanContext: 310_000,
    stepsOver300k: 6,
    ...overrides,
  })

  test("fires the six rules and caps the list at five, largest share first", () => {
    const recs = recommend({
      context: context(),
      sources: {
        truncated: false,
        rows: [
          { key: "shell", count: 4, growth: 100, downstream: 60 },
          { key: "subagent result", count: 2, growth: 100, downstream: 25 },
          { key: "skill", count: 4, growth: 100, downstream: 0.5 },
          { key: "prompt", count: 5, growth: 100, downstream: 14.5 },
        ],
      },
      startCost: [
        { agent: "build", median: 50_000, samples: 2 },
        { agent: "plan", median: 10_000, samples: 8 },
      ],
      conversations: [],
      totalTokens: 1_000,
    })
    expect(recs).toHaveLength(5)
    const rules = recs.map((rec) => rec.rule)
    expect(rules).toContain("long-context")
    expect(rules).toContain("shell-output")
    expect(rules).toContain("subagent-reports")
    expect(rules).toContain("unused-skill")
    expect(rules).toContain("heavy-start")
    const withLong = recommend({
      context: context({ maxContext: 0, meanContext: 0, stepsOver300k: 0 }),
      sources: { truncated: false, rows: [] },
      startCost: [],
      conversations: [
        { rootID: "b", title: "", directory: "", sessions: 1, subagents: 0, agents: [], usage: { steps: 1, input: 500, cached: 0, cacheWrite: 0, output: 0, reasoning: 0, cost: 0, listCost: 0 }, firstAt: 0, lastAt: 0, spanMs: 2 * 86_400_000 },
      ],
      totalTokens: 1_000,
    })
    expect(withLong.map((rec) => rec.rule)).toEqual(["long-conversation"])
    expect(withLong[0]!.percent).toBe(50)
    for (let i = 1; i < recs.length; i += 1) expect(recs[i - 1]!.percent).toBeGreaterThanOrEqual(recs[i]!.percent)
    expect(recs.find((rec) => rec.rule === "long-context")?.setting).toBe("compaction.buffer")
    expect(recs.find((rec) => rec.rule === "long-context")?.figure).toContain("of 10 steps over 300k")
  })

  test("stays quiet with no data and skips source rules when attribution is truncated", () => {
    expect(recommend({ context: context({ steps: 0, maxContext: 0, meanContext: 0, stepsOver300k: 0 }), sources: { rows: [], truncated: false }, startCost: [], conversations: [], totalTokens: 0 })).toEqual([])
    const recs = recommend({
      context: context({ maxContext: 0, meanContext: 0, stepsOver300k: 0 }),
      sources: { rows: [{ key: "shell", count: 5, growth: 100, downstream: 100 }], truncated: true },
      startCost: [],
      conversations: [],
      totalTokens: 0,
    })
    expect(recs.some((rec) => rec.rule === "shell-output")).toBe(false)
  })
})

describe("fixed-context samples and maintenance", () => {
  test("samples groups by agent and directory and picks the most recent session", () => {
    const db = openStatsDb(":memory:")
    upsertSession(db, { sessionID: "s1", directory: "/a", startedAt: BASE })
    upsertSession(db, { sessionID: "s2", directory: "/a", startedAt: BASE })
    upsertSession(db, { sessionID: "s3", directory: "/b", startedAt: BASE })
    recordStep(db, { messageID: "m1", sessionID: "s1", agent: "build", createdAt: BASE })
    recordStep(db, { messageID: "m2", sessionID: "s2", agent: "build", createdAt: BASE + 10_000 })
    recordStep(db, { messageID: "m3", sessionID: "s3", agent: "plan", createdAt: BASE + 20_000 })
    const samples = fixedContextSamples(db)
    expect(samples.find((sample) => sample.agent === "build")).toEqual({
      agent: "build",
      directory: "/a",
      sessionID: "s2",
      steps: 2,
    })
    expect(fixedContextSamples(db, undefined, "s1")).toEqual([{ agent: "build", directory: "/a", sessionID: "s1", steps: 1 }])
    // A session opened in the panel prefers its own group sample over the newest one.
    expect(fixedContextSamples(db, undefined, undefined, "s1")).toEqual([
      { agent: "build", directory: "/a", sessionID: "s1", steps: 2 },
      { agent: "plan", directory: "/b", sessionID: "s3", steps: 1 },
    ])
    db.close()
  })

  test("prune and wipe include context items", () => {
    const db = openStatsDb(":memory:")
    recordContextItem(db, { id: "i1", sessionID: "s", at: BASE - 40 * 24 * 60 * 60 * 1000, kind: "tool", name: "shell", sizeChars: 10 })
    recordContextItem(db, { id: "i2", sessionID: "s", at: BASE, kind: "tool", name: "read", sizeChars: 5 })
    const pruned = pruneOlderThan(db, BASE - 30 * 24 * 60 * 60 * 1000)
    expect(pruned.contextItems).toBe(1)
    expect((db.query("SELECT id FROM context_items").all() as { id: string }[]).map((row) => row.id)).toEqual(["i2"])
    const wiped = wipeAll(db)
    expect(wiped.contextItems).toBe(1)
    db.close()
  })
})

test("opening an old development database drops the removed fixed-context history table", () => {
  const db = openStatsDb(":memory:")
  db.exec("CREATE TABLE standing_snapshots (id INTEGER PRIMARY KEY)")
  migrate(db)
  expect(db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'standing_snapshots'").get()).toBeNull()
  db.close()
})
