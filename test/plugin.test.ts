import { afterAll, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { testRender } from "@opentui/solid"
import { TextAttributes, type RGBA } from "@opentui/core"
import { formatClock } from "../gui/lib/core"
import { USAGE_PANEL_ID } from "../gui/lib/panel-data"
import { openStatsDb, recordPrompt, recordStep, upsertSession } from "../server/stats/db"
import { resolveDbPath } from "../server/stats/paths"
import { createHarness, pluginModule as mod, type RuntimeMessage, type RuntimeModel, type RuntimeTokens, type SessionSeed } from "./harness"

// Isolate the stats database: the plugin resolves its path on first use, so
// the escape hatch must be set before any harness reads the line.
const stateDir = mkdtempSync(join(tmpdir(), "usage-insights-"))
process.env.OPENCODE_USAGE_INSIGHTS_DB = join(stateDir, "usage.db")

const at = (seconds: number) => 1_800_000_000_000 + seconds * 1_000

const cleanups: Array<() => void> = []

function init(config: Parameters<typeof createHarness>[0] = {}) {
  const harness = createHarness(config)
  if (harness.cleanup !== undefined) cleanups.push(harness.cleanup)
  return harness
}

afterAll(() => {
  for (const cleanup of cleanups) cleanup()
  delete process.env.OPENCODE_USAGE_INSIGHTS_DB
  rmSync(stateDir, { recursive: true, force: true })
})

const MODEL = { providerID: "opencode", id: "deepseek-v4.1-flash-free" }

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** A host usage-limits payload shaped like `/api/experimental/usage/limits`. */
function quotaFixture(now = Date.now()) {
  return {
    location: { directory: "/project" },
    data: {
      workspace: { id: "wrk_test", name: "Default", usageURL: "https://opencode.ai/console/wrk_test/activity/overview" },
      go: {
        rolling: { percent: 2, limited: false, resetsAt: now + 5 * HOUR },
        weekly: { percent: 9, limited: false, resetsAt: now + 6 * DAY },
        monthly: { percent: 40, limited: false, resetsAt: now + 14 * DAY },
      },
      budgets: [],
    },
  }
}

function turn(messageID: string, overrides: { model?: RuntimeModel; tokens?: RuntimeTokens; cost?: number; completedAt?: number } = {}): RuntimeMessage[] {
  return [
    { id: `prt_${messageID}`, type: "user", time: { created: at(200) } },
    {
      id: messageID,
      type: "assistant",
      time: { created: at(201), streamed: at(202), completed: overrides.completedAt ?? at(205) },
      model: overrides.model ?? MODEL,
      tokens: overrides.tokens ?? { input: 1_000, output: 50, reasoning: 0, cache: { read: 1_534_000, write: 0 } },
      cost: overrides.cost ?? 0.02,
    },
  ]
}

const FIRST_TURN: RuntimeMessage[] = [
  { id: "prt_msg_1", type: "user", time: { created: at(0) } },
  {
    id: "msg_1",
    type: "assistant",
    time: { created: at(1), streamed: at(2), completed: at(11) },
    model: MODEL,
    tokens: { input: 84_200, output: 3_700, reasoning: 0, cache: { read: 1_530_000, write: 12_000 } },
    cost: 0.12,
  },
]

function session(overrides: Partial<SessionSeed> & { id: string }): SessionSeed {
  return {
    created: at(0),
    tokens: { input: 120_000, output: 5_000, reasoning: 0, cache: { read: 2_000_000, write: 12_000 } },
    cost: 0.5,
    messages: [...FIRST_TURN, ...turn("msg_2")],
    ...overrides,
  }
}

/** A third turn with numbers that cannot be confused with the seeded two. */
const NEWEST_TURN: RuntimeMessage[] = [
  { id: "prt_msg_3", type: "user", time: { created: at(400) } },
  {
    id: "msg_3",
    type: "assistant",
    time: { created: at(401), streamed: at(402), completed: at(410) },
    model: MODEL,
    tokens: { input: 2_000, output: 60, reasoning: 0, cache: { read: 1_540_000, write: 0 } },
    cost: 0.03,
  },
]

/** A turn whose response has not settled yet: no completion, no final tokens. */
const LIVE_TURN: RuntimeMessage[] = [
  { id: "prt_live", type: "user", time: { created: at(400) } },
  {
    id: "msg_live",
    type: "assistant",
    time: { created: at(401), streamed: at(402) },
    model: MODEL,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  },
]

function countOccurrences(haystack: string, needle: string): number {
  let count = 0
  let index = haystack.indexOf(needle)
  while (index !== -1) {
    count += 1
    index = haystack.indexOf(needle, index + needle.length)
  }
  return count
}

/** Diagnostic: the renderable tree mounted by a render, with its text content. */
function treeText(setup: unknown, depth = 0): string {
  const root = (setup as { renderer: { root?: Record<string, unknown> } }).renderer.root
  if (root === undefined) return ""
  const read = (node: Record<string, unknown>, level: number): string => {
    if (level > 6) return ""
    let text = ""
    const content = node.content
    if (typeof content === "string") text += content
    else if (content !== null && typeof content === "object" && Array.isArray((content as { chunks?: unknown[] }).chunks)) {
      text += (content as { chunks: { text?: string }[] }).chunks.map((chunk) => chunk.text ?? "").join("")
    }
    // A text renderable that was filled through its `content` property ignores
    // its children; everything else is composed of them.
    if (node._hasManualStyledText !== true) {
      for (const child of ((node.getChildren as (() => Record<string, unknown>[]) | undefined)?.() ?? [])) text += read(child, level + 1)
      const textChildren = (node.getTextChildren as (() => Record<string, unknown>[]) | undefined)?.()
      if (Array.isArray(textChildren) && textChildren.length > 0) {
        for (const child of textChildren) text += read(child, level + 1)
      } else {
        const own = node.children
        if (Array.isArray(own)) {
          for (const child of own) text += typeof child === "string" ? child : read(child as Record<string, unknown>, level + 1)
        }
      }
    }
    return text
  }
  void depth
  return read(root, depth)
}

type PanelRowNode = { id: string; bg: RGBA | undefined; attributes: number }

/** The id'd content rows of the panel, with the cursor props: bg and attributes. */
function panelRows(setup: unknown): PanelRowNode[] {
  const root = (setup as { renderer: { root?: Record<string, unknown> } }).renderer.root
  const rows: PanelRowNode[] = []
  const walk = (node: Record<string, unknown>): void => {
    const id = node.id
    if (typeof id === "string" && id.startsWith("line-")) {
      rows.push({ id, bg: node.bg as RGBA | undefined, attributes: typeof node.attributes === "number" ? node.attributes : 0 })
    }
    for (const child of ((node.getChildren as (() => Record<string, unknown>[]) | undefined)?.() ?? [])) walk(child)
  }
  if (root !== undefined) walk(root)
  return rows
}

describe("module shape", () => {
  test("exports a TUI plugin definition", () => {
    expect(mod.default.id).toBe("usage-insights")
    expect(typeof mod.default.setup).toBe("function")
  })
})

describe("slots", () => {
  test("appends a line above the composer and claims the session panel", () => {
    const harness = init({ sessions: [session({ id: "ses_slots" })] })
    expect(harness.claim("session.composer.top")).toBeDefined()
    expect(harness.claim("session.panel")).toBeDefined()
  })

  test("the panel slot only renders for its own name", () => {
    // The matching name is covered by the rendering test below, which needs a
    // live renderer; a foreign name must stay inert without one.
    const harness = init({ sessions: [session({ id: "ses_panel_name" })] })
    const claim = harness.claim("session.panel")!
    const input = { name: "someone-else", sessionID: "ses_panel_name", width: 100, presentation: "panel", focused: false }
    expect(claim.render(input as never)).toBeNull()
  })

  test("cleanup releases every slot and subscription", () => {
    const harness = init({ sessions: [session({ id: "ses_cleanup" })] })
    // The line, the panel and the session sidebar.
    expect(harness.claims).toHaveLength(3)
    expect(harness.events.length).toBeGreaterThan(0)
    harness.cleanup!()
    expect(harness.claims).toHaveLength(0)
    expect(harness.events.every((entry) => !entry.live)).toBe(true)
  })
})

describe("telemetry line", () => {
  test("reports end time, gap, provider, turn and session totals", () => {
    const harness = init({ sessions: [session({ id: "ses_line" })] })
    expect(harness.lineText("ses_line")).toBe(
      `${formatClock(at(205))} · Δ 3m20s · opencode/deepseek-v4.1-flash-free · in 1k (1.53M), cached 1.53M, out 50, cost $0.0200 · sess in 132k (2.13M), cached 2M, out 5k, cost $0.5000`,
    )
    expect(harness.state()).toEqual({ view: "overview", range: "all" })
  })

  test("shows a list-price estimate for a Go step the host reported as $0", () => {
    const estimateModel = { providerID: "opencode-go", id: "deepseek-v4.1-flash" }
    const tokens = { input: 2_591, output: 564, reasoning: 3_239, cache: { read: 514_944, write: 0 } }
    const harness = init({
      models: [
        {
          ...estimateModel,
          modelID: estimateModel.id,
          cost: [{ input: 0.15, output: 0.6, cache: { read: 0.003, write: 0 } }],
        },
      ],
      sessions: [session({ id: "ses_estimate", messages: [...FIRST_TURN, ...turn("msg_2", { model: estimateModel, tokens, cost: 0 })] })],
    })
    const line = harness.lineText("ses_estimate")
    expect(line).toContain("cost ≈ $0.0042")
    // The session is still the host's charged total.
    expect(line).toContain("sess in 132k (2.13M), cached 2M, out 5k, cost $0.5000")
  })

  test("shows the recorded session estimate in the sess segment", async () => {
    const db = openStatsDb(resolveDbPath())
    recordStep(db, {
      messageID: "msg_session_estimate",
      sessionID: "ses_session_estimate",
      cost: 0,
      listCost: 0.2,
      input: 1_000,
      createdAt: at(1),
      completedAt: at(2),
    })
    db.close()

    const harness = init({ sessions: [session({ id: "ses_session_estimate", cost: 0 })] })
    harness.lineText("ses_session_estimate")
    await harness.settle()
    expect(harness.lineText("ses_session_estimate")).toContain("sess in 132k (2.13M), cached 2M, out 5k, cost ≈ $0.2000")
  })

  test("refreshes the session estimate after a write event", async () => {
    const db = openStatsDb(resolveDbPath())
    recordStep(db, {
      messageID: "msg_session_refresh_a",
      sessionID: "ses_session_refresh",
      cost: 0,
      listCost: 0.2,
      input: 1_000,
      createdAt: at(1),
      completedAt: at(2),
    })
    db.close()

    const harness = init({ sessions: [session({ id: "ses_session_refresh", cost: 0 })] })
    harness.lineText("ses_session_refresh")
    await harness.settle()
    expect(harness.lineText("ses_session_refresh")).toContain("sess in 132k (2.13M), cached 2M, out 5k, cost ≈ $0.2000")

    const writer = openStatsDb(resolveDbPath())
    recordStep(writer, {
      messageID: "msg_session_refresh_b",
      sessionID: "ses_session_refresh",
      cost: 0,
      listCost: 0.1,
      input: 1_000,
      createdAt: at(3),
      completedAt: at(4),
    })
    writer.close()

    // The next step event clears the line's per-session cache.
    harness.emit("session.step.ended")
    harness.lineText("ses_session_refresh")
    await harness.settle()
    expect(harness.lineText("ses_session_refresh")).toContain("sess in 132k (2.13M), cached 2M, out 5k, cost ≈ $0.3000")
  })

  test("hides estimates when pricing is off", async () => {
    const estimateModel = { providerID: "opencode-go", id: "deepseek-v4.1-flash" }
    const harness = init({
      settings: { pricing: false },
      models: [{ ...estimateModel, modelID: estimateModel.id, cost: [{ input: 0.15, output: 0.6, cache: { read: 0.003, write: 0 } }] }],
      sessions: [
        session({
          id: "ses_no_estimate",
          messages: [
            ...FIRST_TURN,
            ...turn("msg_2", { model: estimateModel, tokens: { input: 2_591, output: 564, reasoning: 3_239, cache: { read: 514_944, write: 0 } }, cost: 0 }),
          ],
        }),
      ],
    })
    await harness.settle()
    expect(harness.lineText("ses_no_estimate")).not.toContain("≈")
  })

  test("has no line before the first response and after cleanup", () => {
    const harness = init({ sessions: [session({ id: "ses_idle", messages: [{ id: "prt_1", type: "user", time: { created: at(0) } }] })] })
    expect(harness.lineText("ses_idle")).toBe("")
    expect(harness.lineText("ses_missing")).toBe("")
  })

  test("flags a provider change since the previous prompt", () => {
    const harness = init({
      sessions: [session({ id: "ses_provider", messages: [...FIRST_TURN, ...turn("msg_2", { model: { providerID: "anthropic", id: "claude-opus-4.6" } })] })],
    })
    expect(harness.lineText("ses_provider")).toContain("anthropic/claude-opus-4.6 · changed")
  })

  test("warns about a lost prompt cache", () => {
    const harness = init({
      sessions: [
        session({
          id: "ses_cache",
          messages: [...FIRST_TURN, ...turn("msg_2", { tokens: { input: 12_700, output: 50, reasoning: 0, cache: { read: 1_518_300, write: 0 } } })],
        }),
      ],
    })
    expect(harness.lineText("ses_cache")).toContain("⚠ cache expired (−11.7k)")
  })

  test("honours shared field and label settings", async () => {
    const harness = init({
      settings: { fields: { clock: false, delta: false, session: false }, labels: { turn: "step" } },
      sessions: [session({ id: "ses_options" })],
    })
    await harness.settle()
    expect(harness.lineText("ses_options")).toBe("opencode/deepseek-v4.1-flash-free · step in 1k (1.53M), cached 1.53M, out 50, cost $0.0200")
  })

  test("never shows a reported operator on the line", () => {
    const db = openStatsDb(resolveDbPath())
    upsertSession(db, { sessionID: "ses_upstream", startedAt: at(0) })
    recordStep(db, { messageID: "msg_1", sessionID: "ses_upstream", providerID: MODEL.providerID, modelID: MODEL.id, input: 100, output: 10 })
    db.close()

    const harness = init({ sessions: [session({ id: "ses_upstream" })] })
    expect(harness.lineText("ses_upstream")).not.toContain("via")
  })

  test("keeps the message list out of the path of a running turn", async () => {
    const harness = init({ sessions: [session({ id: "ses_deltas" })] })
    const claim = harness.claim("session.composer.top")!
    const setup = await testRender(() => claim.render({ sessionID: "ses_deltas" } as never) as never, { width: 140, height: 4 })
    try {
      await setup.renderOnce()
      // The host publishes the message list as a store, so the line is
      // recomputed on every streamed delta; while the turn runs it must not
      // read the messages at all.
      harness.setStatus("ses_deltas", "running")
      await setup.renderOnce()
      const before = harness.listReads()
      for (let index = 0; index < 20; index += 1) {
        harness.setMessages("ses_deltas", [
          ...(session({ id: "ses_deltas" }).messages ?? []),
          { id: `live_${index}`, type: "assistant", time: { created: at(600 + index) }, model: MODEL, tokens: { input: 1, output: index } },
        ])
        await setup.renderOnce()
      }
      expect(harness.listReads()).toBe(before)
    } finally {
      await setup.dispose()
    }
  })

  test("drops its cached upstream lookup when a step ends", () => {
    const harness = init({ sessions: [session({ id: "ses_upstream_events" })] })
    expect(harness.lineText("ses_upstream_events")).not.toContain("via")
    harness.emit("session.step.ended")
    expect(harness.lineText("ses_upstream_events")).not.toContain("via")
  })

  test("uses the shared settings the server stores", async () => {
    const harness = init({ settings: { turnTotals: "sum" }, sessions: [session({ id: "ses_shared_settings" })] })
    await harness.settle()
    expect(harness.settings().turnTotals).toBe("sum")
  })
})

describe("stats command", () => {
  test("registers a slash command without stealing a key binding", () => {
    const harness = init({ sessions: [session({ id: "ses_command" })] })
    const command = harness.command("usage-insights.stats")!
    expect(command).toBeDefined()
    expect(command.bind).toBe(false)
    expect(command.palette).toBe(true)
    expect(command.slash).toEqual({ name: "usage-insights", aliases: ["insights"], arguments: true })
  })

  test("registers its layer as global so /usage-insights is reachable", () => {
    // Without `mode: "global"` the host pins the layer to the default `base`
    // input mode, where its slash and palette commands are never reachable:
    // `/usage-insights` was invisible in the prompt completion and the command palette.
    const harness = init({ sessions: [session({ id: "ses_command_mode" })] })
    expect(harness.layers.length).toBeGreaterThanOrEqual(1)
    expect(harness.layers.every((layer) => layer.mode === "global")).toBe(true)
  })

  test("switches the view and range from the arguments and opens the panel", () => {
    const harness = init({ sessions: [session({ id: "ses_command_args" })] })
    const command = harness.command("usage-insights.stats")!
    command.run("models 7d")
    expect(harness.opened).toEqual([USAGE_PANEL_ID])
    expect(harness.state()).toEqual({ view: "models", range: "7d" })
    command.run("bogus")
    expect(harness.state()).toEqual({ view: "models", range: "7d" })
    expect(harness.toasts).toHaveLength(0)
  })

  test("opens the live Go view and keeps /usage free for the host", () => {
    const harness = init({ sessions: [session({ id: "ses_command_go" })], quota: quotaFixture() })
    const command = harness.command("usage-insights.stats")!
    expect(command.slash?.name).not.toBe("usage")
    command.run("go")
    expect(harness.state().view).toBe("go")
  })

  test("does not offer or read the Go view when quota is off", async () => {
    const harness = init({ sessions: [session({ id: "ses_quota_off" })], settings: { quota: false } })
    await harness.settle()
    harness.command("usage-insights.stats")!.run("go")
    expect(harness.state().view).toBe("overview")
    expect(harness.quotaCalls()).toHaveLength(0)
  })

  test("toggles the panel closed when /usage-insights runs again with no arguments", () => {
    const harness = init({ sessions: [session({ id: "ses_command_toggle" })] })
    const command = harness.command("usage-insights.stats")!
    command.run(undefined)
    expect(harness.panel()?.name).toBe(USAGE_PANEL_ID)
    expect(harness.opened).toEqual([USAGE_PANEL_ID])
    // A slash command declared with `arguments: true` receives its raw input,
    // command token included.
    command.run("/usage-insights")
    expect(harness.panel()).toBeUndefined()
    // Running it again reopens the panel.
    command.run(undefined)
    expect(harness.opened).toEqual([USAGE_PANEL_ID, USAGE_PANEL_ID])
  })

  test("arguments keep the panel open", () => {
    const harness = init({ sessions: [session({ id: "ses_command_keep" })] })
    const command = harness.command("usage-insights.stats")!
    command.run("/usage-insights models")
    command.run("/usage-insights cache 7d")
    // Unknown tokens are ignored, not treated as "close".
    command.run("/usage-insights bogus")
    expect(harness.panel()?.name).toBe(USAGE_PANEL_ID)
    expect(harness.state()).toEqual({ view: "cache", range: "7d" })
  })

  test("the panel can be turned off without losing the line, the sidebar or the settings command", async () => {
    const harness = init({ settings: { panel: false }, sessions: [session({ id: "ses_no_panel" })] })
    await harness.settle()
    // The slot stays registered so a live re-enable needs no remount, but it
    // renders nothing while the setting is off.
    expect(harness.claim("session.panel")).toBeDefined()
    expect(harness.claim("session.composer.top")).toBeDefined()
    expect(harness.claim("sidebar.content")).toBeDefined()
    const stats = harness.command("usage-insights.stats")!
    expect(typeof stats.enabled === "function" ? stats.enabled() : stats.enabled).toBe(false)
    expect(harness.command("usage-insights.settings")).toBeDefined()
  })

  test("explains itself when no session is open", () => {
    const harness = init({ sessions: [session({ id: "ses_command_none" })], panelOpens: false })
    harness.command("usage-insights.stats")!.run(undefined)
    expect(harness.toasts).toEqual([{ message: "Open a session first, then run /usage-insights", variant: "warning" }])
  })
})

describe("shared settings", () => {
  test("registers a settings command that reaches the TUI dialogs", () => {
    const harness = init({ sessions: [session({ id: "ses_settings_command" })] })
    const command = harness.command("usage-insights.settings")!
    expect(command).toBeDefined()
    expect(command.bind).toBe(false)
    expect(command.palette).toBe(true)
    expect(command.slash).toEqual({ name: "insights-settings", aliases: ["usage-insights-settings"] })
  })

  test("a settings event from another client updates the live surfaces", async () => {
    const harness = init({ sessions: [session({ id: "ses_settings_event" })] })
    await harness.settle()
    expect(harness.settings().panel).toBe(true)
    await harness.updateSettings({ panel: false, labels: { turn: "step" } })
    expect(harness.settings().panel).toBe(false)
    expect(harness.settings().labels.turn).toBe("step")
    const stats = harness.command("usage-insights.stats")!
    expect(typeof stats.enabled === "function" ? stats.enabled() : stats.enabled).toBe(false)
  })
})

describe("rendering", () => {
  test("draws the telemetry line", async () => {
    const harness = init({ sessions: [session({ id: "ses_render_line" })] })
    const claim = harness.claim("session.composer.top")!
    const setup = await testRender(() => claim.render({ sessionID: "ses_render_line" } as never) as never, { width: 140, height: 4 })
    try {
      await setup.renderOnce()
      const frame = setup.captureCharFrame()
      expect(frame).toContain("Δ 3m20s")
      expect(frame).toContain("opencode/deepseek-v4.1-flash-free")
      expect(frame).toContain("in 1k (1.53M), cached 1.53M, out 50")
    } finally {
      await setup.dispose()
    }
  })

  // Regression: a StyledText passed as a child of <text> is appended as chunks
  // that are never removed, so the line grew one full copy per reactive update.
  // The renderable tree must always hold exactly one line.
  test("replaces the line on update instead of appending a copy", async () => {
    const harness = init({ sessions: [session({ id: "ses_render_update" })] })
    const claim = harness.claim("session.composer.top")!
    const setup = await testRender(() => claim.render({ sessionID: "ses_render_update" } as never) as never, { width: 140, height: 8 })
    try {
      await setup.renderOnce()
      const before = treeText(setup)
      expect(countOccurrences(before, MODEL.id)).toBe(1)
      expect(before).toContain("in 1k (1.53M), cached 1.53M, out 50")

      harness.setMessages("ses_render_update", [...FIRST_TURN, ...turn("msg_2"), ...NEWEST_TURN])
      await setup.renderOnce()
      const after = treeText(setup)
      expect(countOccurrences(after, MODEL.id)).toBe(1)
      expect(after).toContain("in 2k (1.54M), cached 1.54M, out 60")
      expect(after).not.toContain("in 1k (1.53M)")
    } finally {
      await setup.dispose()
    }
  })

  test("replaces a charged cost with a list-price estimate on update", async () => {
    const estimateModel = { providerID: "opencode-go", id: "deepseek-v4.1-flash" }
    const harness = init({
      models: [
        {
          ...estimateModel,
          modelID: estimateModel.id,
          cost: [{ input: 0.15, output: 0.6, cache: { read: 0.003, write: 0 } }],
        },
      ],
      sessions: [session({ id: "ses_render_estimate" })],
    })
    const claim = harness.claim("session.composer.top")!
    const setup = await testRender(() => claim.render({ sessionID: "ses_render_estimate" } as never) as never, { width: 140, height: 8 })
    try {
      await setup.renderOnce()
      expect(treeText(setup)).not.toContain("≈")
      expect(treeText(setup)).toContain("cost $0.0200")

      harness.setMessages("ses_render_estimate", [
        ...FIRST_TURN,
        ...turn("msg_2", {
          model: estimateModel,
          tokens: { input: 2_591, output: 564, reasoning: 3_239, cache: { read: 514_944, write: 0 } },
          cost: 0,
        }),
      ])
      await setup.renderOnce()
      const text = treeText(setup)
      expect(countOccurrences(text, "≈")).toBe(1)
      expect(text).toContain("cost ≈ $0.0042")
      expect(text).not.toContain("cost $0.0200")
    } finally {
      await setup.dispose()
    }
  })

  test("updates the session estimate when the shared write signal fires", async () => {
    const db = openStatsDb(resolveDbPath())
    recordStep(db, {
      messageID: "msg_render_session_a",
      sessionID: "ses_render_session",
      cost: 0,
      listCost: 0.2,
      input: 1_000,
      createdAt: at(1),
      completedAt: at(2),
    })
    db.close()

    const harness = init({ sessions: [session({ id: "ses_render_session", cost: 0 })] })
    const claim = harness.claim("session.composer.top")!
    const setup = await testRender(() => claim.render({ sessionID: "ses_render_session" } as never) as never, { width: 160, height: 6 })
    try {
      await setup.renderOnce()
      expect(treeText(setup)).toContain("cost ≈ $0.2000")

      const writer = openStatsDb(resolveDbPath())
      recordStep(writer, {
        messageID: "msg_render_session_b",
        sessionID: "ses_render_session",
        cost: 0,
        listCost: 0.1,
        input: 1_000,
        createdAt: at(3),
        completedAt: at(4),
      })
      writer.close()

      harness.emit("session.step.ended")
      await setup.renderOnce()
      expect(treeText(setup)).toContain("cost ≈ $0.3000")
    } finally {
      await setup.dispose()
    }
  })

  test("warns when the provider changed against the previous turn", async () => {
    const harness = init({
      sessions: [
        session({
          id: "ses_render_provider",
          messages: [
            ...FIRST_TURN,
            { id: "prt_msg_2", type: "user", time: { created: at(200) } },
            {
              id: "msg_2",
              type: "assistant",
              time: { created: at(201), streamed: at(202), completed: at(205) },
              model: { providerID: "deepseek", id: "deepseek-flash" },
              tokens: { input: 1_000, output: 50, reasoning: 0, cache: { read: 1_534_000, write: 0 } },
              cost: 0.02,
            },
          ],
        }),
      ],
    })
    const claim = harness.claim("session.composer.top")!
    const setup = await testRender(() => claim.render({ sessionID: "ses_render_provider" } as never) as never, { width: 140, height: 8 })
    try {
      await setup.renderOnce()
      const text = treeText(setup)
      // The identity is the provider and the model that ran the newest turn.
      expect(countOccurrences(text, "deepseek/deepseek-flash")).toBe(1)
      expect(text).toContain("changed")
    } finally {
      await setup.dispose()
    }
  })

  test("renders the line from the transcript alone, without the database", async () => {
    // The database path points nowhere: the line never reads it, so it renders
    // all the same.
    const harness = init({ sessions: [session({ id: "ses_render_nodb" })], dbPath: join(stateDir, "missing.db") })
    const claim = harness.claim("session.composer.top")!
    const setup = await testRender(() => claim.render({ sessionID: "ses_render_nodb" } as never) as never, { width: 140, height: 8 })
    try {
      await setup.renderOnce()
      const text = treeText(setup)
      expect(text).toContain(`${MODEL.providerID}/${MODEL.id}`)
      expect(text).toContain("in 1k (1.53M)")
    } finally {
      await setup.dispose()
    }
  })

  test("hides the line while the session is running a turn", async () => {
    const harness = init({ sessions: [session({ id: "ses_render_running" })] })
    const claim = harness.claim("session.composer.top")!
    const setup = await testRender(() => claim.render({ sessionID: "ses_render_running" } as never) as never, { width: 140, height: 8 })
    try {
      await setup.renderOnce()
      expect(treeText(setup)).toContain(MODEL.id)

      harness.setStatus("ses_render_running", "running")
      await setup.renderOnce()
      expect(treeText(setup)).not.toContain(MODEL.id)

      harness.setStatus("ses_render_running", "idle")
      await setup.renderOnce()
      expect(countOccurrences(treeText(setup), MODEL.id)).toBe(1)
    } finally {
      await setup.dispose()
    }
  })

  test("hides the line while the newest turn is still streaming", async () => {
    const harness = init({ sessions: [session({ id: "ses_render_live" })] })
    const claim = harness.claim("session.composer.top")!
    const setup = await testRender(() => claim.render({ sessionID: "ses_render_live" } as never) as never, { width: 140, height: 8 })
    try {
      await setup.renderOnce()
      expect(treeText(setup)).toContain(MODEL.id)

      harness.setMessages("ses_render_live", [...FIRST_TURN, ...turn("msg_2"), ...LIVE_TURN])
      await setup.renderOnce()
      const streaming = treeText(setup)
      expect(streaming).not.toContain(MODEL.id)
      expect(streaming).not.toContain("cache expired")

      const settled = LIVE_TURN.map((message, index) =>
        index === 0
          ? message
          : {
              ...message,
              time: { created: at(401), streamed: at(402), completed: at(410) },
              tokens: { input: 500, output: 20, reasoning: 0, cache: { read: 1_540_000, write: 0 } },
            },
      )
      harness.setMessages("ses_render_live", [...FIRST_TURN, ...turn("msg_2"), ...settled])
      await setup.renderOnce()
      const frame = treeText(setup)
      expect(countOccurrences(frame, MODEL.id)).toBe(1)
      expect(frame).toContain("in 500 (1.54M), cached 1.54M, out 20")
    } finally {
      await setup.dispose()
    }
  })

  test("draws the stats panel from the database", async () => {
    const db = openStatsDb(resolveDbPath())
    upsertSession(db, { sessionID: "ses_render_panel", startedAt: at(0), title: "Panel session" })
    recordPrompt(db, { sessionID: "ses_render_panel", messageID: "prt_panel", createdAt: at(0) })
    recordStep(db, {
      messageID: "msg_panel",
      sessionID: "ses_render_panel",
      providerID: MODEL.providerID,
      modelID: MODEL.id,
      input: 1_234_567,
      cacheRead: 7_654_321,
      output: 4_200,
      cost: 1.5,
      createdAt: at(1),
      completedAt: at(5),
    })
    db.close()

    const harness = init({ sessions: [session({ id: "ses_render_panel" })] })
    const claim = harness.claim("session.panel")!
    const input = { name: USAGE_PANEL_ID, sessionID: "ses_render_panel", width: 110, presentation: "panel", focused: false }
    const setup = await testRender(() => claim.render(input as never) as never, { width: 120, height: 40 })
    try {
      await setup.renderOnce()
      const frame = setup.captureCharFrame()
      expect(frame).toContain("usage insights")
      expect(frame).toContain("all time")
      expect(frame).toContain("cached")
      expect(frame).toContain("[1 overview]")
      expect(frame).toContain("? help")
    } finally {
      await setup.dispose()
    }
  })

  test("draws the Go forecast and renewal in the panel", async () => {
    const harness = init({ sessions: [session({ id: "ses_render_go" })], quota: quotaFixture() })
    harness.command("usage-insights.stats")!.run("go")
    const claim = harness.claim("session.panel")!
    const input = { name: USAGE_PANEL_ID, sessionID: "ses_render_go", width: 110, presentation: "panel", focused: false }
    const setup = await testRender(() => claim.render(input as never) as never, { width: 120, height: 30 })
    try {
      await setup.renderOnce()
      await harness.settle()
      await setup.renderOnce()
      const text = treeText(setup)
      expect(text).toContain("OpenCode Go")
      expect(text).toContain("40% used")
      expect(text).toContain("forecast")
      expect(text).toContain("renews")
      expect(text).toContain("[0 go]")
    } finally {
      await setup.dispose()
    }
  })

  test("shows the Go forecast in the sidebar", async () => {
    const harness = init({ sessions: [session({ id: "ses_sidebar_go" })], quota: quotaFixture() })
    const claim = harness.claim("sidebar.content")!
    const setup = await testRender(() => claim.render({ sessionID: "ses_sidebar_go" } as never) as never, { width: 50, height: 20 })
    try {
      await setup.renderOnce()
      await harness.settle()
      await setup.renderOnce()
      const text = treeText(setup)
      expect(text).toContain("OpenCode Go")
      expect(text).toContain("5h 2% · week 9% · month 40%")
      expect(text).toContain("renews")
    } finally {
      await setup.dispose()
    }
  })

  test("marks the selected row with a cursor visible on the panel surface", async () => {
    const db = openStatsDb(resolveDbPath())
    upsertSession(db, { sessionID: "ses_panel_cursor", startedAt: at(0), title: "Cursor session" })
    recordStep(db, { messageID: "msg_cursor", sessionID: "ses_panel_cursor", input: 10, createdAt: at(1), completedAt: at(2) })
    db.close()

    const harness = init({ sessions: [session({ id: "ses_panel_cursor" })] })
    harness.command("usage-insights.stats")!.run("db")
    const claim = harness.claim("session.panel")!
    const input = { name: USAGE_PANEL_ID, sessionID: "ses_panel_cursor", width: 110, presentation: "panel", focused: false }
    const setup = await testRender(() => claim.render(input as never) as never, { width: 120, height: 30 })
    try {
      await setup.renderOnce()
      const raised = harness.theme.background.raised
      // The host paints the panel surface with `raised.base`, so a cursor of
      // that same colour is invisible (the bug this guards). `raised.high` is
      // the rung above it, the token the host itself uses for a selected row.
      expect(raised.high.equals(raised.base)).toBe(false)

      const highlighted = (): PanelRowNode[] => panelRows(setup).filter((row) => row.bg !== undefined && row.bg.equals(raised.high))
      const first = highlighted()
      expect(first).toHaveLength(1)
      expect(first[0]!.attributes & TextAttributes.BOLD).toBe(TextAttributes.BOLD)

      // The db view's retention rows are selectable; moving down must carry the
      // cursor to the next one.
      harness.command("usage-insights.cursor.down")!.run()
      await setup.renderOnce()
      const second = highlighted()
      expect(second).toHaveLength(1)
      expect(second[0]!.id).not.toBe(first[0]!.id)
    } finally {
      await setup.dispose()
    }
  })

  test("closes the panel with escape and toggles full screen with f", async () => {
    const harness = init({ sessions: [session({ id: "ses_panel_keys" })] })
    const claim = harness.claim("session.panel")!
    const closed: string[] = []
    const fullscreen: string[] = []
    const input = {
      name: USAGE_PANEL_ID,
      sessionID: "ses_panel_keys",
      width: 110,
      presentation: "panel",
      focused: false,
      close: () => {
        closed.push("close")
      },
      toggleFullscreen: () => {
        fullscreen.push("fullscreen")
      },
    }
    const setup = await testRender(() => claim.render(input as never) as never, { width: 120, height: 30 })
    try {
      await setup.renderOnce()
      const close = harness.command("usage-insights.close")!
      const toggle = harness.command("usage-insights.fullscreen")!
      expect(close.bind).toBe("escape")
      expect(toggle.bind).toBe("f")
      close.run()
      toggle.run()
      expect(closed).toHaveLength(1)
      expect(fullscreen).toHaveLength(1)
    } finally {
      await setup.dispose()
    }
  })

  test("updates the panel in place when the view changes", async () => {
    const harness = init({ sessions: [session({ id: "ses_render_panel_view" })] })
    const claim = harness.claim("session.panel")!
    const input = { name: USAGE_PANEL_ID, sessionID: "ses_render_panel_view", width: 110, presentation: "panel", focused: false }
    const setup = await testRender(() => claim.render(input as never) as never, { width: 120, height: 40 })
    try {
      await setup.renderOnce()
      expect(countOccurrences(treeText(setup), "usage insights")).toBe(1)

      harness.command("usage-insights.stats")!.run("models 30d")
      await setup.renderOnce()
      const text = treeText(setup)
      expect(countOccurrences(text, "usage insights")).toBe(1)
      expect(text).toContain("[2 models]")
      expect(text).toContain("30 days")
    } finally {
      await setup.dispose()
    }
  })
})

describe("the tokens view and its clients", () => {
  const fixedContextFixture = {
    prompt: {
      source: "live",
      system: [{ label: "base", source: "core/system", tokens: 300 }],
      tools: [
        { label: "shell", source: "tool", tokens: 300 },
        { label: "read", source: "tool", tokens: 100 },
      ],
    },
    window: {
      measured: 1_150,
      limit: 200_000,
      compactionTrigger: 160_000,
      reserve: 20_000,
      lastOutput: 100,
      lastReasoning: 50,
      model: { id: "model-a", providerID: "opencode" },
    },
    cache: { session: { input: 300, cacheRead: 800, cacheWrite: 50 } },
    buckets: [
      { id: "shell", tokens: 300, count: 2, items: [{ label: "bash", tokens: 200 }, { label: "grep", tokens: 100 }] },
      { id: "cm_catalog", tokens: 400, count: 2, items: [{ label: "shell", tokens: 300 }, { label: "read", tokens: 100 }] },
      { id: "skills", tokens: 50, count: 1, items: [{ label: "frontend", tokens: 50 }] },
      { id: "mcp", tokens: 100, count: 1, items: [{ label: "fs", tokens: 100 }] },
      { id: "baseline", tokens: 300, count: 1, items: [{ label: "base", tokens: 300 }] },
      { id: "agents_local", tokens: 200, count: 1, items: [{ label: "AGENTS.md", tokens: 200 }] },
    ],
    steps: [{ seq: 1, prompt: 1_150, delta: 1_150, primary: "baseline", label: "base" }],
    throughSeq: 7,
    compacted: false,
    compactionCount: 0,
    estimatedTotal: 1_150,
  }
  const skillsFixture = {
    data: [{ id: "frontend", name: "frontend", description: "Build web frontends", autoinvoke: true }],
  }

  function seedTokensSession(): void {
    const db = openStatsDb(resolveDbPath())
    upsertSession(db, { sessionID: "ses_tokens", title: "Tokens session", directory: "/code/app", startedAt: at(0) })
    recordStep(db, {
      messageID: "tok_1", sessionID: "ses_tokens", providerID: "opencode", modelID: "model-a", agent: "build",
      input: 1_000, cacheRead: 500, output: 100, cost: 0.01, createdAt: at(1), completedAt: at(2), finish: "stop",
    })
    recordStep(db, {
      messageID: "tok_2", sessionID: "ses_tokens", providerID: "opencode", modelID: "model-a", agent: "build",
      input: 2_000, cacheRead: 500, output: 100, cost: 0.01, createdAt: at(3), completedAt: at(4), finish: "stop",
    })
    db.query("INSERT OR REPLACE INTO prompts (session_id, message_id, created_at, size_chars, kind) VALUES ('ses_tokens', 'tok_p', ?, 100, 'prompt')").run(at(2) + 500)
    db.close()
  }

  test("measures fixed context live and opens row details", async () => {
    seedTokensSession()
    const harness = init({
      sessions: [session({ id: "ses_tokens" })],
      fixedContext: fixedContextFixture,
      skills: skillsFixture,
    })
    harness.command("usage-insights.stats")!.run("tokens")
    const claim = harness.claim("session.panel")!
    const input = { name: USAGE_PANEL_ID, sessionID: "ses_tokens", width: 120, presentation: "panel", focused: false }
    const setup = await testRender(() => claim.render(input as never) as never, { width: 130, height: 60 })
    try {
      await setup.renderOnce()
      await harness.settle()
      await setup.renderOnce()
      await harness.settle()
      await setup.renderOnce()
      const text = treeText(setup)
      expect(text).toContain("context")
      expect(text).toContain("Tool catalog")
      expect(text).toContain("Skills")
      expect(text).toContain("cost to start a session")
      expect(text).toContain("AGENTS.md")
      expect(
        harness.fixedContextCalls().some((call) => (call as { sessionID?: string }).sessionID === "ses_tokens"),
      ).toBe(true)
      expect(harness.fixedContextCalls()).toContainEqual({ sessionID: "ses_tokens", topItems: 20, includeText: false })
      expect(harness.skillCalls()).toContainEqual({ location: { directory: "/code/app" } })
      expect(harness.command("usage-insights.hidden")).toBeUndefined()

      harness.command("usage-insights.first")!.run()
      harness.command("usage-insights.drill")!.run()
      await setup.renderOnce()
      await harness.settle()
      await setup.renderOnce()
      expect(treeText(setup)).toContain("context · Shell")
      expect(treeText(setup)).toContain("bash")
      const callsBeforeRange = harness.fixedContextCalls().length
      harness.command("usage-insights.range.next")!.run()
      await setup.renderOnce()
      await harness.settle()
      await setup.renderOnce()
      await harness.settle()
      await setup.renderOnce()
      expect(treeText(setup)).toContain("context · Shell")
      expect(harness.fixedContextCalls().length).toBeGreaterThan(callsBeforeRange)
      harness.command("usage-insights.back")!.run()
      await setup.renderOnce()
      expect(treeText(setup)).toContain("Tool catalog")
    } finally {
      await setup.dispose()
    }
  })

  test("cycles the models view through model, provider and agent dimensions", async () => {
    seedTokensSession()
    const harness = init({ sessions: [session({ id: "ses_tokens" })] })
    harness.command("usage-insights.stats")!.run("models")
    const claim = harness.claim("session.panel")!
    const input = { name: USAGE_PANEL_ID, sessionID: "ses_tokens", width: 110, presentation: "panel", focused: false }
    const setup = await testRender(() => claim.render(input as never) as never, { width: 120, height: 30 })
    try {
      await setup.renderOnce()
      expect(treeText(setup)).toContain("model")
      harness.command("usage-insights.dimension")!.run()
      await setup.renderOnce()
      await harness.settle()
      await setup.renderOnce()
      expect(treeText(setup)).toContain("provider")
      harness.command("usage-insights.dimension")!.run()
      await setup.renderOnce()
      await harness.settle()
      await setup.renderOnce()
      expect(treeText(setup)).toContain("agent")
      expect(treeText(setup)).toContain("build")
    } finally {
      await setup.dispose()
    }
  })
})

describe("the db view's maintenance", () => {
  /** One step old enough to be prunable, one step that is not. */
  function seedOldAndNew(): void {
    const old = Date.now() - 400 * 24 * 60 * 60 * 1000
    const db = openStatsDb(resolveDbPath())
    upsertSession(db, { sessionID: "ses_panel_prune", startedAt: old, title: "Old session" })
    recordStep(db, { messageID: "msg_old", sessionID: "ses_panel_prune", input: 10, createdAt: old, recordedAt: old })
    recordStep(db, { messageID: "msg_new", sessionID: "ses_panel_prune", input: 20, createdAt: Date.now(), recordedAt: Date.now() })
    db.close()
  }

  function stepIDs(): string[] {
    const db = openStatsDb(resolveDbPath())
    const ids = (db.query("SELECT message_id FROM steps WHERE session_id = 'ses_panel_prune' ORDER BY message_id").all() as { message_id: string }[]).map(
      (row) => row.message_id,
    )
    db.close()
    return ids
  }

  async function openDbView(sessionID: string) {
    const harness = init({ sessions: [session({ id: sessionID })], confirm: true })
    harness.command("usage-insights.stats")!.run("db")
    const claim = harness.claim("session.panel")!
    const input = { name: USAGE_PANEL_ID, sessionID, width: 110, presentation: "panel", focused: false }
    const setup = await testRender(() => claim.render(input as never) as never, { width: 120, height: 30 })
    await setup.renderOnce()
    return { harness, setup }
  }

  test("prunes the retention the user picks, after asking", async () => {
    seedOldAndNew()
    const { harness, setup } = await openDbView("ses_panel_prune")
    try {
      // The cursor starts on the first retention the db view offers (30 days).
      harness.command("usage-insights.drill")!.run()
      await Bun.sleep(1)
      expect(harness.dialogs).toHaveLength(1)
      expect(harness.dialogs[0]!.title).toBe("Prune older than 30 days")
      expect(harness.dialogs[0]!.message).toContain("would be deleted")
      expect(harness.toasts[0]?.message).toContain("pruned 1 steps")
      expect(harness.toasts[0]?.message).toContain("context items")
      expect(stepIDs()).toEqual(["msg_new"])
    } finally {
      await setup.dispose()
    }
  })

  test("wipes every recorded row from the picker, after asking", async () => {
    seedOldAndNew()
    const { harness, setup } = await openDbView("ses_panel_prune")
    try {
      // The wipe row is last after the three retention rows and the three actions.
      for (let index = 0; index < 6; index += 1) harness.command("usage-insights.cursor.down")!.run()
      harness.command("usage-insights.drill")!.run()
      await Bun.sleep(1)
      expect(harness.dialogs).toHaveLength(1)
      expect(harness.dialogs[0]!.title).toBe("Wipe all recorded usage")
      expect(harness.dialogs[0]!.message).toContain("This cannot be undone")
      // Other tests share the database file, so the wiped count is whatever
      // the picker offered, not just this fixture's two steps.
      expect(harness.toasts[0]?.message).toContain("wiped")
      expect(harness.toasts[0]?.message).toContain("context items")
      expect(harness.toasts[0]?.message).toContain("sessions")
      expect(stepIDs()).toEqual([])

      const db = openStatsDb(resolveDbPath())
      try {
        expect((db.query("SELECT COUNT(*) AS n FROM sessions").get() as { n: number }).n).toBe(0)
      } finally {
        db.close()
      }
    } finally {
      await setup.dispose()
    }
  })

  test("backfills the $0 steps at today's list price", async () => {
    const db = openStatsDb(resolveDbPath())
    recordStep(db, {
      messageID: "msg_backfill",
      sessionID: "ses_panel_backfill",
      providerID: "opencode-go",
      modelID: "deepseek-v4.1-flash",
      input: 1_000_000,
      cost: 0,
      createdAt: Date.now(),
      completedAt: Date.now(),
    })
    db.close()

    const harness = init({
      sessions: [session({ id: "ses_panel_backfill" })],
      confirm: true,
      models: [{ providerID: "opencode-go", modelID: "deepseek-v4.1-flash", cost: [{ input: 0.15, output: 0.6, cache: { read: 0.003, write: 0 } }] }],
    })
    // The sidebar is mounted before the write: it must receive the same refresh
    // signal the panel gets, not just re-read the database on some later event.
    const sidebarClaim = harness.claim("sidebar.content")!
    const sidebar = await testRender(() => sidebarClaim.render({ sessionID: "ses_panel_backfill" } as never) as never, { width: 60, height: 12 })
    await sidebar.renderOnce()
    expect(treeText(sidebar)).toContain("$0")

    harness.command("usage-insights.stats")!.run("db")
    const claim = harness.claim("session.panel")!
    const input = { name: USAGE_PANEL_ID, sessionID: "ses_panel_backfill", width: 110, presentation: "panel", focused: false }
    const setup = await testRender(() => claim.render(input as never) as never, { width: 120, height: 30 })
    try {
      await setup.renderOnce()
      harness.command("usage-insights.backfill")!.run()
      // The refresh is throttled: let the trailing rebuild land before asserting.
      await Bun.sleep(350)
      expect(harness.toasts.some((toast) => toast.message.includes("backfilled"))).toBe(true)
      await sidebar.renderOnce()
      expect(treeText(sidebar)).toContain("≈ $0.1500")
      const check = openStatsDb(resolveDbPath())
      const row = check.query("SELECT list_cost FROM steps WHERE message_id = 'msg_backfill'").get() as { list_cost: number }
      expect(row.list_cost).toBeCloseTo(0.15, 10)
      check.close()
    } finally {
      await setup.dispose()
      await sidebar.dispose()
    }
  })

  test("refuses the backfill when pricing is off", async () => {
    const db = openStatsDb(resolveDbPath())
    recordStep(db, {
      messageID: "msg_no_backfill",
      sessionID: "ses_panel_no_backfill",
      providerID: "opencode-go",
      modelID: "deepseek-v4.1-flash",
      input: 1_000_000,
      cost: 0,
      createdAt: Date.now(),
      completedAt: Date.now(),
    })
    db.close()

    const harness = init({
      settings: { pricing: false },
      sessions: [session({ id: "ses_panel_no_backfill" })],
      confirm: true,
      models: [{ providerID: "opencode-go", modelID: "deepseek-v4.1-flash", cost: [{ input: 0.15, output: 0.6, cache: { read: 0.003, write: 0 } }] }],
    })
    await harness.settle()
    harness.command("usage-insights.stats")!.run("db")
    const claim = harness.claim("session.panel")!
    const input = { name: USAGE_PANEL_ID, sessionID: "ses_panel_no_backfill", width: 110, presentation: "panel", focused: false }
    const setup = await testRender(() => claim.render(input as never) as never, { width: 120, height: 30 })
    try {
      await setup.renderOnce()
      harness.command("usage-insights.backfill")!.run()
      await Bun.sleep(5)
      expect(harness.toasts.some((toast) => toast.message.includes("turned off"))).toBe(true)
      const check = openStatsDb(resolveDbPath())
      expect((check.query("SELECT list_cost FROM steps WHERE message_id = 'msg_no_backfill'").get() as { list_cost: null }).list_cost).toBeNull()
      check.close()
    } finally {
      await setup.dispose()
    }
  })

  test("refuses to touch the file while the session is running", async () => {
    seedOldAndNew()
    const { harness, setup } = await openDbView("ses_panel_prune")
    try {
      harness.setStatus("ses_panel_prune", "running")
      harness.command("usage-insights.drill")!.run()
      await Bun.sleep(1)
      // Not even offered: the recorder writes on the agent's event path, so a
      // prune that holds the write lock would make the agent wait.
      expect(harness.dialogs).toHaveLength(0)
      expect(harness.toasts).toEqual([{ message: "the session is running: prune again when it is idle", variant: "warning" }])
      expect(stepIDs()).toEqual(["msg_new", "msg_old"])
    } finally {
      await setup.dispose()
    }
  })

  test("declining the confirmation keeps the history", async () => {
    seedOldAndNew()
    const harness = init({ sessions: [session({ id: "ses_panel_prune" })], confirm: false })
    harness.command("usage-insights.stats")!.run("db")
    const claim = harness.claim("session.panel")!
    const input = { name: USAGE_PANEL_ID, sessionID: "ses_panel_prune", width: 110, presentation: "panel", focused: false }
    const setup = await testRender(() => claim.render(input as never) as never, { width: 120, height: 30 })
    try {
      await setup.renderOnce()
      harness.command("usage-insights.drill")!.run()
      await Bun.sleep(1)
      expect(harness.dialogs).toHaveLength(1)
      expect(harness.toasts).toHaveLength(0)
      expect(stepIDs()).toEqual(["msg_new", "msg_old"])
    } finally {
      await setup.dispose()
    }
  })
})

describe("history", () => {
  function seedHistory(): void {
    const db = openStatsDb(resolveDbPath())
    recordPrompt(db, { sessionID: "ses_history", messageID: "prt_h1", createdAt: at(10) })
    recordStep(db, {
      messageID: "msg_h1",
      sessionID: "ses_history",
      providerID: MODEL.providerID,
      modelID: MODEL.id,
      createdAt: at(11),
      streamedAt: at(12),
      completedAt: at(20),
      finish: "stop",
      input: 1_617,
      cacheRead: 425_728,
      output: 434,
      reasoning: 631,
      recordedAt: at(20),
    })
    db.close()
  }

  test("registers the session sidebar and renders the finished turns", async () => {
    seedHistory()
    const harness = init({ sessions: [session({ id: "ses_history" })] })
    const claim = harness.claim("sidebar.content")!
    expect(claim).toBeDefined()
    const setup = await testRender(() => claim.render({ sessionID: "ses_history" } as never) as never, { width: 60, height: 12 })
    try {
      await setup.renderOnce()
      const text = treeText(setup)
      // The accumulated session usage comes first, then the per-turn history.
      expect(text).toContain("session")
      expect(text).toContain("1 step")
      expect(text).toContain("hit")
      expect(text).toContain("turns")
      expect(text).toContain(MODEL.providerID)
      // The model is named at the ends of the block, so the history reads
      // without any scroll.
      expect(text).toContain(MODEL.id)
      // Compact graphical card: composition bar, tokens and the rates.
      expect(text).toContain("hit 99.6%")
      expect(text).toContain("in 1.62k (427.3k)")
      expect(text).toContain("cached 425.7k")
      expect(text).toContain("out 1.06k")
      // 1,065 produced tokens over a one-second stream, on both the turn and the session.
      expect(text).toContain("1065 tps")
      expect(text).toContain("1065 rtps")
    } finally {
      await setup.dispose()
    }
  })

  test("the sidebar can be turned off", async () => {
    const harness = init({ sessions: [session({ id: "ses_history_off" })], settings: { sidebar: false } })
    await harness.settle()
    const claim = harness.claim("sidebar.content")!
    expect(claim.render({ sessionID: "ses_history_off" } as never)).toBeNull()
  })

  test("the /usage-insights turns view renders the per-prompt history", async () => {
    seedHistory()
    const harness = init({ sessions: [session({ id: "ses_history" })] })
    const claim = harness.claim("session.panel")!
    const input = { name: USAGE_PANEL_ID, sessionID: "ses_history", width: 120, presentation: "panel", focused: false }
    const setup = await testRender(() => claim.render(input as never) as never, { width: 140, height: 30 })
    try {
      harness.command("usage-insights.stats")!.run("turns")
      await setup.renderOnce()
      const text = treeText(setup)
      expect(text).toContain("[8 turns]")
      expect(text).toContain(`${MODEL.providerID}/${MODEL.id} · in 1.62k (427.3k), cached 425.7k, out 1.06k`)
    } finally {
      await setup.dispose()
    }
  })
})
