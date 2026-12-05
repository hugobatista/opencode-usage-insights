import {
  computeTurn,
  formatCost,
  formatMoney,
  formatSessionLine,
  type LineFields,
  type LineLabels,
  type Totals,
  type TurnStats,
  type TurnTotalsView,
} from "../core"
import { lineParts, lineText, toTranscriptTail, type LinePart, type RuntimeMessage } from "../line"
import type { PriceFn } from "../pricing"
import { sanitizeLabel } from "../text"

/**
 * Pure view helpers for the desktop badge. The badge label is the session's
 * recorded totals, the same aggregation the Turns insights summary shows; the
 * tooltip line is computed from the server-synced transcript exactly like the
 * TUI line.
 */

export type GuiLineOptions = {
  labels?: Partial<LineLabels> | undefined
  fields?: Partial<LineFields> | undefined
  turnTotals?: TurnTotalsView | undefined
  estimates: boolean
}

/** What the header badge renders: the label plus the full line as hover text. */
export type GuiBadge = {
  label: string
  title: string
}

export type GuiLineInput = {
  messages: readonly RuntimeMessage[]
  session: Totals | undefined
  status: "idle" | "running" | undefined
  price?: PriceFn | undefined
}

export function lineFor(input: GuiLineInput): TurnStats | undefined {
  // A running turn has no final numbers yet; the badge belongs to finished work.
  if (input.status !== undefined && input.status !== "idle") return undefined
  return computeTurn(toTranscriptTail(input.messages, 2, input.price), input.session)
}

/** The inputs of the header badge: one mounted session, read lazily. */
export type GuiBadgeInput = {
  status: "idle" | "running" | undefined
  messages: () => readonly RuntimeMessage[]
  /** The session's recorded totals, the same aggregate as Turns insights. */
  totals: () => Totals | undefined
  price?: (() => PriceFn | undefined) | undefined
}

function badgeMoney(cost: number, listCost: number, options: GuiLineOptions): string {
  return formatMoney(cost, options.estimates ? listCost : 0, options.labels?.estimate) ?? formatCost(0)
}

/**
 * The header badge for a mounted session. The label is the session's
 * accumulated spend in every state, the same number as the Turns insights
 * session block; the tooltip keeps the finished turn's details while idle.
 * Turning the session field off restores the old per-turn badge (hidden while
 * a turn runs).
 */
export function badgeForSession(input: GuiBadgeInput, options: GuiLineOptions): GuiBadge | undefined {
  if (options.fields?.cost === false) return undefined

  if (options.fields?.session !== false) {
    const session = input.totals()
    if (session === undefined) return undefined
    let stats: TurnStats | undefined
    if (options.fields?.turn !== false && (input.status === undefined || input.status === "idle")) {
      try {
        stats = lineFor({
          messages: input.messages(),
          session,
          status: input.status,
          price: input.price?.(),
        })
      } catch {
        // A transcript that cannot be read must not hide the session total.
        stats = undefined
      }
    }
    return {
      label: badgeMoney(session.cost, session.listCost, options),
      title: stats === undefined ? sessionTextFor(session, options) : lineTextFor(stats, options),
    }
  }

  // The session field is off: the badge is the turn's spend, so the line has
  // no session segment and the recorded totals are not needed.
  if (input.status !== undefined && input.status !== "idle") return undefined
  let stats: TurnStats | undefined
  try {
    stats = lineFor({ messages: input.messages(), session: undefined, status: input.status, price: input.price?.() })
  } catch {
    return undefined
  }
  if (stats === undefined) return undefined
  const label = badgeLabel(stats, options)
  if (label === undefined) return undefined
  return { label, title: lineTextFor(stats, options) }
}

/** The badge's cost-only label, or undefined when the cost field is off. */
export function badgeLabel(stats: TurnStats | undefined, options: GuiLineOptions): string | undefined {
  if (stats === undefined || options.fields?.cost === false) return undefined
  return badgeMoney(stats.totals.cost, stats.totals.listCost, options)
}

/** The session-only tooltip: the running badge, or the idle fallback. */
export function sessionTextFor(totals: Totals, options: GuiLineOptions): string {
  return sanitizeLabel(
    formatSessionLine(totals, {
      labels: options.labels,
      fields: options.fields,
      estimates: options.estimates,
    }),
  )
}

export function linePartsFor(stats: TurnStats | undefined, options: GuiLineOptions): LinePart[] {
  return lineParts(stats, {
    labels: options.labels,
    fields: options.fields,
    turnTotals: options.turnTotals,
    estimates: options.estimates,
  })
}

export function lineTextFor(stats: TurnStats | undefined, options: GuiLineOptions): string {
  return lineText(linePartsFor(stats, options))
}

/** Map a line or panel tone to the CSS class the panel and badges share. */
export function toneClass(tone: string | undefined): string {
  if (tone === "muted") return "oui-tone-muted"
  if (tone === "warning") return "oui-tone-warning"
  if (tone === "danger") return "oui-tone-danger"
  if (tone === "accent") return "oui-tone-accent"
  return "oui-tone-base"
}
