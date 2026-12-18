import { describe, expect, test } from "bun:test"
import {
  CONTEXT_TOP_ITEMS,
  aggregateFixedContext,
  normalizeSkills,
  fixedContextLines,
  fixedContextOfSample,
  fixedContextRowDetailLines,
  fixedContextUsageOf,
  type FixedContextSample,
  type FixedContextSkillEntry,
  type FixedContextUsage,
} from "../gui/lib/fixed-context"
import { createFixedContextClient } from "../tui/fixed-context-client"

const SAMPLE: FixedContextSample = { agent: "build", directory: "/code/app", sessionID: "ses_1", steps: 8 }

const USAGE: FixedContextUsage = {
  prompt: {
    source: "live",
    system: [
      { label: "base prompt", source: "core/system", tokens: 4_000 },
      { label: "/code/app/AGENTS.md", source: "core/instructions", tokens: 300 },
    ],
    tools: [
      { label: "shell", source: "tool", tokens: 3_000 },
      { label: "read", source: "tool", tokens: 1_000 },
    ],
  },
  window: {
    measured: 12_000,
    limit: 200_000,
    compactionTrigger: 160_000,
    reserve: 20_000,
    lastOutput: 1_200,
    lastReasoning: 300,
    model: { id: "deepseek-v4.1-flash", providerID: "opencode-go" },
  } as unknown as Record<string, unknown>,
  cache: {
    last: { input: 2_000, cacheRead: 10_000, cacheWrite: 500 },
    session: { input: 4_000, cacheRead: 38_000, cacheWrite: 1_000 },
    misses: 2,
  },
  media: { count: 1, bytes: 2_048 },
  buckets: [
    {
      id: "shell",
      tokens: 3_000,
      count: 2,
      items: [
        { id: "t1", label: "bash · npm test", tokens: 2_000, chars: 8_000, ref: { kind: "part", toolName: "bash", messageID: "m1" } },
        { label: "bash · tsc", tokens: 1_000, chars: 4_000 },
      ],
    },
    { id: "reasoning", tokens: 1_500, count: 1, items: [{ label: "reasoning · step 3", tokens: 1_500 }] },
    { id: "files", tokens: 1_000, count: 1, items: [{ label: "/code/app/a.ts", tokens: 1_000 }] },
    {
      id: "cm_catalog",
      tokens: 4_000,
      count: 2,
      items: [
        { label: "shell", tokens: 3_000 },
        { label: "read", tokens: 1_000 },
      ],
    },
    { id: "skills", tokens: 500, count: 1, items: [{ label: "frontend", tokens: 500 }] },
    { id: "mcp", tokens: 800, count: 1, items: [{ label: "fs instructions", tokens: 800 }] },
    { id: "baseline", tokens: 4_000, count: 1, items: [{ label: "base prompt", tokens: 4_000 }] },
    { id: "agents_global", tokens: 200, count: 1, items: [{ label: "~/.config/opencode/AGENTS.md", tokens: 200 }] },
    { id: "agents_local", tokens: 300, count: 1, items: [{ label: "/code/app/AGENTS.md", tokens: 300 }] },
  ],
  steps: [
    { seq: 1, prompt: 6_000, input: 1_000, output: 0, reasoning: 0, cacheRead: 5_000, cacheWrite: 0, delta: 6_000, primary: "baseline", label: "system" },
    { seq: 2, prompt: 9_000, input: 2_000, output: 0, reasoning: 0, cacheRead: 7_000, cacheWrite: 0, delta: 3_000, primary: "shell", label: "bash" },
    { seq: 3, prompt: 12_000, input: 2_000, output: 0, reasoning: 0, cacheRead: 10_000, cacheWrite: 0, delta: 3_000, primary: "files", label: "read" },
  ],
  throughSeq: 42,
  compacted: false,
  compactionCount: 0,
  estimatedTotal: 12_000,
}

const SKILLS: FixedContextSkillEntry[] = [
  { id: "frontend", name: "frontend", description: "Build web frontends", autoinvoke: true },
  { id: "hidden", name: "hidden", description: "not advertised", autoinvoke: false },
  { id: "nodesc", name: "nodesc" },
]

const text = (lines: readonly { text: string }[]): string => lines.map((line) => line.text).join("\n")

