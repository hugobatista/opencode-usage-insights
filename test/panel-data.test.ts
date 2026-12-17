import { describe, expect, test } from "bun:test"
import { formatClock } from "../src/core"
import type { TurnUsage } from "../src/stats/queries"
import {
  CLIENT_VIEWS,
  DEFAULT_SETTINGS,
  PANEL_NAME,
  PANEL_VIEWS,
  RANGE_KEYS,
  cacheLines,
  count,
  desktopViewOrder,
  filterSummary,
  formatCount,
  formatGap,
  formatMs,
  formatPercent,
  formatTableRow,
  formatTps,
  fitTableColumns,
  goQuotaLines,
  goSidebarLines,
  helpLines,
  keysFor,
  kvGrid,
  latencyLines,
  modelsLines,
  nextIn,
  overviewLines,
  padCell,
  parseArgs,
  rangeFor,
  rangeLabel,
  reduceSeries,
  sanitizeSettings,
  sessionSummaryLines,
  sessionsLines,
  sidebarLines,
  sparkline,
  truncate,
  truncateMiddle,
  truncateParts,
  turnsLines,
  viewBar,
  type PanelLine,
} from "../src/panel-data"
import type { LatencyReport } from "../src/stats/aggregates"
import type { CacheDropRow } from "../src/stats/aggregates"
import type { ModelUsage, Overview, SessionUsage } from "../src/stats/queries"

const text = (lines: readonly PanelLine[]) => lines.map((line) => line.text).join("\n")
const find = (lines: readonly PanelLine[], needle: string) => lines.find((line) => line.text.includes(needle))

function overview(overrides: Partial<Overview> = {}): Overview {
  return {
    steps: 3,
    input: 12_000,
    cached: 340_000,
    cacheWrite: 5_000,
    output: 900,
    reasoning: 0,
    cost: 0.42,
    listCost: 0,
    sessions: 2,
    prompts: 4,
    firstAt: undefined,
    lastAt: undefined,
    cacheHitRatio: 340_000 / 352_000,
    tps: 42.5,
    requestTps: 35,
    ttft: 2_100,
    ...overrides,
  }
}

function model(overrides: Partial<ModelUsage> & { modelID: string }): ModelUsage {
  return {
    variant: undefined,
    providers: [
      {
        providerID: "opencode",
        steps: 4,
        input: 12_000,
        cached: 340_000,
        cacheWrite: 5_000,
        output: 900,
        reasoning: 0,
        cost: 0.42,
        listCost: 0,
        firstAt: undefined,
        lastAt: undefined,
      },
    ],
    totals: { steps: 4, input: 12_000, cached: 340_000, cacheWrite: 5_000, output: 900, reasoning: 0, cost: 0.42, listCost: 0 },
    ...overrides,
  }
}

function drop(overrides: Partial<CacheDropRow> = {}): CacheDropRow {
  return {
    sessionID: "ses_1",
    messageID: "msg_1",
    providerID: "opencode",
    modelID: "deepseek-v4.1-flash-free",
    variant: undefined,
    at: 1_800_000_000_000,
    tokens: 11_700,
    gapMs: 1_200_000,
    prevCached: 1_530_000,
    reason: "expired",
    ...overrides,
  }
}

function latency(overrides: Partial<LatencyReport> = {}): LatencyReport {
  return {
    wall: { count: 12, p50: 4_200, p90: 9_800, p99: 21_000 },
    stream: { count: 12, p50: 700, p90: 1_400, p99: 2_900 },
    ttft: { count: 12, p50: 2_100, p90: 4_000, p99: 6_200 },
    tps: { count: 12, p50: 42.5, p90: 61.2, p99: 88.75 },
    requestTps: { count: 12, p50: 35, p90: 50, p99: 70 },
    ...overrides,
  }
}

describe("parseArgs", () => {
  test("accepts a view, a range, or both in any order", () => {
    expect(parseArgs(undefined)).toEqual({})
    expect(parseArgs("   ")).toEqual({})
    expect(parseArgs("models")).toEqual({ view: "models" })
    expect(parseArgs("7d")).toEqual({ range: "7d" })
    expect(parseArgs("models 7d")).toEqual({ view: "models", range: "7d" })
    expect(parseArgs("today sessions")).toEqual({ view: "sessions", range: "today" })
  })

  test("is case-insensitive, ignores unknown tokens and keeps the last match", () => {
    expect(parseArgs("MODELS")).toEqual({ view: "models" })
    expect(parseArgs("models bogus 30d")).toEqual({ view: "models", range: "30d" })
    expect(parseArgs("overview latency")).toEqual({ view: "latency" })
    expect(parseArgs("all")).toEqual({ range: "all" })
    expect(parseArgs("providers 7d")).toEqual({ view: "models", range: "7d", dimension: "provider" })
  })

  test("exposes the view and range catalogue", () => {
    expect(PANEL_NAME).toBe("usage-insights")
    expect(PANEL_VIEWS).toContain("overview")
    expect(RANGE_KEYS).toEqual(["session", "today", "7d", "30d", "all"])
  })
})

describe("rangeFor", () => {
  const now = new Date(2026, 6, 15, 14, 30, 30).getTime()

  test("all time has no bounds", () => {
    expect(rangeFor("all", now)).toBeUndefined()
  })

  test("relative ranges count back from now", () => {
    expect(rangeFor("7d", now)).toEqual({ from: now - 7 * 24 * 60 * 60 * 1000 })
    expect(rangeFor("30d", now)).toEqual({ from: now - 30 * 24 * 60 * 60 * 1000 })
  })

  test("today starts at local midnight", () => {
    const range = rangeFor("today", now)!
    const from = new Date(range.from!)
    expect(from.getHours()).toBe(0)
    expect(from.getMinutes()).toBe(0)
    expect(from.getSeconds()).toBe(0)
    expect(range.from! <= now).toBe(true)
  })

  test("the session range needs a session start", () => {
    expect(rangeFor("session", now)).toBeUndefined()
    expect(rangeFor("session", now, 1_799_000_000_000)).toEqual({ from: 1_799_000_000_000 })
  })

  test("labels every range", () => {
    expect(rangeLabel("session")).toBe("this session")
    expect(rangeLabel("today")).toBe("today")
    expect(rangeLabel("7d")).toBe("7 days")
    expect(rangeLabel("30d")).toBe("30 days")
    expect(rangeLabel("all")).toBe("all time")
  })
})

