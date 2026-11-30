/** @jsxImportSource solid-js */
import { createEffect, createSignal, onCleanup, type Accessor } from "solid-js"
import { panelColumns } from "../limits"

/**
 * The Desktop panel's grid width.
 *
 * The server formats every view for a number of monospace cells, so the panel
 * has to report the cells it can actually show. The body's content width is
 * divided by one glyph, measured with an invisible ruler drawn in the same
 * font as the lines. A measured width is only applied once it has settled:
 * dragging the side region and resizing the window produce a tick per frame,
 * and every applied width is one server request.
 */

const RULER_CELLS = 100
/** Horizontal padding of `[data-slot="oui-lines"]`: 12px on each side. */
const LINE_GUTTER = 24
const FIRST_MS = 80
const SETTLE_MS = 200
const DRAG_SETTLE_MS = 400
const FALLBACK_WIDTH = 72

export type PanelMeasure = {
  /** Columns of the last settled measurement; 0 until the body is laid out. */
  readonly columns: Accessor<number>
  /** Attach to the scroll container. */
  readonly body: (element: HTMLDivElement) => void
  /** Attach to the hidden ruler. */
  readonly ruler: (element: HTMLSpanElement) => void
}

export function createPanelMeasure(options: {
  readonly font: () => string
  readonly animate: () => boolean
}): PanelMeasure {
  const [columns, setColumns] = createSignal(0)
  let body: HTMLDivElement | undefined
  let ruler: HTMLSpanElement | undefined
  let observer: ResizeObserver | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let pending: number | undefined
  let disposed = false
  let appliedAnimation = options.animate()

  const apply = (value: number): void => {
    if (disposed) return
    setColumns((previous) => (previous === value ? previous : value))
  }

  const schedule = (value: number, delay: number): void => {
    if (disposed) return
    pending = value
    if (timer !== undefined) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = undefined
      const next = pending
      pending = undefined
      if (next !== undefined) apply(next)
    }, delay)
  }

  const measure = (delay?: number): void => {
    if (disposed || body === undefined || ruler === undefined) return
    // Set the family imperatively so the ruler does not depend on the order
    // Solid applies the JSX style bindings. Only a real change writes a style:
    // a drag ticks this function once per frame.
    const font = options.font()
    if (ruler.style.fontFamily !== font) ruler.style.fontFamily = font
    const charWidth = ruler.getBoundingClientRect().width / RULER_CELLS
    const available = body.clientWidth - LINE_GUTTER
    const next = panelColumns(available, charWidth)
    // A hidden body measures 0: keep the last width instead of shrinking to
    // the server's minimum and requesting again when the panel is shown.
    if (next === 0) return
    const settled = delay ?? (columns() === 0 ? FIRST_MS : options.animate() ? SETTLE_MS : DRAG_SETTLE_MS)
    schedule(next, settled)
  }

  const start = (): void => {
    if (disposed || body === undefined || ruler === undefined || observer !== undefined) return
    if (typeof ResizeObserver === "undefined") {
      apply(FALLBACK_WIDTH)
      return
    }
    observer = new ResizeObserver(() => measure())
    observer.observe(body)
    measure()
  }

  // A region drag collapses many observer ticks into one. When it ends, the
  // final width is applied without waiting for another tick.
  createEffect(() => {
    const animating = options.animate()
    if (animating && appliedAnimation === false) measure(0)
    appliedAnimation = animating
  })

  // The terminal font can change with the theme, and it can finish loading
  // after the panel mounts. Both change the advance width of a cell.
  createEffect(() => {
    options.font()
    queueMicrotask(() => measure())
  })

  if (typeof document !== "undefined" && "fonts" in document) {
    void document.fonts.ready.then(() => measure())
  }

  onCleanup(() => {
    disposed = true
    if (timer !== undefined) clearTimeout(timer)
    observer?.disconnect()
    observer = undefined
  })

  return {
    columns,
    body: (element) => {
      body = element
      start()
    },
    ruler: (element) => {
      ruler = element
      start()
    },
  }
}
