import type { Database } from "bun:sqlite"
import { describe, expect, test } from "bun:test"
import { createRecorder, type Recorder } from "../server/recorder"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { openStatsDb, openStatsDbWrite } from "../server/stats/db"

const NOW = 1_000_000

const MODEL = { providerID: "opencode", id: "m1" }

function harness(): { db: Database; recorder: Recorder } {
  const db = openStatsDb(":memory:")
  const recorder = createRecorder(db, { now: () => NOW })
  return { db, recorder }
}

function stepRow(db: Database): Record<string, unknown> {
  return db.query("SELECT * FROM steps").get() as Record<string, unknown>
}

describe("recorder sessions", () => {
  test("records created, renamed and moved sessions", () => {
    const { db, recorder } = harness()
    recorder.handleEvent({
      type: "session.created",
      created: 100,
      data: { sessionID: "s1", parentID: "parent", title: "First", location: { directory: "/tmp/project" } },
    })
    recorder.handleEvent({ type: "session.renamed", created: 200, data: { sessionID: "s1", title: "Renamed" } })
    recorder.handleEvent({ type: "session.moved", created: 300, data: { sessionID: "s1", location: { directory: "/tmp/other" } } })
    const row = db.query("SELECT * FROM sessions").get() as Record<string, unknown>
    expect(row).toEqual({
      session_id: "s1",
      parent_id: "parent",
      directory: "/tmp/other",
      title: "Renamed",
      started_at: 100,
    })
  })

  test("records user and synthetic prompts, ignores compaction inbox items", () => {
    const { db, recorder } = harness()
    recorder.handleEvent({ type: "session.inbox.enqueued", created: 10, data: { sessionID: "s1", inboxID: "p1", item: { type: "user" } } })
    recorder.handleEvent({ type: "session.inbox.enqueued", created: 20, data: { sessionID: "s1", inboxID: "p2", item: { type: "synthetic" } } })
    recorder.handleEvent({ type: "session.inbox.enqueued", created: 30, data: { sessionID: "s1", inboxID: "p3", item: { type: "compaction" } } })
    const rows = db.query("SELECT message_id, created_at FROM prompts ORDER BY message_id").all() as Record<string, unknown>[]
    expect(rows).toEqual([
      { message_id: "p1", created_at: 10 },
      { message_id: "p2", created_at: 20 },
    ])
  })
})

describe("recorder steps", () => {
  test("joins started, streamed and ended into one step", () => {
    const { db, recorder } = harness()
    recorder.handleEvent({
      type: "session.step.started",
      created: 500,
      data: { sessionID: "s1", assistantMessageID: "a1", model: { providerID: "opencode", id: "m1", variant: "max" }, started: 400 },
    })
    recorder.handleEvent({ type: "session.step.streamed", created: 550, data: { sessionID: "s1", assistantMessageID: "a1" } })
    recorder.handleEvent({
      type: "session.step.ended",
      created: 900,
      data: {
        sessionID: "s1",
        assistantMessageID: "a1",
        finish: "stop",
        cost: 0.02,
        tokens: { input: 10, output: 20, reasoning: 5, cache: { read: 30, write: 40 } },
  
      },
    })
    expect(stepRow(db)).toEqual({
      message_id: "a1",
      session_id: "s1",
      provider_id: "opencode",
      model_id: "m1",
      variant: "max",
      agent: null,
      input_tokens: 10,
      output_tokens: 20,
      reasoning_tokens: 5,
      cache_read: 30,
      cache_write: 40,
      cost: 0.02,
      list_cost: null,
      created_at: 400,
      first_token_at: null,
      streamed_at: 550,
      completed_at: 900,
      finish: "stop",
      recorded_at: NOW,
    })
    expect(recorder.pendingFor("s1")).toBeUndefined()
  })

  test("records the first-token moment separately from the stream end", () => {
    const { db, recorder } = harness()
    recorder.handleEvent({
      type: "session.step.started",
      created: 500,
      data: { sessionID: "s1", assistantMessageID: "a1", started: 400 },
    })
    recorder.handleEvent({ type: "session.step.first-token", created: 600, data: { sessionID: "s1", assistantMessageID: "a1" } })
    recorder.handleEvent({ type: "session.step.streamed", created: 700, data: { sessionID: "s1", assistantMessageID: "a1" } })
    recorder.handleEvent({
      type: "session.step.ended",
      created: 900,
      data: { sessionID: "s1", assistantMessageID: "a1", finish: "stop", tokens: { output: 10 } },
    })
    expect(stepRow(db)).toMatchObject({ created_at: 400, first_token_at: 600, streamed_at: 700 })
    db.close()
  })

  test("keeps the streaming window even when nothing was generated", () => {
    const { db, recorder } = harness()
    recorder.handleEvent({
      type: "session.step.started",
      created: 500,
      data: { sessionID: "s1", assistantMessageID: "a1", finish: "stop", tokens: { input: 10 } },
    })
    recorder.handleEvent({
      type: "session.step.ended",
      created: 900,
      data: { sessionID: "s1", assistantMessageID: "a1", finish: "stop", tokens: { input: 10, output: 20, reasoning: 5 } },
    })
    const row = stepRow(db)
    expect(row.streamed_at).toBeNull()
    expect(row.completed_at).toBe(900)
  })

  test("records a failed step with its outcome on the step itself", () => {
    const { db, recorder } = harness()
    recorder.handleEvent({ type: "session.step.started", created: NOW, data: { sessionID: "s1", assistantMessageID: "a1", started: NOW - 10, model: MODEL } })
    recorder.handleEvent({ type: "session.step.failed", created: NOW, data: { sessionID: "s1", assistantMessageID: "a1", finish: "error" } })
    expect(stepRow(db).finish).toBe("error")
    // Nothing is written for the failure event: no view reads one.
    expect(db.query("SELECT COUNT(*) AS n FROM compactions").get()).toEqual({ n: 0 })
    db.close()
  })
})