describe("formatting helpers", () => {
  test("percent, count, milliseconds, throughput and gaps", () => {
    expect(formatPercent(0.875)).toBe("87.5%")
    expect(formatPercent(undefined)).toBe("–")
    expect(formatPercent(Number.NaN)).toBe("–")
    expect(formatCount(1_234_567)).toBe("1,234,567")
    expect(formatCount(Number.NaN)).toBe("–")
    expect(formatMs(250)).toBe("250ms")
    expect(formatMs(1_500)).toBe("1.5s")
    expect(formatMs(90_000)).toBe("1m30s")
    expect(formatMs(undefined)).toBe("–")
    expect(formatMs(Number.NaN)).toBe("–")
    expect(formatMs(-500)).toBe("0ms")
    expect(formatTps(42.54)).toBe("42.5/s")
    expect(formatTps(undefined)).toBe("–")
    expect(formatTps(Number.NaN)).toBe("–")
    expect(formatTps(-1)).toBe("–")
    expect(formatGap(5_000)).toBe("5s")
    expect(formatGap(120_000)).toBe("2m")
    expect(formatGap(7_200_000)).toBe("2.0h")
    expect(formatGap(172_800_000)).toBe("2.0d")
    expect(formatGap(undefined)).toBe("–")
    expect(formatGap(Number.NaN)).toBe("–")
    expect(formatGap(-1)).toBe("0s")
  })

  test("counts read as prose", () => {
    expect(count(1, "step")).toBe("1 step")
    expect(count(3, "step")).toBe("3 steps")
    expect(count(1_234, "prompt")).toBe("1,234 prompts")
    expect(count(1, "more model")).toBe("1 more model")
    expect(count(2, "more model")).toBe("2 more models")
  })

  test("truncate and padCell respect the panel width", () => {
    expect(truncate("exact", 5)).toBe("exact")
    expect(truncate("too long", 5)).toBe("too…")
    expect(truncate("anything", 1)).toBe("")
    expect(padCell("ab", 4)).toBe("ab  ")
    expect(padCell("ab", 4, "right")).toBe("  ab")
    expect(padCell("abcdef", 4)).toBe("abcdef")
  })

  test("formatTableRow truncates, pads and aligns cells", () => {
    expect(formatTableRow(["model", "steps"], [6, 5], ["left", "right"])).toBe(`${padCell("model", 6)} ${padCell("steps", 5, "right")}`)
    expect(formatTableRow(["a very long model", "1"], [6, 5], ["left", "right"])).toBe(`${padCell(truncate("a very long model", 6), 6)} ${padCell("1", 5, "right")}`)
    expect(formatTableRow(["x"], [])).toBe(padCell("x", 8))
  })

  test("kvGrid pairs columns when they fit and stacks them when they do not", () => {
    const wide = kvGrid(
      [
        ["steps", "3"],
        ["cached", "340k"],
        ["input", "12k"],
        ["output", "900"],
      ],
      100,
    )
    expect(wide).toHaveLength(2)
    expect(wide[0]!.text).toBe(`${padCell("steps", 11)}3${" ".repeat(38)}${padCell("cached", 11)}340k`)
    expect(wide[1]!.text).toContain(`${padCell("input", 11)}12k`)
    expect(wide[1]!.text).toContain(`${padCell("output", 11)}900`)

    const narrow = kvGrid(
      [
        ["steps", "3"],
        ["input", "12k"],
      ],
      24,
    )
    expect(narrow.map((line) => line.text)).toEqual([`${padCell("steps", 11)}3`, `${padCell("input", 11)}12k`])

    // A value wider than its half of the panel stacks instead of overflowing:
    // every line has to fit the requested width.
    const overflow = kvGrid(
      [
        ["unsettled", "0 · no tps 0.0%"],
        ["window", "12/10/2026, 09:01:00 → 15/10/2026, 07:20:00"],
      ],
      100,
    )
    expect(overflow.map((line) => line.text)).toEqual([
      `${padCell("unsettled", 11)}0 · no tps 0.0%`,
      `${padCell("window", 11)}12/10/2026, 09:01:00 → 15/10/2026, 07:20:00`,
    ])
  })
})

describe("fitTableColumns", () => {
  // model (grows), steps, an optional cost, an optional idle column that must
  // leave room for the model before it is taken.
  const columns = [
    { width: 10, max: 30 },
    { width: 6 },
    { width: 8, priority: 1 },
    { width: 8, priority: 2, reserve: 5 },
  ]

  test("drops optional columns and gives the leftover to the text column", () => {
    // 10 + 6 + one gap = 17; the first optional needs 26.
    expect(fitTableColumns(columns, 20)).toEqual([
      { index: 0, width: 13 },
      { index: 1, width: 6 },
    ])
    expect(fitTableColumns(columns, 26)).toEqual([
      { index: 0, width: 10 },
      { index: 1, width: 6 },
      { index: 2, width: 8 },
    ])
  })

  test("adds options in priority order and honours a reserve", () => {
    // The idle column fits the raw width but not the space the model needs.
    expect(fitTableColumns(columns, 39)).toEqual([
      { index: 0, width: 23 },
      { index: 1, width: 6 },
      { index: 2, width: 8 },
    ])
    expect(fitTableColumns(columns, 40)).toEqual([
      { index: 0, width: 15 },
      { index: 1, width: 6 },
      { index: 2, width: 8 },
      { index: 3, width: 8 },
    ])
  })

  test("drops the last required column when even the core cannot fit", () => {
    expect(fitTableColumns(columns, 15)).toEqual([{ index: 0, width: 15 }])
    expect(fitTableColumns([{ width: 10 }], 40)).toEqual([{ index: 0, width: 10 }])
    expect(fitTableColumns([], 40)).toEqual([])
  })
})

