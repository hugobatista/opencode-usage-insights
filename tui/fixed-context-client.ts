import type { OpenCodeClient } from "@opencode/client"
import {
  CONTEXT_TOP_ITEMS,
  normalizeSkills,
  fixedContextOfSample,
  fixedContextUsageOf,
  type FixedContextMeasurement,
  type FixedContextSample,
  type FixedContextSkillEntry,
  type FixedContextUsage,
} from "../gui/lib/fixed-context"

/**
 * Client-side bridge to OpenCode's experimental context measurement and skill
 * catalog. Shared by the TUI and the Desktop. The measurement stays in client
 * memory and never sends labels, paths or content to the server.
 */

export type FixedContextResult = {
  measurements: FixedContextMeasurement[]
  sessionMeasurement?: FixedContextMeasurement | undefined
  unavailable: boolean
  error?: string | undefined
}

type ContextUsageCall = (input: { sessionID: string; topItems?: number; includeText?: boolean }, options?: { signal?: AbortSignal }) => Promise<unknown>
type SkillListCall = (input?: { location?: { directory?: string } }, options?: { signal?: AbortSignal }) => Promise<unknown>

const CALL_TIMEOUT_MS = 15_000
const SKILLS_TTL_MS = 5 * 60 * 1000

function messageOf(error: unknown): string {
  if (error instanceof Error && error.message !== "") return error.message
  if (error !== null && typeof error === "object" && "message" in error) return String((error as { message: unknown }).message)
  return "measurement failed"
}

async function withTimeout<T>(run: (signal: AbortSignal) => Promise<T>, signal: AbortSignal | undefined, ms: number): Promise<T> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error("timeout")), ms)
  const abort = (): void => controller.abort(signal?.reason)
  if (signal !== undefined) {
    if (signal.aborted) controller.abort(signal.reason)
    else signal.addEventListener("abort", abort, { once: true })
  }
  try {
    return await run(controller.signal)
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener("abort", abort)
  }
}

export type FixedContextClient = {
  measure(
    samples: readonly FixedContextSample[],
    sessionSample?: FixedContextSample | undefined,
    signal?: AbortSignal,
  ): Promise<FixedContextResult>
}

export function createFixedContextClient(client: OpenCodeClient): FixedContextClient {
  const skillsCache = new Map<string, { at: number; list: FixedContextSkillEntry[] }>()

  function contextUsage(): { owner: object; call: ContextUsageCall } | undefined {
    const session = (
      client as unknown as {
        experimental?: { session?: { contextUsage?: ContextUsageCall } | undefined } | undefined
      }
    ).experimental?.session
    if (session === undefined || typeof session.contextUsage !== "function") return undefined
    return { owner: session, call: session.contextUsage }
  }

  function skillList(): { owner: object; call: SkillListCall } | undefined {
    const skill = (client as unknown as { skill?: { list?: SkillListCall } | undefined }).skill
    if (skill === undefined || typeof skill.list !== "function") return undefined
    return { owner: skill, call: skill.list }
  }

  async function skillsFor(directory: string, signal?: AbortSignal): Promise<FixedContextSkillEntry[]> {
    const cached = skillsCache.get(directory)
    if (cached !== undefined && Date.now() - cached.at < SKILLS_TTL_MS) return cached.list
    const listing = skillList()
    if (listing === undefined) return []
    try {
      const raw = await withTimeout(
        (inner) =>
          listing.call.call(
            listing.owner,
            directory === "" ? undefined : { location: { directory } },
            { signal: inner },
          ),
        signal,
        CALL_TIMEOUT_MS,
      )
      const list = normalizeSkills(raw)
      skillsCache.set(directory, { at: Date.now(), list })
      return list
    } catch {
      return []
    }
  }

  async function measure(
    samples: readonly FixedContextSample[],
    sessionSample?: FixedContextSample | undefined,
    signal?: AbortSignal,
  ): Promise<FixedContextResult> {
    const usageCall = contextUsage()
    if (usageCall === undefined) return { measurements: [], unavailable: true }
    if (samples.length === 0 && sessionSample === undefined) return { measurements: [], unavailable: false }
    const keyOf = (sample: FixedContextSample): string => `${sample.agent}|${sample.directory}|${sample.sessionID}`
    const targets = new Map<string, FixedContextSample>()
    for (const sample of samples) targets.set(keyOf(sample), sample)
    if (sessionSample !== undefined) targets.set(keyOf(sessionSample), sessionSample)
    const sessionKey = sessionSample === undefined ? undefined : keyOf(sessionSample)
    const measured = new Map<string, FixedContextMeasurement>()
    const results = await Promise.all(
      [...targets.entries()].map(async ([key, sample]) => {
        try {
          const raw = await withTimeout(
            (inner) =>
              usageCall.call.call(
                usageCall.owner,
                { sessionID: sample.sessionID, topItems: CONTEXT_TOP_ITEMS, includeText: false },
                { signal: inner },
              ),
            signal,
            CALL_TIMEOUT_MS,
          )
          const usage: FixedContextUsage | undefined = fixedContextUsageOf(raw)
          if (usage === undefined) return { key, error: "unexpected context response" as const }
          const skills = await skillsFor(sample.directory, signal)
          return { key, measurement: fixedContextOfSample(sample, usage, skills) }
        } catch (error) {
          return { key, error: messageOf(error) }
        }
      }),
    )
    let error: string | undefined
    for (const result of results) {
      if (result.measurement !== undefined) measured.set(result.key, result.measurement)
      else if (result.error !== undefined && error === undefined) error = result.error
    }
    if (signal?.aborted === true) return { measurements: [], unavailable: false, error: "cancelled" }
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
    const unavailable =
      measurements.length === 0 &&
      sessionMeasurement === undefined &&
      error !== undefined &&
      /\b(404|405|not found|not supported|unsupported)\b/i.test(error)
    return {
      measurements,
      ...(sessionMeasurement !== undefined ? { sessionMeasurement } : {}),
      unavailable,
      ...(error !== undefined && !unavailable ? { error } : {}),
    }
  }
  return { measure }
}