describe("fixed-context normalisation", () => {
  test("maps the host buckets into the native categories with counts, items and window fields", () => {
    const measurement = fixedContextOfSample(SAMPLE, USAGE, SKILLS)
    expect(measurement.rows.shell).toBe(3_000)
    expect(measurement.rows.reasoning).toBe(1_500)
    expect(measurement.rows.files).toBe(1_000)
    expect(measurement.rows.cm_catalog).toBe(4_000)
    expect(measurement.rows.skills).toBe(500)
    expect(measurement.rows.mcp).toBe(800)
    expect(measurement.rows.baseline).toBe(4_000)
    expect(measurement.rows.agents_global).toBe(200)
    expect(measurement.rows.agents_local).toBe(300)
    expect(measurement.rows.chat).toBe(0)
    expect(measurement.counts.shell).toBe(2)
    expect(measurement.names.shell?.[0]).toMatchObject({ label: "bash · npm test", tokens: 2_000, refKind: "part", toolName: "bash" })
    expect(measurement.window).toMatchObject({
      measured: 12_000,
      limit: 200_000,
      compactionTrigger: 160_000,
      reserve: 20_000,
      lastOutput: 1_200,
      lastReasoning: 300,
      model: "opencode-go/deepseek-v4.1-flash",
    })
    expect(measurement.cache?.session).toEqual({ input: 4_000, cacheRead: 38_000, cacheWrite: 1_000 })
    expect(measurement.cache?.misses).toBe(2)
    expect(measurement.media).toEqual({ count: 1, bytes: 2_048 })
    expect(measurement.stepsDetail).toHaveLength(3)
    expect(measurement.stepsDetail?.[1]).toMatchObject({ seq: 2, primary: "shell", delta: 3_000 })
    expect(measurement.throughSeq).toBe(42)
    expect(measurement.compacted).toBe(false)
    expect(measurement.compactionCount).toBe(0)
    expect(measurement.estimatedTotal).toBe(12_000)
    expect(measurement.promptSource).toBe("live")
  })

  test("falls back to prompt system/tools without buckets and maps them to the new categories", () => {
    const legacy: FixedContextUsage = {
      prompt: {
        source: "live",
        system: [
          { label: "Agent prompt: build", source: "agent/build", tokens: 1_000 },
          { label: "/code/app/AGENTS.md", source: "core/instructions", tokens: 2_000 },
          { label: "skills guidance", source: "core/skill-guidance", tokens: 500 },
          { label: "mcp guidance", source: "core/mcp-guidance", tokens: 400 },
          { label: "base prompt", source: "core/system", tokens: 4_000 },
        ],
        tools: [
          { label: "shell", source: "tool", tokens: 3_000 },
          { label: "read", source: "tool", tokens: 1_000 },
        ],
      },
    }
    const measurement = fixedContextOfSample(SAMPLE, legacy, SKILLS)
    expect(measurement.rows.baseline).toBe(5_000)
    expect(measurement.rows.agents_local).toBe(2_000)
    expect(measurement.rows.mcp).toBe(400)
    expect(measurement.rows.cm_catalog).toBe(4_000)
    expect(measurement.rows.skills).toBe(500)
    expect(measurement.names.skills?.map((entry) => entry.label)).toEqual(["frontend"])
    expect(measurement.window).toBeUndefined()
  })

  test("marks a non-live prompt source as estimated and tolerates an envelope", () => {
    const raw = { data: { prompt: { source: "estimated", system: [], tools: [] } } }
    const usage = fixedContextUsageOf(raw)!
    expect(usage.prompt?.source).toBe("estimated")
    const measurement = fixedContextOfSample(SAMPLE, usage)
    expect(measurement.promptSource).toBe("estimated")
    expect(Object.values(measurement.rows).every((value) => value === 0)).toBe(true)
  })

  test("tolerates malformed prompt arrays and buckets without throwing", () => {
    const broken = {
      prompt: { source: "live", system: "nope", tools: { bad: true } },
      buckets: [null, { id: "not-a-category", tokens: 10 }, { id: "shell", tokens: "bad", items: [null, { label: "ok", tokens: 5 }] }],
    } as unknown as FixedContextUsage
    const measurement = fixedContextOfSample(SAMPLE, broken)
    expect(measurement.rows.shell).toBe(5)
    expect(Object.values(measurement.rows).reduce((sum, value) => sum + value, 0)).toBe(5)
  })

  test("normalises skills and drops entries without an id or name", () => {
    const list = normalizeSkills({
      data: [
        { id: "a", name: "A", description: "one", autoinvoke: true, content: "SECRET", path: "/secret" },
        { id: "b" },
        null,
      ],
    })
    expect(list).toEqual([{ id: "a", name: "A", description: "one", autoinvoke: true }])
    expect(JSON.stringify(list)).not.toContain("SECRET")
  })
})

