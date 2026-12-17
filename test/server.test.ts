import { afterAll, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DEFAULT_SETTINGS } from "../src/panel-data"
import type { PanelInput, PruneInput, SessionTotalsOutput, TurnsInput, WipeInput } from "../src/rpc"
import { defaultUsageSettings, mergeUsageSettings, type UsageSettings, type UsageSettingsPatch } from "../src/settings"
import { openStatsDb, recordPrompt, recordStep, upsertSession } from "../src/stats/db"

const directory = mkdtempSync(join(tmpdir(), "usage-insights-server-"))
const path = join(directory, "usage.db")

afterAll(() => {
  rmSync(directory, { recursive: true, force: true })
})

type Handler = (input: unknown, context?: { error: (type: string, message: string) => unknown }) => Promise<unknown>
type Handlers = Record<string, Handler>

function seed(): void {
  const db = openStatsDb(path)
  upsertSession(db, { sessionID: "ses_server", title: "Server session", directory, startedAt: Date.now() - 60_000 })
  recordPrompt(db, { sessionID: "ses_server", messageID: "prt_server", createdAt: Date.now() - 60_000 })
  recordStep(db, {
    messageID: "msg_server",
    sessionID: "ses_server",
    providerID: "opencode-go",
    modelID: "deepseek-v4.1-flash",
    agent: "build",
    input: 1_234_567,
    cacheRead: 7_654_321,
    output: 4_200,
    cost: 1.5,
    createdAt: Date.now() - 50_000,
    completedAt: Date.now() - 40_000,
  })
  recordStep(db, {
    messageID: "msg_server_old",
    sessionID: "ses_server",
    input: 10,
    cost: 0,
    createdAt: Date.now() - 400 * 24 * 60 * 60 * 1000,
    recordedAt: Date.now() - 400 * 24 * 60 * 60 * 1000,
    completedAt: Date.now() - 400 * 24 * 60 * 60 * 1000,
  })
  db.close()
}

type StartConfig = {
  settings?: UsageSettingsPatch
  policy?: { maintenance?: boolean; exposePaths?: boolean }
  dbPath?: string
}

async function start(config: StartConfig = {}): Promise<{
  handlers: Handlers
  settings: Handlers
  cleanup: () => Promise<void>
  emitted: unknown[]
  settingsEmitted: unknown[]
  storage: Map<string, unknown>
}> {
  const mod = await import("../src/index")
  const rpcById = new Map<string, Handlers>()
  const emittedById = new Map<string, unknown[]>()
  const storage = new Map<string, unknown>()
  if (config.settings !== undefined) {
    storage.set("settings", mergeUsageSettings(defaultUsageSettings(), config.settings))
  }

  const ctx = {
    options: {},
    location: { directory },
    model: {
      list: () =>
        Promise.resolve({
          data: [
            {
              providerID: "opencode-go",
              modelID: "deepseek-v4.1-flash",
              cost: [{ input: 0.15, output: 0.6, cache: { read: 0.003, write: 0 } }],
            },
          ],
        }),
    },
    storage: {
      get: async (key: string) => storage.get(key) as never,
      set: async (key: string, value: unknown) => {
        storage.set(key, value)
      },
      remove: async (key: string) => {
        storage.delete(key)
      },
      scan: async () => ({ entries: [] }),
    },
    rpc: {
      register: async (definition: { id: string }, next: Handlers) => {
        rpcById.set(definition.id, next)
        const emitted: unknown[] = []
        emittedById.set(definition.id, emitted)
        return {
          dispose: async () => {},
          events: {
            emit: async (name: string, payload: unknown) => {
              emitted.push([name, payload])
            },
          },
        }
      },
    },
    event: {
      subscribe: async function* (input: { signal?: AbortSignal } = {}) {
        while (input.signal?.aborted !== true) await Bun.sleep(1)
      },
    },
    app: { name: "opencode", version: "2.4.2", channel: "prod" },
  }

  const previousDb = process.env.OPENCODE_USAGE_INSIGHTS_DB
  const previousMaintenance = process.env.OPENCODE_USAGE_INSIGHTS_MAINTENANCE
  const previousPaths = process.env.OPENCODE_USAGE_INSIGHTS_EXPOSE_PATHS
  process.env.OPENCODE_USAGE_INSIGHTS_DB = config.dbPath ?? path
  if (config.policy?.maintenance !== undefined) {
    process.env.OPENCODE_USAGE_INSIGHTS_MAINTENANCE = String(config.policy.maintenance)
  }
  if (config.policy?.exposePaths !== undefined) {
    process.env.OPENCODE_USAGE_INSIGHTS_EXPOSE_PATHS = String(config.policy.exposePaths)
  }

  let cleanup: (() => Promise<void>) | undefined
  try {
    cleanup = (await mod.default.setup(ctx as never)) as (() => Promise<void>) | undefined
  } finally {
    if (previousDb === undefined) delete process.env.OPENCODE_USAGE_INSIGHTS_DB
    else process.env.OPENCODE_USAGE_INSIGHTS_DB = previousDb
    if (previousMaintenance === undefined) delete process.env.OPENCODE_USAGE_INSIGHTS_MAINTENANCE
    else process.env.OPENCODE_USAGE_INSIGHTS_MAINTENANCE = previousMaintenance
    if (previousPaths === undefined) delete process.env.OPENCODE_USAGE_INSIGHTS_EXPOSE_PATHS
    else process.env.OPENCODE_USAGE_INSIGHTS_EXPOSE_PATHS = previousPaths
  }
  if (cleanup === undefined) throw new Error("the server plugin did not start")
  return {
    handlers: rpcById.get("usage-insights") ?? {},
    settings: rpcById.get("usage-insights.settings") ?? {},
    cleanup,
    emitted: emittedById.get("usage-insights") ?? [],
    settingsEmitted: emittedById.get("usage-insights.settings") ?? [],
    storage,
  }
}

