import { describe, expect, mock, test } from "bun:test"
import type { NativeView } from "../gui/lib/view-model"

type FakeNode = {
  type: string
  props: Record<string, unknown>
  children: FakeNode[]
}

function fakeContainer(type: string) {
  return (props?: Record<string, unknown>, children?: unknown[]): FakeNode => ({
    type,
    props: props ?? {},
    children: (children ?? []).flat(Infinity).filter((entry): entry is FakeNode => entry !== undefined && entry !== null && typeof entry === "object") as FakeNode[],
  })
}

const fakeUi = {
  box: fakeContainer("box"),
  row: fakeContainer("row"),
  col: fakeContainer("col"),
  listbox: fakeContainer("listbox"),
  option: fakeContainer("option"),
  text: (content: string | number, props?: Record<string, unknown>): FakeNode => ({
    type: "text",
    props: { ...(props ?? {}), content },
    children: [],
  }),
  metric: (props: Record<string, unknown>): FakeNode => ({
    type: "metric",
    props,
    children: [],
  }),
  divider: (props?: Record<string, unknown>): FakeNode => ({
    type: "divider",
    props: props ?? {},
    children: [],
  }),
}

mock.module("@opencode/ui", () => ({ default: fakeUi }))

const nativeModulePath = ["..", "gui", "native.ts"].join("/")
const viewMenuModulePath = ["..", "gui", "view-menu.ts"].join("/")
const native = (await import(nativeModulePath)) as {
  renderNativeView: (view: NativeView, options?: Record<string, unknown>) => FakeNode
  renderGoCompactView: (options: {
    state?: unknown
    loading: boolean
    error?: string | undefined
    name: string
    now: number
    onPress?: (() => void) | undefined
  }) => FakeNode | undefined
}
const viewMenu = (await import(viewMenuModulePath)) as {
  renderViewMenu: (options: {
    views: readonly string[]
    current: string
    title: string
    labelOf: (view: string) => string
    onPick: (view: string) => void
  }) => FakeNode
  VIEW_MENU_MAX_HEIGHT: number
  VIEW_MENU_ID: string
}

function walk(node: FakeNode, out: FakeNode[] = []): FakeNode[] {
  out.push(node)
  for (const child of node.children) walk(child, out)
  return out
}

function texts(node: FakeNode): string[] {
  return walk(node)
    .filter((entry) => entry.type === "text")
    .map((entry) => String(entry.props.content))
}

function nodes(node: FakeNode, predicate: (entry: FakeNode) => boolean): FakeNode[] {
  return walk(node).filter(predicate)
}

