import type { Database } from "bun:sqlite"
import { describe, expect, test } from "bun:test"
import { buildPanel, detailLabel, type PanelRequest } from "../server/panel-build"
import { defaultSort, nextSort, sortKeys } from "../gui/lib/panel-data"
import { PANEL_VIEWS, sanitizePanelSettings, type PanelLine, type PanelView } from "../gui/lib/panel-data"
import { openStatsDb, recordPrompt, recordStep, recordUsage, upsertSession } from "../server/stats/db"
import { dbInfo, type DbInfo } from "../server/stats/maintenance"

/**
 * Every view, built from a seeded in-memory database. The panel component only
 * paints these lines, so these assertions are the panel's contract — and the
 * CLI report prints the very same ones.
 */

const BASE = 1_800_000_000_000
const MIN = 60_000

function seed(): Database {
  const db = openStatsDb(":memory:")
  upsertSession(db, { sessionID: "s1", title: "Main session", directory: "/code/app", startedAt: BASE })
  upsertSession(db, { sessionID: "s2", parentID: "s1", title: "Subagent", directory: "/code/app", startedAt: BASE + MIN })
  upsertSession(db, { sessionID: "s3", title: "Docs pass", directory: "/code/docs", startedAt: BASE + 2 * MIN })

  const steps = [
    { messageID: "m1", sessionID: "s1", providerID: "opencode", modelID: "model-a", createdAt: BASE, streamedAt: BASE + 1_000, completedAt: BASE + 30_000, input: 1_000, cacheRead: 100_000, cacheWrite: 500, output: 300, cost: 0.10, finish: "stop" },
    { messageID: "m2", sessionID: "s1", providerID: "opencode-go", modelID: "model-a", createdAt: BASE + 5 * MIN, streamedAt: BASE + 5 * MIN + 1_000, completedAt: BASE + 5 * MIN + 20_000, input: 1_200, cacheRead: 90_000, output: 200, cost: 0.08, finish: "stop" },
    { messageID: "m3", sessionID: "s1", providerID: "anthropic", modelID: "model-b", createdAt: BASE + 40 * MIN, streamedAt: BASE + 40 * MIN + 2_000, completedAt: BASE + 41 * MIN, input: 12_000, cacheRead: 0, cacheWrite: 9_000, output: 900, reasoning: 400, cost: 1.20, finish: "stop" },
    { messageID: "m4", sessionID: "s2", providerID: "opencode", modelID: "model-a", createdAt: BASE + 2 * MIN, streamedAt: BASE + 2 * MIN + 800, completedAt: BASE + 2 * MIN + 8_000, input: 500, cacheRead: 40_000, output: 100, cost: 0.02, finish: "stop" },
    { messageID: "m5", sessionID: "s3", providerID: "opencode", modelID: "model-a", createdAt: BASE + 70 * MIN, streamedAt: BASE + 70 * MIN + 900, completedAt: BASE + 70 * MIN + 15_000, input: 800, cacheRead: 60_000, cacheWrite: 200, output: 250, cost: 0.05, finish: "stop" },
  ]
  for (const step of steps) recordStep(db, step as never)
  recordPrompt(db, { sessionID: "s1", messageID: "p1", createdAt: BASE - 1_000 })
  recordPrompt(db, { sessionID: "s1", messageID: "p2", createdAt: BASE + 5 * MIN - 1_000 })
  recordStep(db, {
    messageID: "m6",
    sessionID: "s1",
    providerID: "opencode",
    modelID: "model-a",
    createdAt: BASE + 80 * MIN,
    streamedAt: BASE + 80 * MIN + 1_000,
    completedAt: BASE + 80 * MIN + 10_000,
    input: 700,
    cacheRead: 61_000,
    output: 120,
    cost: 0.04,
    finish: "tool-calls",
  })
  // A second step in the subagent session: same provider and model as m4, so
  // the cache-survival report has a comparable pair to read.
  recordStep(db, {
    messageID: "m7",
    sessionID: "s2",
    providerID: "opencode",
    modelID: "model-a",
    createdAt: BASE + 6 * MIN,
    streamedAt: BASE + 6 * MIN + 400,
    completedAt: BASE + 6 * MIN + 9_000,
    input: 600,
    cacheRead: 40_500,
    output: 110,
    cost: 0.003,
    finish: "stop",
  })
  return db
}

