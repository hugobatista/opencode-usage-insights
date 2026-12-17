import type { Database } from "bun:sqlite"
import { describe, expect, test } from "bun:test"
import { buildPanel, type PanelRequest } from "../src/panel-build"
import {
  openStatsDb,
  recordContextItem,
  recordPrompt,
  recordStandingSnapshot,
  recordStep,
  upsertSession,
} from "../src/stats/db"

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
  recordStandingSnapshot(db, {
    agent: "build",
    directory: "/code/app",
    fingerprint: "f1",
    rows: { agentPrompt: 1_000, instructions: 2_000, tools: 3_000, skills: 0, codemode: 500, other: 0 },
    toolsCount: 4,
    skillsCount: 0,
    at: BASE,
  })
  recordStandingSnapshot(db, {
    agent: "build",
    directory: "/code/app",
    fingerprint: "f2",
    rows: { agentPrompt: 1_000, instructions: 1_000, tools: 13_000, skills: 0, codemode: 500, other: 0 },
    toolsCount: 4,
    skillsCount: 0,
    at: BASE + 5 * MIN,
  })
  return db
}

describe("tokens view assembly", () => {
  test("contains every diagnostic section and leaves a slot for live standing", () => {
    const db = seed()
    const lines = buildPanel(request(db))
    const text = lines.map((line) => line.text).join("\n")
    expect(text).toContain("what entered the context")
    expect(text).toContain("shell")
    expect(text).toContain("prompt")
    expect(lines.filter((line) => line.slot === "standing")).toHaveLength(1)
    expect(text).toContain("cost to start a session")
    expect(text).toContain("what to do")
    expect(text).toContain("standing history")
    expect(text).toContain("since ")
    expect(text).toContain("total 6.5k → 15.5k")
    expect(text).toContain("tools +10k")
    for (const line of lines) expect(line.text.length).toBeLessThanOrEqual(110)
    db.close()
  })

  test("hides folders and history labels with the hidden switch", () => {
    const db = seed()
    const shown = buildPanel(request(db, { hidden: false }))
      .map((line) => line.text)
      .join("\n")
    const hidden = buildPanel(request(db, { hidden: true }))
      .map((line) => line.text)
      .join("\n")
    expect(shown).toContain("app")
    expect(hidden).toContain("[hidden]")
    expect(hidden).not.toContain("· app")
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

  test("drills into a standing history row and shows every snapshot", () => {
    const db = seed()
    const lines = buildPanel(
      request(db, { detail: { kind: "standing", value: "build", variant: "/code/app" } }),
    )
    const text = lines.map((line) => line.text).join("\n")
    expect(text).toContain("standing build · app")
    expect(text).toContain("13k")
    expect(text).toContain("counts at latest: tools 4")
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

  test("the db view offers the host backfill row and keeps maintenance rows selectable", () => {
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
          removable: [],
          unpriced: 0,
        },
      }),
    )
    expect(lines.some((line) => line.row?.kind === "backfillHost")).toBe(true)
    db.close()
  })
})