describe("recorder list-price estimates", () => {
  const MODEL = { providerID: "opencode-go", id: "deepseek-v4.1-flash" }

  function priced(price?: (ref: { providerID?: string; modelID?: string }, tokens: Record<string, number | undefined>) => number | undefined) {
    const db = openStatsDb(":memory:")
    const recorder = createRecorder(db, { now: () => NOW, ...(price === undefined ? {} : { price }) })
    return { db, recorder }
  }

  test("stores an estimate when the host reported zero", () => {
    const seen: unknown[] = []
    const { db, recorder } = priced((ref, tokens) => {
      seen.push({ ref, tokens })
      return 0.0042
    })
    recorder.handleEvent({ type: "session.step.started", created: 10, data: { sessionID: "s1", assistantMessageID: "a1", model: MODEL } })
    recorder.handleEvent({
      type: "session.step.ended",
      created: 20,
      data: { sessionID: "s1", assistantMessageID: "a1", cost: 0, tokens: { input: 1_000, output: 50, reasoning: 20, cache: { read: 500, write: 0 } } },
    })
    expect(stepRow(db).cost).toBe(0)
    expect(stepRow(db).list_cost).toBe(0.0042)
    expect(seen).toEqual([
      {
        ref: { providerID: "opencode-go", modelID: "deepseek-v4.1-flash" },
        tokens: { input: 1_000, output: 50, reasoning: 20, cacheRead: 500, cacheWrite: 0 },
      },
    ])
  })

  test("keeps charged money and writes no estimate", () => {
    const { db, recorder } = priced(() => 0.5)
    recorder.handleEvent({ type: "session.step.started", created: 10, data: { sessionID: "s1", assistantMessageID: "a1", model: MODEL } })
    recorder.handleEvent({ type: "session.step.ended", created: 20, data: { sessionID: "s1", assistantMessageID: "a1", cost: 0.02, tokens: { input: 1_000 } } })
    expect(stepRow(db).cost).toBe(0.02)
    expect(stepRow(db).list_cost).toBeNull()
  })

  test("leaves the estimate null when no catalog price is known", () => {
    const { db, recorder } = priced(() => undefined)
    recorder.handleEvent({ type: "session.step.started", created: 10, data: { sessionID: "s1", assistantMessageID: "a1", model: MODEL } })
    recorder.handleEvent({ type: "session.step.ended", created: 20, data: { sessionID: "s1", assistantMessageID: "a1", cost: 0 } })
    expect(stepRow(db).list_cost).toBeNull()
  })

  test("stores zero for a model the catalog knows is free", () => {
    const { db, recorder } = priced(() => 0)
    recorder.handleEvent({ type: "session.step.started", created: 10, data: { sessionID: "s1", assistantMessageID: "a1", model: MODEL } })
    recorder.handleEvent({ type: "session.step.ended", created: 20, data: { sessionID: "s1", assistantMessageID: "a1", cost: 0, tokens: { input: 10 } } })
    expect(stepRow(db).list_cost).toBe(0)
  })
})