function request(db: Database, overrides: Partial<PanelRequest> = {}): PanelRequest {
  return {
    db,
    view: "overview",
    range: "all",
    filters: {},
    granularity: "day",
    turnsScope: "session",
    sort: "",
    sortDesc: true,
    sessionID: "s1",
    sessionStart: BASE,
    now: BASE + 90 * MIN,
    width: 120,
    ...overrides,
  }
}

const text = (lines: readonly PanelLine[]): string => lines.map((line) => line.text).join("\n")

/** The db view's payload, as the panel assembles it. */
const dbInfoOf = (db: Database): DbInfo => dbInfo(db, ":memory:", BASE + 90 * MIN)
const find = (lines: readonly PanelLine[], needle: string): PanelLine | undefined => lines.find((line) => line.text.includes(needle))

describe("buildPanel", () => {
  test("overview: totals, this session and the data coverage", () => {
    const db = seed()
    const lines = buildPanel(request(db, { view: "overview" }))
    expect(lines[0]!.text).toBe("overview · all time")
    expect(text(lines)).toContain("steps 7")
    expect(text(lines)).toContain("this session")
    expect(text(lines)).toContain("data coverage")
    expect(text(lines)).toContain("providers")
    expect(find(lines, "activity")).toBeDefined()
    db.close()
  })

  test("this session is that session, not every session recorded since it started", () => {
    const db = seed()
    const lines = buildPanel(request(db, { view: "overview", sessionID: "s1", sessionStart: BASE }))
    const body = text(lines)
    const block = body.slice(body.indexOf("this session"))
    // s1 alone: m1, m2, m3 and the unfinished m6 — 4 steps, 24.4k uncached
    // (14.9k fresh + 9.5k written) and a 275.4k prompt.
    expect(block).toContain("in 24.4k")
    expect(block).toContain("prompt 275.4k")
    expect(block).toContain("cached 251k")
    expect(block).toContain("fresh 14.9k")
    expect(block).toContain("write 9.5k")
    // The subagent that started later (s2, two steps) is only in the all-time
    // block above.
    expect(body.slice(0, body.indexOf("this session"))).toContain("in 26.5k")
    expect(block).toContain("subagents")
    expect(block).toContain("their own sessions")
    db.close()
  })

  test("the subagent rollup obeys the model filter like the session block does", () => {
    const db = seed()
    const withoutB = text(buildPanel(request(db, { view: "overview", filters: { modelID: "model-b" } })))
    expect(withoutB).not.toContain("subagents")
    // model-a covers both steps of the subagent (m4 and m7).
    const withA = text(buildPanel(request(db, { view: "overview", filters: { modelID: "model-a" } })))
    expect(withA.split("\n").find((line) => line.includes("subagents"))).toContain("2 steps")
    db.close()
  })

  test("the session range covers the session, not the window after it started", () => {
    const db = seed()
    const lines = buildPanel(request(db, { view: "overview", range: "session", sessionID: "s1", sessionStart: BASE }))
    expect(lines[0]!.text).toBe("overview · this session")
    expect(text(lines)).toContain("steps 4")
    expect(text(lines)).toContain("sessions 1")
    db.close()
  })

  test("the session scope is ignored when there is no session to scope to", () => {
    const db = seed()
    const lines = buildPanel(request(db, { view: "overview", range: "session", sessionID: "", sessionStart: undefined }))
    expect(text(lines)).toContain("steps 7")
    expect(text(lines)).toContain("sessions 3")
    db.close()
  })

  test("models: one row per model, with the cache and the providers it ran through, and a cursor", () => {
    const db = seed()
    const lines = buildPanel(request(db, { view: "models" }))
    const rows = lines.filter((line) => line.row?.kind === "model")
    expect(rows.map((line) => line.row!.value).sort()).toEqual(["model-a", "model-b"])
    const modelA = rows.find((line) => line.row!.value === "model-a")!
    expect(modelA.text).toContain("model-a")
    expect(modelA.text).toContain("opencode, opencode-go")
    expect(text(lines)).not.toContain("via Fireworks")
    expect(text(lines)).toContain("2 switches (2 provider)")
    db.close()
  })

  test("models: sorting by hit uses the hit column, not the step count", () => {
    const db = openStatsDb(":memory:")
    for (const [id, at] of [
      ["l1", BASE],
      ["l2", BASE + MIN],
    ] as const) {
      recordStep(db, {
        messageID: id,
        sessionID: "s1",
        providerID: "p",
        modelID: "low-hit",
        input: 100,
        createdAt: at,
        completedAt: at + 1,
        finish: "stop",
      })
    }
    recordStep(db, {
      messageID: "h1",
      sessionID: "s1",
      providerID: "p",
      modelID: "high-hit",
      cacheRead: 100,
      createdAt: BASE + 2 * MIN,
      completedAt: BASE + 2 * MIN + 1,
      finish: "stop",
    })
    const first = buildPanel(request(db, { view: "models", sort: "hit", sortDesc: true })).find(
      (line) => line.row?.kind === "model",
    )!
    // The buggy fallback sorted by steps and put low-hit (two steps) first.
    expect(first.row!.value).toBe("high-hit")
    db.close()
  })

  test("providers: one row per provider, with the models it served", () => {
    const db = seed()
    const lines = buildPanel(request(db, { view: "models", dimension: "provider" }))
    expect(lines[0]!.text).toContain("provider")
    expect(lines[0]!.text).toContain("models")
    expect(text(lines)).toContain("opencode-go")
    expect(text(lines)).toContain("anthropic")
    expect(lines.filter((line) => line.row?.kind === "provider").length).toBeGreaterThan(0)
    db.close()
  })

  test("models: the detail line names the switches and what a switch cost", () => {
    const db = seed()
    const lines = buildPanel(request(db, { view: "models" }))
    const body = text(lines)
    // model-a switched twice against the step before it — m1 opencode → m2
    // opencode-go lost the cache, m3 → m6 changed the model — and one switch of
    // the pair was a provider one.
    expect(body).toContain("2 switches (2 provider)")
    expect(body).toContain("10k lost on a switch")
    db.close()
  })

  test("cache: losses by reason, reuse by model, survival against idle time and the TTL bounds", () => {
    const db = seed()
    const lines = buildPanel(request(db, { view: "cache" }))
    expect(text(lines)).toContain("reuse losses")
    expect(text(lines)).toContain("reuse by model")
    expect(text(lines)).toContain("cache survival against idle time")
    expect(text(lines)).toContain("observed cache TTL bounds")
    expect(text(lines)).toContain("gap")
    db.close()
  })

  test("periods: bucket label, totals row and the granularity switch", () => {
    const db = seed()
    const days = buildPanel(request(db, { view: "periods", granularity: "day" }))
    expect(days[0]!.text).toContain("per day")
    expect(text(days)).toContain("total")
    expect(days.filter((line) => line.row?.kind === "period").length).toBe(1)
    const months = buildPanel(request(db, { view: "periods", granularity: "month" }))
    expect(months[0]!.text).toContain("per month")
    expect(text(months)).toContain("steps")
    db.close()
  })

  test("periods: the detail lists the providers of that bucket", () => {
    const db = openStatsDb(":memory:")
    const DAY = 24 * 60 * 60 * 1_000
    recordStep(db, {
      messageID: "a",
      sessionID: "s1",
      providerID: "p-one",
      modelID: "m",
      input: 10,
      createdAt: BASE,
      completedAt: BASE + 1_000,
      finish: "stop",
    })
    recordStep(db, {
      messageID: "b",
      sessionID: "s2",
      providerID: "p-two",
      modelID: "m",
      input: 10,
      createdAt: BASE + DAY,
      completedAt: BASE + DAY + 1_000,
      finish: "stop",
    })
    const days = buildPanel(request(db, { view: "periods", granularity: "day" }))
    // Rows are newest first: the first one is the second day, p-two.
    const first = days.find((line) => line.row?.kind === "period")!
    const detail = buildPanel(request(db, { view: "periods", granularity: "day", detail: first.row }))
    expect(text(detail)).toContain("p-two")
    expect(text(detail)).not.toContain("p-one")
    db.close()
  })

  test("periods: the total counts a session once, not once per bucket", () => {
    const db = openStatsDb(":memory:")
    for (const [messageID, at] of [
      ["a", BASE],
      ["b", BASE + 2 * 24 * 60 * MIN],
    ] as const) {
      recordStep(db, {
        messageID,
        sessionID: "s1",
        providerID: "p",
        modelID: "m",
        input: 10,
        createdAt: at,
        completedAt: at + 1_000,
        finish: "stop",
        recordedAt: at,
      })
    }
    const lines = buildPanel(request(db, { view: "periods", granularity: "day" }))
    const header = lines.find((line) => line.text.startsWith("period") && line.text.includes("prompt") && line.text.includes("cached"))!
    const total = lines.find((line) => line.text.startsWith("total"))!
    // The period column grows with the panel, so the columns are located by
    // their header instead of by a hard-coded offset.
    const column = (start: string, end: string): string => {
      const from = header.text.indexOf(start)
      const to = header.text.indexOf(end)
      expect(from).toBeGreaterThanOrEqual(0)
      expect(to).toBeGreaterThan(from)
      return total.text.slice(from, to).trim()
    }
    expect(column("steps", "sess")).toBe("2") // steps, both days
    expect(column("sess", "prompt")).toBe("1") // one session, not two
    db.close()
  })

  test("latency: overall percentiles and a breakdown by the group that matters", () => {
    const db = seed()
    const lines = buildPanel(request(db, { view: "latency" }))
    expect(text(lines)).toContain("tps")
    expect(text(lines)).toContain("rtps")
    expect(text(lines)).toContain("ttft")
    expect(text(lines)).toContain("by group")
    expect(text(lines)).toContain("model-a")
    const scoped = buildPanel(request(db, { view: "latency", filters: { modelID: "model-b" } }))
    expect(text(scoped)).not.toContain("model-a")
    db.close()
  })

  test("sessions: one row per session, subagents indented and rolled up", () => {
    const db = seed()
    const lines = buildPanel(request(db, { view: "sessions" }))
    expect(text(lines)).toContain("Main session")
    expect(text(lines)).toContain("↳ Subagent")
    expect(text(lines)).toContain("subagents")
    expect(text(lines)).toContain("hit")
    db.close()
  })

  test("sessions: the this-session range lists that session instead of failing", () => {
    const db = seed()
    const lines = buildPanel(request(db, { view: "sessions", range: "session" }))
    expect(lines.some((line) => line.text.includes("stats query failed"))).toBe(false)
    expect(lines.filter((line) => line.row?.kind === "session").map((line) => line.row!.value)).toEqual(["s1"])
    db.close()
  })

  test("sessions: the default sort is newest first", () => {
    const db = openStatsDb(":memory:")
    recordStep(db, { messageID: "a", sessionID: "s1", providerID: "p", modelID: "m", input: 10, createdAt: BASE, completedAt: BASE + 1, finish: "stop" })
    recordStep(db, { messageID: "b", sessionID: "s2", providerID: "p", modelID: "m", input: 10, createdAt: BASE + MIN, completedAt: BASE + MIN + 1, finish: "stop" })
    const first = buildPanel(request(db, { view: "sessions" })).find((line) => line.row?.kind === "session")!
    expect(first.row!.value).toBe("s2")
    db.close()
  })

  test("turns: the default sort is newest first", () => {
    const db = openStatsDb(":memory:")
    recordPrompt(db, { sessionID: "s1", messageID: "p1", createdAt: BASE })
    recordPrompt(db, { sessionID: "s1", messageID: "p2", createdAt: BASE + MIN })
    recordStep(db, { messageID: "a1", sessionID: "s1", providerID: "p", modelID: "m1", input: 10, createdAt: BASE + 1, completedAt: BASE + 2, finish: "stop" })
    recordStep(db, {
      messageID: "a2",
      sessionID: "s1",
      providerID: "p",
      modelID: "m2",
      input: 10,
      createdAt: BASE + MIN + 1,
      completedAt: BASE + MIN + 2,
      finish: "stop",
    })
    const first = buildPanel(request(db, { view: "turns" })).find((line) => line.row?.kind === "turn")!
    expect(first.text).toContain("m2")
    db.close()
  })

  test("turns: the open session by default, every session when asked", () => {
    const db = seed()
    const session = buildPanel(request(db, { view: "turns" }))
    expect(session[0]!.text).toContain("turn")
    expect(text(session)).not.toContain("Docs pass")
    const all = buildPanel(request(db, { view: "turns", turnsScope: "all" }))
    expect(text(all)).toContain("Docs pass")
    db.close()
  })

  test("turns: the this-session range wins over the all-sessions scope", () => {
    const db = seed()
    const session = buildPanel(request(db, { view: "turns", range: "session", turnsScope: "session" }))
    const all = buildPanel(request(db, { view: "turns", range: "session", turnsScope: "all" }))
    expect(all.some((line) => line.text.includes("stats query failed"))).toBe(false)
    // A persisted "all" scope must not add a title column or widen the range.
    expect(text(all)).toBe(text(session))
    const rows = all.filter((line) => line.row?.kind === "turn")
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.every((line) => line.row!.value === "s1")).toBe(true)
    db.close()
  })

  test("keeps the panel's own chrome out of the view builders", () => {
    // The header, the view tabs, the key hints and the help overlay belong to
    // the component; the builders only produce the view itself.
    const db = seed()
    const lines = buildPanel(request(db, { view: "overview" }))
    expect(text(lines)).not.toContain("usage insights")
    expect(text(lines)).not.toContain("? help")
    db.close()
  })
})

