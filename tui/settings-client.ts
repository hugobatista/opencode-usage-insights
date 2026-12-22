import type { OpenCodeClient } from "@opencode/client"
import { UsageInsightsSettings } from "./bindings"
import type { UsageLocation } from "./rpc-client"
import { errorMessage } from "../gui/lib/text"
import {
  sanitizeSettingsEnvelope,
  type UsageSettingsEnvelope,
  type UsageSettingsPatch,
} from "../gui/lib/settings"

/**
 * The settings plumbing shared by the TUI and the desktop app: connect to the
 * server's event stream, refresh on demand, send a partial update, reset, and
 * stop. The two surfaces differ only in when they call these methods and how
 * they show errors.
 */
export type SettingsSync = {
  connect(): void
  refresh(force?: boolean): Promise<void>
  update(patch: UsageSettingsPatch): Promise<void>
  reset(): Promise<void>
  stop(): void
}

export type SettingsSyncOptions = {
  /** Read the client where it is used: it changes after a server restart. */
  readonly client: () => OpenCodeClient
  /** Read the active location: TUI RPCs are location-scoped. */
  readonly location?: () => UsageLocation | undefined
  readonly set: (next: UsageSettingsEnvelope) => void
  /** Skip an incoming value while the caller has a local edit pending. */
  readonly canApply?: (next: UsageSettingsEnvelope) => boolean
  /** Replace the default event acceptance check. Return false to ignore. */
  readonly acceptEvent?: (next: UsageSettingsEnvelope) => boolean
  /** Load failures: fetch or event subscription. */
  readonly onLoadError?: (message: string) => void
  /** Save and reset failures. */
  readonly onSaveError?: (message: string) => void
}

function callOptions(options: SettingsSyncOptions) {
  const directory = options.location?.()?.directory
  return directory === undefined ? {} : { location: { directory } }
}

export function createSettingsSync(options: SettingsSyncOptions): SettingsSync {
  let stopEvents: (() => void) | undefined
  let stopped = false

  function rpc() {
    const client = options.client()
    if (typeof client.rpc !== "function") return undefined
    try {
      return client.rpc(UsageInsightsSettings)
    } catch {
      return undefined
    }
  }

  async function refresh(force = false): Promise<void> {
    const client = rpc()
    if (!client) {
      if (!stopped) options.onLoadError?.("the settings service is unavailable")
      return
    }
    try {
      const next = sanitizeSettingsEnvelope(await client.get({}, callOptions(options)))
      if (stopped) return
      if (!force && options.canApply && !options.canApply(next)) return
      options.set(next)
    } catch (cause) {
      if (!stopped) options.onLoadError?.(errorMessage(cause))
    }
  }

  function connect(): void {
    stopped = false
    stopEvents?.()
    stopEvents = undefined
    const client = rpc()
    if (client) {
      try {
        stopEvents = client.events.on("updated", (event) => {
          if (stopped) return
          try {
            const next = sanitizeSettingsEnvelope((event as { data?: unknown }).data)
            if (options.acceptEvent) {
              if (!options.acceptEvent(next)) return
            } else if (options.canApply && !options.canApply(next)) {
              return
            }
            if (!stopped) options.set(next)
          } catch (cause) {
            if (!stopped) options.onLoadError?.(errorMessage(cause))
          }
        })
      } catch (cause) {
        options.onLoadError?.(errorMessage(cause))
      }
    }
    void refresh()
  }

  async function update(patch: UsageSettingsPatch): Promise<void> {
    if (stopped) return
    const client = rpc()
    if (!client) {
      options.onSaveError?.("the settings service is unavailable")
      return
    }
    try {
      const saved = sanitizeSettingsEnvelope(await client.set({ patch }, callOptions(options)))
      if (!stopped) options.set(saved)
    } catch (cause) {
      if (stopped) return
      options.onSaveError?.(errorMessage(cause))
      await refresh(true)
    }
  }

  async function reset(): Promise<void> {
    if (stopped) return
    const client = rpc()
    if (!client) {
      options.onSaveError?.("the settings service is unavailable")
      return
    }
    try {
      const saved = sanitizeSettingsEnvelope(await client.reset({}, callOptions(options)))
      if (!stopped) options.set(saved)
    } catch (cause) {
      if (stopped) return
      options.onSaveError?.(errorMessage(cause))
      await refresh(true)
    }
  }

  return {
    connect,
    refresh,
    update,
    reset,
    stop: () => {
      stopped = true
      stopEvents?.()
      stopEvents = undefined
    },
  }
}