describe("overviewLines", () => {
  test("summarises the range with counts and cached ratio", () => {
    const lines = overviewLines({ usage: overview(), session: undefined, range: "7d" }, 100)
    expect(lines[0]!.text).toBe("7 days · 3 steps · 2 sessions · 4 prompts")
    expect(lines[0]!.tone).toBe("muted")
    // The buckets match the live line: in = fresh + writes, prompt = what the
    // provider saw, out = visible + reasoning.
    expect(text(lines)).toContain(`${padCell("in", 11)}17k`)
    expect(text(lines)).toContain(`${padCell("prompt", 11)}357k`)
    expect(text(lines)).toContain(`${padCell("cached", 11)}340k`)
    expect(text(lines)).toContain(`${padCell("hit", 11)}95.2%`)
    expect(text(lines)).toContain(`${padCell("out", 11)}900`)
    expect(text(lines)).toContain(`${padCell("cost", 11)}$0.4200`)
    // The selection's average rates and TTFT ride with the totals: `tps` is
    // OpenCode's decode rate, `rtps` the request rate.
    expect(text(lines)).toContain(`${padCell("tps", 11)}42.5/s`)
    expect(text(lines)).toContain(`${padCell("rtps", 11)}35.0/s`)
    expect(text(lines)).toContain(`${padCell("ttft p50", 11)}2.1s`)
    expect(text(lines)).not.toContain("reasoning")
    expect(text(lines)).not.toContain("this session")
  })

  test("marks a list-price estimate and keeps a mixed total in two parts", () => {
    const estimated = overviewLines({ usage: overview({ cost: 0, listCost: 0.0344 }), session: undefined, range: "all" }, 100)
    expect(text(estimated)).toContain(`${padCell("cost", 11)}≈ $0.0344`)
    const mixed = overviewLines({ usage: overview({ cost: 0.12, listCost: 3.4 }), session: undefined, range: "all" }, 100)
    expect(text(mixed)).toContain(`${padCell("cost", 11)}$0.1200 + ≈ $3.40`)
    const hidden = overviewLines({ usage: overview({ cost: 0, listCost: 0.0344 }), session: undefined, range: "all", estimates: false }, 100)
    expect(text(hidden)).toContain(`${padCell("cost", 11)}$0`)
  })

  test("caps the sparkline and splits a long coverage pair on a narrow panel", () => {
    const lines = overviewLines(
      {
        usage: overview(),
        session: undefined,
        range: "all",
        activity: Array.from({ length: 60 }, (_, index) => index + 1),
        coverage: {
          steps: 10,
          models: 3,
          providers: 2,
          missingModel: 1,
          unsettled: 0,
          missingTps: 1,
          missingFirstToken: 6,
          firstAt: 1_800_000_000_000,
          lastAt: 1_800_000_600_000,
        },
      },
      40,
    )
    for (const line of lines) expect(line.text.length).toBeLessThanOrEqual(40)
    // The window value gets its own indented line instead of overflowing.
    expect(text(lines)).toContain("window")
    expect(text(lines)).toContain("→")
    expect(text(lines)).toContain("no ttft")
    expect(text(lines)).toContain("activity")
  })

  test("shows the compaction/title part of a complete cost total", () => {
    const lines = overviewLines({ usage: overview({ cost: 0.45, otherCost: 0.03 }), session: undefined, range: "all" }, 100)
    expect(text(lines)).toContain(`${padCell("cost", 11)}$0.4500`)
    expect(text(lines)).toContain(`${padCell("other", 11)}$0.0300 comp/title`)
  })

  test("adds reasoning, first/last and a session block when available", () => {
    const lines = overviewLines(
      {
        usage: overview({ reasoning: 2_500, firstAt: 1_799_000_000_000, lastAt: 1_800_000_000_000 }),
        session: overview({ steps: 1, cost: 0.01 }),
        range: "all",
      },
      100,
    )
    const body = text(lines)
    expect(body).toContain(`${padCell("reasoning", 11)}2.5k`)
    expect(body).toContain("first")
    expect(body).toContain("last")
    expect(find(lines, "this session")?.tone).toBe("accent")
    expect(body).toContain(`${padCell("cost", 11)}$0.0100`)
  })

  test("names the subagents of the open session apart from it", () => {
    const lines = overviewLines(
      {
        usage: overview(),
        session: overview(),
        subagents: [{ ...overview(), sessionID: "child", parentID: "s1", steps: 4, cost: 0.5 } as never],
        range: "all",
      },
      100,
    )
    expect(text(lines)).toContain("subagents")
    expect(text(lines)).toContain("their own sessions")
    expect(text(lines)).toContain("$0.5000")
  })
})

describe("modelsLines", () => {
  const providerRow = (overrides: Partial<ModelUsage["providers"][number]> = {}): ModelUsage["providers"][number] => ({
    providerID: "opencode",
    steps: 4,
    input: 12_000,
    cached: 340_000,
    cacheWrite: 5_000,
    output: 900,
    reasoning: 0,
    cost: 0.42,
    listCost: 0,
    firstAt: undefined,
    lastAt: undefined,
    ...overrides,
  })

  test("lists each model once, with its cache and the providers it ran through", () => {
    const rows = [
      model({
        modelID: "deepseek-v4.1-flash",
        providers: [
          providerRow({ providerID: "opencode-go" }),
          providerRow({ providerID: "deepseek", steps: 1, input: 10, cached: 0, cacheWrite: 0, output: 20, cost: 0.01 }),
        ],
      }),
    ]
    const lines = modelsLines(rows, 120)
    expect(lines[0]!.text).toContain("model")
    expect(lines[0]!.text).toContain("prompt")
    expect(lines[0]!.text).toContain("cached")
    expect(lines[0]!.text).toContain("cost")
    expect(lines[0]!.text).toContain("providers")
    // The same model through two providers is named as both, not as one.
    expect(lines[1]!.text).toContain("opencode-go, deepseek")
    expect(text(lines)).toContain("$0.42")
  })

  test("marks an estimated cost and hides it when pricing is off", () => {
    const totals = { steps: 4, input: 12_000, cached: 340_000, cacheWrite: 5_000, output: 900, reasoning: 0, cost: 0, listCost: 0.0344 }
    const rows = [model({ modelID: "go-model", providers: [providerRow({ cost: 0, listCost: 0.0344 })], totals })]
    expect(text(modelsLines(rows, 120))).toContain("≈$0.0344")
    expect(text(modelsLines(rows, 120, undefined, 40, false))).not.toContain("≈")
  })

  test("adds the p50 hit and the switches the facts provide", () => {
    const rows = [model({ modelID: "glm-5.3-flash" })]
    const lines = modelsLines(
      rows,
      120,
      {
        cache: new Map([["glm-5.3-flash#", { steps: 4, input: 12_000, cached: 340_000, cacheWrite: 5_000, prompt: 357_000, hit: 340_000 / 357_000, hitP50: 0.9 }]]),
        switches: new Map([
          [
            "glm-5.3-flash#",
            { modelID: "glm-5.3-flash", variant: undefined, steps: 4, pairs: 3, changes: 3, modelChanges: 3, providerChanges: 1, cacheLost: 12_400, cacheLostEvents: 1 },
          ],
        ]),
      },
    )
    expect(text(lines)).toContain("95.2%")
    expect(text(lines)).toContain("p50 hit 90.0%")
    // The provider count is the part of the total that can cost a cache.
    expect(text(lines)).toContain("3 switches (1 provider)")
    expect(text(lines)).toContain("12.4k lost on a switch")
  })

  test("says nothing about switches when a model never switched", () => {
    const rows = [model({ modelID: "glm-5.3-flash" })]
    const lines = modelsLines(rows, 120, {
      switches: new Map([
        [
          "glm-5.3-flash#",
          { modelID: "glm-5.3-flash", variant: undefined, steps: 4, pairs: 3, changes: 0, modelChanges: 0, providerChanges: 0, cacheLost: 0, cacheLostEvents: 0 },
        ],
      ]),
    })
    expect(text(lines)).not.toContain("switch")
  })

  test("keeps the cost column while it fits and notes hidden models", () => {
    const rows = Array.from({ length: 4 }, (_, index) => model({ modelID: `model-${index}` }))
    // At 48 columns the cost is worth more than the output column: it stays
    // and the table still fits. At 40 it no longer fits and is dropped.
    const narrow = modelsLines(rows, 48, undefined, 2)
    expect(narrow[0]!.text).toContain("cost")
    expect(narrow[0]!.text).not.toContain("out")
    expect(modelsLines(rows, 40, undefined, 2)[0]!.text).not.toContain("cost")
    expect(text(narrow)).toContain("… 2 more models")
  })

  test("uses the width: the model name and the cost stay on a widened panel", () => {
    const rows = [model({ modelID: "deepseek-v4.1-flash-free", variant: "max" })]
    for (const width of [68, 97, 120]) {
      const lines = modelsLines(rows, width)
      expect(lines[1]!.text).toContain("deepseek-v4.1-flash-free max")
      expect(lines[1]!.text).toContain("$0.4200")
      for (const line of lines) expect(line.text.length).toBeLessThanOrEqual(width)
    }
  })

  test("explains an empty range", () => {
    expect(modelsLines([], 100).at(-1)!.text).toBe("no usage recorded for this range")
  })
})