describe("filters and detail", () => {
  test("a model filter narrows every view", () => {
    const db = seed()
    const lines = buildPanel(request(db, { view: "models", filters: { modelID: "model-b" } }))
    const rows = lines.filter((line) => line.row?.kind === "model")
    expect(rows).toHaveLength(1)
    expect(rows[0]!.row!.value).toBe("model-b")
    db.close()
  })

  test("a provider filter narrows every view", () => {
    const db = seed()
    const lines = buildPanel(request(db, { view: "models", filters: { provider: "opencode-go" } }))
    // Only model-a ran through opencode-go: model-b came through anthropic.
    const rows = lines.filter((line) => line.row?.kind === "model")
    expect(rows.map((line) => line.row!.value)).toEqual(["model-a"])
    db.close()
  })

  test("a provider filter narrows the provider rows", () => {
    const db = seed()
    const lines = buildPanel(request(db, { view: "models", dimension: "provider", filters: { provider: "anthropic" } }))
    expect(text(lines)).toContain("anthropic")
    expect(text(lines)).not.toContain("opencode-go")
    db.close()
  })

  test("drilling into a model shows its providers and its latency per provider", () => {
    const db = seed()
    const lines = buildPanel(request(db, { view: "models", detail: { kind: "model", value: "model-a" } }))
    expect(lines[0]!.text).toBe("model model-a")
    expect(text(lines)).toContain("hit")
    expect(text(lines)).toContain("opencode-go")
    expect(text(lines)).toContain("by group")
    expect(text(lines)).toContain("backspace")
    // The back hint is for the TUI; the desktop panel filters hint lines out.
    expect(lines.find((line) => line.text.includes("backspace"))?.hint).toBe(true)
    db.close()
  })

  test("drilling into a provider shows its models and its latency", () => {
    const db = seed()
    const lines = buildPanel(request(db, { view: "models", dimension: "provider", detail: { kind: "provider", value: "opencode" } }))
    expect(lines[0]!.text).toBe("provider opencode")
    expect(text(lines)).toContain("model-a")
    expect(text(lines)).toContain("by group")
    db.close()
  })

  test("drilling into a period lists the providers that were active", () => {
    const db = seed()
    const days = buildPanel(request(db, { view: "periods" }))
    const key = days.find((line) => line.row?.kind === "period")!.row!.value
    const lines = buildPanel(request(db, { view: "periods", detail: { kind: "period", value: key } }))
    expect(lines[0]!.text).toBe(`period ${key}`)
    expect(text(lines)).toContain("opencode")
    expect(text(lines)).toContain("models")
    db.close()
  })

  test("drilling into a session lists its turns", () => {
    const db = seed()
    const lines = buildPanel(request(db, { view: "sessions", detail: { kind: "session", value: "s3" } }))
    expect(lines[0]!.text).toBe("session s3")
    expect(text(lines)).toContain("newest first")
    db.close()
  })
})

