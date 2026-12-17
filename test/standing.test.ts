import { describe, expect, test } from "bun:test"
import {
  aggregateStanding,
  normalizeSkills,
  standingFingerprint,
  standingLines,
  standingOfSample,
  standingRecordOf,
  standingUsageOf,
  type StandingSample,
  type StandingSkillEntry,
  type StandingUsage,
} from "../src/standing"
import { createStandingClient } from "../src/standing-client"

const SAMPLE: StandingSample = { agent: "build", directory: "/code/app", sessionID: "ses_1", steps: 8 }

const USAGE: StandingUsage = {
  prompt: {
    source: "live",
    system: [
      { label: "Agent prompt: build", source: "agent/build", tokens: 1_000 },
      { label: "/code/app/AGENTS.md", source: "core/instructions", tokens: 2_000 },
      { label: "skills guidance", source: "core/skill-guidance", tokens: 500 },
      { label: "base prompt", source: "core/system", tokens: 4_000 },
      { label: "misc", source: "core/other", tokens: 500 },
    ],
    tools: [
      { label: "shell", source: "tool", tokens: 3_000 },
      { label: "read", source: "tool", tokens: 1_000 },
    ],
  },
  window: { measured: 12_000, limit: 200_000, compactionTrigger: 160_000 },
}

const SKILLS: StandingSkillEntry[] = [
  { id: "frontend", name: "frontend", description: "Build web frontends", autoinvoke: true },
  { id: "hidden", name: "hidden", description: "not advertised", autoinvoke: false },
  { id: "nodesc", name: "nodesc" },
]