describe("cacheLines", () => {
  test("groups losses by reason and warns on expired entries", () => {
    const lines = cacheLines(
      {
        drops: [drop(), drop({ reason: "compaction", tokens: 4_000, at: 1_800_000_100_000 }), drop({ reason: "unknown", tokens: 100 })],
        evidence: [{ providerID: "opencode", modelID: "deepseek-v4.1-flash-free", samples: 9, maxHitGapMs: 540_000, minDropGapMs: 1_200_000 }],
      },
      100,
    )
    expect(lines[0]!.text).toBe("reuse losses  3 events · 15.8k tokens")
    expect(lines[0]!.tone).toBe("warning")
    expect(find(lines, "expired")?.text).toBe(`  ${padCell("expired", 11)}1 · 11.7k`)
    expect(find(lines, "expired")?.tone).toBe("warning")
    expect(find(lines, "compaction")?.tone).toBe("muted")
    expect(find(lines, "observed cache TTL bounds")?.tone).toBe("accent")
    expect(text(lines)).toContain("opencode/deepseek-v4.1-flash-free")
    expect(text(lines)).toContain("9m")
    expect(text(lines)).toContain("20m")
    expect(text(lines)).toContain("recent losses")
  })

  test("names a single loss in the singular", () => {
    const lines = cacheLines({ drops: [drop()], evidence: [] }, 100)
    expect(lines[0]!.text).toBe("reuse losses  1 event · 11.7k tokens")
    expect(text(lines)).toContain("recent losses")
  })

  test("says so when the cache held and there is no evidence yet", () => {
    const lines = cacheLines({ drops: [], evidence: [] }, 100)
    expect(lines[0]!.text).toBe("reuse losses  0 events · 0 tokens")
    expect(lines[0]!.tone).toBe("base")
    expect(text(lines)).toContain("none: prompt cache held through every gap")
    expect(text(lines)).toContain("no comparable step pairs yet")
    expect(text(lines)).not.toContain("recent losses")
  })
})

describe("latencyLines", () => {
  test("prints percentiles for wall time, streaming, TTFT and both rates", () => {
    const lines = latencyLines(latency(), 100)
    expect(lines[0]!.text).toContain("wall")
    expect(lines[0]!.text).toContain("4.2s")
    expect(lines[0]!.text).toContain("n 12")
    expect(lines[1]!.text).toContain("700ms")
    expect(lines[2]!.text).toContain("2.1s")
    expect(lines[3]!.text).toContain("42.5/s")
    expect(lines[4]!.text).toContain("35.0/s")
    expect(text(lines)).not.toContain("no completed steps for this range")
  })

  test("marks a range with no measured steps", () => {
    const lines = latencyLines(
      {
        wall: { count: 0, p50: undefined, p90: undefined, p99: undefined },
        stream: { count: 0, p50: undefined, p90: undefined, p99: undefined },
        ttft: { count: 0, p50: undefined, p90: undefined, p99: undefined },
        tps: { count: 0, p50: undefined, p90: undefined, p99: undefined },
        requestTps: { count: 0, p50: undefined, p90: undefined, p99: undefined },
      },
      60,
    )
    expect(lines[0]!.text).toContain("n 0")
    expect(text(lines)).toContain("no completed steps for this range")
    expect(text(lines)).toContain("–")
  })
})