const settings = { ...DEFAULT_SETTINGS, view: "overview" as const }

describe("the usage RPC server", () => {
  test("serves the panel and the turn history through the worker", async () => {
    seed()
    const server = await start()
    try {
      const panel = (await server.handlers.panel!({
        sessionID: "ses_server",
        settings,
        width: 100,
      } satisfies PanelInput)) as { lines: { text: string }[] }
      expect(panel.lines.some((line) => line.text.includes("usage insights") || line.text.includes("cached"))).toBe(true)

      const turns = (await server.handlers.turns!({
        sessionID: "ses_server",
        limit: 8,
        width: 60,
      } satisfies TurnsInput)) as { summary: { text: string }[]; history: { text: string }[] }
      expect(turns.summary.length).toBeGreaterThan(0)
      expect(turns.history.length).toBeGreaterThan(0)

      const totals = (await server.handlers.sessionTotals!({ sessionID: "ses_server" })) as SessionTotalsOutput
      expect(totals.steps).toBe(2)
      expect(totals.cost).toBe(1.5)
      expect(totals.listCost).toBe(0)
    } finally {
      await server.cleanup()
    }
  })

  test("serves the tokens view with standing samples and records snapshots", async () => {
    seed()
    const server = await start()
    try {
      const panel = (await server.handlers.panel!({
        sessionID: "ses_server",
        settings: { ...settings, view: "tokens" },
        width: 100,
      } satisfies PanelInput)) as {
        lines: { text: string; slot?: string }[]
        standing?: { agent: string; directory: string; sessionID: string; steps: number }[]
        standingSteps?: number
      }
      expect(panel.lines.some((line) => line.slot === "standing")).toBe(true)
      expect(panel.standing?.some((sample) => sample.agent === "build" && sample.sessionID === "ses_server")).toBe(true)
      expect(panel.standingSteps).toBeGreaterThan(0)

      const input = {
        agent: "build",
        directory,
        sessionID: "ses_server",
        fingerprint: "fp1",
        promptSource: "live",
        rows: { agentPrompt: 100, instructions: 200, tools: 300, skills: 0, codemode: 400, other: 0 },
        toolsCount: 2,
        skillsCount: 0,
      }
      expect(await server.handlers.recordStanding!(input)).toEqual({ changed: true })
      expect(await server.handlers.recordStanding!(input)).toEqual({ changed: false })
      const snapshot = (await server.handlers.panel!({
        sessionID: "ses_server",
        settings: { ...settings, view: "tokens" },
        width: 100,
      } satisfies PanelInput)) as { lines: { text: string; row?: { kind: string; value: string } }[] }
      expect(snapshot.lines.some((line) => line.row?.kind === "standing" && line.row.value === "build")).toBe(false)
    } finally {
      await server.cleanup()
    }
  })

  test("refuses to record standing snapshots when capture is off", async () => {
    seed()
    const server = await start({ settings: { capture: false } })
    try {
      const result = (await server.handlers.recordStanding!(
        {
          agent: "build",
          directory,
          fingerprint: "fp1",
          rows: { agentPrompt: 100, instructions: 0, tools: 0, skills: 0, codemode: 0, other: 0 },
          toolsCount: 0,
          skillsCount: 0,
        },
        { error: (type, message) => ({ type, message }) },
      )) as { type: string }
      expect(result.type).toBe("disabled")
    } finally {
      await server.cleanup()
    }
  })

  test("refuses the host backfill when maintenance is disabled", async () => {
    seed()
    const server = await start({ policy: { maintenance: false } })
    try {
      const result = (await server.handlers.backfillHost!(
        { confirm: true },
        { error: (type, message) => ({ type, message }) },
      )) as { type: string }
      expect(result.type).toBe("disabled")
    } finally {
      await server.cleanup()
    }
  })

  test("redacts the database path by default", async () => {
    seed()
    const server = await start()
    try {
      const panel = (await server.handlers.panel!({
        sessionID: "ses_server",
        settings: { ...settings, view: "db" },
        width: 100,
      } satisfies PanelInput)) as { database?: { path: string } }
      expect(panel.database?.path).toBe("usage.db")
    } finally {
      await server.cleanup()
    }
  })

  test("refuses maintenance when it is disabled", async () => {
    seed()
    const server = await start({ policy: { maintenance: false } })
    try {
      const result = (await server.handlers.prune!(
        { days: 30, confirm: true } satisfies PruneInput,
        { error: (type, message) => ({ type, message }) },
      )) as { type: string }
      expect(result.type).toBe("disabled")
      const wipe = (await server.handlers.wipe!(
        { confirm: true } satisfies WipeInput,
        { error: (type, message) => ({ type, message }) },
      )) as { type: string }
      expect(wipe.type).toBe("disabled")
    } finally {
      await server.cleanup()
    }
  })

  test("requires an explicit confirmation", async () => {
    seed()
    const server = await start()
    try {
      const result = (await server.handlers.prune!(
        { days: 30, confirm: false } as never,
        { error: (type, message) => ({ type, message }) },
      )) as { type: string }
      expect(result.type).toBe("invalid")
    } finally {
      await server.cleanup()
    }
  })

  test("treats a session id as data, not SQL", async () => {
    seed()
    const server = await start()
    try {
      const totals = (await server.handlers.sessionTotals!({ sessionID: "x' OR 1=1 --" })) as SessionTotalsOutput
      expect(totals.steps).toBe(0)
      expect(totals.cost).toBe(0)
    } finally {
      await server.cleanup()
    }
  })

  test("prunes only when maintenance is enabled", async () => {
    seed()
    const server = await start()
    try {
      const result = (await server.handlers.prune!({ days: 30, confirm: true } satisfies PruneInput)) as {
        steps: number
      }
      expect(result.steps).toBe(1)
    } finally {
      await server.cleanup()
    }
  })

  test("wipes every recorded row, including the sessions", async () => {
    seed()
    const server = await start()
    try {
      const result = (await server.handlers.wipe!({ confirm: true } satisfies WipeInput)) as {
        steps: number
        prompts: number
        sessions: number
      }
      expect(result).toMatchObject({ steps: 2, prompts: 1, sessions: 1 })

      const db = openStatsDb(path)
      try {
        for (const table of ["sessions", "prompts", "compactions", "steps", "usage"]) {
          expect((db.query(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n).toBe(0)
        }
      } finally {
        db.close()
      }
    } finally {
      await server.cleanup()
    }
  })

  test("requires an explicit confirmation to wipe", async () => {
    seed()
    const server = await start()
    try {
      const result = (await server.handlers.wipe!(
        { confirm: false } as never,
        { error: (type, message) => ({ type, message }) },
      )) as { type: string }
      expect(result.type).toBe("invalid")
    } finally {
      await server.cleanup()
    }
  })
})

describe("the shared settings RPC", () => {
  test("returns the defaults and the server policy when nothing is stored", async () => {
    const server = await start()
    try {
      const result = (await server.settings.get!({})) as {
        settings: UsageSettings
        policy: { maintenance: boolean; exposePaths: boolean }
      }
      expect(result.settings).toEqual(defaultUsageSettings())
      expect(result.policy).toEqual({ maintenance: true, exposePaths: false })
    } finally {
      await server.cleanup()
    }
  })

  test("merges a partial update, persists it and notifies every client", async () => {
    const server = await start()
    try {
      const result = (await server.settings.set!({
        patch: { pricing: false, labels: { turn: "step" } },
      })) as { settings: UsageSettings }
      expect(result.settings.pricing).toBe(false)
      expect(result.settings.labels.turn).toBe("step")
      // Unrelated fields keep their previous value.
      expect(result.settings.sidebar).toBe(true)
      expect(server.storage.get("settings")).toMatchObject({ pricing: false })
      expect(server.settingsEmitted.some((entry) => Array.isArray(entry) && entry[0] === "updated")).toBe(true)
    } finally {
      await server.cleanup()
    }
  })

  test("reset removes the stored value and returns the defaults", async () => {
    const server = await start({ settings: { panel: false } })
    try {
      const reset = (await server.settings.reset!({})) as { settings: UsageSettings }
      expect(reset.settings).toEqual(defaultUsageSettings())
      expect(server.storage.has("settings")).toBe(false)
    } finally {
      await server.cleanup()
    }
  })

  test("a pricing update disables the historical backfill", async () => {
    seed()
    const server = await start()
    try {
      await server.settings.set!({ patch: { pricing: false } })
      const result = (await server.handlers.backfill!(
        { confirm: true },
        { error: (type, message) => ({ type, message }) },
      )) as { type: string }
      expect(result.type).toBe("disabled")
    } finally {
      await server.cleanup()
    }
  })

  test("keeps maintenance as a read-only server policy", async () => {
    const server = await start({ policy: { maintenance: false } })
    try {
      const result = (await server.settings.get!({})) as { policy: { maintenance: boolean } }
      expect(result.policy.maintenance).toBe(false)
      const prune = (await server.handlers.prune!(
        { days: 30, confirm: true } satisfies PruneInput,
        { error: (type, message) => ({ type, message }) },
      )) as { type: string }
      expect(prune.type).toBe("disabled")
    } finally {
      await server.cleanup()
    }
  })
})
