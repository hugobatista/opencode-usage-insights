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
}

mock.module("@opencode/ui", () => ({ default: fakeUi }))

const nativeModulePath = ["..", "gui", "native.ts"].join("/")
const native = (await import(nativeModulePath)) as {
  renderNativeView: (view: NativeView, options?: Record<string, unknown>) => FakeNode
  renderGoCompactView: (options: {
    state?: unknown
    loading: boolean
    error?: string | undefined
    name: string
    now: number
  }) => FakeNode | undefined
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
            { value: 90, tone: "success" },
            { value: 10, tone: "accent" },
            { value: 5, tone: "muted" },
          ],
          legend: [
            { label: "cached 90k", tone: "success" },
            { label: "cache loss", tone: "warning", loss: true },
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
        { kind: "kv", title: "Database", pairs: [{ label: "schema", value: "v10" }] },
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

  test("renders the compact native Go card and skips it when quota is absent", () => {
    const now = 1_800_000_000_000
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
    })
    expect(card).toBeDefined()
    expect(card!.props.radius).toBe(8)
    const body = texts(card!)
    expect(body).toEqual(
      expect.arrayContaining(["OpenCode Go", "· Default", "5h", "weekly", "monthly", "2%", "40%"]),
    )
    const forecast = body.find((text) => text.includes("% at reset"))
    expect(forecast).toBeDefined()
    expect(forecast).toContain("%/day")
    expect(body.some((text) => text.startsWith("renews "))).toBe(true)

    expect(
      native.renderGoCompactView({ state: { kind: "none", reason: "subscription" }, loading: false, name: "Go", now }),
    ).toBeUndefined()
  })
})