describe("recorder identity", () => {
  test("records the provider and the model the step ran as", () => {
    const { db, recorder } = harness()
    recorder.handleEvent({
      type: "session.step.started",
      created: 50,
      data: { sessionID: "s1", assistantMessageID: "a1", model: { providerID: "opencode-go", id: "deepseek-v4.1-flash" } },
    })
    recorder.handleEvent({ type: "session.step.ended", created: 80, data: { sessionID: "s1", assistantMessageID: "a1", tokens: { input: 1 } } })
    expect(stepRow(db).provider_id).toBe("opencode-go")
    expect(stepRow(db).model_id).toBe("deepseek-v4.1-flash")
    db.close()
  })

  test("attributes a step that started before the plugin loaded to the last model selected", () => {
    const { db, recorder } = harness()
    // The session published its model before the plugin was listening.
    recorder.handleEvent({ type: "session.model.selected", created: 10, data: { sessionID: "s1", model: { providerID: "deepseek", id: "deepseek-flash" } } })
    recorder.handleEvent({ type: "session.step.ended", created: 80, data: { sessionID: "s1", assistantMessageID: "a1", tokens: { input: 1 } } })
    expect(stepRow(db).provider_id).toBe("deepseek")
    expect(stepRow(db).model_id).toBe("deepseek-flash")
    db.close()
  })

  test("keeps the provider of the step itself, not of the session's newest model", () => {
    const { db, recorder } = harness()
    recorder.handleEvent({ type: "session.step.started", created: 50, data: { sessionID: "s1", assistantMessageID: "a1", model: { providerID: "opencode-go", id: "m1" } } })
    // The user switches provider while the step is still streaming.
    recorder.handleEvent({ type: "session.model.selected", created: 60, data: { sessionID: "s1", model: { providerID: "deepseek", id: "m2" } } })
    recorder.handleEvent({ type: "session.step.ended", created: 80, data: { sessionID: "s1", assistantMessageID: "a1", tokens: { input: 1 } } })
    expect(stepRow(db).provider_id).toBe("opencode-go")
    db.close()
  })

  test("a session that is gone takes its remembered model with it", () => {
    const { db, recorder } = harness()
    recorder.handleEvent({ type: "session.created", created: 10, data: { sessionID: "s1", model: { providerID: "opencode", id: "m1" } } })
    recorder.handleEvent({ type: "session.deleted", created: 20, data: { sessionID: "s1" } })
    recorder.handleEvent({ type: "session.step.ended", created: 80, data: { sessionID: "s1", assistantMessageID: "a1", tokens: { input: 1 } } })
    expect(stepRow(db).provider_id).toBeNull()
    db.close()
  })
})

describe("recorder under a locked database", () => {
  test("defers the write instead of waiting for the lock", () => {
    const directory = mkdtempSync(join(tmpdir(), "usage-insights-recorder-"))
    const path = join(directory, "usage.db")
    const db = openStatsDb(path)
    // The recorder's connection waits a moment and then gives up: the test
    // should not have to wait five seconds to prove the point.
    db.exec("PRAGMA busy_timeout = 50")
    const recorder = createRecorder(db, { now: () => NOW })
    const blocker = openStatsDbWrite(path)
    try {
      // A maintenance action holds the write lock, as a prune or a vacuum does.
      blocker.exec("BEGIN IMMEDIATE")
      const started = Bun.nanoseconds()
      recorder.handleEvent({ type: "session.step.started", created: 10, data: { sessionID: "s1", assistantMessageID: "a1", model: MODEL } })
      recorder.handleEvent({ type: "session.step.ended", created: 20, data: { sessionID: "s1", assistantMessageID: "a1", tokens: { input: 1 } } })
      const elapsedMs = (Bun.nanoseconds() - started) / 1e6
      // One short wait, not a stall: the agent's event path stays responsive.
      expect(elapsedMs).toBeLessThan(500)
      // Nothing is lost: the record is queued, not dropped.
      expect((db.query("SELECT COUNT(*) AS n FROM steps").get() as { n: number }).n).toBe(0)
      blocker.exec("ROLLBACK")
      blocker.close()
      // The next event lands it.
      recorder.handleEvent({ type: "session.step.streamed", created: 30, data: { sessionID: "s1", assistantMessageID: "a1" } })
      expect((db.query("SELECT COUNT(*) AS n FROM steps").get() as { n: number }).n).toBe(1)
      expect(stepRow(db).input_tokens).toBe(1)
    } finally {
      blocker.close()
      db.close()
      rmSync(directory, { recursive: true, force: true })
    }
  })
})

