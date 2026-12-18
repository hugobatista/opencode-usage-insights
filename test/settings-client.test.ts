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
  const rpc = {
    get: async () => {
      calls.push({ method: "get" })
      return envelope
    },
    set: async (input: { patch: UsageSettingsPatch }) => {
      calls.push({ method: "set", input })
      envelope = { ...envelope, settings: mergeUsageSettings(envelope.settings, input.patch) }
      return envelope
    },
    reset: async () => {
      calls.push({ method: "reset" })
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