describe("list-price estimates", () => {
  function estimatedDb(): Database {
    const db = openStatsDb(":memory:")
    recordStep(db, {
      messageID: "est",
      sessionID: "s1",
      providerID: "opencode-go",
      modelID: "m",
      input: 2_591,
      cacheRead: 514_944,
      output: 564,
      reasoning: 3_239,
      cost: 0,
      listCost: 0.004215282,
      createdAt: BASE,
      completedAt: BASE + 1_000,
      finish: "stop",
    })
    return db
  }

  test("the overview marks an estimate and pricing off hides it", () => {
    const db = estimatedDb()
    expect(text(buildPanel(request(db, { view: "overview" })))).toContain("≈ $0.0042")
    expect(text(buildPanel(request(db, { view: "overview", estimates: false })))).not.toContain("≈")
    db.close()
  })

  test("the models view shows the estimate in the cost column", () => {
    const db = estimatedDb()
    expect(text(buildPanel(request(db, { view: "models" })))).toContain("≈$0.0042")
    expect(text(buildPanel(request(db, { view: "models", estimates: false })))).not.toContain("≈")
    db.close()
  })
})

describe("non-step usage", () => {
  test("overview, sessions and periods include compaction/title money", () => {
    const db = openStatsDb(":memory:")
    recordStep(db, {
      messageID: "a",
      sessionID: "s1",
      providerID: "p",
      modelID: "m",
      input: 100,
      cost: 0.1,
      createdAt: BASE,
      completedAt: BASE + 1_000,
      finish: "stop",
    })
    recordUsage(db, { id: "u1", sessionID: "s1", source: "compaction", at: BASE + 2_000, cost: 0.02 })
    const overviewText = text(buildPanel(request(db, { view: "overview" })))
    expect(overviewText).toContain("$0.1200")
    expect(overviewText).toContain("other")
    expect(overviewText).toContain("$0.0200")
    const sessionsText = text(buildPanel(request(db, { view: "sessions" })))
    expect(sessionsText).toContain("$0.1200")
    expect(sessionsText).toContain("other $0.0200")
    expect(text(buildPanel(request(db, { view: "periods" })))).toContain("$0.1200")
    db.close()
  })
})

