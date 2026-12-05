import { describe, expect, test } from "bun:test"
import type { Totals } from "../src/core"
import { badgeForSession, badgeLabel, lineFor, lineTextFor, toneClass } from "../src/gui/line"
import type { RuntimeMessage } from "../src/line"
import { sessionSummaryLines } from "../src/panel-data"
import type { Overview } from "../src/stats/queries"

const MODEL = { providerID: "opencode", id: "deepseek-v4.1-flash" }

function turn(messageID: string): RuntimeMessage[] {
  return [
    { id: `prt_${messageID}`, type: "user", time: { created: 1_000 } },
    {
      id: messageID,
      type: "assistant",
      time: { created: 1_001, completed: 1_005 },
      model: MODEL,
      tokens: { input: 1_000, output: 50, reasoning: 0, cache: { read: 50_000, write: 0 } },
      cost: 0.02,
    },
  ]
}

const messages = [...turn("msg_gui_1"), ...turn("msg_gui_2")]
const session: Totals = {
  steps: 2,
  input: 2_000,
  cached: 100_000,
  cacheWrite: 0,
  output: 100,
  reasoning: 0,
  cost: 0.04,
  listCost: 0.25,
}
const options = { estimates: true }

describe("the desktop line helpers", () => {
  test("computes the same turn as the TUI from the synced transcript", () => {
    const stats = lineFor({ messages, session, status: "idle" })
    expect(stats).toBeDefined()
    expect(stats!.providerID).toBe("opencode")
    expect(stats!.modelID).toBe("deepseek-v4.1-flash")
    expect(stats!.totals.output).toBe(50)
    expect(lineTextFor(stats, options)).toContain("cost $0.0200")
  })

  test("shows the session total in every state", () => {
    const idle = badgeForSession({ status: "idle", messages: () => messages, totals: () => session }, options)
    const running = badgeForSession({ status: "running", messages: () => messages, totals: () => session }, options)
    const unknown = badgeForSession({ status: undefined, messages: () => messages, totals: () => session }, options)
    expect(idle?.label).toBe("$0.0400 + ≈ $0.2500")
    expect(running?.label).toBe("$0.0400 + ≈ $0.2500")
    expect(unknown?.label).toBe("$0.0400 + ≈ $0.2500")
    expect(idle?.title).toContain("cost $0.0200")
    expect(idle?.title).toContain("cost $0.0400 + ≈ $0.2500")
    expect(running?.title).toContain("sess in 2k (102k), cached 100k, out 100, cost $0.0400 + ≈ $0.2500")
  })

  test("matches the session block of Turns insights", () => {
    const badge = badgeForSession({ status: "idle", messages: () => messages, totals: () => session }, options)!
    const usage: Overview = {
      ...session,
      sessions: 1,
      prompts: 1,
      firstAt: undefined,
      lastAt: undefined,
      cacheHitRatio: undefined,
      tps: undefined,
      requestTps: undefined,
      ttft: undefined,
    }
    const summary = sessionSummaryLines(usage, 60)
      .map((line) => line.text)
      .join("\n")
    expect(summary).toContain(badge.label)
  })

  test("does not read the transcript or the catalog while the turn is running", () => {
    let reads = 0
    let prices = 0
    const badge = badgeForSession(
      {
        status: "running",
        messages: () => {
          reads += 1
          return messages
        },
        totals: () => session,
        price: () => {
          prices += 1
          return undefined
        },
      },
      options,
    )
    expect(badge?.label).toBe("$0.0400 + ≈ $0.2500")
    expect(reads).toBe(0)
    expect(prices).toBe(0)

    const idle = badgeForSession(
      {
        status: "idle",
        messages: () => {
          reads += 1
          return messages
        },
        totals: () => session,
        price: () => {
          prices += 1
          return undefined
        },
      },
      options,
    )
    expect(idle).toBeDefined()
    expect(reads).toBe(1)
  })

  test("hides the badge when the cost field is off", () => {
    const hidden = { estimates: true, fields: { cost: false } }
    expect(badgeForSession({ status: "idle", messages: () => messages, totals: () => session }, hidden)).toBeUndefined()
    expect(badgeForSession({ status: "running", messages: () => messages, totals: () => session }, hidden)).toBeUndefined()
  })

  test("restores the per-turn badge when the session field is off", () => {
    const turnOnly = { estimates: true, fields: { session: false } }
    const idle = badgeForSession({ status: "idle", messages: () => messages, totals: () => undefined }, turnOnly)
    const running = badgeForSession({ status: "running", messages: () => messages, totals: () => undefined }, turnOnly)
    expect(idle?.label).toBe("$0.0200")
    expect(running).toBeUndefined()
  })

  test("hides the badge without session totals", () => {
    expect(badgeForSession({ status: "idle", messages: () => messages, totals: () => undefined }, options)).toBeUndefined()
    expect(badgeForSession({ status: "running", messages: () => messages, totals: () => undefined }, options)).toBeUndefined()
  })

  test("keeps the session total when the transcript cannot be read", () => {
    const badge = badgeForSession(
      {
        status: "idle",
        messages: () => {
          throw new Error("unreadable")
        },
        totals: () => session,
        price: () => undefined,
      },
      options,
    )
    expect(badge?.label).toBe("$0.0400 + ≈ $0.2500")
    expect(badge?.title).toContain("sess")
  })

  test("drops the estimate from the session badge when pricing is off", () => {
    const badge = badgeForSession(
      { status: "running", messages: () => messages, totals: () => session },
      { estimates: false },
    )
    expect(badge?.label).toBe("$0.0400")
    expect(badge?.title).not.toContain("≈")
  })

  test("hides the cost label when the cost field is off", () => {
    const stats = lineFor({ messages, session, status: "idle" })!
    expect(badgeLabel(stats, { estimates: true })).toContain("$")
    expect(badgeLabel(stats, { estimates: true, fields: { cost: false } })).toBeUndefined()
    expect(badgeLabel(undefined, { estimates: true })).toBeUndefined()
  })

  test("drops the list estimate from the badge label when pricing is off", () => {
    const covered = lineFor({
      messages: [
        { id: "prt_covered", type: "user", time: { created: 1_000 } },
        {
          id: "msg_gui_estimate",
          type: "assistant",
          time: { created: 1_001, completed: 1_005 },
          model: MODEL,
          tokens: { input: 1_000, output: 50, reasoning: 0, cache: { read: 0, write: 0 } },
          cost: 0,
          listCost: 0.25,
        },
      ],
      session: undefined,
      status: "idle",
    })!
    expect(badgeLabel(covered, { estimates: true })).toBe("≈ $0.2500")
    expect(badgeLabel(covered, { estimates: false })).toBe("$0")
  })

  test("shows the stored list estimate in the session segment", () => {
    const stats = lineFor({
      messages,
      session: { ...session, cost: 0, listCost: 0.25 },
      status: "idle",
    })!
    const text = lineTextFor(stats, { estimates: true })
    expect(text).toContain("cost ≈ $0.2500")
  })

  test("hides estimates when pricing is off", () => {
    const stats = lineFor({
      messages,
      session: { ...session, cost: 0, listCost: 0.25 },
      status: "idle",
    })!
    const text = lineTextFor(stats, { estimates: false })
    expect(text).not.toContain("≈")
  })

  test("maps the line tones to the shared CSS classes", () => {
    expect(toneClass("muted")).toBe("oui-tone-muted")
    expect(toneClass("warning")).toBe("oui-tone-warning")
    expect(toneClass("danger")).toBe("oui-tone-danger")
    expect(toneClass("accent")).toBe("oui-tone-accent")
    expect(toneClass(undefined)).toBe("oui-tone-base")
  })
})