describe("sessionsLines", () => {
  test("lists sessions with their totals", () => {
    const rows: SessionUsage[] = [
      {
        sessionID: "ses_1",
        parentID: undefined,
        title: "Fix the recorder",
        directory: "/project",
        providers: ["opencode", "deepseek"],
        models: ["deepseek-v4.1-flash-free"],
        prompts: 3,
        firstAt: undefined,
        lastAt: undefined,
        steps: 6,
        input: 20_000,
        cached: 500_000,
        cacheWrite: 0,
        output: 1_200,
        reasoning: 0,
        cost: 1.25,
        listCost: 0,
        cacheHitRatio: 500_000 / 520_000,
      },
    ]
    const lines = sessionsLines(rows, 100)
    expect(lines[0]!.tone).toBe("accent")
    expect(lines[0]!.text).toContain("title")
    expect(text(lines)).toContain("Fix the recorder")
    expect(text(lines)).toContain("/project")
    expect(text(lines)).toContain("$1.25")
    expect(text(lines)).toContain("96%")
    // A narrow panel keeps the spend column and still fits the width.
    const narrow = sessionsLines(rows, 68)
    expect(text(narrow)).toContain("$1.25")
    for (const line of narrow) expect(line.text.length).toBeLessThanOrEqual(68)
  })

  test("includes non-step usage in the session cost and names it", () => {
    const row: SessionUsage = {
      sessionID: "ses_other",
      parentID: undefined,
      title: "Other usage",
      directory: "/project",
      providers: ["opencode-go"],
      models: ["m"],
      prompts: 1,
      firstAt: undefined,
      lastAt: undefined,
      steps: 2,
      input: 1_000,
      cached: 0,
      cacheWrite: 0,
      output: 10,
      reasoning: 0,
      cost: 1.28,
      listCost: 0,
      otherCost: 0.03,
      cacheHitRatio: 0,
    }
    const body = text(sessionsLines([row], 100))
    expect(body).toContain("$1.28")
    expect(body).toContain("other $0.0300")
  })

  test("marks an estimated session cost and hides it when pricing is off", () => {
    const row: SessionUsage = {
      sessionID: "ses_estimate",
      parentID: undefined,
      title: "Estimate",
      directory: undefined,
      providers: ["opencode-go"],
      models: ["m"],
      prompts: 1,
      firstAt: undefined,
      lastAt: undefined,
      steps: 1,
      input: 1_000,
      cached: 0,
      cacheWrite: 0,
      output: 10,
      reasoning: 0,
      cost: 0,
      listCost: 0.0344,
      cacheHitRatio: 0,
    }
    expect(text(sessionsLines([row], 100))).toContain("≈$0.0344")
    expect(text(sessionsLines([row], 100, { estimates: false }))).not.toContain("≈")
  })

  test("indents subagent sessions and rolls their usage up", () => {
    const parent: SessionUsage = {
      sessionID: "ses_parent",
      parentID: undefined,
      title: "Parent",
      directory: undefined,
      providers: ["opencode"],
      models: ["m"],
      prompts: 1,
      firstAt: undefined,
      lastAt: undefined,
      steps: 10,
      input: 1_000,
      cached: 9_000,
      cacheWrite: 0,
      output: 100,
      reasoning: 0,
      cost: 1,
      listCost: 0,
      cacheHitRatio: 0.9,
    }
    const child: SessionUsage = { ...parent, sessionID: "ses_child", parentID: "ses_parent", title: "Child", steps: 4, cost: 0.25 }
    const lines = sessionsLines([parent, child], 100, { rollup: { subagentSteps: 4, subagentCost: 0.25 } })
    expect(text(lines)).toContain("↳ Child")
    expect(text(lines)).toContain("subagents 4 steps (28.6%) · $0.2500")
  })

  test("falls back to the session id and explains an empty range", () => {
    const lines = sessionsLines(
      [
        {
          sessionID: "ses_untitled",
          parentID: undefined,
          title: undefined,
          directory: undefined,
          providers: [],
          models: [],
          prompts: 0,
          firstAt: undefined,
          lastAt: undefined,
          steps: 1,
          input: 10,
          cached: 0,
          cacheWrite: 0,
          output: 1,
          reasoning: 0,
          cost: 0,
          listCost: 0,
          cacheHitRatio: 0,
        },
      ],
      100,
    )
    expect(text(lines)).toContain("ses_untitled")
    expect(sessionsLines([], 100).at(-1)!.text).toBe("no sessions recorded for this range")
  })
})

describe("sessionSummaryLines", () => {
  test("shows a list-price estimate as an estimate", () => {
    expect(text(sessionSummaryLines(overview({ cost: 0, listCost: 0.0344 })))).toContain("≈ $0.0344")
    expect(text(sessionSummaryLines(overview({ cost: 0.12, listCost: 3.4 })))).toContain("$0.1200 + ≈ $3.40")
    expect(text(sessionSummaryLines(overview({ cost: 0, listCost: 0.0344 }), 34, false))).not.toContain("≈")
  })

  test("summarises the session with the line's own buckets, inside the budget", () => {
    const lines = sessionSummaryLines(overview({ steps: 12, cost: 1.25 }))
    expect(lines[0]!.text).toBe("session")
    expect(lines[0]!.tone).toBe("accent")
    // The same order as a turn's lines: steps/in, cached/out, then hit and both
    // rates, with the TTFT median and the cost last.
    expect(lines[1]!.text).toBe("  12 steps · in 17k")
    expect(lines[2]!.text).toBe("  cached 340k · out 900")
    expect(lines[3]!.text).toBe("  hit 95.2% · 43 tps · 35 rtps")
    expect(lines[4]!.text).toBe("  ttft p50 2.1s · $1.25")
    for (const line of lines) expect(line.text.length).toBeLessThanOrEqual(34)
  })

  test("truncates to a narrower sidebar instead of overflowing", () => {
    const lines = sessionSummaryLines(overview({ steps: 1_234 }), 20)
    for (const line of lines) expect(line.text.length).toBeLessThanOrEqual(20)
  })
})