describe("the db view", () => {
  test("shows where the file lives, what it holds and what each prune would remove", () => {
    const db = seed()
    const lines = buildPanel(
      request(db, {
        view: "db",
        database: dbInfoOf(db),
      }),
    )
    const body = text(lines)
    expect(body).toContain("steps")
    expect(body).toContain("schema v")
    expect(body).toContain("actions")
    expect(body).toContain("list-price estimates")
    expect(lines.filter((line) => line.row?.kind === "prune").length).toBe(3)
    expect(body).toContain("365 days")
    // The last selectable row deletes everything; it is not another cutoff.
    const wipe = lines.find((line) => line.row?.kind === "wipe")
    expect(wipe?.row?.value).toBe("all")
    expect(wipe?.tone).toBe("warning")
    expect(wipe?.text).toContain("wipe everything")
    expect(wipe?.text).toContain("3 sessions")
    expect(wipe?.text).toContain("cannot be undone")
    // The key instructions are for the TUI; the desktop panel filters them out.
    expect(lines.find((line) => line.text.includes("pick an action"))?.hint).toBe(true)
    db.close()
  })

  test("counts the $0 steps that still need an estimate", () => {
    const db = openStatsDb(":memory:")
    recordStep(db, { messageID: "u1", sessionID: "s", providerID: "opencode-go", modelID: "m", input: 10, cost: 0, createdAt: BASE })
    const lines = buildPanel(request(db, { view: "db", database: dbInfoOf(db) }))
    expect(text(lines)).toContain("1 $0 steps without a known price")
    // Pricing off removes the action from the view entirely.
    const hidden = buildPanel(request(db, { view: "db", database: dbInfoOf(db), estimates: false }))
    expect(text(hidden)).not.toContain("list estimates")
    db.close()
  })

  test("without the file behind it, the view says so instead of inventing one", () => {
    const db = seed()
    const lines = buildPanel(request(db, { view: "db" }))
    expect(lines[0]!.tone).toBe("warning")
    expect(text(lines)).toContain("unavailable")
    db.close()
  })
})