describe("fixed-context aggregation and lines", () => {
  test("weights setup categories by steps, ignores live session categories and marks estimates", () => {
    const one = fixedContextOfSample({ ...SAMPLE, steps: 8 }, USAGE, SKILLS)
    const two = fixedContextOfSample(
      { agent: "plan", directory: "/code/app", sessionID: "ses_2", steps: 2 },
      { prompt: { source: "live", system: [] }, buckets: [{ id: "baseline", tokens: 1_000, count: 1, items: [{ label: "base", tokens: 1_000 }] }] },
    )
    const table = aggregateFixedContext([one, two], 10)
    expect(table.agents).toBe(2)
    expect(table.coveredSteps).toBe(10)
    expect(table.rows.find((row) => row.key === "shell")).toBeUndefined()
    expect(table.rows.find((row) => row.key === "cm_catalog")?.perRequest).toBeCloseTo((4_000 * 8) / 10, 6)
    expect(table.rows.find((row) => row.key === "baseline")?.inPeriod).toBeCloseTo(4_000 * 8 + 1_000 * 2, 6)
    expect(table.estimated).toBe(false)
    const estimated = fixedContextOfSample(SAMPLE, { prompt: { source: "estimated", system: [], tools: [] } })
    expect(aggregateFixedContext([estimated], 8).estimated).toBe(true)
  })

  test("renders the merged Context section with the live snapshot, setup rows, growth/re-read and Added over time", () => {
    const measurement = fixedContextOfSample(SAMPLE, USAGE, SKILLS)
    const lines = fixedContextLines(
      {
        measurements: [measurement],
        sessionMeasurement: measurement,
        totalSteps: 10,
        loading: false,
        unavailable: false,
        growth: [
          { category: "shell", count: 2, entered: 5_000, reread: 20_000 },
          { category: "skills", count: 1, entered: 1_000, reread: 3_000 },
        ],
        growthTruncated: false,
      },
      100,
    )
    expect(lines[0]!.text).toBe("context")
    const body = text(lines)
    expect(body).toContain("6%")
    expect(body).toContain("12k / 200k")
    expect(body).toContain("cache hit 88.37%")
    expect(body).toContain("trigger 160k")
    expect(body).toContain("reserve 20k")
    expect(body).toContain("compacted 0×")
    expect(body).toContain("through #42")
    expect(body).toContain("Added over time")
    expect(body).toContain("peak +6k")
    expect(body).toContain("setup & rules")
    expect(lines.find((line) => line.row?.kind === "fixedContextRow" && line.row.value === "shell")).toBeDefined()
    expect(lines.find((line) => line.row?.kind === "fixedContextRow" && line.row.value === "cm_catalog")).toBeDefined()
    expect(lines.find((line) => line.row?.kind === "fixedContextRow" && line.row.value === "skills")).toBeDefined()
    const shell = lines.find((line) => line.text.includes("Shell") && line.row?.value === "shell")!
    expect(shell.text).toContain("3k")
    expect(shell.text).toContain("≈5k")
    expect(shell.text).toContain("≈20k")
    const skills = lines.find((line) => line.text.includes("Skills") && line.row?.value === "skills")!
    expect(skills.text).toContain("≈5k")
    expect(skills.text).toContain("≈3k")
    for (const line of lines) expect(line.text.length).toBeLessThanOrEqual(100)
  })

  test("renders the setup table and window when there is no live session snapshot", () => {
    const measurement = fixedContextOfSample(SAMPLE, USAGE, SKILLS)
    const lines = fixedContextLines(
      { measurements: [measurement], totalSteps: 10, loading: false, unavailable: false },
      100,
    )
    const body = text(lines)
    expect(body).toContain("Tool catalog")
    expect(body).toContain("context window 12k / 200k")
    expect(body).toContain("setup & rules measured on 1 agent covering 80% of the steps")
    expect(body).toContain("≈ 9.8k tokens per request before your message")
    expect(body).not.toContain("Added over time")
    expect(body).not.toContain("cache hit")
  })

  test("row detail lists session items and setup items with their figures", () => {
    const measurement = fixedContextOfSample(SAMPLE, USAGE, SKILLS)
    const state = {
      measurements: [measurement],
      sessionMeasurement: measurement,
      totalSteps: 10,
      loading: false,
      unavailable: false,
    }
    const shell = text(fixedContextRowDetailLines(state, "shell", 110))
    expect(shell).toContain("context · Shell")
    expect(shell).toContain("3k tokens")
    expect(shell).toContain("2 items")
    expect(shell).toContain("bash · npm test")
    expect(shell).toContain("bash · tsc")
    expect(shell).toContain("part bash")
    const catalog = text(fixedContextRowDetailLines(state, "cm_catalog", 110))
    expect(catalog).toContain("context · Tool catalog")
    expect(catalog).toContain("4k per request")
    expect(catalog).toContain("32k in period")
    expect(catalog).toContain("shell")
    expect(catalog).toContain("read")
    expect(catalog).toContain("measured on 1 agent covering 80% of steps in this range")
    const loading = text(fixedContextRowDetailLines({ measurements: [], totalSteps: 8, loading: true, unavailable: false }, "cm_catalog", 110))
    expect(loading).toContain("measuring fixed context for this period")
    const noSession = text(fixedContextRowDetailLines({ measurements: [], totalSteps: 8, loading: false, unavailable: false }, "shell", 110))
    expect(noSession).toContain("no live context snapshot for this session")
  })

  test("explains empty, unavailable and error states instead of throwing", () => {
    const empty = text(fixedContextLines({ measurements: [], totalSteps: 0, loading: false, unavailable: false }, 80))
    expect(empty).toContain("no steps in this period")
    const unavailable = text(fixedContextLines({ measurements: [], totalSteps: 5, loading: false, unavailable: true }, 80))
    expect(unavailable).toContain("not available on this version of OpenCode")
    const loading = text(fixedContextLines({ measurements: [], totalSteps: 5, loading: true, unavailable: false }, 80))
    expect(loading).toContain("measuring")
    const failed = text(fixedContextLines({ measurements: [], totalSteps: 5, loading: false, unavailable: false, error: "boom" }, 80))
    expect(failed).toContain("fixed context unavailable: boom")
  })
})