describe("recorder robustness", () => {
  test("forgets a session that is gone", () => {
    const { db, recorder } = harness()
    recorder.handleEvent({ type: "session.created", created: 1, data: { sessionID: "s1", model: MODEL } })
    recorder.handleEvent({ type: "session.step.started", created: 2, data: { sessionID: "s1", assistantMessageID: "a1", model: MODEL } })
    // The session is deleted before its step ends: the in-flight entry and the
    // model remembered for it go too, so a deleted session leaves nothing.
    recorder.handleEvent({ type: "session.deleted", created: 3, data: { sessionID: "s1" } })
    expect(recorder.pendingFor("s1")).toBeUndefined()
    recorder.handleEvent({ type: "session.step.ended", created: 4, data: { sessionID: "s1", assistantMessageID: "a1", tokens: { input: 1 } } })
    expect(stepRow(db).provider_id).toBeNull()
    db.close()
  })

  test("records a step whose model was never observed without an identity", () => {
    const { db, recorder } = harness()
    recorder.handleEvent({ type: "session.step.ended", created: 20, data: { sessionID: "s1", assistantMessageID: "a1", tokens: { input: 1 } } })
    expect(stepRow(db).provider_id).toBeNull()
    expect(stepRow(db).model_id).toBeNull()
    expect(stepRow(db).input_tokens).toBe(1)
    db.close()
  })

  test("ignores unknown events and malformed payloads", () => {
    const { db, recorder } = harness()
    recorder.handleEvent({ type: "session.text.delta", created: 1, data: { sessionID: "s1" } })
    recorder.handleEvent({ type: "session.step.ended", created: 2, data: {} })
    recorder.handleEvent({ type: "session.inbox.enqueued", created: 3, data: { sessionID: "s1", item: { type: "user" } } })
    recorder.handleEvent({ type: "session.created", created: 4 })
    const steps = db.query("SELECT COUNT(*) AS n FROM steps").get() as { n: number }
    const prompts = db.query("SELECT COUNT(*) AS n FROM prompts").get() as { n: number }
    expect(steps.n).toBe(0)
    expect(prompts.n).toBe(0)
  })

  test("ignores the events whose rows no view reads", () => {
    const { db, recorder } = harness()
    recorder.handleEvent({ type: "session.execution.succeeded", created: NOW, data: { sessionID: "s1" } })
    recorder.handleEvent({ type: "session.execution.failed", created: NOW, data: { sessionID: "s1" } })
    recorder.handleEvent({ type: "session.usage.recorded", created: NOW, data: { sessionID: "s1", source: "generate", tokens: { input: 5 } } })
    recorder.handleEvent({ type: "session.model.selected", created: NOW, data: { sessionID: "s1", model: MODEL } })
    expect(db.query("SELECT COUNT(*) AS n FROM compactions").get()).toEqual({ n: 0 })
    expect(db.query("SELECT COUNT(*) AS n FROM usage").get()).toEqual({ n: 0 })
    db.close()
  })
})

describe("recorder non-step usage", () => {
  test("stores compaction and title usage, ignores generate and replays", () => {
    const { db, recorder } = harness()
    // `generate` is the assistant step: storing it as well would double count.
    recorder.handleEvent({ id: "e1", type: "session.usage.recorded", created: 100, data: { sessionID: "s1", source: "generate", cost: 0.5 } })
    recorder.handleEvent({
      id: "e2",
      type: "session.usage.recorded",
      created: 200,
      data: { sessionID: "s1", source: "compaction", cost: 0.02, tokens: { input: 10, output: 2, cache: { read: 5 } } },
    })
    // The host replayed the same event: the primary key makes it a no-op.
    recorder.handleEvent({
      id: "e2",
      type: "session.usage.recorded",
      created: 200,
      data: { sessionID: "s1", source: "compaction", cost: 0.02, tokens: { input: 10, output: 2, cache: { read: 5 } } },
    })
    recorder.handleEvent({ id: "e3", type: "session.usage.recorded", created: 300, data: { sessionID: "s1", source: "title", cost: 0.01 } })
    expect(db.query("SELECT id, source, cost, input_tokens, output_tokens, cache_read FROM usage ORDER BY id").all()).toEqual([
      { id: "e2", source: "compaction", cost: 0.02, input_tokens: 10, output_tokens: 2, cache_read: 5 },
      { id: "e3", source: "title", cost: 0.01, input_tokens: 0, output_tokens: 0, cache_read: 0 },
    ])
    db.close()
  })

  test("keeps one compaction event when the host replays it", () => {
    const { db, recorder } = harness()
    const event = { id: "c1", type: "session.compaction.ended", created: 100, data: { sessionID: "s1", reason: "auto", cost: 0.02, tokens: { input: 10 } } }
    recorder.handleEvent(event)
    recorder.handleEvent(event)
    expect(db.query("SELECT message_id FROM compactions").all()).toEqual([{ message_id: "c1" }])
    const columns = (db.query("PRAGMA table_info(compactions)").all() as { name: string }[]).map((column) => column.name)
    expect(columns).not.toContain("kind")
    expect(columns).not.toContain("data")
    db.close()
  })
})

