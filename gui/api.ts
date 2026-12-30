/**
 * GUI-side RPC and host HTTP adapters.
 *
 * The Desktop GUI has no `@opencode/client`; it reaches the plugin server over
 * `Server.RpcAsync` and the host's documented HTTP routes through
 * `Server.RequestAsync`. Pure contracts live in `./lib/contracts`.
 */
import { debugContract, settingsContract, usageContract } from "./lib/contracts"
import type {
  BackfillInput,
  DebugInfo,
  FiltersOutput,
  HostBackfillOutput,
  PanelInput,
  PanelOutput,
  PruneInput,
  SessionTotalsInput,
  SessionTotalsOutput,
  SessionInsightsInput,
  SessionInsightsOutput,
  VacuumInput,
  VacuumOutput,
  WipeInput,
} from "./lib/contracts"
import type { BackfillResult, PruneResult, WipeResult } from "./lib/types"
import type { PriceFn, PriceTable } from "./lib/pricing"
import { costOf, priceTable } from "./lib/pricing"
import type { RuntimeMessage } from "./lib/line"
import type { QuotaFetch } from "./lib/quota"
import { normalizeQuota } from "./lib/quota"
import type { FixedContextMeasurement, FixedContextSample, FixedContextSkillEntry } from "./lib/fixed-context"
import { CONTEXT_TOP_ITEMS } from "./lib/fixed-context"
import { fixedContextOfSample, fixedContextUsageOf, normalizeSkills } from "./lib/fixed-context"
import type { UsageSettingsEnvelope, UsageSettingsPatch } from "./lib/settings"
import { sanitizeSettingsEnvelope } from "./lib/settings"
import { errorMessage } from "./lib/text"

export type RpcOptions = Pick<ServerRequestOptions, "server" | "directory" | "timeout">

function bodyError(body: unknown): string | undefined {
  if (body === null || typeof body !== "object") return undefined
  const record = body as Record<string, unknown>
  for (const key of ["error", "message"]) {
    const value = record[key]
    if (typeof value === "string" && value !== "") return value
    if (value !== null && typeof value === "object" && "message" in value) {
      const message = (value as { message?: unknown }).message
      if (typeof message === "string" && message !== "") return message
    }
  }
  return undefined
}

function unwrapRpcOutput<T>(response: ServerResponse): T {
  if (!response.ok) {
    throw new Error(response.error ?? bodyError(response.json) ?? `request failed (${response.status})`)
  }
  const body = response.json as unknown
  if (body !== null && typeof body === "object") {
    const record = body as Record<string, unknown>
    if ("output" in record) return record.output as T
    const data = record.data
    if (data !== null && typeof data === "object" && "output" in (data as Record<string, unknown>)) {
      return (data as Record<string, unknown>).output as T
    }
    const keys = Object.keys(record)
    if (keys.length <= 2 && keys.every((key) => key === "ok" || key === "data") && data !== undefined) {
      return data as T
    }
  }
  return body as T
}

export async function rpcCall<T>(
  server: ServerService,
  rpcId: string,
  method: string,
  input: unknown,
  options?: RpcOptions,
): Promise<T> {
  const response = await server.RpcAsync(rpcId, method, input, options)
  return unwrapRpcOutput<T>(response)
}

export async function httpJson<T>(
  server: ServerService,
  method: HttpMethod,
  path: string,
  options?: RpcOptions,
): Promise<T> {
  const response = await server.RequestAsync(method, path, undefined, options)
  if (!response.ok) {
    throw new Error(response.error ?? bodyError(response.json) ?? `request failed (${response.status})`)
  }
  if (response.json !== undefined) return response.json as T
  if (response.text !== "") {
    try {
      return JSON.parse(response.text) as T
    } catch {
      return response.text as T
    }
  }
  return undefined as T
}

export function rpcEventPayload<T>(event: ServerEvent | undefined): T | undefined {
  let value: unknown = event?.data
  for (let depth = 0; depth < 5; depth += 1) {
    if (value === null || value === undefined || typeof value !== "object") return undefined
    const record = value as Record<string, unknown>
    if ("output" in record) {
      value = record.output
      continue
    }
    if ("data" in record && record.data !== undefined && record.data !== null) {
      value = record.data
      continue
    }
    return value as T
  }
  return value as T
}

