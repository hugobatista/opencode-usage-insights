import { describe, expect, test } from "bun:test"
import {
  chartAxis,
  chartColumns,
  hitTone,
  lossLegendItem,
  meterBar,
  packParts,
  part,
  rangeBarParts,
  stackedBar,
  textOf,
  truncateRich,
} from "../gui/lib/graph"

const plain = (parts: readonly { text: string }[]): string => parts.map((item) => item.text).join("")

describe("graph primitives", () => {
  test("stacked bars fill the width in proportion and keep the segment tones", () => {
    const parts = stackedBar([
      { value: 75, tone: "success" },
      { value: 20, tone: "accent" },
      { value: 5, tone: "muted" },
    ], 20)
    expect(plain(parts)).toBe("█".repeat(20))
    expect(parts.map((item) => [item.text.length, item.tone])).toEqual([
      [15, "success"],
      [4, "accent"],
      [1, "muted"],
    ])
    const empty = stackedBar([], 8)
    expect(plain(empty)).toBe("░░░░░░░░")
    expect(empty[0]!.tone).toBe("muted")
    // A tiny segment stays visible on a wide bar.
    expect(stackedBar([{ value: 99_999, tone: "success" }, { value: 1, tone: "accent" }], 10).some((item) => item.tone === "accent")).toBe(true)
  })

  test("meter bars use a filled block and a track and clamp out-of-range ratios", () => {
    const bar = meterBar(0.25, 8, "success")
    expect(plain(bar)).toBe("██░░░░░░")
    expect(bar[0]!.tone).toBe("success")
    expect(plain(meterBar(undefined, 4, "accent"))).toBe("░░░░")
    expect(plain(meterBar(2, 4, "accent"))).toBe("████")
  })

  test("hit tone follows the 85% threshold", () => {
    expect(hitTone(0.9)).toBe("success")
    expect(hitTone(0.85)).toBe("success")
    expect(hitTone(0.849)).toBe("warning")
    expect(hitTone(undefined)).toBe("muted")
  })

  test("packParts wraps at separators inside the width and keeps indentation", () => {
    const lines = packParts(
      [
        [part("prompt 357k", "base")],
        [part("in 17k", "base")],
        [part("out 900", "base")],
        [part("cost $0.42", "base")],
      ],
      24,
      { firstIndent: "  ", indent: "  " },
    )
    expect(lines.length).toBeGreaterThan(1)
    for (const line of lines) expect(line.text.length).toBeLessThanOrEqual(24)
    expect(lines[0]!.text.startsWith("  prompt")).toBe(true)
    expect(lines.slice(1).every((line) => line.text.startsWith("  "))).toBe(true)
    expect(textOf(lines.flatMap((line) => line.parts ?? []))).not.toContain("\n")
    // An oversized item is hard-wrapped instead of overflowing.
    const long = packParts([[part("x".repeat(40), "warning")]], 12)
    expect(long).toHaveLength(4)
    for (const line of long) {
      expect(line.text.length).toBeLessThanOrEqual(12)
      expect(line.parts?.every((item) => item.tone === "warning")).toBe(true)
    }
  })

  test("column charts draw three rows and a shared warning marker above loss columns", () => {
    const result = chartColumns(
      [
        { total: 100, segments: [{ value: 80, tone: "success" }, { value: 20, tone: "accent" }] },
        { total: 50, segments: [{ value: 10, tone: "success" }, { value: 40, tone: "accent" }] },
        { total: 25, segments: [{ value: 25, tone: "success" }] },
      ],
      { width: 20, height: 3, losses: [1] },
    )
    // Marker row, then three chart rows.
    expect(result.lines).toHaveLength(4)
    expect(result.lines[0]!.text).toContain("⚠")
    const marker = result.lines[0]!
    expect(marker.parts?.some((item) => item.tone === "warning" && item.text === "⚠")).toBe(true)
    expect(result.lines.slice(1).every((line) => line.text.length <= 20)).toBe(true)
    expect(result.lines.slice(1).some((line) => line.text.includes("█") || line.text.includes("▄") || line.text.includes("▃"))).toBe(true)
    const tones = new Set(result.lines.slice(1).flatMap((line) => (line.parts ?? []).map((item) => item.tone)))
    expect(tones.has("success")).toBe(true)
    expect(tones.has("accent")).toBe(true)
    const withoutLoss = chartColumns([{ total: 10 }, { total: 5 }], { width: 12, height: 2 })
    expect(withoutLoss.lines.some((line) => line.text.includes("⚠"))).toBe(false)
    expect(chartColumns([], { width: 12 }).lines).toEqual([])
  })

  test("column charts aggregate more columns than the width", () => {
    const columns = Array.from({ length: 40 }, () => ({ total: 10, segments: [{ value: 10, tone: "success" as const }] }))
    const result = chartColumns(columns, { width: 8, height: 2, losses: [39] })
    expect(result.layout.count).toBeLessThanOrEqual(8)
    expect(result.layout.used).toBeLessThanOrEqual(8)
    expect(result.lines.every((line) => line.text.length <= 8)).toBe(true)
    expect(result.lines[0]!.text).toContain("⚠")
  })

  test("chart axes place first/middle/last labels inside the chart width", () => {
    const chart = chartColumns([{ total: 1 }, { total: 2 }, { total: 3 }, { total: 4 }], { width: 20, height: 1 })
    const axis = chartAxis(chart.layout, [
      { index: 0, text: "#1" },
      { index: 2, text: "#3" },
      { index: 3, text: "#4" },
    ], 20)
    expect(axis).toHaveLength(1)
    expect(axis[0]!.text.startsWith("#1")).toBe(true)
    expect(axis[0]!.text.endsWith("#4")).toBe(true)
    expect(axis[0]!.text.length).toBeLessThanOrEqual(20)
  })

  test("range bars and loss legends carry the same tones in every view", () => {
    const bar = rangeBarParts(10, 20, 40, 40, 16, "accent")
    expect(plain(bar)).toBe("····████▒▒▒▒▒▒▒▒")
    expect(bar.some((item) => item.tone === "accent")).toBe(true)
    expect(plain(lossLegendItem())).toBe("⚠ cache loss")
    expect(lossLegendItem().every((item) => item.tone === "warning")).toBe(true)
    expect(plain(rangeBarParts(undefined, undefined, undefined, 1, 4))).toBe("····")
    const equal = rangeBarParts(5, 5, 5, 5, 8)
    expect(plain(equal)).toContain("█")
    expect(plain(equal)).toHaveLength(8)
  })

  test("truncateRich keeps the ellipsis in the tone of the run it cuts", () => {
    const parts = [part("abcd", "success"), part("efgh", "accent")]
    expect(plain(truncateRich(parts, 5))).toBe("abcd…")
    expect(truncateRich(parts, 2)[0]).toEqual({ text: "a…", tone: "success" })
    expect(truncateRich(parts, 1)).toEqual([{ text: "…" }])
    expect(plain(truncateRich(parts, 8))).toBe("abcdefgh")
  })
})
