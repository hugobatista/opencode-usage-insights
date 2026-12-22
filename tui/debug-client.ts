import type { OpenCodeClient } from "@opencode/client"
import { UsageInsightsDebugRpc } from "./bindings"
import type { UsageLocation } from "./rpc-client"
import type { DebugInfo } from "../gui/lib/contracts"
import { errorMessage, formatBytes } from "../gui/lib/text"

export { formatBytes } from "../gui/lib/text"

export type DebugDetails = Record<string, unknown>

/**
 * Client-side half of the debug system: every surface reports to the server,
 * which owns the log file. A debug write is fire-and-forget; warn and error
 * also reach the local console so a developer sees them immediately.
 */
export type { DebugInfo } from "../gui/lib/contracts"

export type DebugClient = {
  debug(enabled: boolean, message: string, details?: DebugDetails): void
  warn(message: string, details?: DebugDetails): void
  error(message: string, cause?: unknown): void
  info(): Promise<DebugInfo | undefined>
  clear(): Promise<void>
}

const PREFIX = "[usage-insights]"

function safeDetails(details: DebugDetails | undefined): string | undefined {
  if (details === undefined) return undefined
  try {
    return JSON.stringify(details)
  } catch {
    return "[unserializable details]"
  }
}

function callOptions(location?: () => UsageLocation | undefined) {
  const directory = location?.()?.directory
  return directory === undefined ? {} : { location: { directory } }
}

export function createDebugClient(
  client: () => OpenCodeClient,
  location?: () => UsageLocation | undefined,
): DebugClient {
  function rpc() {
    const value = client()
    if (typeof value.rpc !== "function") return undefined
    return value.rpc(UsageInsightsDebugRpc)
  }

  function send(level: "debug" | "warn" | "error", message: string, details?: DebugDetails): void {
    const target = rpc()
    if (target === undefined) return
    try {
      void target.write({ level, message, details: safeDetails(details) }, callOptions(location)).catch(() => {})
    } catch {
      // The debug channel is optional.
    }
  }

  return {
    debug(enabled, message, details) {
      if (enabled) send("debug", message, details)
    },
    warn(message, details) {
      console.warn(`${PREFIX} ${message}`, details ?? "")
      send("warn", message, details)
    },
    error(message, cause) {
      console.error(`${PREFIX} ${message}`, cause ?? "")
      send("error", message, { error: errorMessage(cause) })
    },
    async info() {
      const target = rpc()
      if (target === undefined) return undefined
      try {
        const result = (await target.info({}, callOptions(location))) as { path?: unknown; bytes?: unknown }
        return typeof result.path === "string" && typeof result.bytes === "number"
          ? { path: result.path, bytes: result.bytes }
          : undefined
      } catch {
        return undefined
      }
    },
    async clear() {
      const target = rpc()
      if (target === undefined) return
      try {
        await target.clear({}, callOptions(location))
      } catch {
        // Nothing to clear if the server is unreachable.
      }
    },
  }
}