describe("panel chrome", () => {
  test("the view bar brackets the active view and numbers every view", () => {
    const bar = viewBar("tokens")
    expect(bar.text).toContain("[3 tokens]")
    expect(bar.text).toContain("1 overview")
    expect(bar.text).toContain("8 turns")
    expect(bar.text).toContain("9 db")
    expect(bar.text).toContain("0 go")
    expect(bar.tone).toBe("muted")
  })

  test("the Go view is client-only and has its own catalogue", () => {
    expect(CLIENT_VIEWS).toContain("go")
    expect(PANEL_VIEWS as readonly string[]).not.toContain("go")
    expect(parseArgs("go").view).toBe("go")
    expect(parseArgs("go", PANEL_VIEWS).view).toBeUndefined()
    expect(sanitizeSettings({ view: "go" }).view).toBe("go")
    expect(sanitizeSettings({ view: "go" }, PANEL_VIEWS).view).toBe("overview")
    expect(viewBar("go").text).toContain("[0 go]")
    expect(keysFor("go")).toContain("the quotas come from OpenCode Go")
  })

  test("the Desktop menu puts Go immediately after Overview", () => {
    const ordered = desktopViewOrder(CLIENT_VIEWS)
    expect(ordered.indexOf("go")).toBe(ordered.indexOf("overview") + 1)
    expect(ordered).toHaveLength(CLIENT_VIEWS.length)
    expect(desktopViewOrder(PANEL_VIEWS)).toEqual(PANEL_VIEWS)
    expect(desktopViewOrder(["overview", "go", "db"])).toEqual(["overview", "go", "db"])
  })

  test("the Go view shows the meters, forecast and renewal", () => {
    const now = Date.UTC(2026, 11, 1, 0, 0)
    const lines = goQuotaLines(
      {
        kind: "ok",
        quota: {
          workspace: { id: "wrk", name: "Default", usageURL: "https://opencode.ai/console/wrk/activity/overview" },
          rolling: { percent: 2, limited: false, resetsAt: now + 5 * 60 * 60 * 1000 },
          weekly: { percent: 9, limited: false, resetsAt: now + 6 * 24 * 60 * 60 * 1000 },
          monthly: { percent: 40, limited: false, resetsAt: Date.UTC(2026, 11, 15, 0, 0) },
          observedAt: now,
        },
      },
      { now, width: 120 },
    )
    const body = text(lines)
    expect(body).toContain("OpenCode Go · Default")
    expect(body).toContain("40% used")
    expect(body).toContain("forecast")
    expect(body).toContain("renews")
    expect(body).toContain("console")
    expect(find(lines, "forecast")?.tone).toBe("base")
    const plus = goQuotaLines(
      {
        kind: "ok",
        quota: {
          workspace: { id: "wrk", name: "Default" },
          rolling: { percent: 2, limited: false, resetsAt: now + 5 * 60 * 60 * 1000 },
          weekly: { percent: 9, limited: false, resetsAt: now + 6 * 24 * 60 * 60 * 1000 },
          monthly: { percent: 40, limited: false, resetsAt: Date.UTC(2026, 11, 15, 0, 0) },
          observedAt: now,
        },
      },
      { now, width: 120, name: "OpenCode Go Plus" },
    )
    expect(text(plus)).toContain("OpenCode Go Plus · Default")
  })

  test("colours the Go view forecast by severity", () => {
    const now = Date.UTC(2026, 11, 9, 0, 0)
    const view = (percent: number) =>
      goQuotaLines(
        {
          kind: "ok",
          quota: {
            rolling: { percent: 2, limited: false, resetsAt: now + 5 * 60 * 60 * 1000 },
            weekly: { percent: 9, limited: false, resetsAt: now + 6 * 24 * 60 * 60 * 1000 },
            monthly: { percent, limited: false, resetsAt: Date.UTC(2026, 11, 15, 0, 0) },
            observedAt: now,
          },
        },
        { now, width: 120 },
      )

    expect(find(view(75), "~94% at reset")?.tone).toBe("warning")
    expect(find(view(90), "~113% at reset")?.tone).toBe("danger")
    expect(find(view(90), "limit before renewal")?.tone).toBe("danger")
    expect(find(view(90), "3.8%/day")?.tone).toBe("danger")
  })

  test("the sidebar block stays compact and names the renewal", () => {
    const now = Date.UTC(2026, 11, 1, 0, 0)
    const lines = goSidebarLines(
      {
        kind: "ok",
        quota: {
          rolling: { percent: 2, limited: false, resetsAt: now + 5 * 60 * 60 * 1000 },
          weekly: { percent: 9, limited: false, resetsAt: now + 6 * 24 * 60 * 60 * 1000 },
          monthly: { percent: 40, limited: false, resetsAt: Date.UTC(2026, 11, 15, 0, 0) },
          observedAt: now,
        },
      },
      now,
      34,
    )
    expect(lines).toHaveLength(4)
    expect(lines[0]?.text).toBe("OpenCode Go")
    expect(lines[1]?.text).toBe("5h 2% · week 9% · month 40%")
    expect(lines[2]?.text).toBe("~75% at reset · 2.5%/day")
    expect(lines[2]?.tone).toBe("muted")
    expect(lines[3]?.text).toContain("renews")
    for (const line of lines) expect(line.text.length).toBeLessThanOrEqual(34)
    const plus = goSidebarLines(
      {
        kind: "ok",
        quota: {
          rolling: { percent: 2, limited: false, resetsAt: now + 5 * 60 * 60 * 1000 },
          weekly: { percent: 9, limited: false, resetsAt: now + 6 * 24 * 60 * 60 * 1000 },
          monthly: { percent: 40, limited: false, resetsAt: Date.UTC(2026, 11, 15, 0, 0) },
          observedAt: now,
        },
      },
      now,
      34,
      "OpenCode Go Plus",
    )
    expect(plus[0]?.text).toBe("OpenCode Go Plus")
  })

  test("colours the monthly forecast by its projected percentage", () => {
    const resetsAt = Date.UTC(2026, 11, 15, 0, 0)
    const block = (percent: number, now: number, limited = false) =>
      goSidebarLines(
        {
          kind: "ok",
          quota: {
            rolling: { percent: 2, limited: false, resetsAt: now + 5 * 60 * 60 * 1000 },
            weekly: { percent: 9, limited: false, resetsAt: now + 6 * 24 * 60 * 60 * 1000 },
            monthly: { percent, limited, resetsAt },
            observedAt: now,
          },
        },
        now,
        34,
      )

    // 24 of 30 days elapsed; 75% used projects ~94% at the reset.
    const warning = block(75, Date.UTC(2026, 11, 9, 0, 0))
    expect(warning[2]?.text).toBe("~94% at reset · 3.1%/day")
    expect(warning[2]?.tone).toBe("warning")

    // The same point at 90% projects ~113%: the allowance runs out early.
    const danger = block(90, Date.UTC(2026, 11, 9, 0, 0))
    expect(danger[2]?.text).toBe("~113% at reset · 3.8%/day")
    expect(danger[2]?.tone).toBe("danger")
    expect(danger.some((line) => line.text.includes("limit before renewal"))).toBe(false)

    // A limited meter names the limit instead of projecting.
    const reached = block(100, Date.UTC(2026, 11, 9, 0, 0), true)
    expect(reached[2]?.text).toBe("monthly limit reached")
    expect(reached[2]?.tone).toBe("danger")
  })

  test("colours each compact meter with its own severity", () => {
    const now = Date.UTC(2026, 11, 9, 0, 0)
    const lines = goSidebarLines(
      {
        kind: "ok",
        quota: {
          rolling: { percent: 100, limited: true, resetsAt: now + 5 * 60 * 60 * 1000 },
          weekly: { percent: 92, limited: false, resetsAt: now + 6 * 24 * 60 * 60 * 1000 },
          monthly: { percent: 40, limited: false, resetsAt: Date.UTC(2026, 11, 15, 0, 0) },
          observedAt: now,
        },
      },
      now,
      34,
    )
    const meters = lines[1]!
    expect(meters.text).toBe("5h 100% · week 92% · month 40%")
    expect(meters.tone).toBe("danger")
    expect(meters.parts).toEqual([
      { text: "5h 100%", tone: "danger" },
      { text: " · ", tone: "muted" },
      { text: "week 92%", tone: "warning" },
      { text: " · ", tone: "muted" },
      { text: "month 40%", tone: "base" },
    ])
    expect(meters.parts?.map((part) => part.text).join("")).toBe(meters.text)
    expect(lines[2]?.tone).toBe("muted")
  })

  test("keeps the compact meter tones when the width truncates", () => {
    const now = Date.UTC(2026, 11, 9, 0, 0)
    const lines = goSidebarLines(
      {
        kind: "ok",
        quota: {
          rolling: { percent: 100, limited: true, resetsAt: now + 5 * 60 * 60 * 1000 },
          weekly: { percent: 92, limited: false, resetsAt: now + 6 * 24 * 60 * 60 * 1000 },
          monthly: { percent: 40, limited: false, resetsAt: Date.UTC(2026, 11, 15, 0, 0) },
          observedAt: now,
        },
      },
      now,
      24,
    )
    const meters = lines[1]!
    expect(meters.text).toBe("5h 100% · week 92% · mo…")
    expect(meters.text.length).toBe(24)
    expect(meters.parts?.map((part) => part.text).join("")).toBe(meters.text)
    expect(meters.parts?.at(-1)).toEqual({ text: "…", tone: "base" })
    expect(truncateParts([{ text: "week 92%", tone: "warning" }], 5)).toEqual([
      { text: "week", tone: "warning" },
      { text: "…", tone: "warning" },
    ])
  })

  test("colours the Go view meters with the same band", () => {
    const now = Date.UTC(2026, 11, 9, 0, 0)
    const view = (rolling: number, weekly: number, monthly: number, limited = false) =>
      goQuotaLines(
        {
          kind: "ok",
          quota: {
            rolling: { percent: rolling, limited: false, resetsAt: now + 5 * 60 * 60 * 1000 },
            weekly: { percent: weekly, limited: false, resetsAt: now + 6 * 24 * 60 * 60 * 1000 },
            monthly: { percent: monthly, limited, resetsAt: Date.UTC(2026, 11, 15, 0, 0) },
            observedAt: now,
          },
        },
        { now, width: 120 },
      )

    const normal = view(2, 9, 40)
    expect(find(normal, "rolling")?.tone).toBe("base")
    expect(find(normal, "weekly")?.tone).toBe("base")
    expect(find(normal, "monthly  [")?.tone).toBe("base")
    expect(find(normal, "status")?.tone).toBe("base")

    const warning = view(90, 95, 40)
    expect(find(warning, "rolling")?.tone).toBe("warning")
    expect(find(warning, "weekly")?.tone).toBe("warning")
    expect(find(warning, "monthly  [")?.tone).toBe("base")
    expect(find(warning, "status")?.tone).toBe("base")

    const danger = view(12, 72, 100, true)
    expect(find(danger, "monthly  [")?.tone).toBe("danger")
    expect(find(danger, "status")?.tone).toBe("danger")
  })

  test("the key hints match the view that is open", () => {
    expect(keysFor("periods")).toContain("b bucket")
    expect(keysFor("turns")).toContain("a scope")
    expect(keysFor("turns", "session")).not.toContain("a scope")
    expect(keysFor("turns", "all")).toContain("a scope")
    expect(keysFor("models")).toContain("enter drill")
    expect(keysFor("models")).toContain("m/p filter")
    expect(keysFor("models")).toContain("? help")
  })

  test("summarises the active filters, and nothing when they are empty", () => {
    expect(filterSummary({ modelID: "m", providerID: "opencode-go" })).toBe("model=m · provider=opencode-go")
    expect(filterSummary({ modelID: "", providerID: "" })).toBeUndefined()
    expect(filterSummary({})).toBeUndefined()
  })

  test("the help overlay names the keys and the metric definitions", () => {
    const lines = helpLines(100)
    const body = text(lines)
    expect(body).toContain("keys")
    expect(body).toContain("numbers")
    expect(body).toContain("hit       cached / prompt")
    expect(body).toContain("hit p50   median")
    expect(body).toContain("prompt    everything the provider saw")
    expect(body).toContain("out       everything generated")
    expect(body).toContain("provider  the provider the model ran through")
    expect(body).toContain("the provider is the identity every view shows")
    expect(body).toContain("cost      money, not tokens")
    expect(body).toContain("escape close")
  })

  test("sparklines scale to the series and fold a long one", () => {
    expect(sparkline([0, 0, 0])).toBe("▁▁▁")
    expect(sparkline([1, 2, 4, 8])).toBe("▂▃▅█")
    expect(sparkline([])).toBe("")
    const long = Array.from({ length: 200 }, () => 2)
    expect(reduceSeries(long)).toHaveLength(40)
    expect(sparkline(long).length).toBe(40)
  })

  test("nextIn wraps around the catalogue", () => {
    expect(nextIn(RANGE_KEYS, "all", 1)).toBe("session")
    expect(nextIn(RANGE_KEYS, "session", -1)).toBe("all")
    expect(nextIn(PANEL_VIEWS, "not-a-view" as never, 1)).toBe("overview")
  })

  test("sanitizeSettings migrates the old providers view to the provider dimension", () => {
    const migrated = sanitizeSettings({ view: "providers" } as never)
    expect(migrated.view).toBe("models")
    expect(migrated.dimension).toBe("provider")
    expect(sanitizeSettings({ view: "models", dimension: "agent", hidden: true })).toMatchObject({
      view: "models",
      dimension: "agent",
      hidden: true,
    })
    expect(sanitizeSettings({ dimension: "nope" } as never).dimension).toBe("model")
  })

  test("sanitizeSettings keeps what it understands and defaults the rest", () => {
    expect(sanitizeSettings(undefined)).toEqual(DEFAULT_SETTINGS)
    expect(sanitizeSettings({ view: "cache", range: "7d", sortDesc: false }).view).toBe("cache")
    expect(sanitizeSettings({ view: "cache", range: "7d", sortDesc: false }).sortDesc).toBe(false)
    expect(sanitizeSettings({ granularity: "week" }).granularity).toBe("week")
  })

  test("middle-truncation keeps both ends of a long model id", () => {
    expect(truncateMiddle("deepseek-v4.1-flash-free", 24)).toBe("deepseek-v4.1-flash-free")
    expect(truncateMiddle("deepseek-v4.1-flash-free", 12)).toBe("deepse…-free")
  })
})

