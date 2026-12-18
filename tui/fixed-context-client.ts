import type { OpenCodeClient } from "@opencode/client"
import {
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
  unavailable: boolean
  error?: string | undefined
}

type ContextUsageCall = (input: { sessionID: string; topItems?: number }, options?: { signal?: AbortSignal }) => Promise<unknown>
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
  measure(samples: readonly FixedContextSample[], signal?: AbortSignal): Promise<FixedContextResult>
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

  async function measure(samples: readonly FixedContextSample[], signal?: AbortSignal): Promise<FixedContextResult> {
    const usageCall = contextUsage()
    if (usageCall === undefined) return { measurements: [], unavailable: true }
    if (samples.length === 0) return { measurements: [], unavailable: false }
    const results = await Promise.all(
      samples.map(async (sample) => {
        try {
          const raw = await withTimeout(
            (inner) =>
              usageCall.call.call(
                usageCall.owner,
                { sessionID: sample.sessionID, topItems: 1 },
                { signal: inner },
              ),
            signal,
            CALL_TIMEOUT_MS,
          )
          const usage: FixedContextUsage | undefined = fixedContextUsageOf(raw)
          if (usage === undefined) return { error: "unexpected context response" as const }
          const skills = await skillsFor(sample.directory, signal)
          return { measurement: fixedContextOfSample(sample, usage, skills) }
        } catch (error) {
          return { error: messageOf(error) }
        }
      }),
    )
    const measurements: FixedContextMeasurement[] = []
    let error: string | undefined
    for (const result of results) {
      if (result.measurement !== undefined) measurements.push(result.measurement)
      else if (error === undefined) error = result.error
    }
    if (signal?.aborted === true) return { measurements: [], unavailable: false, error: "cancelled" }
    return {
      measurements,
      unavailable: false,
      ...(measurements.length === 0 && error !== undefined ? { error } : measurements.length > 0 && error !== undefined ? { error } : {}),
    }
  }

  return { measure }
}
