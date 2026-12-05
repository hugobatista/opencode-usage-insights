import {
  formatLineSegments,
  type LineFields,
  type LineLabels,
  type LineTone,
  type Totals,
  type TranscriptMessage,
  type TurnStats,
  type TurnTotalsView,
} from "./core"
import { PROMPT_BOUNDARIES } from "./core"
import type { PriceFn } from "./pricing"
import { sanitizeLabel } from "./text"

/**
 * Adapter between the host's session messages and the pure turn accounting in
 * `core`, plus the plain-text parts the TUI line is made of.
 *
 * The host types are shadowed structurally: the plugin only reads fields it
 * relies on, so a host refactor degrades the line instead of breaking setup.
 */

export type RuntimeModelRef = {
  providerID?: string | undefined
  id?: string | undefined
  variant?: string | undefined
}

export type RuntimeTokenUsage = {
  input?: number | undefined
  output?: number | undefined
  reasoning?: number | undefined
  cache?: { read?: number | undefined; write?: number | undefined } | undefined
}

export type RuntimeMessage = {
  id?: string | undefined
  type?: string | undefined
  time?:
    | { created?: number | undefined; firstToken?: number | undefined; streamed?: number | undefined; completed?: number | undefined }
    | undefined
  model?: RuntimeModelRef | undefined
  tokens?: RuntimeTokenUsage | undefined
  cost?: number | undefined
  /** Only present in tests/fixtures; the host message carries `cost` alone. */
  listCost?: number | undefined
  finish?: string | null | undefined
  rawFinish?: string | null | undefined
}

export type RuntimeSessionInfo = {
  cost?: number | undefined
  tokens?: RuntimeTokenUsage | undefined
  time?: { created?: number | undefined } | undefined
}

export type LinePart = {
  text: string
  tone: LineTone
}

/**
 * Convert host messages into the structural transcript `core` understands.
 *
 * When `price` is provided, a step the host reported as costing nothing gets a
 * list-price estimate here. The line is computed from the host transcript, so
 * this is the only place the live line can learn the estimate without reading
 * the plugin database.
 */
export function toTranscript(messages: readonly RuntimeMessage[], price?: PriceFn | undefined): TranscriptMessage[] {
  const transcript: TranscriptMessage[] = []
  for (const message of messages) {
    if (typeof message.id !== "string" || typeof message.type !== "string") continue
    if (message.type !== "assistant") {
      transcript.push({ type: message.type, id: message.id, time: message.time })
      continue
    }
    const model = toModelRef(message.model)
    let listCost = message.listCost
    if (listCost === undefined && price !== undefined && model !== undefined && (message.cost === undefined || message.cost <= 0)) {
      const estimate = price(
        { providerID: model.providerID, modelID: model.id },
        {
          input: message.tokens?.input,
          output: message.tokens?.output,
          reasoning: message.tokens?.reasoning,
          cacheRead: message.tokens?.cache?.read,
          cacheWrite: message.tokens?.cache?.write,
        },
      )
      if (estimate !== undefined && Number.isFinite(estimate) && estimate > 0) listCost = estimate
    }
    transcript.push({
      type: "assistant",
      id: message.id,
      time: message.time,
      model,
      tokens: message.tokens,
      cost: message.cost,
      ...(listCost !== undefined ? { listCost } : {}),
      finish: message.finish ?? undefined,
      rawFinish: message.rawFinish ?? undefined,
    })
  }
  return transcript
}

/**
 * Convert only the messages of the last `segments` turns.
 *
 * The line is computed from the tail of a transcript (`computeTurn` walks it
 * backwards), so converting the whole session was pure waste: on a long session
 * it cost milliseconds at every turn end, on the thread that also paints the
 * agent's output. Walking backwards costs what the last turns hold.
 */
export function toTranscriptTail(messages: readonly RuntimeMessage[], segments = 2, price?: PriceFn | undefined): TranscriptMessage[] {
  // `computeTurn` reads the last turn *and the one before it*: with fewer
  // segments it answers something else (no `promptGapMs`, no cache reference for
  // the first step), so the floor is not a matter of taste.
  const wanted = Math.max(2, segments)
  const tail: RuntimeMessage[] = []
  let collected = 0
  let closed = 0
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!
    if (message.type === "assistant") {
      tail.push(message)
      collected += 1
      continue
    }
    if (message.type === undefined || !PROMPT_BOUNDARIES.has(message.type)) continue
    // A boundary closes the run collected after it, exactly like the host-side
    // walk `transcriptTail` does.
    if (collected === 0) continue
    tail.push(message)
    collected = 0
    closed += 1
    if (closed >= wanted) break
  }
  tail.reverse()
  return toTranscript(tail, price)
}

function toModelRef(model: RuntimeModelRef | undefined): { providerID: string; id: string; variant?: string } | undefined {
  if (model === undefined || model.providerID === undefined || model.id === undefined) return undefined
  if (model.variant === undefined) return { providerID: model.providerID, id: model.id }
  return { providerID: model.providerID, id: model.id, variant: model.variant }
}

/**
 * Session-wide accumulated usage for the TUI line: the host's tokens and
 * charged cost, plus the list-price estimate the plugin recorded for the
 * session's steps. The Desktop badge reads the recorded totals over the RPC
 * instead.
 */
/** A count from a host payload: finite, non-negative and integral. */
function countOf(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0
}

/** A money amount from a host payload. */
function amountOf(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : 0
}

export function sessionTotals(info: RuntimeSessionInfo | undefined, listCost = 0): Totals | undefined {
  if (info === undefined) return undefined
  const tokens = info.tokens
  return {
    input: countOf(tokens?.input),
    cached: countOf(tokens?.cache?.read),
    output: countOf(tokens?.output),
    reasoning: countOf(tokens?.reasoning),
    cacheWrite: countOf(tokens?.cache?.write),
    cost: amountOf(info.cost),
    listCost: amountOf(listCost),
    steps: 0,
  }
}

/**
 * The telemetry line as renderable parts: each segment plus the muted
 * separators between them, so the TUI can color every part independently.
 */
export function lineParts(
  stats: TurnStats | undefined,
  options?: { labels?: Partial<LineLabels>; fields?: Partial<LineFields>; turnTotals?: TurnTotalsView; estimates?: boolean },
): LinePart[] {
  if (stats === undefined) return []
  const parts: LinePart[] = []
  const segments = formatLineSegments(stats, options)
  segments.forEach((segment, index) => {
    if (index > 0) parts.push({ text: " · ", tone: "muted" })
    // The line leads with identities that came from outside (the provider and
    // the model): one text renderable, one terminal, so no control character
    // may reach it.
    parts.push({ text: sanitizeLabel(segment.text), tone: segment.tone })
  })
  return parts
}

/** Plain text of the same line, useful for tests and logs. */
export function lineText(parts: readonly LinePart[]): string {
  return parts.map((part) => part.text).join("")
}