describe("recorder context metadata", () => {
  test("records the agent of a step from the started event and the session selection fallback", () => {
    const { db, recorder } = harness()
    recorder.handleEvent({ type: "session.step.started", created: 10, data: { sessionID: "s1", assistantMessageID: "a1", agent: "build", model: MODEL, started: 5 } })
    recorder.handleEvent({ type: "session.step.ended", created: 20, data: { sessionID: "s1", assistantMessageID: "a1", tokens: { input: 10 }, finish: "stop" } })
    recorder.handleEvent({ type: "session.agent.selected", created: 30, data: { sessionID: "s2", agent: "plan" } })
    recorder.handleEvent({ type: "session.step.started", created: 40, data: { sessionID: "s2", assistantMessageID: "a2", model: MODEL, started: 35 } })
    recorder.handleEvent({ type: "session.step.ended", created: 50, data: { sessionID: "s2", assistantMessageID: "a2", tokens: { input: 20 }, finish: "stop" } })
    const rows = db.query("SELECT message_id, agent FROM steps ORDER BY message_id").all()
    expect(rows).toEqual([
      { message_id: "a1", agent: "build" },
      { message_id: "a2", agent: "plan" },
    ])
  })

  test("records prompt sizes and kinds, synthetic notices, tool outputs and skills without their content", () => {
    const h = harness()
    h.recorder.handleEvent({
      type: "session.inbox.enqueued",
      created: 10,
      data: { sessionID: "s1", inboxID: "p1", item: { type: "user", payload: { text: "hello" } } },
    })
    h.recorder.handleEvent({
      type: "session.inbox.enqueued",
      created: 11,
      data: { sessionID: "s1", inboxID: "p2", item: { type: "synthetic", payload: { text: "reminder" } } },
    })
    h.recorder.handleEvent({
      type: "session.inbox.enqueued",
      created: 12,
      data: {
        sessionID: "s1",
        inboxID: "p3",
        item: { type: "user", payload: { text: "<background-result kind=\"subagent\">report</background-result>" } },
      },
    })
    h.recorder.handleEvent({ type: "session.synthetic", id: "ev_syn", created: 13, data: { sessionID: "s1", text: "system note" } })
    h.recorder.handleEvent({
      type: "session.tool.input.started",
      created: 14,
      data: { sessionID: "s1", assistantMessageID: "a1", id: "call_1", name: "shell" },
    })
    h.recorder.handleEvent({
      type: "session.tool.success",
      created: 15,
      data: {
        sessionID: "s1",
        assistantMessageID: "a1",
        id: "call_1",
        content: [{ type: "text", text: "0123456789" }, { type: "file", uri: "file:///x" }],
      },
    })
    // Replay of the same tool call updates the same row.
    h.recorder.handleEvent({
      type: "session.tool.success",
      created: 16,
      data: { sessionID: "s1", assistantMessageID: "a1", id: "call_1", content: [{ type: "text", text: "0123456789" }] },
    })
    h.recorder.handleEvent({
      type: "session.skill.activated",
      id: "ev_skill",
      created: 17,
      data: { sessionID: "s1", id: "frontend", name: "frontend", text: "long skill body" },
    })
    const prompts = h.db.query("SELECT message_id, size_chars, kind FROM prompts ORDER BY message_id").all()
    expect(prompts).toEqual([
      { message_id: "p1", size_chars: 5, kind: "prompt" },
      { message_id: "p2", size_chars: 8, kind: "notice" },
      { message_id: "p3", size_chars: 61, kind: "subagent" },
    ])
    const items = h.db.query("SELECT id, kind, name, size_chars FROM context_items ORDER BY id").all()
    expect(items).toEqual([
      { id: "ev_skill", kind: "skill", name: "frontend", size_chars: 15 },
      { id: "ev_syn", kind: "notice", name: "", size_chars: 11 },
      { id: "tool:s1:call_1", kind: "tool", name: "shell", size_chars: 10 },
    ])
    // Only metadata is stored, never the payload text.
    expect(JSON.stringify(h.db.query("SELECT * FROM prompts").all())).not.toContain("hello")
    expect(JSON.stringify(h.db.query("SELECT * FROM context_items").all())).not.toContain("long skill body")
    h.db.close()
  })
})