describe("standing normalisation", () => {
  test("maps host prompt parts into the six rows and splits skills by catalog size", () => {
    const measurement = standingOfSample(SAMPLE, USAGE, SKILLS)
    expect(measurement.rows).toEqual({
      agentPrompt: 1_000,
      instructions: 2_000,
      tools: 4_000,
      skills: 500,
      codemode: 4_000,
      other: 500,
    })
    expect(measurement.toolsCount).toBe(2)
    expect(measurement.skillsCount).toBe(1)
    expect(measurement.promptSource).toBe("live")
    expect(measurement.names.skills?.[0]?.label).toBe("frontend")
    expect(measurement.names.skills?.[0]?.tokens).toBeCloseTo(108.5, 0)
    expect(measurement.window).toEqual({ measured: 12_000, limit: 200_000, compactionTrigger: 160_000 })
    expect(standingRecordOf(measurement)).toEqual({
      agent: "build",
      directory: "/code/app",
      sessionID: "ses_1",
      fingerprint: measurement.fingerprint,
      promptSource: "live",
      rows: measurement.rows,
      toolsCount: 2,
      skillsCount: 1,
    })
  })

  test("marks a non-live prompt source as estimated and tolerates an envelope", () => {
    const raw = { data: { prompt: { source: "estimated", system: [], tools: [] } } }
    const usage = standingUsageOf(raw)!
    expect(usage.prompt?.source).toBe("estimated")
    const measurement = standingOfSample(SAMPLE, usage)
    expect(measurement.promptSource).toBe("estimated")
    expect(measurement.rows).toEqual({ agentPrompt: 0, instructions: 0, tools: 0, skills: 0, codemode: 0, other: 0 })
  })

  test("tolerates malformed prompt arrays without throwing", () => {
    const broken = { prompt: { source: "live", system: "nope", tools: { bad: true } } } as unknown as StandingUsage
    const measurement = standingOfSample(SAMPLE, broken)
    expect(measurement.rows).toEqual({ agentPrompt: 0, instructions: 0, tools: 0, skills: 0, codemode: 0, other: 0 })
  })

  test("the fingerprint is stable for identical content and changes with composition", () => {
    const first = standingFingerprint(USAGE, SKILLS)
    const reordered: StandingUsage = {
      prompt: {
        source: "live",
        system: [...USAGE.prompt!.system!].reverse(),
        tools: [...USAGE.prompt!.tools!].reverse(),
      },
    }
    expect(standingFingerprint(reordered, SKILLS)).toBe(first)
    const swapped: StandingUsage = {
      prompt: { ...USAGE.prompt!, tools: [{ label: "shell", source: "tool", tokens: 4_000 }] },
    }
    expect(standingFingerprint(swapped, SKILLS)).not.toBe(first)
    const catalogChanged = [...SKILLS, { id: "extra", name: "extra", description: "more", autoinvoke: true }]
    expect(standingFingerprint(USAGE, catalogChanged)).not.toBe(first)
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

describe("standing aggregation and lines", () => {
  test("weights per-request and in-period figures by the steps of each sample", () => {
    const one = standingOfSample({ ...SAMPLE, steps: 8 }, USAGE, SKILLS)
    const two = standingOfSample(
      { agent: "plan", directory: "/code/app", sessionID: "ses_2", steps: 2 },
      { prompt: { source: "live", system: [{ label: "p", source: "core/system", tokens: 20 }], tools: [] } },
    )
    const table = aggregateStanding([one, two], 10)
    expect(table.agents).toBe(2)
    expect(table.coveredSteps).toBe(10)
    expect(table.perRequest).toBeCloseTo((12_000 * 8 + 20 * 2) / 10, 6)
    expect(table.inPeriod).toBeCloseTo(12_000 * 8 + 20 * 2, 6)
    expect(table.estimated).toBe(false)
    expect(table.rows.find((row) => row.key === "tools")?.perRequest).toBeCloseTo((4_000 * 8) / 10, 6)
  })

  test("formats the live table, marks estimates and hides instruction paths", () => {
    const measurement = standingOfSample(SAMPLE, USAGE, SKILLS)
    const lines = standingLines(
      { measurements: [measurement], totalSteps: 10, loading: false, unavailable: false },
      100,
      { hidden: true },
    )
    const text = lines.map((line) => line.text).join("\n")
    expect(text).toContain("what every request carries")
    expect(text).toContain("measured on 1 agent, 80% of the steps")
    expect(text).toContain("Tools (2)")
    expect(text).toContain("window 12k / 200k")
    expect(text).toContain("•••")
    expect(text).not.toContain("AGENTS.md")
    const shown = standingLines(
      { measurements: [measurement], totalSteps: 10, loading: false, unavailable: false },
      100,
      { hidden: false },
    )
      .map((line) => line.text)
      .join("\n")
    expect(shown).toContain("AGENTS.md")
  })

  test("shows the standing share of period spend and compares with the observed start median", () => {
    const measurement = standingOfSample(SAMPLE, USAGE, SKILLS)
    const lines = standingLines(
      {
        measurements: [measurement],
        totalSteps: 8,
        loading: false,
        unavailable: false,
        economics: { promptTokens: 96_000, cost: 1.2 },
        startCost: [{ agent: "build", median: 12_000, samples: 4 }],
      },
      120,
      { hidden: false },
    )
    const text = lines.map((line) => line.text).join("\n")
    expect(text).toContain("of period prompt tokens")
    expect(text).toContain("per request") // table header or cost line
    expect(text).toContain("$0.1500/request")
    expect(text).toContain("observed first-step median for build: 12k")
  })

  test("explains empty, unavailable and error states instead of throwing", () => {
    const empty = standingLines({ measurements: [], totalSteps: 0, loading: false, unavailable: false }, 80, { hidden: false })
    expect(empty.map((line) => line.text).join("\n")).toContain("no steps in this period")
    const unavailable = standingLines({ measurements: [], totalSteps: 5, loading: false, unavailable: true }, 80, {
      hidden: false,
    })
    expect(unavailable.map((line) => line.text).join("\n")).toContain("not available on this version of OpenCode")
    const loading = standingLines({ measurements: [], totalSteps: 5, loading: true, unavailable: false }, 80, {
      hidden: false,
    })
    expect(loading.map((line) => line.text).join("\n")).toContain("measuring")
  })
})

describe("standing client", () => {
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

  test("measures with topItems 1 and never sends includeText", async () => {
    const fake = fakeClient()
    const recorded: unknown[] = []
    const standing = createStandingClient(fake.client, async (input) => {
      recorded.push(input)
      return { changed: true }
    })
    const result = await standing.measure([SAMPLE])
    expect(result.unavailable).toBe(false)
    expect(result.measurements).toHaveLength(1)
    expect(fake.usageCalls).toHaveLength(1)
    expect(fake.usageCalls[0]).toEqual({ input: { sessionID: "ses_1", topItems: 1 }, request: { signal: expect.any(AbortSignal) } })
    expect(JSON.stringify(fake.usageCalls)).not.toContain("includeText")
    expect(fake.skillCalls[0]).toEqual({ input: { location: { directory: "/code/app" } }, request: { signal: expect.any(AbortSignal) } })
    expect(await standing.record(result.measurements)).toBe(true)
    expect(recorded).toEqual([standingRecordOf(result.measurements[0]!)])
    // The same composition is not recorded again within the hour.
    expect(await standing.record(result.measurements)).toBe(false)
    expect(recorded).toHaveLength(1)
  })

  test("reports unavailable when the host lacks the experimental method", async () => {
    const fake = fakeClient({ missing: true })
    const standing = createStandingClient(fake.client)
    expect(await standing.measure([SAMPLE])).toEqual({ measurements: [], unavailable: true })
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
    const standing = createStandingClient(client)
    const result = await standing.measure([SAMPLE, { ...SAMPLE, sessionID: "ses_2" }])
    expect(result.measurements).toHaveLength(1)
    expect(result.error).toBe("session gone")
  })
})