describe("turnsLines", () => {
  const usage = { steps: 1, input: 1_617, cached: 425_728, cacheWrite: 0, output: 434, reasoning: 631, cost: 0.01, listCost: 0 }
  const turn = (overrides: Partial<TurnUsage> = {}): TurnUsage => ({
    sessionID: "s1",
    promptAt: 1_000,
    endAt: 1_500,
    durationMs: 500,
    promptGapMs: 1_000,
    providerID: "opencode-go",
    modelID: "deepseek-v4.1-flash",
    variant: "max",
    providerChanged: false,
    modelChanged: false,
    steps: 1,
    latest: usage,
    totals: usage,
    drops: [],
    finish: "stop",
    tps: 50,
    requestTps: 40,
    ttft: 1_200,
    ...overrides,
  })

  test("renders every turn with the line's own format, without the session segment", () => {
    const lines = turnsLines([turn()], 160)
    expect(lines[0]!.text).toBe("1 turn · newest first")
    expect(lines[1]!.text).toBe(
      `${formatClock(1_500)} · Δ 1s · opencode-go/deepseek-v4.1-flash max · in 1.62k (427.3k), cached 425.7k, out 1.06k, cost $0.0100`,
    )
    expect(lines[1]!.text).not.toContain("sess")
    expect(lines[1]!.tone).toBe("base")
  })

  test("keeps the cost on a narrow panel instead of cutting the tail", () => {
    for (const width of [68, 97]) {
      const lines = turnsLines([turn()], width)
      expect(lines[1]!.text).toContain("cost $0.0100")
      expect(lines[1]!.text.length).toBeLessThanOrEqual(width)
    }
    // The volumes are added back while they fit.
    expect(turnsLines([turn()], 97)[1]!.text).toContain("in 1.62k")
  })

  test("counts the steps of a tool-call loop and flags a changed provider", () => {
    const lines = turnsLines([turn({ steps: 3, providerChanged: true })], 160)
    expect(lines[1]!.text).toContain("opencode-go/deepseek-v4.1-flash max · changed · 3 steps ·")
    expect(lines[1]!.tone).toBe("warning")
  })

  test("highlights a turn that lost cache reuse", () => {
    const lines = turnsLines([turn({ drops: [{ messageID: "m", tokens: 12_400, gapMs: 900_000 }] })], 160)
    expect(lines[1]!.text).toContain("⚠ cache expired (−12.4k)")
    expect(lines[1]!.tone).toBe("warning")
  })

  test("marks a model change inside one provider in the muted tone", () => {
    const lines = turnsLines([turn({ modelChanged: true })], 160)
    expect(lines[1]!.text).toContain("model changed")
    expect(lines[1]!.tone).toBe("base")
  })

  test("says so when there is no finished turn", () => {
    const lines = turnsLines([], 100)
    expect(text(lines)).toContain("no finished turns for this range")
  })

  test("sidebarLines gives each turn a compact block", () => {
    const lines = sidebarLines([turn({ steps: 2 }), turn({ steps: 2 })], { budget: 34 })
    // Both ends of the block name the model: the newest turn is the state now,
    // the oldest anchors the window.
    expect(lines).toHaveLength(8)
    expect(lines.map((line) => line.text)).toEqual([
      `${formatClock(1_500).slice(0, 5)} opencode-go · 500ms`,
      "  deepseek-v4.1-flash max",
      "  in 1.62k · out 1.06k · hit 99.6%",
      "  50 tps · 40 rtps · $0.0100",
      `${formatClock(1_500).slice(0, 5)} opencode-go · 500ms`,
      "  deepseek-v4.1-flash max",
      "  in 1.62k · out 1.06k · hit 99.6%",
      "  50 tps · 40 rtps · $0.0100",
    ])
    for (const line of lines) expect(line.text.length).toBeLessThanOrEqual(34)
    expect(sidebarLines([], {})).toEqual([{ text: "no finished turns yet", tone: "muted" }])
  })

  test("sidebarLines keeps the TTFT on the facts line when the budget allows it", () => {
    const lines = sidebarLines([turn({ steps: 2 })], { budget: 60 })
    expect(lines.at(-1)!.text).toBe("  50 tps · 40 rtps · 1.2s ttft · $0.0100")
  })

  test("sidebarLines names the model at both ends of the block", () => {
    const lines = sidebarLines(
      [turn({ steps: 2 }), turn({ modelID: "glm-5.3-flash", variant: undefined }), turn({ modelID: "glm-5.3-flash", variant: undefined })],
      { budget: 34 },
    )
    // Three turns, none of them flagged as changed, so the model lines are the
    // two edges alone — and each one is read against the turn below it.
    const modelLines = lines.filter((line) => line.text.startsWith("  ") && !line.text.includes(" · "))
    expect(modelLines.map((line) => line.text)).toEqual(["  deepseek-v4.1-flash max", "  glm-5.3-flash"])
    // The line belongs to the turn it was opened for: the volumes of that same
    // turn follow it.
    expect(lines[1]!.text).toBe("  deepseek-v4.1-flash max")
    expect(lines[2]!.text).toBe("  in 1.62k · out 1.06k · hit 99.6%")
    // The middle turn is neither an edge nor a change: three lines only.
    expect(lines).toHaveLength(11)
    expect(lines[4]!.text).toBe(`${formatClock(1_500).slice(0, 5)} opencode-go · 500ms`)
    expect(lines[5]!.text).toBe("  in 1.62k · out 1.06k · hit 99.6%")
    expect(lines[8]!.text).toBe("  glm-5.3-flash")
  })

  test("sidebarLines names the model once for a block of one turn", () => {
    const lines = sidebarLines([turn({ steps: 2 })], { budget: 34 })
    expect(lines).toHaveLength(4)
    expect(lines[1]!.text).toBe("  deepseek-v4.1-flash max")
  })

  test("sidebarLines drops the volumes that do not fit, never the rate", () => {
    const lines = sidebarLines([turn({ steps: 2 })], { budget: 20 })
    // The header is too narrow for the duration: the provider stays, the clock
    // and duration do not fit together.
    expect(lines[0]!.text).toBe(`${formatClock(1_500).slice(0, 5)} opencode-go`)
    expect(lines[3]!.text).toBe("  50 tps · $0.0100")
  })

  test("sidebarLines leaves the duration out when the turn has no timing", () => {
    const lines = sidebarLines([turn({ durationMs: undefined })], { budget: 34 })
    expect(lines[0]!.text).toBe(`${formatClock(1_500).slice(0, 5)} opencode-go`)
  })

  test("sidebarLines warns when the provider changed", () => {
    const lines = sidebarLines([turn({ providerChanged: true, providerID: "deepseek", modelID: "deepseek-flash", variant: undefined })], { budget: 34 })
    expect(lines[0]!.text).toBe(`${formatClock(1_500).slice(0, 5)} deepseek · 500ms`)
    expect(lines[0]!.tone).toBe("warning")
    expect(lines[1]!.text).toBe("  deepseek-flash")
  })

  test("sidebarLines leaves the rate out when the step never streamed", () => {
    const lines = sidebarLines([turn({ steps: 1, tps: undefined, requestTps: undefined, ttft: undefined })], { budget: 34 })
    expect(lines[3]!.text).toBe("  $0.0100")
  })

  test("sidebarLines flags a lost cache on the facts line", () => {
    const lines = sidebarLines([turn({ steps: 2, drops: [{ messageID: "m", tokens: 1_000, gapMs: 60_000 }] })], { budget: 34 })
    expect(lines[2]!.text).toContain("hit 99.6%")
    expect(lines[3]!.text).toContain("⚠")
    expect(lines[3]!.tone).toBe("warning")
  })
})
