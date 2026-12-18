import type { OpenCodeClient } from "@opencode/client"
import { normalizeQuota, type QuotaFetch } from "../gui/lib/quota"

export { normalizeQuota } from "../gui/lib/quota"
export type { QuotaLocation } from "../gui/lib/quota"

/**
 * Host-bound Go allowance read for the TUI. The pure normalisation lives in
 * `gui/lib/quota.ts` and is shared with the Desktop GUI.
 */

type UsageLimitsCall = (
  input?: { location?: { directory?: string } } | undefined,
  options?: { signal?: AbortSignal } | undefined,
) => Promise<unknown>

export async function fetchGoQuota(
  client: OpenCodeClient,
  location?: { directory?: string | undefined } | undefined,
  signal?: AbortSignal | undefined,
): Promise<QuotaFetch> {
  const usage = (
    client as unknown as {
      experimental?: {
        usage?: {
          limits?: UsageLimitsCall
        }
      }
    }
  ).experimental?.usage
  if (typeof usage?.limits !== "function") {
    throw new Error("this OpenCode build does not expose Go usage limits")
  }
  const payload = await usage.limits(
    location?.directory !== undefined ? { location: { directory: location.directory } } : undefined,
    signal !== undefined ? { signal } : undefined,
  )
  const data = (payload as { data?: unknown } | null | undefined)?.data
  return normalizeQuota(data, Date.now())
}