export function apiUsage(server: ServerService) {
  const id = usageContract.id
  return {
    panel(input: PanelInput, options?: RpcOptions): Promise<PanelOutput> {
      return rpcCall<PanelOutput>(server, id, "panel", input, options)
    },
    sessionInsights(input: SessionInsightsInput, options?: RpcOptions): Promise<SessionInsightsOutput> {
      return rpcCall<SessionInsightsOutput>(server, id, "sessionInsights", input, options)
    },
    sessionTotals(input: SessionTotalsInput, options?: RpcOptions): Promise<SessionTotalsOutput> {
      return rpcCall<SessionTotalsOutput>(server, id, "sessionTotals", input, options)
    },
    filters(options?: RpcOptions): Promise<FiltersOutput> {
      return rpcCall<FiltersOutput>(server, id, "filters", {}, options)
    },
    dbInfo(options?: RpcOptions): Promise<PanelOutput["database"]> {
      return rpcCall<PanelOutput["database"]>(server, id, "dbInfo", {}, options)
    },
    prune(input: PruneInput, options?: RpcOptions): Promise<PruneResult> {
      return rpcCall<PruneResult>(server, id, "prune", input, options)
    },
    wipe(input: WipeInput, options?: RpcOptions): Promise<WipeResult> {
      return rpcCall<WipeResult>(server, id, "wipe", input, options)
    },
    vacuum(input: VacuumInput, options?: RpcOptions): Promise<VacuumOutput> {
      return rpcCall<VacuumOutput>(server, id, "vacuum", input, options)
    },
    backfill(input: BackfillInput, options?: RpcOptions): Promise<BackfillResult> {
      return rpcCall<BackfillResult>(server, id, "backfill", input, options)
    },
    backfillHost(input: { confirm: true }, options?: RpcOptions): Promise<HostBackfillOutput> {
      return rpcCall<HostBackfillOutput>(server, id, "backfillHost", input, options)
    },
    onRecorded(callback: () => void, options?: Pick<ServerRequestOptions, "server">): Connection {
      return server.OnEvent(`rpc.${id}.recorded`, options).Connect(() => callback())
    },
  }
}

export function apiSettings(server: ServerService) {
  const id = settingsContract.id
  return {
    get(options?: RpcOptions): Promise<UsageSettingsEnvelope> {
      return rpcCall<UsageSettingsEnvelope>(server, id, "get", {}, options).then(sanitizeSettingsEnvelope)
    },
    set(patch: UsageSettingsPatch, options?: RpcOptions): Promise<UsageSettingsEnvelope> {
      return rpcCall<UsageSettingsEnvelope>(server, id, "set", { patch }, options).then(sanitizeSettingsEnvelope)
    },
    reset(options?: RpcOptions): Promise<UsageSettingsEnvelope> {
      return rpcCall<UsageSettingsEnvelope>(server, id, "reset", {}, options).then(sanitizeSettingsEnvelope)
    },
    version(options?: RpcOptions): Promise<{ version: string }> {
      return rpcCall<{ version: string }>(server, id, "version", {}, options)
    },
    onUpdated(callback: (envelope: UsageSettingsEnvelope) => void, options?: Pick<ServerRequestOptions, "server">): Connection {
      return server.OnEvent(`rpc.${id}.updated`, options).Connect((event) => {
        const payload = rpcEventPayload<unknown>(event)
        if (payload === undefined) return
        try {
          callback(sanitizeSettingsEnvelope(payload))
        } catch {
          // A malformed event must not take down the settings page.
        }
      })
    },
  }
}

export function apiDebug(server: ServerService) {
  const id = debugContract.id
  return {
    info(options?: RpcOptions): Promise<DebugInfo> {
      return rpcCall<DebugInfo>(server, id, "info", {}, options)
    },
    write(level: "debug" | "warn" | "error", message: string, details?: string, options?: RpcOptions): Promise<unknown> {
      return rpcCall<unknown>(server, id, "write", { level, message, ...(details !== undefined ? { details } : {}) }, options)
    },
    clear(options?: RpcOptions): Promise<unknown> {
      return rpcCall<unknown>(server, id, "clear", {}, options)
    },
  }
}

function payloadData(raw: unknown): unknown {
  if (raw !== null && typeof raw === "object" && "data" in (raw as Record<string, unknown>)) {
    return (raw as Record<string, unknown>).data
  }
  return raw
}

/** Read and normalise the host's OpenCode Go meters for one workspace. */
export async function fetchGoQuotaGui(server: ServerService, directory?: string, options?: RpcOptions): Promise<QuotaFetch> {
  const raw = await httpJson<unknown>(server, "GET", "/api/experimental/usage/limits", {
    ...options,
    ...(directory !== undefined && directory !== "" ? { directory } : {}),
  })
  return normalizeQuota(payloadData(raw), Date.now())
}

function asList(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw
  if (raw !== null && typeof raw === "object") {
    const record = raw as Record<string, unknown>
    if (Array.isArray(record.data)) return record.data
    if (Array.isArray(record.items)) return record.items
    const data = record.data
    if (data !== null && typeof data === "object" && Array.isArray((data as Record<string, unknown>).items)) {
      return (data as Record<string, unknown>).items as unknown[]
    }
  }
  return []
}

/** Last messages of a session, normalised to the structural RuntimeMessage shape. */
export async function fetchSessionMessagesGui(
  server: ServerService,
  sessionID: string,
  options?: RpcOptions,
): Promise<RuntimeMessage[]> {
  const path = `/api/session/${encodeURIComponent(sessionID)}/message?limit=8&order=desc`
  // The host message-list route scopes by session id, not by location.
  const raw = await httpJson<unknown>(server, "GET", path, {
    ...(options?.server !== undefined ? { server: options.server } : {}),
    ...(options?.timeout !== undefined ? { timeout: options.timeout } : {}),
  })
  const messages = asList(raw).filter((entry): entry is Record<string, unknown> => entry !== null && typeof entry === "object")
  messages.sort((left, right) => {
    const l = (left.time as { created?: number } | undefined)?.created ?? 0
    const r = (right.time as { created?: number } | undefined)?.created ?? 0
    return l - r
  })
  return messages as unknown as RuntimeMessage[]
}

