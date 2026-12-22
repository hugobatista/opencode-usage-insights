import { describe, expect, test } from "bun:test"
import type { OpenCodeClient } from "@opencode/client"
import { createSettingsSync } from "../tui/settings-client"
import {
  defaultSettingsEnvelope,
  mergeUsageSettings,
  type UsageSettingsEnvelope,
  type UsageSettingsPatch,
} from "../gui/lib/settings"

type EventHandler = (event: { data?: unknown }) => void

function fakeClient() {
  let envelope: UsageSettingsEnvelope = defaultSettingsEnvelope()
  let handler: EventHandler | undefined
  const calls: Array<{ method: string; input?: unknown }> = []
  const optionCalls: Array<{ method: string; options: unknown }> = []
  const rpc = {
    get: async (_input?: unknown, options?: unknown) => {
      calls.push({ method: "get" })
      optionCalls.push({ method: "get", options })
      return envelope
    },
    set: async (input: { patch: UsageSettingsPatch }, options?: unknown) => {
      calls.push({ method: "set", input })
      optionCalls.push({ method: "set", options })
      envelope = { ...envelope, settings: mergeUsageSettings(envelope.settings, input.patch) }
      return envelope
    },
    reset: async (_input?: unknown, options?: unknown) => {
      calls.push({ method: "reset" })
      optionCalls.push({ method: "reset", options })
      envelope = { ...envelope, settings: defaultSettingsEnvelope().settings }
      return envelope
    },
    events: {
      on: (_name: string, next: EventHandler) => {
        handler = next
        return () => {
          handler = undefined
        }
      },
    },
  }
  const client = {
    rpc: () => rpc,
  } as unknown as OpenCodeClient
  return {
    client,
    calls,
    optionCalls,
    emit: (next: UsageSettingsEnvelope) => handler?.({ data: next }),
    subscribed: () => handler !== undefined,
  }
}

async function settle(): Promise<void> {
  await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 0))
  await Promise.resolve()
}

