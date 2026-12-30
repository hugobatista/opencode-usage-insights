import { describe, expect, test } from "bun:test"
import { formatClock } from "../gui/lib/core"
import type { TurnUsage } from "../server/stats/queries"
import {
  CLIENT_VIEWS,
  DEFAULT_PANEL_SETTINGS,
  USAGE_PANEL_ID,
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
  sanitizePanelSettings,
  sessionSummaryLines,
  sessionsLines,
  turnHistoryLines,
  sparkline,
  truncate,
  truncateMiddle,
  truncateParts,
  turnsChartLines,
  turnsLines,
  turnsViewLines,
  viewBar,
  type PanelLine,
} from "../gui/lib/panel-data"
import type { LatencyReport } from "../server/stats/aggregates"
import type { CacheDropRow } from "../server/stats/aggregates"
import type { ModelUsage, Overview, SessionUsage } from "../server/stats/queries"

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
    expect(USAGE_PANEL_ID).toBe("usage-insights")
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
  const activity = Array.from({ length: 3 }, (_, index) => ({
    at: 1_800_000_000_000 + index * 86_400_000,
    bucketMs: 86_400_000,
    steps: index + 1,
    fresh: 1_000 * (index + 1),
    cached: 90_000,
    write: 5_000,
  }))

  test("summarises the range with every field visible once", () => {
    const lines = overviewLines({ usage: overview(), session: undefined, range: "7d" }, 100)
    expect(lines[0]!.text).toBe("overview · 7 days")
    expect(lines[0]!.tone).toBe("accent")
    const body = text(lines)
    expect(body).toContain("95.2% cache hit")
    expect(body).toContain("cached 340k")
    expect(body).toContain("fresh 12k")
    expect(body).toContain("write 5k")
    expect(body).toContain("prompt 357k")
    expect(body).toContain("in 17k")
    expect(body).toContain("out 900")
    expect(body).toContain("cost $0.4200")
    expect(body).toContain("tps 42.5/s")
    expect(body).toContain("rtps 35.0/s")
    expect(body).toContain("ttft p50 2.1s")
    expect(body).toContain("steps 3")
    expect(body).toContain("sessions 2")
    expect(body).toContain("prompts 4")
    expect(body).toContain("first –")
    expect(body).toContain("last –")
    expect(body).not.toContain("reasoning")
    expect(body).not.toContain("this session")
    // The hit appears once (the meter header), not again as a KPI card.
    expect(body.match(/95\.2% cache hit/g)).toHaveLength(1)
    // The composition bar carries coloured runs.
    const bar = lines.find((line) => line.text.includes("██"))
    expect(bar?.parts?.some((part) => part.tone === "success")).toBe(true)
    expect(bar?.parts?.some((part) => part.tone === "accent")).toBe(true)
  })

  test("does not repeat the session summary when the range is already this session", () => {
    const lines = overviewLines(
      {
        usage: overview(),
        session: overview(),
        subagents: [{ steps: 2, input: 10, cached: 90, cacheWrite: 0, output: 5, reasoning: 0, cost: 0.01, listCost: 0 } as never],
        range: "session",
      },
      100,
    )
    const body = text(lines)
    expect(body.match(/95\.2% cache hit/g)).toHaveLength(1)
    expect(lines.some((line) => line.text === "this session")).toBe(false)
    expect(body).toContain("subagents 1 session")
  })

  test("marks a list-price estimate and keeps a mixed total in two parts", () => {
    const estimated = overviewLines({ usage: overview({ cost: 0, listCost: 0.0344 }), session: undefined, range: "all" }, 100)
    expect(text(estimated)).toContain("cost ≈ $0.0344")
    const mixed = overviewLines({ usage: overview({ cost: 0.12, listCost: 3.4 }), session: undefined, range: "all" }, 100)
    expect(text(mixed)).toContain("cost $0.1200 + ≈ $3.40")
    const hidden = overviewLines({ usage: overview({ cost: 0, listCost: 0.0344 }), session: undefined, range: "all", estimates: false }, 100)
    expect(text(hidden)).toContain("cost $0")
  })

  test("draws activity columns and coverage bars inside a narrow panel", () => {
    const lines = overviewLines(
      {
        usage: overview(),
        session: undefined,
        range: "all",
        activity,
        coverage: {
          steps: 10,
          models: 3,
          providers: 2,
          missingModel: 1,
          missingProvider: 0,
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
    expect(text(lines)).toContain("data coverage")
    expect(text(lines)).toContain("tps timing")
    expect(text(lines)).toContain("1 step missing 10.0%")
    expect(text(lines)).toContain("6/9 steps missing 66.7%")
    expect(text(lines)).toContain("finished")
    expect(text(lines)).toContain("0 steps unsettled")
    expect(text(lines)).toContain("activity")
    expect(text(lines)).toContain("prompt tokens")
    expect(text(lines)).toContain("window")
    expect(text(lines)).toContain("→")
    expect(text(lines)).toContain("ttft")
    // The chart rows use block glyphs, not a one-line sparkline.
    expect(lines.some((line) => line.text.includes("█") || line.text.includes("▄") || line.text.includes("▁"))).toBe(true)
  })

  test("shows the compaction/title part, reasoning and first/last", () => {
    const lines = overviewLines(
      {
        usage: overview({ cost: 0.45, otherCost: 0.03, reasoning: 2_500, firstAt: 1_799_000_000_000, lastAt: 1_800_000_000_000 }),
        session: overview({ steps: 1, cost: 0.01 }),
        range: "all",
      },
      100,
    )
    const body = text(lines)
    expect(body).toContain("cost $0.4500")
    expect(body).toContain("other $0.0300 comp/title")
    expect(body).toContain("reasoning 2.5k")
    expect(body).toContain("first")
    expect(body).toContain("last")
    expect(find(lines, "this session")?.tone).toBe("accent")
    expect(body).toContain("cost $0.0100")
    expect(body).toContain("steps 1")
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
  const headerOf = (lines: readonly PanelLine[]) =>
    lines.find((line) => line.text.includes("model") && line.text.includes("steps") && line.text.includes("prompt"))!

  test("lists each model once, with its cache, bars and providers", () => {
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
    expect(lines[0]!.text).toContain("models · 1 model · share of prompt tokens")
    const header = headerOf(lines)
    expect(header.text).toContain("hit")
    expect(header.text).toContain("cost")
    expect(header.text).toContain("providers")
    expect(header.text).toContain("share")
    const row = lines.find((line) => line.text.includes("deepseek-v4.1-flash") && line.text.includes("$0.42"))!
    expect(row.text).toContain("opencode-go, deepseek")
    expect(row.text).toContain("95.2%")
    expect(row.parts?.some((part) => part.tone === "success")).toBe(true)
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
    const body = text(lines)
    expect(body).toContain("90.0%")
    expect(body).toContain("p50 hit 90.0%")
    expect(body).toContain("3 switches (1 provider)")
    expect(body).toContain("12.4k lost on a switch")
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
    const narrow = modelsLines(rows, 48, undefined, 2)
    expect(headerOf(narrow).text).toContain("cost")
    expect(headerOf(narrow).text).not.toContain("out")
    const tight = modelsLines(rows, 40, undefined, 2)
    expect(headerOf(tight).text).toContain("cost")
    expect(headerOf(tight).text).not.toContain("providers")
    expect(headerOf(tight).text).not.toContain("share")
    expect(text(narrow)).toContain("… 2 more models")
  })

  test("uses the width: the model name and the cost stay on a widened panel", () => {
    const rows = [model({ modelID: "deepseek-v4.1-flash-free", variant: "max" })]
    for (const width of [68, 97, 120]) {
      const lines = modelsLines(rows, width)
      expect(text(lines)).toContain("deepseek-v4.1-flash-free max")
      expect(lines.some((line) => line.text.includes("$0.4200"))).toBe(true)
      for (const line of lines) expect(line.text.length).toBeLessThanOrEqual(width)
    }
  })

  test("explains an empty range", () => {
    expect(modelsLines([], 100).at(-1)!.text).toBe("no usage recorded for this range")
  })
})

describe("cacheLines", () => {
  const summary = {
    steps: 3,
    input: 12_000,
    cached: 340_000,
    cacheWrite: 5_000,
    prompt: 357_000,
    hit: 340_000 / 357_000,
    hitP50: 0.94,
  }
  const series = [
    { at: 1_800_000_000_000, hit: 0.96, prompt: 1_000, cached: 960, fresh: 35, write: 5, loss: false },
    { at: 1_800_000_001_000, hit: 0.4, prompt: 2_000, cached: 800, fresh: 1_190, write: 10, loss: true },
  ]

  test("shows the graphical header, the shared loss marker and grouped losses", () => {
    const lines = cacheLines(
      {
        drops: [drop(), drop({ reason: "compaction", tokens: 4_000, at: 1_800_000_100_000 }), drop({ reason: "unknown", tokens: 100 })],
        evidence: [{ providerID: "opencode", modelID: "deepseek-v4.1-flash-free", samples: 9, maxHitGapMs: 540_000, minDropGapMs: 1_200_000 }],
        summary,
        series,
      },
      100,
    )
    expect(lines[0]!.text).toBe("cache")
    const body = text(lines)
    expect(body).toContain("95.2% cache hit")
    expect(body).toContain("cached 340k")
    expect(body).toContain("Cache hit rate")
    expect(body).toContain("1 miss")
    expect(body).toContain("⚠ cache loss")
    expect(body).toContain("reuse losses")
    expect(body).toContain("3 events · 15.8k tokens")
    expect(body).toContain("opencode/deepseek-v4.1-flash-free")
    expect(body).toContain("9m")
    expect(body).toContain("20m")
    expect(body).toContain("recent losses")
    expect(body).toContain("⚠ expired")
    const marker = lines.find((line) => line.text.includes("⚠") && line.text.trim().startsWith("⚠"))
    expect(marker?.parts?.some((part) => part.tone === "warning")).toBe(true)
    const expired = lines.find((line) => line.text.includes("expired") && line.text.includes("74.1%"))
    expect(expired?.parts?.some((part) => part.tone === "warning")).toBe(true)
    const level = lines.find((line) => line.text.includes("3 events"))
    expect(level?.tone).toBe("warning")
  })

  test("names a single loss in the singular and still works without summary or series", () => {
    const lines = cacheLines({ drops: [drop()], evidence: [] }, 100)
    expect(lines[0]!.text).toBe("cache")
    expect(text(lines)).toContain("1 event · 11.7k tokens")
    expect(text(lines)).toContain("recent losses")
    expect(text(lines)).toContain("⚠ expired")
  })

  test("says so when the cache held and there is no evidence yet", () => {
    const lines = cacheLines({ drops: [], evidence: [] }, 100)
    expect(lines[0]!.text).toBe("cache")
    const body = text(lines)
    expect(body).toContain("0 events · 0 tokens")
    expect(body).toContain("none: prompt cache held through every gap")
    expect(body).toContain("no comparable step pairs yet")
    expect(body).not.toContain("recent losses")
  })
})

describe("latencyLines", () => {
  test("prints percentile lines with range bars", () => {
    const lines = latencyLines(latency(), 100)
    expect(lines[0]!.text).toContain("latency")
    const wall = lines.find((line) => line.text.trimStart().startsWith("wall"))!
    expect(wall.text).toContain("p50 4.2s")
    expect(wall.text).toContain("p90 9.8s")
    expect(wall.text).toContain("p99 21.0s")
    expect(wall.text).toContain("n 12")
    expect(lines.find((line) => line.text.trimStart().startsWith("stream"))!.text).toContain("700ms")
    expect(lines.find((line) => line.text.trimStart().startsWith("ttft"))!.text).toContain("2.1s")
    expect(lines.find((line) => line.text.trimStart().startsWith("tps"))!.text).toContain("42.5/s")
    expect(lines.find((line) => line.text.trimStart().startsWith("rtps"))!.text).toContain("35.0/s")
    expect(wall.parts?.some((part) => part.tone === "accent")).toBe(true)
    expect(lines.find((line) => line.text.includes("tps"))?.parts?.some((part) => part.tone === "success")).toBe(true)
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
    expect(lines[0]!.text).toContain("latency")
    expect(text(lines)).toContain("n 0")
    expect(text(lines)).toContain("no completed steps for this range")
    expect(text(lines)).toContain("–")
  })
})

describe("sessionsLines", () => {
  const row = (overrides: Partial<SessionUsage> = {}): SessionUsage => ({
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
    ...overrides,
  })

  test("lists sessions with their totals and bars", () => {
    const lines = sessionsLines([row()], 100)
    expect(lines[0]!.tone).toBe("accent")
    expect(lines[0]!.text).toContain("title")
    expect(lines[0]!.text).toContain("hit")
    expect(lines[0]!.text).toContain("share")
    const body = text(lines)
    expect(body).toContain("Fix the recorder")
    expect(body).toContain("/project")
    expect(body).toContain("$1.25")
    expect(body).toContain("96.2%")
    const rowLine = lines.find((line) => line.text.includes("Fix the recorder") && line.text.includes("$1.25"))!
    expect(rowLine.parts?.some((part) => part.tone === "success")).toBe(true)
    expect(rowLine.parts?.some((part) => part.tone === "accent")).toBe(true)
    // A narrow panel keeps the spend column and still fits the width.
    const narrow = sessionsLines([row()], 68)
    expect(text(narrow)).toContain("$1.25")
    for (const line of narrow) expect(line.text.length).toBeLessThanOrEqual(68)
  })

  test("includes non-step usage in the session cost and names it", () => {
    const body = text(sessionsLines([row({ sessionID: "ses_other", title: "Other usage", steps: 2, input: 1_000, cached: 0, cost: 1.28, otherCost: 0.03, cacheHitRatio: 0 })], 100))
    expect(body).toContain("$1.28")
    expect(body).toContain("other $0.0300")
  })

  test("marks an estimated session cost and hides it when pricing is off", () => {
    const estimated = row({ sessionID: "ses_estimate", title: "Estimate", steps: 1, input: 1_000, cached: 0, cost: 0, listCost: 0.0344, cacheHitRatio: 0 })
    expect(text(sessionsLines([estimated], 100))).toContain("≈$0.0344")
    expect(text(sessionsLines([estimated], 100, { estimates: false }))).not.toContain("≈")
  })

  test("indents subagent sessions and rolls their usage up", () => {
    const parent = row({ sessionID: "ses_parent", title: "Parent", steps: 10, input: 1_000, cached: 9_000, output: 100, cost: 1, cacheHitRatio: 0.9 })
    const child = { ...parent, sessionID: "ses_child", parentID: "ses_parent", title: "Child", steps: 4, cost: 0.25 }
    const lines = sessionsLines([parent, child], 100, { rollup: { subagentSteps: 4, subagentCost: 0.25 } })
    expect(text(lines)).toContain("↳ Child")
    expect(text(lines)).toContain("subagents 4 steps (28.6%) · $0.2500")
  })

  test("falls back to the session id and explains an empty range", () => {
    const lines = sessionsLines([row({ sessionID: "ses_untitled", title: undefined, directory: undefined, providers: [], models: [], prompts: 0, steps: 1, input: 10, cached: 0, output: 1, cost: 0, cacheHitRatio: 0 })], 100)
    expect(text(lines)).toContain("ses_untitled")
    expect(sessionsLines([], 100).at(-1)!.text).toBe("no sessions recorded for this range")
  })
})

describe("sessionSummaryLines", () => {
  test("shows a list-price estimate as an estimate", () => {
    expect(text(sessionSummaryLines(overview({ cost: 0, listCost: 0.0344 })))).toContain("cost ≈ $0.0344")
    expect(text(sessionSummaryLines(overview({ cost: 0.12, listCost: 3.4 })))).toContain("$0.1200 + ≈ $3.40")
    expect(text(sessionSummaryLines(overview({ cost: 0, listCost: 0.0344 }), 34, false))).not.toContain("≈")
  })

  test("summarises the session with the same composition and stats as the overview", () => {
    const lines = sessionSummaryLines(overview({ steps: 12, cost: 1.25 }))
    expect(lines[0]!.text).toBe("session")
    expect(lines[0]!.tone).toBe("accent")
    const body = text(lines)
    expect(body).toContain("95.2% cache hit")
    expect(body).toContain("cached 340k")
    expect(body).toContain("fresh 12k")
    expect(body).toContain("write 5k")
    expect(body).toContain("prompt 357k")
    expect(body).toContain("in 17k")
    expect(body).toContain("out 900")
    expect(body).toContain("cost $1.25")
    expect(body).toContain("tps 42.5/s")
    expect(body).toContain("rtps 35.0/s")
    expect(body).toContain("ttft p50 2.1s")
    expect(body).toContain("steps 12")
    for (const line of lines) expect(line.text.length).toBeLessThanOrEqual(34)
  })

  test("adds the turn count and cache losses when turns are passed", () => {
    const turn = {
      sessionID: "s1", promptAt: 1, endAt: 2, durationMs: 1, promptGapMs: 1,
      providerID: "opencode", modelID: "m", variant: undefined, providerChanged: false, modelChanged: false,
      steps: 1, latest: { steps: 1, input: 1, cached: 9, cacheWrite: 0, output: 1, reasoning: 0, cost: 0, listCost: 0 },
      totals: { steps: 1, input: 1, cached: 9, cacheWrite: 0, output: 1, reasoning: 0, cost: 0, listCost: 0 },
      drops: [{ messageID: "m", tokens: 100, gapMs: 1000 }], finish: "stop", tps: undefined, requestTps: undefined, ttft: undefined,
    } as never
    const body = text(sessionSummaryLines(overview(), 80, true, [turn, turn]))
    expect(body).toContain("shown turns")
    expect(body).toContain("2 shown turns with a cache loss")
  })

  test("fits a narrower sidebar without overflowing", () => {
    const lines = sessionSummaryLines(overview({ steps: 1_234 }), 20)
    for (const line of lines) expect(line.text.length).toBeLessThanOrEqual(20)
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

  test("renders every turn with the live line plus a hit/rate row", () => {
    const lines = turnsLines([turn()], 160)
    expect(lines[0]!.text).toBe("1 turn · newest first")
    expect(lines[1]!.text).toBe(
      `${formatClock(1_500)} · Δ 1s · opencode-go/deepseek-v4.1-flash max · in 1.62k (427.3k), cached 425.7k, out 1.06k, cost $0.0100`,
    )
    expect(lines[1]!.text).not.toContain("sess")
    expect(lines[1]!.tone).toBe("base")
    expect(lines[1]!.row).toEqual({ kind: "turn", value: "s1" })
    expect(lines[2]!.text).toContain("hit")
    expect(lines[2]!.text).toContain("99.6%")
    expect(lines[2]!.text).toContain("50 tps")
    expect(lines[2]!.text).toContain("40 rtps")
    expect(lines[2]!.text).toContain("1.2s ttft")
  })

  test("keeps the cost on a narrow panel instead of cutting the tail", () => {
    for (const width of [68, 97]) {
      const lines = turnsLines([turn()], width)
      expect(lines[1]!.text).toContain("cost $0.0100")
      for (const line of lines) expect(line.text.length).toBeLessThanOrEqual(width)
    }
    expect(turnsLines([turn()], 97)[1]!.text).toContain("in 1.62k")
  })

  test("counts the steps of a tool-call loop and flags a changed provider", () => {
    const lines = turnsLines([turn({ steps: 3, providerChanged: true })], 160)
    expect(lines[1]!.text).toContain("opencode-go/deepseek-v4.1-flash max · changed · 3 steps ·")
    expect(lines[1]!.tone).toBe("warning")
  })

  test("highlights a turn that lost cache reuse with the shared marker", () => {
    const lines = turnsLines([turn({ drops: [{ messageID: "m", tokens: 12_400, gapMs: 900_000 }] })], 160)
    expect(lines[1]!.text).toContain("⚠ cache expired (−12.4k)")
    expect(lines[1]!.tone).toBe("warning")
    expect(lines[2]!.text).toContain("⚠ cache loss")
    expect(lines[2]!.parts?.some((part) => part.tone === "warning")).toBe(true)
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

  test("turnsViewLines adds the aggregate summary and a chart with loss markers", () => {
    const rows = [
      turn({ steps: 2 }),
      turn({ steps: 2, endAt: 2_500, promptAt: 2_000, drops: [{ messageID: "m", tokens: 12_400, gapMs: 900_000 }] }),
    ]
    const lines = turnsViewLines(rows, 120)
    expect(lines[0]!.text).toContain("turns")
    const body = text(lines)
    expect(body).toContain("2 turns")
    expect(body).toContain("cache hit")
    expect(body).toContain("tokens per turn")
    expect(body).toContain("⚠ cache loss")
    expect(body).toContain("⚠ cache expired")
    expect(lines.some((line) => line.parts?.some((part) => part.tone === "warning"))).toBe(true)
    expect(lines.some((line) => line.text.includes("⚠") && line.text.trim().startsWith("⚠"))).toBe(true)
    for (const line of lines) expect(line.text.length).toBeLessThanOrEqual(120)
    expect(turnsChartLines([turn()], 120)).toEqual([])
  })

  test("turnHistoryLines gives each turn a compact card with a hit bar and all fields", () => {
    const lines = turnHistoryLines([turn({ steps: 2 })], { budget: 60 })
    const body = text(lines)
    expect(body).toContain("opencode-go/deepseek-v4.1-flash max")
    expect(body).toContain("2 steps")
    expect(body).toContain("500ms")
    expect(body).toContain("$0.0100")
    expect(body).toContain("hit 99.6%")
    expect(body).toContain("in 1.62k (427.3k)")
    expect(body).toContain("cached 425.7k")
    expect(body).toContain("out 1.06k")
    expect(body).toContain("50 tps")
    expect(body).toContain("40 rtps")
    expect(body).toContain("1.2s ttft")
    expect(body).toContain("Δ 1s")
    expect(lines.some((line) => line.parts?.some((part) => part.tone === "success"))).toBe(true)
    for (const line of lines) expect(line.text.length).toBeLessThanOrEqual(60)
    expect(turnHistoryLines([], {})).toEqual([{ text: "no finished turns yet", tone: "muted" }])
  })

  test("turnHistoryLines keeps every line inside a narrow budget", () => {
    const lines = turnHistoryLines([turn({ steps: 2 }), turn({ steps: 2 })], { budget: 34 })
    for (const line of lines) expect(line.text.length).toBeLessThanOrEqual(34)
    expect(text(lines)).toContain("50 tps")
    expect(text(lines)).toContain("opencode-go")
    expect(text(lines)).toContain("$0.0100")
  })

  test("turnHistoryLines shows reasoning only when the field is on", () => {
    expect(text(turnHistoryLines([turn({ steps: 2 })], { budget: 60 }))).not.toContain("reason 631")
    expect(text(turnHistoryLines([turn({ steps: 2 })], { budget: 60, fields: { reasoning: true } }))).toContain("reason 631")
  })

  test("turnHistoryLines warns on a lost cache with the shared marker", () => {
    const lines = turnHistoryLines([turn({ steps: 2, drops: [{ messageID: "m", tokens: 1_000, gapMs: 60_000 }] })], { budget: 60 })
    expect(text(lines)).toContain("⚠ cache expired (−1k)")
    expect(lines.some((line) => line.tone === "warning" && line.text.includes("⚠"))).toBe(true)
  })

  test("turnHistoryLines marks a changed provider", () => {
    const lines = turnHistoryLines([turn({ providerChanged: true, providerID: "deepseek", modelID: "deepseek-flash", variant: undefined })], { budget: 60 })
    const body = text(lines)
    expect(body).toContain("deepseek/deepseek-flash")
    expect(body).toContain("changed")
    expect(lines.some((line) => line.parts?.some((part) => part.tone === "warning"))).toBe(true)
  })
})