describe("view plumbing", () => {
  test("keeps the documented view order", () => {
    expect([...PANEL_VIEWS]).toEqual(["overview", "models", "tokens", "cache", "periods", "latency", "sessions", "turns", "db"])
  })

  test("explains the client-only Go view instead of querying the database", () => {
    const db = seed()
    const lines = buildPanel(request(db, { view: "go" }))
    expect(text(lines)).toContain("TUI and Desktop")
    db.close()
  })

  test("cycles the sort keys of a view", () => {
    const keys = sortKeys("models")
    expect(keys[0]).toBe("steps")
    expect(nextSort("models", "steps", 1)).toBe("cached")
    expect(nextSort("models", keys[keys.length - 1]!, 1)).toBe("steps")
    expect(nextSort("overview", "steps", 1)).toBe("steps")
    expect(defaultSort("turns")).toBe("time")
  })

  test("labels a drill-down target", () => {
    expect(detailLabel({ kind: "model", value: "m", variant: "max" })).toBe("model m max")
    expect(detailLabel({ kind: "session", value: "s" })).toBe("session s")
    expect(detailLabel({ kind: "provider", value: "opencode-go" })).toBe("provider opencode-go")
    expect(detailLabel({ kind: "wipe", value: "all" })).toBe("wipe all recorded usage")
  })

  test("never throws: an unreadable database becomes a line", () => {
    const db = seed()
    db.close()
    const lines = buildPanel(request(db, { view: "models" }))
    expect(lines[0]!.tone).toBe("warning")
    expect(lines[0]!.text).toContain("stats query failed")
  })

  test("sanitizes state that came from an older version", () => {
    const settings = sanitizePanelSettings({ view: "nope", range: "nope", granularity: "nope", turnsScope: "all", modelID: "m" } as never)
    expect(settings.view).toBe("overview")
    expect(settings.range).toBe("all")
    expect(settings.granularity).toBe("day")
    expect(settings.turnsScope).toBe("all")
    expect(settings.modelID).toBe("m")
  })
})

