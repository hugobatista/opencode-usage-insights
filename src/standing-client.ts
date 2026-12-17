import type { OpenCodeClient } from "@opencode/client"
import type { StandingRecordInput, StandingRecordOutput } from "./rpc"
import {
  normalizeSkills,
  standingOfSample,
  standingRecordOf,
  standingUsageOf,
  type StandingMeasurement,
  type StandingSample,
  type StandingSkillEntry,
  type StandingUsage,
} from "./standing"

/**
 * Client-side bridge to OpenCode's experimental context measurement and skill
 * catalog. Shared by the TUI and the Desktop. It sends no text back to the
 * server, only normalised token counts, counts and an opaque fingerprint.
 */

export type StandingResult = {
  measurements: StandingMeasurement[]
  unavailable: boolean
  error?: string | undefined
}

type ContextUsageCall = (input: { sessionID: string; topItems?: number }, options?: { signal?: AbortSignal }) => Promise<unknown>
type SkillListCall = (input?: { location?: { directory?: string } }, options?: { signal?: AbortSignal }) => Promise<unknown>

const CALL_TIMEOUT_MS = 15_000
const SKILLS_TTL_MS = 5 * 60 * 1000
const RECORD_TOUCH_MS = 60 * 60 * 1000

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

export type StandingClient = {
  measure(samples: readonly StandingSample[], signal?: AbortSignal): Promise<StandingResult>
  record(measurements: readonly StandingMeasurement[], signal?: AbortSignal): Promise<boolean>
}

export function createStandingClient(
  client: OpenCodeClient,
  record?: (input: StandingRecordInput, signal?: AbortSignal) => Promise<StandingRecordOutput>,
): StandingClient {
  const skillsCache = new Map<string, { at: number; list: StandingSkillEntry[] }>()
  const sent = new Map<string, { at: number; fingerprint: string }>()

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

  async function skillsFor(directory: string, signal?: AbortSignal): Promise<StandingSkillEntry[]> {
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

  async function measure(samples: readonly StandingSample[], signal?: AbortSignal): Promise<StandingResult> {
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
          const usage: StandingUsage | undefined = standingUsageOf(raw)
          if (usage === undefined) return { error: "unexpected context response" as const }
          const skills = await skillsFor(sample.directory, signal)
          return { measurement: standingOfSample(sample, usage, skills) }
        } catch (error) {
          return { error: messageOf(error) }
        }
      }),
    )
    const measurements: StandingMeasurement[] = []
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

  async function recordMeasurements(measurements: readonly StandingMeasurement[], signal?: AbortSignal): Promise<boolean> {
    if (record === undefined) return false
    let changed = false
    for (const measurement of measurements) {
      const key = `${measurement.agent}\u0000${measurement.directory}`
      const previous = sent.get(key)
      const now = Date.now()
      if (
        previous !== undefined &&
        previous.fingerprint === measurement.fingerprint &&
        now - previous.at < RECORD_TOUCH_MS
      ) {
        continue
      }
      try {
        const result = await record(standingRecordOf(measurement), signal)
        sent.set(key, { at: now, fingerprint: measurement.fingerprint })
        if (result.changed) changed = true
      } catch {
        // Recording history is best-effort; the live table still stands.
      }
    }
    return changed
  }

  return { measure, record: recordMeasurements }
}