/** Build the catalog price table from the host's model catalog. */
export async function fetchPriceTableGui(server: ServerService, directory?: string, options?: RpcOptions): Promise<PriceTable> {
  const raw = await httpJson<unknown>(server, "GET", "/api/model", {
    ...options,
    ...(directory !== undefined && directory !== "" ? { directory } : {}),
  })
  const list = asList(raw)
  // An empty catalog is not a price table: keep the previous one and retry
  // later instead of caching an empty map that never resolves until a catalog
  // event. This also guards an unexpected response shape.
  if (list.length === 0) throw new Error("the model catalog is empty")
  return priceTable(list as never)
}

const SKILLS_TTL_MS = 5 * 60 * 1000
const skillsCache = new Map<string, { at: number; list: FixedContextSkillEntry[] }>()

async function skillsFor(server: ServerService, directory: string, options?: RpcOptions): Promise<FixedContextSkillEntry[]> {
  const key = `${options?.server ?? ""}|${directory}`
  const cached = skillsCache.get(key)
  if (cached !== undefined && Date.now() - cached.at < SKILLS_TTL_MS) return cached.list
  try {
    const raw = await httpJson<unknown>(server, "GET", "/api/skill", {
      ...(options?.server !== undefined ? { server: options.server } : {}),
      ...(directory !== "" ? { directory } : {}),
      timeout: options?.timeout ?? 15,
    })
    const list = normalizeSkills(raw)
    skillsCache.set(key, { at: Date.now(), list })
    return list
  } catch {
    return []
  }
}

export type FixedContextResult = {
  measurements: FixedContextMeasurement[]
  sessionMeasurement?: FixedContextMeasurement | undefined
  unavailable: boolean
  error?: string | undefined
}

/**
 * Measure the fixed context of sampled sessions through the host's context
 * usage route. The measurement stays in GUI memory; no prompt or file content
 * is sent to the plugin server.
 */
export async function measureFixedContextGui(
  server: ServerService,
  samples: readonly FixedContextSample[],
  sessionSample: FixedContextSample | undefined,
  options?: RpcOptions,
): Promise<FixedContextResult> {
  if (samples.length === 0 && sessionSample === undefined) return { measurements: [], unavailable: false }
  const keyOf = (sample: FixedContextSample): string => `${sample.agent}|${sample.directory}|${sample.sessionID}`
  const targets = new Map<string, FixedContextSample>()
  for (const sample of samples) targets.set(keyOf(sample), sample)
  if (sessionSample !== undefined) targets.set(keyOf(sessionSample), sessionSample)
  const sessionKey = sessionSample === undefined ? undefined : keyOf(sessionSample)
  const measured = new Map<string, FixedContextMeasurement>()
  const errors: string[] = []
  await Promise.all(
    [...targets.entries()].map(async ([key, sample]) => {
      try {
        const raw = await httpJson<unknown>(
          server,
          "GET",
          `/api/experimental/session/${encodeURIComponent(sample.sessionID)}/context/usage?topItems=${CONTEXT_TOP_ITEMS}&includeText=false`,
          {
            ...(options?.server !== undefined ? { server: options.server } : {}),
            timeout: options?.timeout ?? 15,
          },
        )
        const usage = fixedContextUsageOf(raw)
        if (usage === undefined) {
          errors.push("unexpected context response")
          return
        }
        const skills = await skillsFor(server, sample.directory, options)
        measured.set(key, fixedContextOfSample(sample, usage, skills))
      } catch (cause) {
        errors.push(errorMessage(cause))
      }
    }),
  )
  const measurements: FixedContextMeasurement[] = []
  const seen = new Set<string>()
  for (const sample of samples) {
    const key = keyOf(sample)
    if (seen.has(key)) continue
    seen.add(key)
    const measurement = measured.get(key)
    if (measurement !== undefined) measurements.push(measurement)
  }
  const sessionMeasurement = sessionKey === undefined ? undefined : measured.get(sessionKey)
  const error = errors[0]
  const unavailable =
    measurements.length === 0 &&
    sessionMeasurement === undefined &&
    errors.length > 0 &&
    errors.every((entry) => /\b(404|405|not found|not supported|unsupported)\b/i.test(entry))
  return {
    measurements,
    ...(sessionMeasurement !== undefined ? { sessionMeasurement } : {}),
    unavailable,
    ...(error !== undefined && !unavailable ? { error } : {}),
  }
}

export function priceFnFromTable(table: PriceTable): PriceFn {
  return (ref, tokens) => costOf(table, ref, tokens)
}