describe("what a view pays for", () => {
  /** The narrow step projection every analysis view reads. */
  const STEP_QUERY = "message_id AS messageID"
  /** The step before the range, loaded for the pair-based reports. */
  const BOUNDARY_QUERY = "ORDER BY COALESCE(created_at, recorded_at) DESC, message_id DESC LIMIT 1"
  /** What the file holds, read by `dbInfo` for the db view alone. */
  const DBINFO_QUERY = "FROM meta"

  /** The database, with every prepared statement remembered. */
  function watched(db: Database): { handle: Database; sql: string[] } {
    const sql: string[] = []
    const handle = new Proxy(db, {
      get(target, property, receiver) {
        const value = Reflect.get(target, property, receiver)
        if (property === "query") {
          return (text: string) => {
            sql.push(text)
            return target.query(text)
          }
        }
        return typeof value === "function" ? value.bind(target) : value
      },
    }) as Database
    return { handle, sql }
  }

  const count = (sql: readonly string[], marker: string) => sql.filter((text) => text.includes(marker)).length

  test("waits for the rows of one view at a time", () => {
    const db = seed()
    const { handle, sql } = watched(db)
    buildPanel(request(handle, { view: "models" }))
    // Two reads at most: the grouped query and the reuse per model.
    expect(count(sql, STEP_QUERY)).toBeLessThanOrEqual(2)
    db.close()
  })

  test("sessions, turns and db never read the steps themselves", () => {
    for (const view of ["sessions", "turns", "db"] as PanelView[]) {
      const db = seed()
      const { handle, sql } = watched(db)
      buildPanel(request(handle, { view, ...(view === "db" ? { database: dbInfoOf(db) } : {}) }))
      expect(count(sql, STEP_QUERY)).toBe(0)
      db.close()
    }
  })

  test("nothing asks SQLite for a window function", () => {
    const db = seed()
    const { handle, sql } = watched(db)
    for (const view of ["overview", "models", "tokens", "cache", "periods", "latency"] as PanelView[]) {
      buildPanel(request(handle, { view }))
    }
    // Percentiles and pair comparisons are folded in JS over narrow rows: a
    // window function here would cost more than the fold it replaces.
    expect(sql.filter((text) => text.includes("OVER (")).length).toBe(0)
    db.close()
  })

  test("only a ranged pair report loads the step before the range", () => {
    const db = seed()
    const { handle, sql } = watched(db)
    // All time has no boundary to look for.
    buildPanel(request(handle, { view: "cache" }))
    expect(count(sql, BOUNDARY_QUERY)).toBe(0)
    // A range that starts before the seeded steps, so the seek runs.
    buildPanel(request(handle, { view: "cache", range: "today", now: BASE + 10 * MIN }))
    expect(count(sql, BOUNDARY_QUERY)).toBeGreaterThan(0)
    db.close()
  })

  test("the file's own numbers are asked for by the db view, not by others", () => {
    const db = seed()
    const { handle, sql } = watched(db)
    buildPanel(request(handle, { view: "overview" }))
    expect(count(sql, DBINFO_QUERY)).toBe(0)
    // The panel passes the payload it assembled for the db view.
    expect(text(buildPanel(request(handle, { view: "db", database: dbInfoOf(db) })))).toContain("what it holds")
    db.close()
  })

  test("the db view's retention rows show the cutoff date the prune uses", () => {
    const db = seed()
    const now = BASE + 90 * MIN
    const view = buildPanel(request(db, { view: "db", database: dbInfo(db, ":memory:", now) }))
    const body = text(view)
    expect(body).toContain("older than")
    // 30 days before `now`, formatted the same way the view does.
    expect(body).toContain(new Date(now - 30 * 24 * 60 * 60 * 1000).toLocaleDateString("en-GB"))
    // The row is the cursor's target: Enter prunes from this cutoff.
    expect(view.find((line) => line.row?.kind === "prune")?.row?.value).toBe("30")
    db.close()
  })
})