describe("fixed-context client", () => {
  function fakeClient(options: { usage?: unknown; skills?: unknown; missing?: boolean } = {}) {
    const usageCalls: unknown[] = []
    const skillCalls: unknown[] = []
    const client = {
      experimental: {
        session: options.missing
          ? {}
          : {
              contextUsage: (input: unknown, request?: unknown) => {
                usageCalls.push({ input, request })
                return Promise.resolve(options.usage ?? USAGE)
              },
            },
      },
      skill: {
        list: (input: unknown, request?: unknown) => {
          skillCalls.push({ input, request })
          return Promise.resolve(options.skills ?? { data: SKILLS })
        },
      },
    }
    return { client: client as never, usageCalls, skillCalls }
  }

  test("measures with topItems and includeText false and separates the live session sample", async () => {
    const fake = fakeClient()
    const fixedContext = createFixedContextClient(fake.client)
    const sessionSample: FixedContextSample = { agent: "build", directory: "/code/app", sessionID: "ses_live", steps: 0 }
    const result = await fixedContext.measure([SAMPLE], sessionSample)
    expect(result.unavailable).toBe(false)
    expect(result.measurements).toHaveLength(1)
    expect(result.measurements[0]!.sessionID).toBe("ses_1")
    expect(result.sessionMeasurement?.sessionID).toBe("ses_live")
    expect(fake.usageCalls).toHaveLength(2)
    expect(fake.usageCalls[0]).toEqual({
      input: { sessionID: "ses_1", topItems: CONTEXT_TOP_ITEMS, includeText: false },
      request: { signal: expect.any(AbortSignal) },
    })
    expect(fake.skillCalls[0]).toEqual({
      input: { location: { directory: "/code/app" } },
      request: { signal: expect.any(AbortSignal) },
    })
  })

  test("reuses a measurement when the live session is already a range sample", async () => {
    const fake = fakeClient()
    const fixedContext = createFixedContextClient(fake.client)
    const result = await fixedContext.measure([SAMPLE], SAMPLE)
    expect(fake.usageCalls).toHaveLength(1)
    expect(result.measurements).toHaveLength(1)
    expect(result.sessionMeasurement).toBe(result.measurements[0])
  })

  test("reports unavailable when the host lacks the experimental method", async () => {
    const fake = fakeClient({ missing: true })
    const fixedContext = createFixedContextClient(fake.client)
    expect(await fixedContext.measure([SAMPLE])).toEqual({ measurements: [], unavailable: true })
  })

  test("keeps partial results when one sample fails", async () => {
    let calls = 0
    const client = {
      experimental: {
        session: {
          contextUsage: () => {
            calls += 1
            if (calls === 1) return Promise.reject(new Error("session gone"))
            return Promise.resolve(USAGE)
          },
        },
      },
      skill: { list: () => Promise.resolve({ data: SKILLS }) },
    } as never
    const fixedContext = createFixedContextClient(client)
    const result = await fixedContext.measure([SAMPLE, { ...SAMPLE, sessionID: "ses_2" }])
    expect(result.measurements).toHaveLength(1)
    expect(result.error).toBe("session gone")
  })
})