describe("the shared settings client", () => {
  test("connect loads the server value and subscribes to updates", async () => {
    const server = fakeClient()
    const received: UsageSettingsEnvelope[] = []
    const sync = createSettingsSync({ client: () => server.client, set: (next) => received.push(next) })
    sync.connect()
    await settle()

    expect(server.calls.map((call) => call.method)).toEqual(["get"])
    expect(received.at(-1)?.settings.panel).toBe(true)
    expect(server.subscribed()).toBe(true)

    server.emit({ ...defaultSettingsEnvelope(), settings: mergeUsageSettings(defaultSettingsEnvelope().settings, { panel: false }) })
    expect(received.at(-1)?.settings.panel).toBe(false)
    sync.stop()
    expect(server.subscribed()).toBe(false)
  })

  test("an update sends only the patch and accepts the canonical response", async () => {
    const server = fakeClient()
    const received: UsageSettingsEnvelope[] = []
    const sync = createSettingsSync({ client: () => server.client, set: (next) => received.push(next) })
    sync.connect()
    await settle()

    await sync.update({ pricing: false, labels: { turn: "step" } })
    expect(server.calls.at(-1)).toEqual({ method: "set", input: { patch: { pricing: false, labels: { turn: "step" } } } })
    expect(received.at(-1)?.settings.pricing).toBe(false)
    expect(received.at(-1)?.settings.labels.turn).toBe("step")
  })

  test("canApply suppresses a load and acceptEvent suppresses an event independently", async () => {
    const server = fakeClient()
    const received: UsageSettingsEnvelope[] = []
    let allow = false
    const sync = createSettingsSync({
      client: () => server.client,
      set: (next) => received.push(next),
      canApply: () => allow,
      acceptEvent: (_next) => false,
    })
    sync.connect()
    await settle()
    expect(received).toHaveLength(0)

    allow = true
    server.emit(defaultSettingsEnvelope())
    expect(received).toHaveLength(0)
    await sync.refresh()
    expect(received).toHaveLength(1)
  })

  test("reset replaces the stored value with the defaults", async () => {
    const server = fakeClient()
    const received: UsageSettingsEnvelope[] = []
    const sync = createSettingsSync({ client: () => server.client, set: (next) => received.push(next) })
    sync.connect()
    await settle()
    await sync.update({ pricing: false })
    await sync.reset()
    expect(received.at(-1)?.settings.pricing).toBe(true)
  })

  test("a failed update reports the message and refreshes the server value", async () => {
    const server = fakeClient()
    const errors: string[] = []
    const received: UsageSettingsEnvelope[] = []
    const sync = createSettingsSync({
      client: () => server.client,
      set: (next) => received.push(next),
      onSaveError: (message) => errors.push(message),
    })
    sync.connect()
    await settle()
    const original = server.client.rpc
    server.client.rpc = () => ({
      ...{
        get: async () => defaultSettingsEnvelope(),
        events: { on: () => () => {} },
      },
      set: async () => {
        throw new Error("write failed")
      },
      reset: async () => defaultSettingsEnvelope(),
    }) as never
    await sync.update({ pricing: false })
    expect(errors).toEqual(["write failed"])
    // The refresh that follows the failure restores the server's actual value.
    expect(received.at(-1)?.settings.pricing).toBe(true)
    server.client.rpc = original
  })

  test("a load failure is reported and does not throw", async () => {
    const errors: string[] = []
    const client = {
      rpc: () => ({
        get: async () => {
          throw new Error("unavailable")
        },
        set: async () => defaultSettingsEnvelope(),
        reset: async () => defaultSettingsEnvelope(),
        events: { on: () => () => {} },
      }),
    } as unknown as OpenCodeClient
    const sync = createSettingsSync({ client: () => client, set: () => {}, onLoadError: (message) => errors.push(message) })
    sync.connect()
    await settle()
    expect(errors).toEqual(["unavailable"])
  })

  test("passes the active location on get, set and reset", async () => {
    const server = fakeClient()
    const sync = createSettingsSync({
      client: () => server.client,
      location: () => ({ directory: "/workspace" }),
      set: () => {},
    })
    sync.connect()
    await settle()
    await sync.update({ pricing: false })
    await sync.reset()
    expect(server.optionCalls.map((call) => call.method)).toEqual(["get", "set", "reset"])
    for (const call of server.optionCalls) {
      expect(call.options).toEqual({ location: { directory: "/workspace" } })
    }
  })

  test("plain object rejections reach error callbacks as messages", async () => {
    const loadErrors: string[] = []
    const saveErrors: string[] = []
    let getCalls = 0
    const client = {
      rpc: () => ({
        get: async () => {
          getCalls += 1
          if (getCalls === 1) throw { type: "rpc", message: "settings unavailable" }
          return defaultSettingsEnvelope()
        },
        set: async () => {
          throw { type: "rpc", message: "write failed" }
        },
        reset: async () => defaultSettingsEnvelope(),
        events: { on: () => () => {} },
      }),
    } as unknown as OpenCodeClient
    const sync = createSettingsSync({
      client: () => client,
      set: () => {},
      onLoadError: (message) => loadErrors.push(message),
      onSaveError: (message) => saveErrors.push(message),
    })
    sync.connect()
    await settle()
    await sync.update({ pricing: false })
    expect(loadErrors).toEqual(["settings unavailable"])
    expect(saveErrors).toEqual(["write failed"])
  })

  test("a missing rpc client degrades to defaults and reports it", async () => {
    const errors: string[] = []
    const client = {
      rpc: () => {
        throw new Error("not registered")
      },
    } as unknown as OpenCodeClient
    const sync = createSettingsSync({ client: () => client, set: () => {}, onLoadError: (message) => errors.push(message) })
    expect(() => sync.connect()).not.toThrow()
    await settle()
    expect(errors).toEqual(["the settings service is unavailable"])
  })
})
