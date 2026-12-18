import { Database } from "bun:sqlite"
import { describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { backfillFromHost, hostDataDir, resolveHostDbPath } from "../server/stats/host-backfill"
import { openStatsDb, recordStep, recordPrompt, upsertSession } from "../server/stats/db"

function makeHost(path: string): void {
  const host = new Database(path, { create: true })
  host.exec(`
    CREATE TABLE session_v2 (id TEXT PRIMARY KEY, fork_session_id TEXT, time_created INTEGER, agent TEXT);
    CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, time_created INTEGER, data TEXT);
    CREATE TABLE session_part (message_id TEXT, session_id TEXT, ordinal INTEGER, type TEXT, call_id TEXT, time_created INTEGER, data TEXT);
  `)
  host.query("INSERT INTO session_v2 VALUES ('s1', NULL, 100, 'build')").run()
  host.query("INSERT INTO session_v2 VALUES ('s2', 'fork', 1000, 'build')").run()
  host
    .query("INSERT INTO session_message VALUES (?, ?, ?, ?, ?)")
    .run("a1", "s1", "assistant", 110, JSON.stringify({ agent: "build" }))
  host
    .query("INSERT INTO session_message VALUES (?, ?, ?, ?, ?)")
    .run("u1", "s1", "user", 120, JSON.stringify({ text: "12345" }))
  host
    .query("INSERT INTO session_message VALUES (?, ?, ?, ?, ?)")
    .run("sy1", "s1", "synthetic", 130, JSON.stringify({ text: "<background-result kind=\"subagent\">ok" }))
  host
    .query("INSERT INTO session_message VALUES (?, ?, ?, ?, ?)")
    .run("old", "s2", "user", 500, JSON.stringify({ text: "copied from parent" }))
  host
    .query("INSERT INTO session_message VALUES (?, ?, ?, ?, ?)")
    .run("u2", "s2", "user", 1200, JSON.stringify({ text: "fresh" }))
  host
    .query("INSERT INTO session_part VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run("a1", "s1", 0, "tool", "c1", 140, JSON.stringify({ name: "shell", state: { content: [{ type: "text", text: "0123456789" }] } }))
  host.close()
}

describe("host database backfill", () => {
  test("imports only agent, sizes and tool names, and that replay is idempotent", () => {
    const directory = mkdtempSync(join(tmpdir(), "usage-insights-host-"))
    const hostPath = join(directory, "opencode.db")
    try {
      makeHost(hostPath)
      const db = openStatsDb(":memory:")
      upsertSession(db, { sessionID: "s1", startedAt: 100 })
      upsertSession(db, { sessionID: "s2", parentID: "s1", startedAt: 1000 })
      recordStep(db, { messageID: "a1", sessionID: "s1", createdAt: 110 })
      recordStep(db, { messageID: "a2", sessionID: "s2", createdAt: 1200 })
      recordPrompt(db, { sessionID: "s1", messageID: "u1", createdAt: 120 })
      const result = backfillFromHost(db, hostPath)
      expect(result.agentSteps).toBe(1)
      expect(result.prompts).toBe(3)
      expect(result.contextItems).toBe(1)
      const steps = db.query("SELECT message_id, agent FROM steps ORDER BY message_id").all() as {
        message_id: string
        agent: string | null
      }[]
      expect(steps).toEqual([
        { message_id: "a1", agent: "build" },
        { message_id: "a2", agent: null },
      ])
      const prompts = db
        .query("SELECT message_id, size_chars, kind FROM prompts ORDER BY message_id")
        .all() as { message_id: string; size_chars: number; kind: string }[]
      expect(prompts).toEqual([
        { message_id: "sy1", size_chars: 37, kind: "subagent" },
        { message_id: "u1", size_chars: 5, kind: "prompt" },
        { message_id: "u2", size_chars: 5, kind: "prompt" },
      ])
      // The copied message of the fork (before its creation time) was skipped.
      expect(prompts.some((row) => row.message_id === "old")).toBe(false)
      const items = db.query("SELECT id, name, size_chars FROM context_items").all() as {
        id: string
        name: string
        size_chars: number
      }[]
      expect(items).toEqual([{ id: "tool:s1:c1", name: "shell", size_chars: 10 }])

      // Replaying does not duplicate rows.
      backfillFromHost(db, hostPath)
      expect((db.query("SELECT COUNT(*) AS n FROM context_items").get() as { n: number }).n).toBe(1)
      expect((db.query("SELECT COUNT(*) AS n FROM prompts").get() as { n: number }).n).toBe(3)
      db.close()
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  test("reports a changed host schema instead of guessing", () => {
    const directory = mkdtempSync(join(tmpdir(), "usage-insights-host-"))
    const hostPath = join(directory, "opencode.db")
    try {
      const host = new Database(hostPath, { create: true })
      host.exec("CREATE TABLE session_v2 (id TEXT)")
      host.close()
      const db = openStatsDb(":memory:")
      expect(() => backfillFromHost(db, hostPath)).toThrow("schema changed")
      db.close()
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })
})

describe("host database path resolution", () => {
  const io = (files: string[]) => ({
    exists: (path: string) => files.includes(path),
    newest: (dir: string) => files.filter((file) => file.startsWith(dir)).sort().pop() ?? null,
  })

  test("uses the OS data directory and OPENCODE_DB override", () => {
    expect(hostDataDir({ XDG_DATA_HOME: "/data" }, "linux", "/home/u")).toBe("/data/opencode")
    expect(hostDataDir({}, "linux", "/home/u")).toBe("/home/u/.local/share/opencode")
    expect(hostDataDir({}, "darwin", "/Users/u")).toBe("/Users/u/Library/Application Support/opencode")
    expect(hostDataDir({ LOCALAPPDATA: "C:/Local" }, "win32", "C:/Users/u")).toBe("C:/Local/opencode")
    const linuxFiles = ["/data/opencode/opencode.db"]
    expect(resolveHostDbPath({ XDG_DATA_HOME: "/data" }, "linux", io(linuxFiles), "/home/u")).toBe("/data/opencode/opencode.db")
    expect(
      resolveHostDbPath({ XDG_DATA_HOME: "/data", OPENCODE_DB: "other.db" }, "linux", io(["/data/opencode/other.db"]), "/home/u"),
    ).toBe("/data/opencode/other.db")
    expect(
      resolveHostDbPath({ XDG_DATA_HOME: "/data", OPENCODE_DB: "missing.db" }, "linux", io([]), "/home/u"),
    ).toBeUndefined()
    expect(resolveHostDbPath({}, "linux", io([]), "/home/u")).toBeUndefined()
  })
})
