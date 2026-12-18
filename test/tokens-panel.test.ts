import type { Database } from "bun:sqlite"
import { describe, expect, test } from "bun:test"
import { buildPanel, type PanelRequest } from "../server/panel-build"
import {
  openStatsDb,
  recordContextItem,
  recordPrompt,
  recordStep,
  upsertSession,
} from "../server/stats/db"

const BASE = 1_800_000_000_000
const MIN = 60_000

function request(db: Database, overrides: Partial<PanelRequest> = {}): PanelRequest {
  return {
    db,
    view: "tokens",
    range: "all",
    filters: {},
    granularity: "day",
    turnsScope: "all",
    sort: "",
    sortDesc: true,
    sessionID: "",
    sessionStart: undefined,
    now: BASE + 10 * MIN,
    width: 110,
    ...overrides,
  }
}

function seed(): Database {
  const db = openStatsDb(":memory:")
  upsertSession(db, { sessionID: "s1", title: "Main", directory: "/code/app", startedAt: BASE })
  upsertSession(db, { sessionID: "s2", parentID: "s1", title: "Child", directory: "/code/app", startedAt: BASE + MIN })
  recordStep(db, {
    messageID: "m1", sessionID: "s1", providerID: "opencode", modelID: "m", agent: "build",
    input: 1_000, cacheRead: 9_000, output: 100, cost: 0.02, createdAt: BASE, completedAt: BASE + 1_000, finish: "stop",
  })
  recordStep(db, {
    messageID: "m2", sessionID: "s1", providerID: "opencode", modelID: "m", agent: "build",
    input: 20_000, cacheRead: 1_000, output: 200, cost: 0.03, createdAt: BASE + MIN, completedAt: BASE + MIN + 1_000, finish: "stop",
  })
  recordStep(db, {
    messageID: "m3", sessionID: "s2", providerID: "opencode", modelID: "m", agent: "plan",
    input: 500, cacheRead: 4_500, output: 50, cost: 0.01, createdAt: BASE + 2 * MIN, completedAt: BASE + 2 * MIN + 1_000, finish: "stop",
  })
  recordPrompt(db, { sessionID: "s1", messageID: "p1", createdAt: BASE + 30_000, sizeChars: 2_000, kind: "prompt" })
  recordContextItem(db, {
    id: "t1", sessionID: "s1", at: BASE + 40_000, kind: "tool", name: "shell", sizeChars: 8_000,
  })
  return db
}

describe("tokens view assembly", () => {
  test("contains every diagnostic section and leaves a slot for live fixed-context", () => {
    const db = seed()
    const lines = buildPanel(request(db))
    const text = lines.map((line) => line.text).join("\n")
    expect(text).toContain("what entered the context")
    expect(text).toContain("shell")
    expect(text).toContain("prompt")
    expect(lines.filter((line) => line.slot === "fixedContext")).toHaveLength(1)
    expect(text).toContain("cost to start a session")
    expect(text).toContain("what to do")
    for (const line of lines) expect(line.text.length).toBeLessThanOrEqual(110)
    db.close()
  })

  test("ignores model and provider filters in tokens, keeping the full period", () => {
    const db = seed()
    const base = buildPanel(request(db)).map((line) => line.text)
    const filtered = buildPanel(request(db, { filters: { modelID: "not-a-model", provider: "nope" } })).map(
      (line) => line.text,
    )
    expect(filtered).toEqual(base)
    db.close()
  })

  test("the sessions view adds the largest-conversations rollup", () => {
    const db = seed()
    const lines = buildPanel(request(db, { view: "sessions" }))
    const text = lines.map((line) => line.text).join("\n")
    expect(text).toContain("largest conversations")
    const conversation = lines.find((line) => line.row?.kind === "conversation")
    expect(conversation?.row?.value).toBe("s1")
    expect(conversation?.text).toContain("Main")
    db.close()
  })

  test("the db view lists every maintenance action as a selectable row in the same order", () => {
    const db = seed()
    const lines = buildPanel(
      request(db, {
        view: "db",
        database: {
          path: "usage.db",
          bytes: 1,
          walBytes: undefined,
          schemaVersion: 15,
          tables: [],
          firstAt: undefined,
          lastAt: undefined,
          removable: [
            { days: 30, steps: 1 },
            { days: 90, steps: 2 },
            { days: 365, steps: 3 },
          ],
          unpriced: 4,
        },
      }),
    )
    const kinds = lines.map((line) => line.row?.kind).filter((kind) => kind !== undefined)
    expect(kinds).toEqual(["prune", "prune", "prune", "backfill", "backfillHost", "vacuum", "wipe"])
    db.close()
  })
})


describe("recommendation rows and details", () => {
  function seed(): Database {
    const db = openStatsDb(":memory:")
    const hour = 60 * MIN
    upsertSession(db, { sessionID: "s_long", title: "Long refactor", directory: "/code/app", startedAt: BASE })
    recordStep(db, {
      messageID: "m1", sessionID: "s_long", providerID: "opencode", modelID: "m", agent: "build",
      input: 1_000, output: 0, cost: 0.01, createdAt: BASE, completedAt: BASE + 1_000, finish: "stop",
    })
    recordStep(db, {
      messageID: "m2", sessionID: "s_long", providerID: "opencode", modelID: "m", agent: "build",
      input: 1_000_000, output: 0, cost: 0.5, createdAt: BASE + hour, completedAt: BASE + hour + 1_000, finish: "stop",
    })
    recordStep(db, {
      messageID: "m3", sessionID: "s_long", providerID: "opencode", modelID: "m", agent: "build",
      input: 1_000_000, output: 0, cost: 0.5, createdAt: BASE + 25 * hour, completedAt: BASE + 25 * hour + 1_000, finish: "stop",
    })
    recordPrompt(db, { sessionID: "s_long", messageID: "p1", createdAt: BASE + 30 * MIN, sizeChars: 1_000, kind: "prompt" })
    for (let index = 0; index < 3; index += 1) {
      recordContextItem(db, {
        id: `skill_${index}`,
        sessionID: "s_long",
        at: BASE + 35 * MIN + index,
        kind: "skill",
        name: "frontend",
        sizeChars: 1,
      })
    }
    recordContextItem(db, { id: "tool_1", sessionID: "s_long", at: BASE + 40 * MIN, kind: "tool", name: "shell", sizeChars: 500 })
    return db
  }

  test("recommendation lines are selectable and the detail names the skill and affected conversations", () => {
    const db = seed()
    const lines = buildPanel(request(db))
    const recRows = lines.filter((line) => line.row?.kind === "recommendation")
    expect(recRows.length).toBeGreaterThan(0)
    expect(recRows.some((line) => line.row?.value === "unused-skill" && line.text.includes('skill "frontend"'))).toBe(true)
    expect(recRows.some((line) => line.row?.value === "long-conversation" && line.text.includes("longer than 24 h"))).toBe(true)
    const skillDetail = buildPanel(
      request(db, { detail: { kind: "recommendation", value: "unused-skill" } }),
    ).map((line) => line.text).join("\n")
    expect(skillDetail).toContain("recommendation · unused-skill")
    expect(skillDetail).toContain("frontend · loaded 3×")
    expect(skillDetail).toContain("threshold: loaded at least 3 times")
    const longDetail = buildPanel(
      request(db, { detail: { kind: "recommendation", value: "long-conversation" } }),
    ).map((line) => line.text).join("\n")
    expect(longDetail).toContain("recommendation · long-conversation")
    expect(longDetail).toContain("Long refactor")
    expect(longDetail).toContain("threshold: span between the first and last step above 24 h")
    db.close()
  })
})
