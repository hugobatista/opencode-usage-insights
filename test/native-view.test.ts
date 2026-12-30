import type { Database } from "bun:sqlite"
import { describe, expect, test } from "bun:test"
import { usageContract } from "../gui/lib/contracts"
import { DEFAULT_PANEL_SETTINGS, PANEL_VIEWS, type PanelRow, type PanelView } from "../gui/lib/panel-data"
import { LOSS_BADGE, replaceContextSlot, type NativeBlock, type NativeView } from "../gui/lib/view-model"
import { NATIVE_CHART_COLUMNS, cacheView, overviewView, turnsView } from "../gui/lib/view-build"
import type { CacheSeriesPoint } from "../gui/lib/panel-data"
import { contextBlocks, contextRowDetailView } from "../gui/lib/context-view"
import {
  fixedContextOfSample,
  type FixedContextSample,
  type FixedContextSkillEntry,
  type FixedContextState,
  type FixedContextUsage,
} from "../gui/lib/fixed-context"
import { recommendationDetailView, type RecommendationDetailData } from "../gui/lib/recommendation-view"
import { createService } from "../server/service"
import { buildPanel, buildPanelView, detailLabel, type PanelRequest } from "../server/panel-build"
import { openStatsDb, recordPrompt, recordStep, upsertSession } from "../server/stats/db"
import { dbInfo } from "../server/stats/maintenance"
import type { Overview, TurnUsage } from "../gui/lib/types"

const BASE = 1_800_000_000_000
const MIN = 60_000
const NOW = BASE + 90 * MIN
const DAY = 24 * 60 * MIN

function seed(db: Database = openStatsDb(":memory:")): Database {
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
    now: NOW,
    width: 120,
    ...overrides,
  }
}

const viewSchema = (usageContract.methods.panel.output.properties as unknown as Record<string, unknown>).view as Record<string, unknown>

/** Small recursive checker for the subset of JSON Schema the contract uses. */
function assertSchema(value: unknown, schema: Record<string, unknown>, path = "$"): void {
  const type = schema.type
  if (type === "object") {
    expect(value !== null && typeof value === "object" && !Array.isArray(value), `${path} is object`).toBe(true)
    const object = value as Record<string, unknown>
    for (const key of (schema.required as string[] | undefined) ?? []) {
      expect(object[key] !== undefined, `${path}.${key} is required`).toBe(true)
    }
    const properties = (schema.properties as Record<string, Record<string, unknown>> | undefined) ?? {}
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(object)) {
        expect(key in properties, `${path}.${key} is allowed`).toBe(true)
      }
    }
    for (const [key, child] of Object.entries(properties)) {
      if (object[key] !== undefined) assertSchema(object[key], child, `${path}.${key}`)
    }
    return
  }
  if (type === "array") {
    expect(Array.isArray(value), `${path} is array`).toBe(true)
    for (const [index, entry] of (value as unknown[]).entries()) {
      assertSchema(entry, schema.items as Record<string, unknown>, `${path}[${index}]`)
    }
    return
  }
  if (type === "string") {
    expect(typeof value, `${path} is string`).toBe("string")
    if (Array.isArray(schema.enum)) expect(schema.enum, `${path} enum`).toContain(value)
    return
  }
  if (type === "number") {
    expect(typeof value === "number" && Number.isFinite(value), `${path} is number`).toBe(true)
    return
  }
  if (type === "boolean") {
    expect(typeof value, `${path} is boolean`).toBe("boolean")
  }
}

function blocksOf<K extends NativeBlock["kind"]>(view: NativeView, kind: K): Extract<NativeBlock, { kind: K }>[] {
  return view.blocks.filter((block): block is Extract<NativeBlock, { kind: K }> => block.kind === kind)
}

function tablesOf(view: NativeView): Extract<NativeBlock, { kind: "table" }>[] {
  return blocksOf(view, "table")
}

function tableNamed(view: NativeView, title: string): Extract<NativeBlock, { kind: "table" }> {
  const block = tablesOf(view).find((entry) => entry.title === title)
  if (block === undefined) throw new Error(`missing table ${title}`)
  return block
}

function firstCells(view: NativeView): string[] {
  return tablesOf(view).flatMap((block) => block.rows.map((row) => row.cells[0]?.text ?? ""))
}

function blockTitles(view: NativeView): string[] {
  return view.blocks.flatMap((block) => {
    if (block.kind === "rows" || block.kind === "metrics" || block.kind === "kv" || block.kind === "heading" || block.kind === "composition" || block.kind === "chart" || block.kind === "callout") {
      return "title" in block && block.title !== undefined ? [block.title] : []
    }
    return []
  })
}

function textsOf(view: NativeView): string {
  return JSON.stringify(view)
}