describe("each view builds", () => {
  for (const view of PANEL_VIEWS) {
    test(`${view} renders something`, () => {
      const db = seed()
      const lines = buildPanel(request(db, { view: view as PanelView }))
      expect(lines.length).toBeGreaterThan(0)
      expect(lines.some((line) => line.text.trim() !== "")).toBe(true)
      db.close()
    })
  }
})

describe("the responsive panel", () => {
  // The widths the Desktop can measure: the narrowest supported report, the
  // 520px default, the widened panel in the bug report, and the server cap.
  const widths = [34, 40, 48, 60, 68, 72, 86, 97, 120, 200]

  test("no view or detail emits a line wider than the panel it asked for", () => {
    const db = seed()
    for (const width of widths) {
      for (const view of PANEL_VIEWS) {
        const lines = buildPanel(
          request(db, { view, width, ...(view === "db" ? { database: dbInfoOf(db) } : {}) }),
        )
        for (const line of lines) {
          expect(line.text.length, `${view} @ ${width}: ${line.text}`).toBeLessThanOrEqual(width)
        }
      }
      const modelDetail = buildPanel(request(db, { view: "models", width, detail: { kind: "model", value: "model-a" } }))
      const providerDetail = buildPanel(request(db, { view: "models", dimension: "provider", width, detail: { kind: "provider", value: "opencode" } }))
      for (const line of [...modelDetail, ...providerDetail]) {
        expect(line.text.length, `detail @ ${width}: ${line.text}`).toBeLessThanOrEqual(width)
      }
    }
    db.close()
  })

  test("the spend columns survive a narrow panel", () => {
    const db = seed()
    for (const width of [40, 68]) {
      const sessions = buildPanel(request(db, { view: "sessions", width })).filter((line) => line.row?.kind === "session")
      expect(sessions.length).toBeGreaterThan(0)
      for (const line of sessions) expect(line.text).toContain("$")
      const periods = buildPanel(request(db, { view: "periods", width })).filter((line) => line.row?.kind === "period")
      expect(periods.length).toBeGreaterThan(0)
      for (const line of periods) expect(line.text).toContain("$")
    }
    db.close()
  })

  test("a wide panel lets the model name and the providers through", () => {
    const db = seed()
    const lines = buildPanel(request(db, { view: "models", width: 120 }))
    const header = lines.find((line) => line.text.includes("model") && line.text.includes("steps") && line.text.includes("prompt"))!.text
    expect(header).toContain("model")
    expect(header).toContain("providers")
    expect(text(lines)).toContain("model-a")
    expect(text(lines)).toContain("opencode")
    db.close()
  })
})
