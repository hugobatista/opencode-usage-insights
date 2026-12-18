import { describe, expect, test } from "bun:test"
import {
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

const SKILLS: FixedContextSkillEntry[] = [
  { id: "frontend", name: "frontend", description: "Build web frontends", autoinvoke: true },
  { id: "hidden", name: "hidden", description: "not advertised", autoinvoke: false },
  { id: "nodesc", name: "nodesc" },
]

describe("fixed-context normalisation", () => {
  test("maps host prompt parts into the six rows and splits skills by catalog size", () => {
    const measurement = fixedContextOfSample(SAMPLE, USAGE, SKILLS)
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
  })

  test("marks a non-live prompt source as estimated and tolerates an envelope", () => {
    const raw = { data: { prompt: { source: "estimated", system: [], tools: [] } } }
    const usage = fixedContextUsageOf(raw)!
    expect(usage.prompt?.source).toBe("estimated")
    const measurement = fixedContextOfSample(SAMPLE, usage)
    expect(measurement.promptSource).toBe("estimated")
    expect(measurement.rows).toEqual({ agentPrompt: 0, instructions: 0, tools: 0, skills: 0, codemode: 0, other: 0 })
  })

  test("tolerates malformed prompt arrays without throwing", () => {
    const broken = { prompt: { source: "live", system: "nope", tools: { bad: true } } } as unknown as FixedContextUsage
    const measurement = fixedContextOfSample(SAMPLE, broken)
    expect(measurement.rows).toEqual({ agentPrompt: 0, instructions: 0, tools: 0, skills: 0, codemode: 0, other: 0 })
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
  test("weights per-request and in-period figures by the steps of each sample", () => {
    const one = fixedContextOfSample({ ...SAMPLE, steps: 8 }, USAGE, SKILLS)
    const two = fixedContextOfSample(
      { agent: "plan", directory: "/code/app", sessionID: "ses_2", steps: 2 },
      { prompt: { source: "live", system: [{ label: "p", source: "core/system", tokens: 20 }], tools: [] } },
    )
    const table = aggregateFixedContext([one, two], 10)
    expect(table.agents).toBe(2)
    expect(table.coveredSteps).toBe(10)
    expect(table.perRequest).toBeCloseTo((12_000 * 8 + 20 * 2) / 10, 6)
    expect(table.inPeriod).toBeCloseTo(12_000 * 8 + 20 * 2, 6)
    expect(table.estimated).toBe(false)
    expect(table.rows.find((row) => row.key === "tools")?.perRequest).toBeCloseTo((4_000 * 8) / 10, 6)
  })

  test("formats the live table, marks estimates and makes each row selectable", () => {
    const measurement = fixedContextOfSample(SAMPLE, USAGE, SKILLS)
    const lines = fixedContextLines(
      { measurements: [measurement], totalSteps: 10, loading: false, unavailable: false },
      100,
    )
    const text = lines.map((line) => line.text).join("\n")
    expect(text).toContain("what every request carries")
    expect(text).toContain("fixed context: agent prompt")
    expect(text).toContain("measured now on 1 agent covering 80% of the steps")
    expect(text).toContain("Tools (2)")
    expect(text).toContain("context window 12k / 200k")
    expect(text).toContain("AGENTS.md")
    expect(lines.find((line) => line.row?.kind === "fixedContextRow" && line.row.value === "tools")).toBeDefined()
    expect(lines.find((line) => line.row?.kind === "fixedContextRow" && line.row.value === "skills")).toBeDefined()
    // Nested items align with the parent columns and carry all three figures.
    const shell = lines.find((line) => line.text.includes("shell"))!
    const header = lines.find((line) => line.text.startsWith("part"))!
    // Values are right-aligned under the same column headings as their parent row.
    expect(shell.text.indexOf("3k") + "3k".length).toBe(
      header.text.indexOf("per request") + "per request".length,
    )
    expect(shell.text.indexOf("25.0%") + "25.0%".length).toBe(header.text.indexOf("share") + "share".length)
  })

  test("row detail lists every tool and skill with per-request and period figures", () => {
    const tools = Array.from({ length: 6 }, (_, index) => ({
      label: `tool_${index + 1}`,
      source: "tool",
      tokens: 1_000 - index * 100,
    }))
    const skills = Array.from({ length: 5 }, (_, index) => ({
      id: `skill_${index + 1}`,
      name: `skill_${index + 1}`,
      description: `Skill number ${index + 1}`,
      autoinvoke: true,
    }))
    const measurement = fixedContextOfSample(
      SAMPLE,
      {
        prompt: {
          source: "live",
          system: [{ label: "skills guidance", source: "core/skill-guidance", tokens: 2_000 }],
          tools,
        },
      },
      skills,
    )
    const state = { measurements: [measurement], totalSteps: 8, loading: false, unavailable: false }
    const main = fixedContextLines(state, 110).map((line) => line.text).join("\n")
    expect(main).toContain("Tools (6)")
    expect(main).toContain("open this row to see all")
    const detail = fixedContextRowDetailLines(state, "tools", 110).map((line) => line.text).join("\n")
    for (const tool of tools) expect(detail).toContain(tool.label)
    expect(detail).toContain("6 items")
    const skillDetail = fixedContextRowDetailLines(state, "skills", 110).map((line) => line.text).join("\n")
    for (const skill of skills) expect(skillDetail).toContain(skill.id)
    expect(skillDetail).toContain("estimated from the size")
  })

  test("the detail table uses one share meaning and explains loading while a new period is measured", () => {
    const measurement = fixedContextOfSample(SAMPLE, USAGE, SKILLS)
    const detail = fixedContextRowDetailLines(
      { measurements: [measurement], totalSteps: 8, loading: false, unavailable: false },
      "tools",
      110,
    )
      .map((line) => line.text)
      .join("\n")
    expect(detail).toContain("share is of the total fixed context")
    const shellLine = detail.split("\n").find((line) => line.includes("shell"))!
    // shell = 3k per request × 8 steps = 24k of 96k total fixed context = 25.0%
    expect(shellLine).toContain("25.0%")
    const loading = fixedContextRowDetailLines(
      { measurements: [], totalSteps: 8, loading: true, unavailable: false },
      "tools",
      110,
    )
      .map((line) => line.text)
      .join("\n")
    expect(loading).toContain("measuring fixed context for this period")
  })

  test("explains empty, unavailable and error states instead of throwing", () => {
    const empty = fixedContextLines({ measurements: [], totalSteps: 0, loading: false, unavailable: false }, 80)
    expect(empty.map((line) => line.text).join("\n")).toContain("no steps in this period")
    const unavailable = fixedContextLines({ measurements: [], totalSteps: 5, loading: false, unavailable: true }, 80)
    expect(unavailable.map((line) => line.text).join("\n")).toContain("not available on this version of OpenCode")
    const loading = fixedContextLines({ measurements: [], totalSteps: 5, loading: true, unavailable: false }, 80)
    expect(loading.map((line) => line.text).join("\n")).toContain("measuring")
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

  test("measures with topItems 1 and never sends includeText", async () => {
    const fake = fakeClient()
    const fixedContext = createFixedContextClient(fake.client)
    const result = await fixedContext.measure([SAMPLE])
    expect(result.unavailable).toBe(false)
    expect(result.measurements).toHaveLength(1)
    expect(fake.usageCalls).toHaveLength(1)
    expect(fake.usageCalls[0]).toEqual({ input: { sessionID: "ses_1", topItems: 1 }, request: { signal: expect.any(AbortSignal) } })
    expect(JSON.stringify(fake.usageCalls)).not.toContain("includeText")
    expect(fake.skillCalls[0]).toEqual({ input: { location: { directory: "/code/app" } }, request: { signal: expect.any(AbortSignal) } })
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
