import { describe, expect, test } from "bun:test"
import { badgeForSession, badgeLabel, lineFor, lineTextFor, toneClass } from "../src/gui/line"
import type { RuntimeMessage, RuntimeSessionInfo } from "../src/line"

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
const info: RuntimeSessionInfo = {
  cost: 0.04,
  tokens: { input: 2_000, output: 100, cache: { read: 100_000 } },
  time: { created: 0 },
}

describe("the desktop line helpers", () => {
  test("computes the same turn as the TUI from the synced transcript", () => {
    const stats = lineFor({ messages, info, listCost: 0, status: "idle" })
    expect(stats).toBeDefined()
    expect(stats!.providerID).toBe("opencode")
    expect(stats!.modelID).toBe("deepseek-v4.1-flash")
    expect(stats!.totals.output).toBe(50)
    expect(lineTextFor(stats, { estimates: true })).toContain("cost $0.0200")
  })

  test("shows the finished turn's spend when the session is idle", () => {
    const badge = badgeForSession(
      { status: "idle", messages: () => messages, info: () => info, listCost: 0.25 },
      { estimates: true },
    )
    expect(badge?.label).toBe("$0.0200")
    expect(badge?.title).toContain("cost $0.0200")
    expect(badge?.title).toContain("cost $0.0400 + ≈ $0.2500")
  })

  test("shows the session total while the turn is running", () => {
    const badge = badgeForSession(
      { status: "running", messages: () => messages, info: () => info, listCost: 0.25 },
      { estimates: true },
    )
    expect(badge?.label).toBe("≈$0.2900")
    expect(badge?.title).toContain("sess in 2k (102k), cached 100k, out 100, cost $0.0400 + ≈ $0.2500")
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
        info: () => info,
        listCost: 0,
        price: () => {
          prices += 1
          return undefined
        },
      },
      { estimates: true },
    )
    expect(badge?.label).toBe("$0.0400")
    expect(reads).toBe(0)
    expect(prices).toBe(0)

    const idle = badgeForSession(
      {
        status: "idle",
        messages: () => {
          reads += 1
          return messages
        },
        info: () => info,
        listCost: 0,
      },
      { estimates: true },
    )
    expect(idle).toBeDefined()
    expect(reads).toBe(1)
  })

  test("hides the badge when the cost field is off", () => {
    const options = { estimates: true, fields: { cost: false } }
    expect(badgeForSession({ status: "idle", messages: () => messages, info: () => info, listCost: 0 }, options)).toBeUndefined()
    expect(badgeForSession({ status: "running", messages: () => messages, info: () => info, listCost: 0 }, options)).toBeUndefined()
  })

  test("keeps the running badge hidden when the session field is off", () => {
    const options = { estimates: true, fields: { session: false } }
    expect(badgeForSession({ status: "running", messages: () => messages, info: () => info, listCost: 0 }, options)).toBeUndefined()
    expect(badgeForSession({ status: "idle", messages: () => messages, info: () => info, listCost: 0 }, options)).toBeDefined()
  })

  test("hides the running badge without session info", () => {
    expect(
      badgeForSession({ status: "running", messages: () => messages, info: () => undefined, listCost: 0 }, { estimates: true }),
    ).toBeUndefined()
  })

  test("drops the estimate from the running badge when pricing is off", () => {
    const badge = badgeForSession(
      { status: "running", messages: () => messages, info: () => info, listCost: 0.25 },
      { estimates: false },
    )
    expect(badge?.label).toBe("$0.0400")
    expect(badge?.title).not.toContain("≈")
  })

  test("hides the cost label when the cost field is off", () => {
    const stats = lineFor({ messages, info, listCost: 0, status: "idle" })!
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
      info: undefined,
      listCost: 0,
      status: "idle",
    })!
    expect(badgeLabel(covered, { estimates: true })).toBe("≈$0.2500")
    expect(badgeLabel(covered, { estimates: false })).toBe("$0")
  })

  test("shows the stored list estimate in the session segment", () => {
    const stats = lineFor({
      messages,
      info: { cost: 0, tokens: { input: 2_000, output: 100, cache: { read: 100_000 } }, time: { created: 0 } },
      listCost: 0.25,
      status: "idle",
    })!
    const text = lineTextFor(stats, { estimates: true })
    expect(text).toContain("cost ≈ $0.2500")
  })

  test("hides estimates when pricing is off", () => {
    const stats = lineFor({
      messages,
      info: { cost: 0, tokens: { input: 2_000, output: 100, cache: { read: 100_000 } }, time: { created: 0 } },
      listCost: 0.25,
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
