/**
 * Shared request bounds.
 *
 * The RPC schemas, the clients and the service use the same numbers: a client
 * must clamp before it calls the RPC, because schema validation runs before the
 * service can clamp. These constants keep the three layers from drifting.
 */

/** Widest panel the server formats. */
export const MAX_PANEL_WIDTH = 200

/** Widest turn history the server formats. */
export const MAX_HISTORY_WIDTH = 120

/** Most turns the server returns for a history request. */
export const MAX_TURNS = 50

/** A finite width within the panel bounds. */
export function clampPanelWidth(value: number): number {
  if (!Number.isFinite(value)) return 20
  return Math.min(MAX_PANEL_WIDTH, Math.max(20, Math.round(value)))
}

/**
 * How many monospace cells fit in a panel body. The GUI measures the body and
 * one glyph; both are CSS pixels, so the division is exact before the floor.
 * A zero measurement means the body is not laid out (hidden or not mounted):
 * the caller keeps its previous width instead of asking for a 20-column panel.
 */
export function panelColumns(available: number, charWidth: number): number {
  if (!Number.isFinite(available) || !Number.isFinite(charWidth) || available <= 0 || charWidth <= 0) return 0
  return clampPanelWidth(Math.floor(available / charWidth))
}

/** A finite turn limit within the history bounds. */
export function clampTurnsLimit(value: number): number {
  if (!Number.isFinite(value)) return 1
  return Math.min(MAX_TURNS, Math.max(1, Math.round(value)))
}