describe("native Desktop renderer", () => {
  test("renders cards, rounded composition bars, chips and clickable rows", () => {
    const drilled: unknown[] = []
    const view: NativeView = {
      title: "cache",
      blocks: [
        { kind: "heading", title: "Cache", caption: "per step" },
        {
          kind: "metrics",
          title: "Summary",
          metrics: [
            { label: "prompt", text: "120k", value: 120_000 },
            { label: "hit", text: "92.4%" },
          ],
        },
        {
          kind: "composition",
          title: "Cache",
          ratio: 0.924,
          ratioText: "92.4% cache hit",
          ratioTone: "success",
          caption: "prompt tokens",
          segments: [
            { value: 90, tone: "success", help: "90k cached" },
            { value: 10, tone: "accent", help: "10k fresh" },
            { value: 5, tone: "muted", help: "5k writes" },
          ],
          legend: [
            { label: "cached 90k", tone: "success", help: "read from cache" },
            { label: "cache loss", tone: "warning", loss: true, help: "lost cached tokens" },
          ],
        },
        {
          kind: "chart",
          title: "Cache hit rate",
          caption: "per step",
          lossCount: 1,
          lossLabel: "miss",
          max: 100,
          columns: [
            { value: 90, tone: "success" },
            { value: 20, tone: "warning", loss: true },
            { segments: [{ value: 50, tone: "success" }, { value: 50, tone: "accent" }] },
          ],
          axis: [
            { index: 0, text: "#1" },
            { index: 1, text: "#2" },
            { index: 2, text: "#3" },
          ],
          legend: [
            { label: "hit rate", tone: "accent" },
            { label: "cache loss", tone: "warning", loss: true },
          ],
        },
        {
          kind: "rows",
          title: "Recent losses",
          badge: "⚠ cache loss",
          badgeTone: "warning",
          items: [
            {
              key: "loss-1",
              title: "opencode/model-a",
              subtitle: "12:00 · idle 2m",
              tone: "warning",
              loss: true,
              badge: "⚠ expired",
              badgeTone: "warning",
              stats: [
                { label: "tokens", text: "−1.2k" },
                { label: "share", text: "50%", meter: 0.5, meterTone: "warning" },
                { label: "range", text: "", band: { p50: 100, p90: 500, p99: 1_000, max: 1_000 } },
              ],
              note: "kept on disk",
              row: { kind: "model", value: "model-a" },
            },
          ],
        },
        { kind: "kv", title: "Database", pairs: [{ label: "schema", value: "v10", help: "recorder schema" }] },
        { kind: "text", text: "note", tone: "muted" },
        { kind: "callout", title: "Warning", text: "the recorder is writing", tone: "warning" },
      ],
    }
    const root = native.renderNativeView(view, {
      widthPx: 600,
      onDrill: (row: unknown) => drilled.push(row),
    })
    expect(root.type).toBe("col")
    expect(root.props.scrollY).toBe(true)
    expect(root.children.length).toBeGreaterThanOrEqual(8)

    const cards = nodes(root, (entry) => entry.props.radius === 8 && entry.props.fill === "surface-1")
    expect(cards.length).toBeGreaterThanOrEqual(5)
    const metrics = nodes(root, (entry) => entry.type === "metric")
    expect(metrics[0]?.props).toMatchObject({ value: 120_000, text: "120k" })
    expect(metrics[0]?.props.size).toBe(16)

    const allTexts = texts(root)
    expect(allTexts).toContain("92.4% cache hit")
    expect(allTexts).toContain("⚠ cache loss")
    expect(allTexts).toContain("⚠ 1 miss")
    expect(allTexts).toContain("⚠ expired")
    expect(allTexts).toContain("the recorder is writing")
    // Composition segments are real boxes with percentage widths and no ✓/█ characters.
    const roundedBars = nodes(root, (entry) => entry.props.radius === 999 && entry.props.h === 10)
    expect(roundedBars.length).toBeGreaterThan(0)
    expect(allTexts.join(" ")).not.toContain("█")

    // Loss marker sits above the bar in the chart.
    const lossMarkers = texts(root).filter((text) => text === "⚠")
    expect(lossMarkers.length).toBeGreaterThanOrEqual(1)
    // Composition segments, legends and kv pairs carry hover explanations.
    expect(nodes(root, (entry) => entry.props.help === "90k cached")).toHaveLength(1)
    expect(nodes(root, (entry) => entry.props.help === "read from cache").length).toBeGreaterThan(0)
    expect(nodes(root, (entry) => entry.props.help === "recorder schema").length).toBeGreaterThan(0)

    const button = nodes(root, (entry) => typeof entry.props.onPress === "function")[0]!
    expect(button.props.role).toBe("button")
    expect(button.props.hover).toBe("surface-hover")
    ;(button.props.onPress as () => void)()
    expect(drilled).toEqual([{ kind: "model", value: "model-a" }])

    // Narrow width switches the metrics grid to two columns.
    const narrow = native.renderNativeView(view, { widthPx: 320 })
    const grid = nodes(narrow, (entry) => entry.props.cols !== undefined)[0]!
    expect(grid.props.cols).toBe(2)
  })

  test("chart bars keep their width, markers stay aligned above them and zero values draw a track", () => {
    const view: NativeView = {
      blocks: [
        {
          kind: "chart",
          title: "Cache hit rate",
          caption: "per step · 80% overall",
          lossCount: 1,
          lossLabel: "miss",
          max: 100,
          columns: [
            { value: 100, tone: "success", label: "#1 · 12:00 · 1k prompt · 100% hit · $0.01" },
            { value: 50, tone: "warning", loss: true, label: "#2 · 12:05 · 1k prompt · 50% hit · $0.02 · ⚠ 1 cache loss" },
            { value: 0, tone: "muted", label: "#3 · empty" },
            { value: 90, tone: "success", label: "#4 · 12:10 · 1k prompt · 90% hit · $0.01" },
          ],
          axis: [
            { index: 0, text: "#1" },
            { index: 1, text: "#50" },
            { index: 3, text: "#100" },
          ],
          legend: [
            { label: "hit rate", tone: "accent", help: "cached / prompt" },
            { label: "cache loss", tone: "warning", loss: true, help: "lost cached tokens" },
          ],
        },
      ],
    }
    const root = native.renderNativeView(view, { widthPx: 360 })
    const markerRow = nodes(root, (entry) => entry.type === "row" && entry.props.h === 12)[0]!
    const barsRow = nodes(root, (entry) => entry.type === "row" && entry.props.h === 40)[0]!
    expect(texts(markerRow).filter((text) => text === "⚠")).toHaveLength(1)
    expect(texts(barsRow).filter((text) => text.startsWith("⚠"))).toHaveLength(0)
    expect(nodes(root, (entry) => entry.props.help === "cached / prompt").length).toBeGreaterThan(0)
    expect(nodes(root, (entry) => entry.props.help === "lost cached tokens").length).toBeGreaterThan(0)

    const columns = barsRow.children
    expect(columns).toHaveLength(4)
    // 100%, 50% and 90% bars have real heights; the 0% column is a muted track.
    const heights = columns.map((column) => {
      const bar = column.children[0]!
      return { h: bar.props.h, fill: bar.props.fill, opacity: bar.props.opacity }
    })
    expect(heights[0]!.h).toBe(40)
    expect(heights[1]!.h).toBe(20)
    expect(heights[2]!.fill).toBe("surface-3")
    expect(heights[2]!.h).toBe(2)
    expect(heights[3]!.h).toBe(36)
    // The markers are in the row above the bars, not floating at different heights.
    expect(markerRow.children.filter((cell) => texts(cell).includes("⚠"))).toHaveLength(1)
    const marker = nodes(markerRow, (entry) => entry.type === "text" && entry.props.content === "⚠")[0]!
    expect(marker.props.help).toContain("cache loss")
    // Hovering a bar shows the column detail; the column also has hover feedback.
    expect(columns[0]!.props.help).toBe("#1 · 12:00 · 1k prompt · 100% hit · $0.01")
    expect(columns[0]!.props.hover).toBe("surface-hover")
    expect(columns[0]!.children[0]!.props.help).toBe("#1 · 12:00 · 1k prompt · 100% hit · $0.01")
    expect(columns[1]!.children[0]!.props.help).toContain("⚠ 1 cache loss")
    expect(columns[2]!.children[0]!.props.help).toBe("#3 · empty")
  })

  test("renders aligned tables with headers, swatches, meters and responsive columns", () => {
    const drilled: unknown[] = []
    const view: NativeView = {
      blocks: [
        {
          kind: "table",
          title: "Context",
          caption: "live and setup",
          badge: "⚠ cache loss",
          badgeTone: "warning",
          fields: [
            { key: "part", label: "part", grow: 1.75, help: "context category" },
            { key: "perRequest", label: "per req", align: "right", grow: 1.2, help: "tokens per request" },
            { key: "share", label: "share", align: "right", grow: 1.55, help: "share of context" },
            { key: "extra", label: "extra", align: "right", grow: 1, hideBelow: 500 },
          ],
          rows: [
            {
              key: "shell",
              cells: [
                { text: "Shell", swatch: "success", help: "shell tool output" },
                { text: "143.5k" },
                { text: "37%", meter: 0.37, meterTone: "success" },
                { text: "hidden" },
              ],
              note: "growth note",
              help: "Shell category detail",
              row: { kind: "fixedContextRow", value: "shell" },
            },
          ],
        },
      ],
    }
    const root = native.renderNativeView(view, { widthPx: 360, onDrill: (row: unknown) => drilled.push(row) })
    const allTexts = texts(root)
    expect(allTexts).toEqual(expect.arrayContaining(["Context", "live and setup", "⚠ cache loss"]))
    expect(allTexts).toEqual(expect.arrayContaining(["part", "per req", "share", "Shell", "143.5k", "37%", "growth note"]))
    expect(allTexts).not.toContain("extra")
    expect(allTexts).not.toContain("hidden")

    const clickable = nodes(root, (entry) => entry.props.role === "button")[0]!
    expect(clickable.props.help).toBe("Shell category detail")
    const swatch = nodes(clickable, (entry) => entry.type === "box" && entry.props.w === 8 && entry.props.radius === 999)[0]
    expect(swatch?.props.fill).toBe("status-success")
    expect(swatch?.props.help).toBe("shell tool output")
    const shareMeter = nodes(clickable, (entry) => entry.props.label === "37%")[0]!
    expect(shareMeter.props.clip).toBe(true)
    expect(shareMeter.children[0]?.props.w).toBe("37%")
    // Cells without their own help inherit the column header explanation.
    expect(nodes(clickable, (entry) => entry.props.help === "share of context").length).toBeGreaterThan(0)
    expect(nodes(root, (entry) => entry.type === "text" && entry.props.content === "per req")[0]?.props.help).toBe(
      "tokens per request",
    )
    ;(clickable.props.onPress as () => void)()
    expect(drilled).toEqual([{ kind: "fixedContextRow", value: "shell" }])

    // A wider panel reveals the secondary column and keeps the same cell values.
    const wide = native.renderNativeView(view, { widthPx: 600 })
    expect(texts(wide)).toEqual(expect.arrayContaining(["extra", "hidden"]))
  })

  test("turn cards are separated cards with a wide hit meter and split stat rows", () => {
    const drilled: unknown[] = []
    const view: NativeView = {
      blocks: [
        {
          kind: "rows",
          cards: true,
          items: [
            {
              key: "turn-1",
              title: "opencode-go/model max",
              subtitle: "23:54 · 97 steps",
              badge: "⚠ cache expired",
              badgeTone: "warning",
              loss: true,
              trailing: [{ label: "cost", text: "$0.042", help: "sum over every step of this turn" }],
              statRows: [
                [
                  { label: "hit", text: "99.9%", meter: 0.999, meterTone: "success", meterWidth: 76, width: 132, help: "cached / prompt" },
                  { label: "in", text: "193 (351.2k)", width: 106, help: "uncached part" },
                ],
                [
                  { label: "tps", text: "184", width: 56, help: "output / time" },
                  { label: "ttft", text: "10.8s", width: 62, help: "request to first token" },
                ],
              ],
              note: "−837.6k · 0s idle",
              row: { kind: "turn", value: "s1" },
            },
            {
              key: "turn-2",
              title: "opencode-go/model high",
              subtitle: "23:32 · 1 step",
              statRows: [[{ label: "hit", text: "0.3%", meter: 0.003, meterTone: "warning", meterWidth: 76 }]],
              row: { kind: "turn", value: "s1" },
            },
          ],
        },
      ],
    }
    const root = native.renderNativeView(view, { widthPx: 360, onDrill: (row: unknown) => drilled.push(row) })
    const cards = nodes(
      root,
      (entry) =>
        entry.type === "col" &&
        entry.props.radius === 8 &&
        entry.props.fill === "surface-1" &&
        entry.props.border === "border-weak" &&
        entry.props.borderWidth === 1 &&
        entry.props.pad === 3,
    )
    expect(cards).toHaveLength(2)
    expect(nodes(root, (entry) => entry.type === "col" && entry.props.gap === 8).length).toBeGreaterThanOrEqual(1)
    const firstTitle = nodes(cards[0]!, (entry) => entry.type === "text" && entry.props.content === "opencode-go/model max")[0]
    expect(firstTitle?.props.weight).toBe("semibold")
    const hitMeter = nodes(cards[0]!, (entry) => entry.type === "box" && entry.props.role === "img" && entry.props.w === 76)[0]
    expect(hitMeter).toBeDefined()
    // The cost is a prominent trailing stat on the title row with its tooltip.
    const costText = nodes(cards[0]!, (entry) => entry.type === "text" && entry.props.content === "$0.042")[0]!
    expect(costText.props.weight).toBe("semibold")
    expect(costText.props.help).toContain("every step")
    const titleRow = nodes(cards[0]!, (entry) => entry.type === "row" && entry.children.some((child) => child === costText))[0]!
    expect(titleRow).toBeDefined()
    // The warning badge sits before the trailing cost, never to its right.
    const badge = nodes(titleRow, (entry) => entry.type === "box" && texts(entry).includes("⚠ cache expired"))[0]!
    expect(badge).toBeDefined()
    expect(titleRow.children.indexOf(badge)).toBeLessThan(titleRow.children.indexOf(costText))
    // Fixed-width stat slots align values across cards and carry hover help.
    const hitStat = nodes(cards[0]!, (entry) => entry.type === "row" && entry.props.w === 132)[0]!
    expect(hitStat.props.help).toBe("cached / prompt")
    const inStat = nodes(cards[0]!, (entry) => entry.type === "row" && entry.props.w === 106)[0]!
    expect(inStat.props.help).toBe("uncached part")
    // The two stat groups render as separate rows rather than one dense line.
    const fullRows = nodes(cards[0]!, (entry) => entry.type === "row" && entry.props.w === "full")
    expect(fullRows.length).toBeGreaterThanOrEqual(3)
    expect(texts(cards[0]!)).toEqual(
      expect.arrayContaining(["hit", "99.9%", "in", "193 (351.2k)", "tps", "184", "ttft", "10.8s", "−837.6k · 0s idle"]),
    )
    const firstCardButton = nodes(cards[0]!, (entry) => entry.props.role === "button")[0]!
    ;(firstCardButton.props.onPress as () => void)()
    expect(drilled).toEqual([{ kind: "turn", value: "s1" }])
  })

  test("renders the compact native Go card and skips it when quota is absent", () => {
    const now = 1_800_000_000_000
    let opened = 0
    const card = native.renderGoCompactView({
      state: {
        kind: "ok",
        quota: {
          workspace: { id: "wrk", name: "Default" },
          rolling: { percent: 2, limited: false, resetsAt: now + 5 * 3_600_000 },
          weekly: { percent: 9, limited: false, resetsAt: now + 6 * 86_400_000 },
          monthly: { percent: 40, limited: false, resetsAt: now + 14 * 86_400_000 },
          observedAt: now,
        },
      },
      loading: false,
      name: "OpenCode Go",
      now,
      onPress: () => {
        opened += 1
      },
    })
    expect(card).toBeDefined()
    expect(card!.props.radius).toBe(8)
    expect(card!.props.role).toBe("button")
    expect(card!.props.hover).toBe("surface-hover")
    expect(card!.props.cursor).toBe("pointer")
    ;(card!.props.onPress as () => void)()
    expect(opened).toBe(1)
    const body = texts(card!)
    expect(body).toEqual(
      expect.arrayContaining(["OpenCode Go", "· Default", "5h", "weekly", "monthly", "2%", "40%"]),
    )
    const forecast = body.find((text) => text.includes("% at reset"))
    expect(forecast).toBeDefined()
    expect(forecast).toContain("%/day")
    expect(body.some((text) => text.startsWith("renews "))).toBe(true)
    // Without an onPress handler the card stays a plain card.
    const plain = native.renderGoCompactView({
      state: {
        kind: "ok",
        quota: {
          workspace: { id: "wrk", name: "Default" },
          rolling: { percent: 2, limited: false, resetsAt: now + 5 * 3_600_000 },
          weekly: { percent: 9, limited: false, resetsAt: now + 6 * 86_400_000 },
          monthly: { percent: 40, limited: false, resetsAt: now + 14 * 86_400_000 },
          observedAt: now,
        },
      },
      loading: false,
      name: "OpenCode Go",
      now,
    })
    expect(plain?.props.role).toBeUndefined()
    expect(plain?.props.onPress).toBeUndefined()

    expect(
      native.renderGoCompactView({ state: { kind: "none", reason: "subscription" }, loading: false, name: "Go", now }),
    ).toBeUndefined()
  })

  test("renders the scrollable view menu with every view and a selection callback", () => {
    const picked: string[] = []
    const views = ["overview", "go", "models", "tokens", "cache", "periods", "latency", "sessions", "turns", "db"]
    const menu = viewMenu.renderViewMenu({
      views,
      current: "overview",
      title: "View",
      labelOf: (view) => view.toUpperCase(),
      onPick: (view) => picked.push(view),
    })
    // The popover draws its own card surface and explicit width; the host
    // popover frame is transparent in some Desktop versions.
    expect(menu.type).toBe("col")
    expect(menu.props.w).toBe(232)
    expect(menu.props.fill).toBe("surface-2")
    const listbox = menu.children[0]!
    expect(listbox.type).toBe("listbox")
    expect(listbox.props.w).toBe("full")
    expect(listbox.props.maxH).toBe(viewMenu.VIEW_MENU_MAX_HEIGHT)
    expect(listbox.props.scrollY).toBe(true)
    expect(listbox.props.focusGroup).toBe(true)
    expect(listbox.props.role).toBeUndefined()
    expect(listbox.children).toHaveLength(views.length)
    expect(listbox.children[0]?.props.w).toBe("full")
    expect(listbox.children[0]?.props.selected).toBe(true)
    expect(listbox.children[0]?.props.fill).toBe("surface-selected")
    expect(listbox.children[1]?.props.selected).toBe(false)
    expect(listbox.children[1]?.props.fill).toBeUndefined()
    expect(listbox.children[0]?.props.role).toBeUndefined()
    const optionText = nodes(listbox.children[0]!, (entry) => entry.type === "text" && entry.props.content === "OVERVIEW")[0]!
    expect(optionText.props.size).toBe(14)
    expect(optionText.props.lineHeight).toBe(20)
    expect(optionText.props.weight).toBeUndefined()
    expect(optionText.props.color).toBe("text-chrome")
    const check = nodes(listbox.children[0]!, (entry) => entry.type === "text" && entry.props.content === "✓")[0]!
    expect(check.props.color).toBe("text-chrome")
    expect(texts(menu)).toContain("OVERVIEW")
    expect(texts(menu)).toContain("✓")
    ;(listbox.children[2]!.props.onPress as () => void)()
    expect(picked).toEqual(["models"])
    expect(viewMenu.VIEW_MENU_ID).toBe("usage-views")
  })
})