describe("native view models", () => {
  test("every view builds from the same query pass as its lines and matches the contract schema", () => {
    const db = seed()
    for (const view of PANEL_VIEWS) {
      const req = request(db, {
        view: view as PanelView,
        ...(view === "db" ? { database: dbInfo(db, ":memory:", NOW) } : {}),
      })
      const built = buildPanelView(req)
      expect(built.lines).toEqual(buildPanel(req))
      expect(built.lines.length).toBeGreaterThan(0)
      expect(built.view.blocks.length).toBeGreaterThan(0)
      assertSchema(built.view, viewSchema)
      // Every nested block must also validate on its own.
      const blockSchema = ((viewSchema.properties as Record<string, Record<string, unknown>>).blocks!.items) as Record<string, unknown>
      for (const block of built.view.blocks) assertSchema(block, blockSchema)
    }
    const go = buildPanelView(request(db, { view: "go" }))
    expect(go.view.blocks[0]!.kind).toBe("text")
    assertSchema(go.view, viewSchema)
    db.close()
  })

  test("overview renders composition, metrics, activity and coverage natively", () => {
    const db = seed()
    const { view } = buildPanelView(request(db, { view: "overview" }))
    const composition = blocksOf(view, "composition")
    expect(composition[0]?.ratioText).toContain("cache hit")
    expect(composition[0]?.legend?.map((item) => item.label).join(" ")).toContain("cached")
    expect(composition[0]?.segments.every((segment) => typeof segment.help === "string" && segment.help.length > 0)).toBe(true)
    expect(composition[0]?.legend?.every((item) => typeof item.help === "string" && item.help.length > 0)).toBe(true)
    const metrics = blocksOf(view, "metrics")
    expect(metrics[0]?.metrics.map((metric) => metric.label)).toEqual(expect.arrayContaining(["prompt", "cost", "steps", "sessions"]))
    const activity = blocksOf(view, "chart")[0]!
    expect(activity.title).toBe("Activity")
    expect(activity.help).toContain("cached")
    expect(activity.columns.length).toBeGreaterThan(0)
    for (const column of activity.columns) {
      expect(column.label).toMatch(/· \d+ steps? · .+ prompt · .+ hit · cached .+ · fresh .+ · write .+/)
    }
    expect(activity.legend?.every((item) => typeof item.help === "string")).toBe(true)
    expect(tablesOf(view)[0]?.title).toBe("Data coverage")
    expect(tablesOf(view)[0]?.fields.map((field) => field.label)).toEqual(["item", "coverage", "detail"])
    expect(tablesOf(view)[0]?.fields.every((field) => typeof field.help === "string")).toBe(true)
    expect(blockTitles(view)).toContain("This session")
    db.close()
  })

  test("overview does not repeat the session summary for the session range", () => {
    const db = seed()
    const { view } = buildPanelView(request(db, { view: "overview", range: "session" }))
    expect(blocksOf(view, "composition")).toHaveLength(1)
    expect(blocksOf(view, "metrics")).toHaveLength(1)
    expect(blockTitles(view)).not.toContain("This session")
    expect(textsOf(view)).toContain("subagents")
    const all = buildPanelView(request(db, { view: "overview", range: "all" })).view
    expect(blocksOf(all, "composition")).toHaveLength(2)
    expect(blockTitles(all)).toContain("This session")
    db.close()
  })

  test("data coverage explains its values and fixes provider and TTFT denominators", () => {
    const usage: Overview = {
      steps: 10,
      input: 100,
      cached: 900,
      cacheWrite: 0,
      output: 50,
      reasoning: 0,
      cost: 0,
      listCost: 0,
      sessions: 1,
      prompts: 1,
      firstAt: BASE,
      lastAt: BASE + 1_000,
      cacheHitRatio: 0.9,
      tps: undefined,
      requestTps: undefined,
      ttft: undefined,
    }
    const view = overviewView({
      usage,
      range: "all",
      coverage: {
        steps: 10,
        models: 2,
        providers: 2,
        missingModel: 1,
        missingProvider: 1,
        unsettled: 2,
        missingTps: 2,
        missingFirstToken: 2,
        firstAt: BASE,
        lastAt: BASE + 1_000,
      },
    })
    assertSchema(view, viewSchema)
    const coverage = tableNamed(view, "Data coverage")
    expect(coverage.help).toContain("complete")
    const byItem = new Map(coverage.rows.map((row) => [row.cells[0]?.text, row]))
    // Providers coverage is real: 1 missing out of 10 steps is 90%.
    expect(byItem.get("Models")?.cells[2]?.text).toBe("2 models · 1 step missing (10.0%)")
    expect(byItem.get("Providers")?.cells[1]?.text).toBe("90.0%")
    expect(byItem.get("Providers")?.cells[2]?.text).toBe("2 providers · 1 step missing (10.0%)")
    expect(byItem.get("Providers")?.cells[1]?.help).toContain("Known provider on 90.0% of 10 steps")
    expect(byItem.get("TPS timing")?.cells[1]?.text).toBe("80.0%")
    expect(byItem.get("TPS timing")?.cells[2]?.text).toBe("2 steps missing (20.0%)")
    // TTFT coverage uses TPS-eligible steps (10 - 2 = 8), not all 10.
    expect(byItem.get("TTFT")?.cells[1]?.text).toBe("75.0%")
    expect(byItem.get("TTFT")?.cells[2]?.text).toBe("2 of 8 steps missing (25.0%)")
    expect(byItem.get("TTFT")?.cells[1]?.help).toContain("TPS-eligible steps")
    // Unsettled steps have their own Finished row instead of being mixed into TPS timing.
    expect(byItem.get("Finished")?.cells[1]?.text).toBe("80.0%")
    expect(byItem.get("Finished")?.cells[2]?.text).toBe("2 steps unsettled (20.0%)")
    expect(byItem.get("Finished")?.cells[1]?.help).toContain("finish reason or completion time")
    for (const row of coverage.rows) {
      expect(row.help, `${row.key} row help`).toBeTruthy()
      expect(row.cells.every((cell) => cell.help !== undefined), `${row.key} cells`).toBe(true)
    }
  })

  test("every metric, chart column, table header and kv pair has a tooltip", () => {
    const db = seed()
    const views: NativeView[] = PANEL_VIEWS.map((view) =>
      buildPanelView(request(db, { view: view as PanelView, ...(view === "db" ? { database: dbInfo(db, ":memory:", NOW) } : {}) })).view,
    )
    // Context and recommendation drill-downs carry tooltips too.
    const contextState: FixedContextState = {
      measurements: [fixedContextOfSample(CONTEXT_SAMPLE, CONTEXT_USAGE)],
      totalSteps: 8,
      loading: false,
      unavailable: false,
    }
    views.push({ blocks: contextBlocks(contextState) })
    views.push(contextRowDetailView(contextState, "cm_catalog"))
    views.push(
      recommendationDetailView(
        "recommendation · long-context",
        "long-context",
        { rule: "long-context", stats: { steps: 10, maxContext: 400_000, meanContext: 320_000, stepsOver300k: 4 } },
      ),
    )
    for (const view of views) {
      for (const block of view.blocks) {
        if (block.kind === "metrics") {
          for (const metric of block.metrics) expect(metric.help, `metric ${metric.label}`).toBeTruthy()
        }
        if (block.kind === "chart") {
          for (const [index, column] of block.columns.entries()) {
            expect(column.label, `${block.title ?? "chart"} column ${index}`).toBeTruthy()
          }
        }
        if (block.kind === "table") {
          for (const field of block.fields) expect(field.help, `${block.title ?? "table"} field ${field.key}`).toBeTruthy()
        }
        if (block.kind === "kv") {
          for (const pair of block.pairs) expect(pair.help, `kv ${pair.label}`).toBeTruthy()
        }
      }
    }
    db.close()
  })

  test("models renders a share composition and drillable rows for each dimension", () => {
    const db = seed()
    const models = buildPanelView(request(db, { view: "models" })).view
    expect(blocksOf(models, "composition")[0]?.title).toBe("Share of prompt tokens")
    const modelTable = tableNamed(models, "Models")
    expect(modelTable.fields.map((field) => field.label)).toEqual([
      "model",
      "steps",
      "prompt",
      "cached",
      "hit",
      "out",
      "cost",
      "share",
    ])
    expect(modelTable.rows.length).toBeGreaterThan(0)
    expect(modelTable.rows.every((row) => row.row?.kind === "model")).toBe(true)
    expect(modelTable.rows.every((row) => row.cells.length === modelTable.fields.length)).toBe(true)
    assertSchema(models, viewSchema)

    const providers = buildPanelView(request(db, { view: "models", dimension: "provider" })).view
    expect(tableNamed(providers, "Providers").rows.every((row) => row.row?.kind === "provider")).toBe(true)

    const agents = buildPanelView(request(db, { view: "models", dimension: "agent" })).view
    expect(tableNamed(agents, "Agents").fields[0]?.label).toBe("agent")
    assertSchema(agents, viewSchema)
    db.close()
  })

  test("tokens leaves a context slot, then start cost and recommendations", () => {
    const db = seed()
    const { view } = buildPanelView(request(db, { view: "tokens" }))
    const slot = view.blocks.find((block) => block.kind === "slot")
    expect(slot).toEqual({ kind: "slot", slot: "fixedContext" })
    expect(blocksOf(view, "metrics")[0]?.title).toBe("Tokens")
    expect(tablesOf(view).map((block) => block.title)).toContain("Cost to start a session")
    expect(blocksOf(view, "rows").map((block) => block.title)).toEqual(["What to do"])
    db.close()
  })

  test("cache shows losses with the shared warning markers and the per-step chart", () => {
    const db = seed()
    const { view } = buildPanelView(request(db, { view: "cache" }))
    expect(blocksOf(view, "composition")[0]?.title).toBe("Cache")
    expect(blocksOf(view, "chart")[0]?.title).toBe("Cache hit rate")
    expect(tablesOf(view).map((block) => block.title)).toEqual(
      expect.arrayContaining(["Reuse losses", "Reuse by model", "Observed cache TTL bounds"]),
    )
    db.close()

    const crafted = cacheView({
      drops: [
        {
          sessionID: "s1",
          messageID: "m1",
          providerID: "opencode",
          modelID: "model-a",
          variant: undefined,
          at: NOW,
          tokens: 1_200,
          gapMs: 3_600_000,
          prevCached: 2_000,
          reason: "expired",
        },
      ],
      evidence: [],
      gap: undefined,
      models: [],
      summary: undefined,
      series: [
        { at: 1, hit: 0.9, prompt: 100, cached: 90, fresh: 10, write: 0, loss: false },
        { at: 2, hit: 0.2, prompt: 100, cached: 20, fresh: 80, write: 0, loss: true },
      ],
    })
    assertSchema(crafted, viewSchema)
    const losses = tableNamed(crafted, "Reuse losses")
    expect(losses.badge).toBe(LOSS_BADGE)
    expect(losses.fields.map((field) => field.label)).toEqual(["reason", "events", "tokens", "share"])
    expect(losses.rows[0]?.cells[0]?.badge).toBe("⚠ expired")
    expect(losses.rows[0]?.cells[3]?.meter).toBeCloseTo(1200 / 1200, 4)
    const recent = tableNamed(crafted, "Recent losses")
    expect(recent.badge).toBe(LOSS_BADGE)
    expect(recent.fields.map((field) => field.label)).toEqual(["when", "provider/model", "tokens", "idle", "reason"])
    expect(recent.rows[0]?.cells[1]?.text).toBe("opencode/model-a")
    expect(recent.rows[0]?.cells[4]?.badge).toBe("⚠ expired")
    expect(recent.rows[0]?.cells[2]?.text).toContain("−1.2k")
    const chart = blocksOf(crafted, "chart")[0]!
    expect(chart.lossCount).toBe(1)
    expect(chart.columns?.[1]?.loss).toBe(true)
    expect(chart.legend?.some((item) => item.loss === true && item.label === "cache loss")).toBe(true)
  })

  test("periods, latency, sessions, turns and db present their data natively", () => {
    const db = seed()
    const periodsDb = openStatsDb(":memory:")
    recordStep(periodsDb, {
      messageID: "d1",
      sessionID: "s1",
      providerID: "opencode",
      modelID: "model-a",
      input: 100,
      cacheRead: 900,
      createdAt: BASE,
      completedAt: BASE + 1_000,
      finish: "stop",
    })
    recordStep(periodsDb, {
      messageID: "d2",
      sessionID: "s1",
      providerID: "opencode",
      modelID: "model-a",
      input: 200,
      cacheRead: 800,
      createdAt: BASE + DAY,
      completedAt: BASE + DAY + 1_000,
      finish: "stop",
    })
    const periods = buildPanelView(request(periodsDb, { view: "periods", granularity: "day", now: BASE + 2 * DAY })).view
    const periodsChart = blocksOf(periods, "chart")[0]!
    expect(periodsChart.title).toBe("Tokens per period")
    expect(periodsChart.columns[0]?.label).toMatch(/· 1 step · .+ prompt · .+ hit · cached .+ · fresh .+ · write .+ · \$/)
    expect(periodsChart.legend?.every((item) => typeof item.help === "string")).toBe(true)
    const periodTable = tableNamed(periods, "Periods")
    expect(periodTable.fields.map((field) => field.label)).toEqual([
      "period",
      "steps",
      "sess",
      "prompt",
      "cached",
      "hit",
      "out",
      "cost",
      "share",
    ])
    expect(periodTable.rows.some((row) => row.cells[0]?.text === "Total" && row.emphasis === true)).toBe(true)
    expect(periodTable.rows.some((row) => row.row?.kind === "period")).toBe(true)
    periodsDb.close()

    const latency = buildPanelView(request(db, { view: "latency" })).view
    const latencyTables = tablesOf(latency)
    expect(latencyTables[0]?.title).toBe("Latency")
    expect(latencyTables[0]?.rows.map((row) => row.cells[0]?.text)).toEqual(["wall", "stream", "ttft", "tps", "rtps"])
    expect(latencyTables[0]?.rows[0]?.cells[1]?.band).toBeDefined()
    expect(latencyTables[0]?.rows[0]?.cells[1]?.help).toContain("p50")
    expect(latencyTables[0]?.rows[0]?.cells[1]?.help).toContain("bar = p50→p90")
    expect(latencyTables.some((block) => block.title === "By group")).toBe(true)

    const sessions = buildPanelView(request(db, { view: "sessions" })).view
    expect(tablesOf(sessions).map((block) => block.title)).toEqual(
      expect.arrayContaining(["Sessions", "Largest conversations"]),
    )
    expect(textsOf(sessions)).toContain("↳ Subagent")

    const turns = buildPanelView(request(db, { view: "turns" })).view
    expect(blocksOf(turns, "heading")[0]?.title).toBe("Turns")
    expect(blocksOf(turns, "rows").length).toBeGreaterThan(0)
    const turnCharts = blocksOf(turns, "chart")
    if (turnCharts.length > 0) expect(turnCharts[0]?.title).toBe("Tokens per turn")

    const dbView = buildPanelView(request(db, { view: "db", database: dbInfo(db, ":memory:", NOW) })).view
    expect(blocksOf(dbView, "kv")[0]?.title).toBe("Database")
    expect(tablesOf(dbView).map((block) => block.title)).toEqual(expect.arrayContaining(["What it holds", "Retention"]))
    const maintenance = blocksOf(dbView, "rows").find((block) => block.title === "Maintenance")!
    expect(maintenance.items.map((item) => item.row?.kind)).toEqual(["backfill", "backfillHost", "vacuum", "wipe"])
    const noMaintenance = buildPanelView(
      request(db, { view: "db", database: dbInfo(db, ":memory:", NOW), maintenance: false }),
    ).view
    expect(blocksOf(noMaintenance, "rows").some((block) => block.title === "Maintenance")).toBe(false)
    db.close()
  })

  test("every drill-down row has a native detail view matching the contract", () => {
    const db = seed()
    const rows: Array<{ view: PanelView; row: PanelRow }> = []
    const actionKinds = new Set(["prune", "wipe", "backfill", "vacuum", "backfillHost"])
    for (const view of PANEL_VIEWS) {
      const built = buildPanelView(
        request(db, { view, ...(view === "db" ? { database: dbInfo(db, ":memory:", NOW) } : {}) }),
      ).view
      for (const block of blocksOf(built, "rows")) {
        for (const item of block.items) {
          if (item.row !== undefined && !actionKinds.has(item.row.kind)) rows.push({ view, row: item.row })
        }
      }
      for (const block of tablesOf(built)) {
        for (const row of block.rows) {
          if (row.row !== undefined && !actionKinds.has(row.row.kind)) rows.push({ view, row: row.row })
        }
      }
    }
    const seen = new Set<string>()
    let checked = 0
    for (const entry of rows) {
      const key = `${entry.row.kind}:${entry.row.value}:${entry.row.variant ?? ""}:${entry.view}`
      if (seen.has(key)) continue
      seen.add(key)
      const detail = buildPanelView(request(db, { view: entry.view, detail: entry.row })).view
      expect(detail.title).toBe(detailLabel(entry.row))
      expect(detail.blocks.length).toBeGreaterThan(0)
      assertSchema(detail, viewSchema)
      checked += 1
    }
    expect(checked).toBeGreaterThan(0)
    // Recommendation detail is built even when the seed triggers no recommendation row.
    const recommendation = buildPanelView(
      request(db, { view: "tokens", detail: { kind: "recommendation", value: "long-context" } }),
    ).view
    expect(recommendation.title).toBe("recommendation · long-context")
    expect(textsOf(recommendation)).toContain("threshold")
    assertSchema(recommendation, viewSchema)
    db.close()
  })

  test("long per-step and per-turn series are bucketed into readable native columns", () => {
    const lossIndexes = new Set([0, 80, 160, 240, 320, 430])
    const series: CacheSeriesPoint[] = Array.from({ length: 437 }, (_, index) => {
      const loss = lossIndexes.has(index)
      return {
        at: index,
        prompt: 100,
        cached: loss ? 10 : 90,
        fresh: loss ? 90 : 10,
        write: 0,
        hit: loss ? 0.1 : 0.9,
        loss,
      }
    })
    const view = cacheView({
      drops: [],
      evidence: [],
      gap: undefined,
      models: [],
      summary: undefined,
      series,
    })
    assertSchema(view, viewSchema)
    const chart = blocksOf(view, "chart")[0]!
    expect(chart.columns.length).toBeLessThanOrEqual(NATIVE_CHART_COLUMNS)
    expect(chart.columns.length).toBeGreaterThan(1)
    expect(chart.lossCount).toBe(6)
    expect(chart.columns.filter((column) => column.loss === true)).toHaveLength(6)
    expect(chart.columns[0]?.label).toContain("#1–#16")
    expect(chart.columns[0]?.label).toContain("16 steps")
    expect(chart.columns[0]?.label).toContain("85.0% hit")
    expect(chart.columns[0]?.label).toContain("⚠ 1 cache loss")
    expect(chart.axis?.map((label) => label.text)).toEqual(["#1", "#219", "#437"])
    // With 28 native columns, 437 steps bucket into groups of 16: the first
    // bucket holds the loss at step 1 and 15 full hits, so its weighted hit is 85%.
    expect(chart.columns[0]!.value).toBeCloseTo(85, 4)

    const turn = (index: number, drop: boolean): TurnUsage => ({
      sessionID: "s1",
      promptAt: index * 1_000,
      endAt: index * 1_000 + 500,
      durationMs: 500,
      promptGapMs: 1_000,
      providerID: "opencode",
      modelID: "model-a",
      variant: undefined,
      providerChanged: false,
      modelChanged: false,
      steps: 1,
      latest: { steps: 1, input: 100, cached: 900, cacheWrite: 0, output: 50, reasoning: 0, cost: 0.01, listCost: 0 },
      totals: { steps: 1, input: 100, cached: 900, cacheWrite: 0, output: 50, reasoning: 0, cost: 0.01, listCost: 0 },
      drops: drop ? [{ messageID: `m${index}`, tokens: 100, gapMs: 1_000 }] : [],
      finish: "stop",
      tps: 40,
      requestTps: 30,
      ttft: 200,
    })
    const turns = turnsView(Array.from({ length: 300 }, (_, index) => turn(index, index === 0 || index === 299)))
    assertSchema(turns, viewSchema)
    const turnChart = blocksOf(turns, "chart")[0]!
    expect(turnChart.columns.length).toBeLessThanOrEqual(NATIVE_CHART_COLUMNS)
    expect(turnChart.lossCount).toBe(2)
    expect(turnChart.columns.filter((column) => column.loss === true)).toHaveLength(2)
    expect(turnChart.axis?.map((label) => label.text)).toEqual(["#1", "#151", "#300"])
    // Each bucketed column carries a hover detail: span, turn count, prompt, hit, cost and losses.
    expect(turnChart.columns[0]?.label).toMatch(/^#1–#\d+ · \d+ turns? · .+ prompt · .+ hit · \$/)
    expect(turnChart.columns[0]?.label).toContain("⚠ 1 cache loss")
    expect(turnChart.columns[1]?.label).not.toContain("⚠")
    expect(turnChart.columns.at(-1)?.label).toContain("⚠ 1 cache loss")
  })

  test("session insights cards show the shared cache-loss badge and schema-valid history", () => {
    const usage = { steps: 2, input: 1000, cached: 3000, cacheWrite: 100, output: 200, reasoning: 0, cost: 0.2, listCost: 0.3 }
    const turn = (endAt: number, drop: boolean): TurnUsage => ({
      sessionID: "s1",
      promptAt: endAt - 5_000,
      endAt,
      durationMs: 4_000,
      promptGapMs: 60_000,
      providerID: "opencode",
      modelID: "model-a",
      variant: "high",
      providerChanged: false,
      modelChanged: false,
      steps: 1,
      latest: { steps: 1, input: 500, cached: 1500, cacheWrite: 50, output: 100, reasoning: 0, cost: 0.1, listCost: 0.15 },
      totals: { steps: 1, input: 500, cached: 1500, cacheWrite: 50, output: 100, reasoning: 0, cost: 0.1, listCost: 0.15 },
      drops: drop ? [{ messageID: "m1", tokens: 900, gapMs: 120_000 }] : [],
      finish: "stop",
      tps: 40,
      requestTps: 30,
      ttft: 400,
    })
    const view = turnsView([turn(NOW, false), turn(NOW + 60_000, true)])
    assertSchema(view, viewSchema)
    const chart = blocksOf(view, "chart")[0]!
    expect(chart.lossCount).toBe(1)
    expect(chart.legend?.some((item) => item.loss === true && item.label === "cache loss")).toBe(true)
    expect(chart.columns[0]?.label).toMatch(/^#1 · \d\d:\d\d · .+ prompt · .+ hit · \$/)
    expect(chart.columns[0]?.label).not.toContain("⚠")
    expect(chart.columns[1]?.label).toContain("⚠ 1 cache loss")
    const turnMetrics = blocksOf(view, "metrics")[0]!.metrics
    const firstMetric = turnMetrics.find((metric) => metric.label === "first")!
    const lastMetric = turnMetrics.find((metric) => metric.label === "last")!
    expect(firstMetric.text).toBe(new Date(NOW - 5_000).toLocaleString("en-GB"))
    expect(lastMetric.text).toBe(new Date(NOW + 60_000).toLocaleString("en-GB"))
    expect(firstMetric.help).toBe("first recorded step in this session")
    expect(lastMetric.help).toBe("last recorded step in this session")
    for (const label of ["prompt", "in", "out", "cost", "steps", "first", "last"]) {
      expect(turnMetrics.find((metric) => metric.label === label)?.help, `${label} help`).toBeTruthy()
    }
    // Every metric in the grid explains its value on hover.
    for (const metric of turnMetrics) {
      expect(metric.help, `${metric.label} help`).toBeTruthy()
    }
    const rows = blocksOf(view, "rows")[0]!
    expect(rows.cards).toBe(true)
    const warned = rows.items.find((item) => item.loss === true)!
    expect(warned.badge).toBe("⚠ cache expired")
    expect(warned.badgeTone).toBe("warning")
    expect(warned.note).toContain("−900")
    expect(warned.subtitle).toContain("stop")
    // The cost is a prominent trailing stat, no longer buried in the subtitle.
    expect(warned.subtitle).not.toContain("$")
    expect(warned.trailing?.[0]?.text).toContain("$0.1000")
    expect(warned.trailing?.[0]?.help).toContain("every step")
    expect(warned.statRows?.[0]?.some((stat) => stat.label === "hit" && stat.meterWidth === 76 && stat.width === 132)).toBe(true)
    expect(warned.statRows?.[1]?.some((stat) => stat.label === "tps" && stat.text === "40")).toBe(true)
    // Every turn stat aligns across cards and explains its value on hover.
    for (const stat of warned.statRows?.flat() ?? []) {
      expect(stat.width, `${stat.label} width`).toBeGreaterThan(0)
      expect(stat.help, `${stat.label} help`).toBeTruthy()
    }

    const insights = turnsView([turn(NOW, false), turn(NOW + 60_000, true)], {})
    assertSchema(insights, viewSchema)
  })

  test("each recommendation rule has a native detail view", () => {
    const cases: Array<{ rule: string; data: RecommendationDetailData; expected: string }> = [
      {
        rule: "long-context",
        data: { rule: "long-context", stats: { steps: 10, maxContext: 400_000, meanContext: 320_000, stepsOver300k: 4 } },
        expected: "400k",
      },
      {
        rule: "shell-output",
        data: { rule: "shell-output", attribution: { truncated: false, rows: [{ key: "shell", count: 2, growth: 5_000, downstream: 20_000 }] } },
        expected: "shell",
      },
      {
        rule: "subagent-reports",
        data: { rule: "subagent-reports", attribution: { truncated: false, rows: [{ key: "subagent result", count: 1, growth: 1_000, downstream: 4_000 }] } },
        expected: "sub-agent results",
      },
      {
        rule: "unused-skill",
        data: { rule: "unused-skill", attribution: { truncated: false, rows: [{ key: "skill:frontend", count: 4, growth: 1_000, downstream: 100 }, { key: "skill", count: 1, growth: 200, downstream: 50 }] } },
        expected: "frontend",
      },
      {
        rule: "heavy-start",
        data: { rule: "heavy-start", start: [{ agent: "build", median: 50_000, samples: 3 }] },
        expected: "above 40k",
      },
      {
        rule: "long-conversation",
        data: {
          rule: "long-conversation",
          conversations: [
            {
              rootID: "root-1",
              title: "Long task",
              directory: "/code/app",
              sessions: 2,
              subagents: 0,
              agents: ["build"],
              usage: { steps: 5, input: 1_000, cached: 2_000, cacheWrite: 0, output: 100, reasoning: 0, cost: 0.1, listCost: 0.2 },
              firstAt: 0,
              lastAt: 90_000_000,
              spanMs: 90_000_000,
            },
          ],
        },
        expected: "Long task",
      },
    ]
    for (const entry of cases) {
      const view = recommendationDetailView("recommendation", entry.rule, entry.data, true)
      expect(view.title).toBe("recommendation")
      expect(blocksOf(view, "text").length).toBeGreaterThan(0)
      expect(textsOf(view)).toContain(entry.expected)
      assertSchema(view, viewSchema)
    }
    const missing = recommendationDetailView("recommendation", "unknown-rule", undefined, true)
    expect(textsOf(missing)).toContain("no detail is available")
    assertSchema(missing, viewSchema)
  })
})

describe("native service integration", () => {
  test("panel and turn history return a view only when native is requested", () => {
    const db = seed()
    const service = createService(() => db, {
      path: ":memory:",
      pricing: true,
      maintenance: true,
      exposePaths: true,
      format: {},
    })
    const settings = { ...DEFAULT_PANEL_SETTINGS, view: "overview" as const }
    const base = { sessionID: "s1", settings, width: 100 }
    const native = service.panel({ ...base, native: true })
    expect(native.view?.blocks.length).toBeGreaterThan(0)
    assertSchema(native.view, viewSchema)
    const plain = service.panel(base)
    expect("view" in plain).toBe(false)
    expect(plain.lines).toEqual(native.lines)

    const tokens = service.panel({ ...base, settings: { ...settings, view: "tokens" }, native: true })
    expect(tokens.view?.blocks.some((block) => block.kind === "slot")).toBe(true)
    expect(tokens.fixedContextSteps).toBeGreaterThan(0)

    const turnsNative = service.sessionInsights({ sessionID: "s1", limit: 5, width: 80, native: true })
    expect(turnsNative.view?.blocks.length).toBeGreaterThan(0)
    assertSchema(turnsNative.view, viewSchema)
    expect(JSON.stringify(turnsNative.view)).not.toContain("⚠ cache loss")
    const turnsMetrics = (turnsNative.view?.blocks.find((block) => block.kind === "metrics") as Extract<NativeBlock, { kind: "metrics" }>).metrics
    expect(turnsMetrics.map((metric) => metric.label)).toEqual(expect.arrayContaining(["first", "last", "shown turns"]))
    expect(turnsMetrics.find((metric) => metric.label === "first")?.text).not.toBe("–")
    for (const metric of turnsMetrics) {
      expect(metric.help, `${metric.label} help`).toBeTruthy()
    }
    const turnsPlain = service.sessionInsights({ sessionID: "s1", limit: 5, width: 80 })
    expect("view" in turnsPlain).toBe(false)
    expect(turnsPlain.history).toEqual(turnsNative.history)
    db.close()
  })
})

const CONTEXT_SAMPLE: FixedContextSample = { agent: "build", directory: "/code/app", sessionID: "ses_1", steps: 8 }

const CONTEXT_USAGE: FixedContextUsage = {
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
        { label: "bash · npm test", tokens: 2_000, ref: { kind: "part", toolName: "bash" } },
        { label: "bash · tsc", tokens: 1_000 },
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

const CONTEXT_SKILLS: FixedContextSkillEntry[] = [
  { id: "frontend", name: "frontend", description: "Build web frontends", autoinvoke: true },
]

function contextState(overrides: Partial<FixedContextState> = {}): FixedContextState {
  const measurement = fixedContextOfSample(CONTEXT_SAMPLE, CONTEXT_USAGE, CONTEXT_SKILLS)
  return {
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
    ...overrides,
  }
}

describe("native Context view", () => {
  test("renders the merged live snapshot, setup rows, Added over time and growth notes", () => {
    const blocks = contextBlocks(contextState())
    const view: NativeView = { title: "tokens", blocks }
    assertSchema(view, viewSchema)
    const composition = blocksOf(view, "composition")[0]!
    expect(composition.title).toBe("Live context")
    expect(composition.ratioText).toContain("6% of window")
    expect(composition.ratioText).toContain("12k / 200k")
    expect(composition.legend?.[0]?.label).toBe("cache hit 88.37%")
    expect(composition.legend?.[0]?.tone).toBe("success")
    expect(composition.segments?.some((segment) => segment.tone === "muted")).toBe(true)
    expect(composition.segments?.every((segment) => typeof segment.help === "string" && segment.help.length > 0)).toBe(true)
    expect(composition.help).toContain("live context")

    const meta = blocksOf(view, "kv")[0]!
    expect(meta.pairs.map((pair) => pair.label)).toEqual(
      expect.arrayContaining(["trigger", "reserve", "compacted", "through", "model"]),
    )
    expect(meta.pairs.every((pair) => typeof pair.help === "string" && pair.help.length > 0)).toBe(true)
    const addedChart = blocksOf(view, "chart")[0]!
    expect(addedChart.title).toBe("Added over time")
    expect(addedChart.caption).toContain("peak +6k")
    expect(addedChart.help).toContain("growth")
    expect(addedChart.columns.length).toBeGreaterThan(0)
    for (const column of addedChart.columns) {
      expect(column.label).toMatch(/^#\d+.* · \+\d.* added/)
    }

    const contextTable = tableNamed(view, "Context")
    expect(contextTable.fields.map((field) => field.label)).toEqual(["part", "per req", "in period", "re-read", "share"])
    expect(contextTable.fields.every((field) => typeof field.help === "string" && field.help.length > 0)).toBe(true)
    expect(contextTable.rows.every((row) => row.cells.length === 5 && row.row?.kind === "fixedContextRow")).toBe(true)
    const shellRow = contextTable.rows.find((row) => row.cells[0]?.text === "Shell")!
    expect(shellRow.cells[0]?.swatch).toBe("success")
    expect(shellRow.cells.slice(1, 4).map((cell) => cell.text)).toEqual(["3k", "≈5k", "≈20k"])
    expect(shellRow.cells[4]?.meter).toBeCloseTo(3_000 / 12_000, 4)
    expect(shellRow.row).toEqual({ kind: "fixedContextRow", value: "shell" })
    const setupTable = tableNamed(view, "Setup & rules")
    expect(setupTable.rows.map((row) => row.cells[0]?.text)).toEqual(
      expect.arrayContaining(["Tool catalog", "Skills", "System"]),
    )
    expect(setupTable.rows.every((row) => row.cells.length === 5 && row.row?.kind === "fixedContextRow")).toBe(true)

    const samples = blocksOf(view, "metrics").find((block) => block.title === "Setup samples")!
    expect(samples.metrics.map((metric) => metric.label)).toEqual(["agents", "coverage", "per request"])
    expect(textsOf(view)).toContain("in period ≈ = growth")
  })

  test("replaces the tokens view slot with native context blocks", () => {
    const tokens = { title: "tokens", blocks: [{ kind: "metrics", metrics: [{ label: "tokens", text: "1k" }] }, { kind: "slot", slot: "fixedContext" }] } satisfies NativeView
    const blocks = replaceContextSlot(tokens.blocks, contextBlocks(contextState()))
    expect(blocks.some((block) => block.kind === "slot")).toBe(false)
    expect(blocks.some((block) => block.kind === "composition")).toBe(true)
    assertSchema({ blocks }, viewSchema)
  })

  test("renders setup-only samples without a live snapshot", () => {
    const view: NativeView = {
      title: "tokens",
      blocks: contextBlocks(contextState({ sessionMeasurement: undefined })),
    }
    assertSchema(view, viewSchema)
    expect(blocksOf(view, "composition")).toHaveLength(0)
    expect(tablesOf(view).some((block) => block.title === "Setup & rules")).toBe(true)
    const kv = blocksOf(view, "kv").find((block) => block.pairs.some((pair) => pair.label === "context window"))
    expect(kv?.pairs[0]?.value).toContain("12k / 200k")
    expect(kv?.pairs[0]?.value).toContain("compaction trigger 160k")
  })

  test("shows loading, unavailable and empty states natively", () => {
    const loading: NativeView = {
      blocks: contextBlocks({ measurements: [], totalSteps: 0, loading: true, unavailable: false }),
    }
    expect(blocksOf(loading, "table")[0]?.empty).toBe("measuring…")
    const unavailable: NativeView = {
      blocks: contextBlocks({ measurements: [], totalSteps: 4, loading: false, unavailable: true }),
    }
    expect(blocksOf(unavailable, "table")[0]?.empty).toContain("not available")
    const failed: NativeView = {
      blocks: contextBlocks({ measurements: [], totalSteps: 4, loading: false, unavailable: false, error: "boom" }),
    }
    expect(blocksOf(failed, "table")[0]?.empty).toContain("fixed context unavailable: boom")
    assertSchema(loading, viewSchema)
    assertSchema(unavailable, viewSchema)
    assertSchema(failed, viewSchema)
  })

  test("context row details list the items with tokens, share and refs", () => {
    const state = contextState()
    const shell = contextRowDetailView(state, "shell")
    expect(shell.title).toBe("context · Shell")
    expect(shell.blocks[0]).toMatchObject({ kind: "text" })
    const metrics = blocksOf(shell, "metrics")[0]!
    expect(metrics.metrics.map((metric) => metric.label)).toEqual(
      expect.arrayContaining(["tokens", "of live context", "items"]),
    )
    const items = tableNamed(shell, "Items")
    expect(items.fields.map((field) => field.label)).toEqual(["item", "tokens", "share", "ref"])
    expect(items.rows.map((row) => row.cells[0]?.text)).toEqual(["bash · npm test", "bash · tsc"])
    expect(items.rows[0]?.cells[1]?.text).toBe("2k")
    expect(items.rows[0]?.cells[2]?.text).toBe("66.7%")
    expect(items.rows[0]?.cells[3]?.text).toBe("part bash")
    expect(textsOf(shell)).toContain("measured through step sequence #42")
    assertSchema(shell, viewSchema)

    const setup = contextRowDetailView(state, "cm_catalog")
    expect(setup.title).toBe("context · Tool catalog")
    const setupMetrics = blocksOf(setup, "metrics")[0]!
    expect(setupMetrics.metrics.map((metric) => metric.label)).toEqual(
      expect.arrayContaining(["per request", "in period", "of setup", "items"]),
    )
    const setupItems = tableNamed(setup, "Items")
    expect(setupItems.fields.map((field) => field.label)).toEqual(["item", "per request", "in period", "share", "ref"])
    expect(setupItems.rows.map((row) => row.cells[0]?.text)).toEqual(["shell", "read"])
    expect(setupItems.rows[0]?.cells[1]?.text).toBe("3k")
    expect(setupItems.rows[0]?.cells[2]?.text).toBe("24k")
    expect(setupItems.rows[0]?.cells[3]?.meter).toBeDefined()
    assertSchema(setup, viewSchema)
  })

  test("context row detail covers the live fallback and missing data states", () => {
    const liveOnly = contextRowDetailView(
      { measurements: [], sessionMeasurement: contextState().sessionMeasurement, totalSteps: 10, loading: false, unavailable: false },
      "cm_catalog",
    )
    expect(blocksOf(liveOnly, "metrics")[0]?.metrics[0]?.label).toBe("tokens per request")
    expect(tableNamed(liveOnly, "Items").rows.map((row) => row.cells[0]?.text)).toEqual(["shell", "read"])
    assertSchema(liveOnly, viewSchema)

    const missing = contextRowDetailView(
      { measurements: [], totalSteps: 10, loading: false, unavailable: false },
      "shell",
    )
    expect(textsOf(missing)).toContain("no live context snapshot")
    assertSchema(missing, viewSchema)

    const loading = contextRowDetailView(
      { measurements: [], totalSteps: 10, loading: true, unavailable: false },
      "shell",
    )
    expect(textsOf(loading)).toContain("measuring the live context snapshot")
    assertSchema(loading, viewSchema)
  })
})
