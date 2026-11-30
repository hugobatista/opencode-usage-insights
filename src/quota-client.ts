import type { OpenCodeClient } from "@opencode/client"
import type { GoMeter, GoQuota, QuotaFetch } from "./quota"

/**
 * Reads the host's usage-limits endpoint. The plugin never talks to the
 * Console and never sees the API key: OpenCode itself resolves the Go
 * subscription from the stored Console session and exposes the meters here.
 */

export type QuotaLocation = {
  directory?: string | undefined
}

type MeterLike = {
  percent?: unknown
  limited?: unknown
  resetsAt?: unknown
}

type QuotaDataLike = {
  workspace?: {
    id?: unknown
    name?: unknown
    usageURL?: unknown
  } | null | undefined
  go?: {
    rolling?: MeterLike | undefined
    weekly?: MeterLike | undefined
    monthly?: MeterLike | undefined
  } | null | undefined
} | null

type UsageLimitsCall = (
  input?: { location?: { directory?: string } } | undefined,
  options?: { signal?: AbortSignal } | undefined,
) => Promise<unknown>

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value)
}

function meterOf(value: MeterLike | undefined): GoMeter | undefined {
  if (value === undefined || !finite(value.percent) || !finite(value.resetsAt)) return undefined
  return {
    percent: Math.min(100, Math.max(0, Math.round(value.percent))),
    limited: value.limited === true,
    resetsAt: value.resetsAt,
  }
}

function workspaceOf(value: QuotaDataLike): GoQuota["workspace"] {
  const workspace = value?.workspace
  if (workspace === undefined || workspace === null || typeof workspace.id !== "string" || workspace.id === "") return undefined
  return {
    id: workspace.id,
    ...(typeof workspace.name === "string" && workspace.name !== "" ? { name: workspace.name } : {}),
    ...(typeof workspace.usageURL === "string" && workspace.usageURL !== "" ? { usageURL: workspace.usageURL } : {}),
  }
}

/** Validate and normalize the endpoint payload; exported for tests. */
export function normalizeQuota(data: unknown, now = Date.now()): QuotaFetch {
  if (data === null || data === undefined) return { kind: "none", reason: "console" }
  const value = data as QuotaDataLike
  const go = value?.go
  if (go === undefined || go === null) return { kind: "none", reason: "subscription" }
  const rolling = meterOf(go.rolling)
  const weekly = meterOf(go.weekly)
  const monthly = meterOf(go.monthly)
  // The schema promises all three meters. A partial payload is not a Go
  // subscription this plugin can describe safely.
  if (rolling === undefined || weekly === undefined || monthly === undefined) {
    return { kind: "none", reason: "subscription" }
  }
  const workspace = workspaceOf(value)
  return {
    kind: "ok",
    quota: {
      ...(workspace !== undefined ? { workspace } : {}),
      rolling,
      weekly,
      monthly,
      observedAt: now,
    },
  }
}

export async function fetchGoQuota(
  client: OpenCodeClient,
  location?: QuotaLocation | undefined,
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
