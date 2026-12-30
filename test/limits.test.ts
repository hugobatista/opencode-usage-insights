import { describe, expect, test } from "bun:test"
import { MAX_HISTORY_WIDTH, MAX_PANEL_WIDTH, MAX_TURNS, clampPanelWidth, clampTurnsLimit, panelColumns } from "../gui/lib/limits"
import { UsageInsights } from "../server/rpc"

describe("the shared request limits", () => {
  test("match the RPC schemas", () => {
    expect(UsageInsights.methods.panel.input.properties.width.maximum).toBe(MAX_PANEL_WIDTH)
    expect(UsageInsights.methods.sessionInsights.input.properties.width.maximum).toBe(MAX_HISTORY_WIDTH)
    expect(UsageInsights.methods.sessionInsights.input.properties.limit.maximum).toBe(MAX_TURNS)
  })

  test("clamp a panel width before the RPC sees it", () => {
    expect(clampPanelWidth(20)).toBe(20)
    expect(clampPanelWidth(200)).toBe(200)
    expect(clampPanelWidth(201)).toBe(MAX_PANEL_WIDTH)
    expect(clampPanelWidth(999)).toBe(MAX_PANEL_WIDTH)
    expect(clampPanelWidth(19)).toBe(20)
    expect(clampPanelWidth(60.6)).toBe(61)
    expect(clampPanelWidth(Number.NaN)).toBe(20)
  })

  test("turn a measured body into the grid the server formats", () => {
    // 496px of body at a 7.2px advance: the default 520px panel less padding.
    expect(panelColumns(496, 7.2)).toBe(68)
    expect(panelColumns(700, 7.2)).toBe(97)
    expect(panelColumns(495, 7.2)).toBe(68)
    expect(panelColumns(494, 7.2)).toBe(68)
    expect(panelColumns(3_600, 7.2)).toBe(MAX_PANEL_WIDTH)
    // A body that is not laid out yields 0, which the caller keeps as "no
    // measurement" instead of asking the server for the minimum panel.
    expect(panelColumns(0, 7.2)).toBe(0)
    expect(panelColumns(-10, 7.2)).toBe(0)
    expect(panelColumns(Number.NaN, 7.2)).toBe(0)
    expect(panelColumns(496, 0)).toBe(0)
  })

  test("clamp a turn limit before the RPC sees it", () => {
    expect(clampTurnsLimit(1)).toBe(1)
    expect(clampTurnsLimit(8)).toBe(8)
    expect(clampTurnsLimit(50)).toBe(50)
    expect(clampTurnsLimit(51)).toBe(MAX_TURNS)
    expect(clampTurnsLimit(500)).toBe(MAX_TURNS)
    expect(clampTurnsLimit(0)).toBe(1)
    expect(clampTurnsLimit(8.4)).toBe(8)
    expect(clampTurnsLimit(Number.NaN)).toBe(1)
  })
})
