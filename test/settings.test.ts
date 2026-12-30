import { describe, expect, test } from "bun:test"
import { DEFAULT_FIELDS, DEFAULT_LABELS } from "../gui/lib/core"
import { UsageInsightsSettings } from "../server/settings-rpc"
import {
  DEFAULT_USAGE_SETTINGS,
  MAX_LABEL_LENGTH,
  defaultSettingsEnvelope,
  defaultUsageSettings,
  isValidTurnsShown,
  mergeUsagePatches,
  mergeUsageSettings,
  parseTurnsShown,
  resolveUsageSettings,
  sanitizeSettingsEnvelope,
  sanitizeUsageSettings,
  serverPolicy,
} from "../gui/lib/settings"

describe("the shared settings model", () => {
  test("the defaults are fresh objects, not the module constant", () => {
    const first = defaultUsageSettings()
    const second = defaultUsageSettings()
    first.fields.cost = false
    first.labels.turn = "changed"
    expect(second.fields.cost).toBe(true)
    expect(second.labels.turn).toBe(DEFAULT_USAGE_SETTINGS.labels.turn)
    expect(second).not.toBe(first)
  })

  test("sanitize fills missing fields and drops invalid values", () => {
    const settings = sanitizeUsageSettings({
      pricing: false,
      turnTotals: "sum",
      fields: { cost: false, clock: "yes" },
      labels: { turn: "step", delta: 42 },
      turnsShown: 900,
      quotaName: "  Go Plus  ",
    })
    expect(settings.pricing).toBe(false)
    expect(settings.turnTotals).toBe("sum")
    expect(settings.fields.cost).toBe(false)
    // A non-boolean does not overwrite the default.
    expect(settings.fields.clock).toBe(true)
    expect(settings.labels.turn).toBe("step")
    expect(settings.labels.delta).toBe(DEFAULT_USAGE_SETTINGS.labels.delta)
    expect(settings.turnsShown).toBe(50)
    expect(settings.quotaName).toBe("Go Plus")
  })

  test("sanitize keeps an unknown turn total on the default and clamps a low turn count", () => {
    const settings = sanitizeUsageSettings({ turnTotals: "median", turnsShown: -3 })
    expect(settings.turnTotals).toBe("latest")
    expect(settings.turnsShown).toBe(1)
    expect(sanitizeUsageSettings({ debug: true }).debug).toBe(true)
    expect(sanitizeUsageSettings({ debug: "yes" }).debug).toBe(false)
    expect(sanitizeUsageSettings({ enabled: false, capture: false })).toMatchObject({
      enabled: false,
      capture: false,
    })
    expect(sanitizeUsageSettings({ enabled: "no", capture: 1 })).toMatchObject({
      enabled: true,
      capture: true,
    })
  })

  test("sanitize limits the label length and strips terminal controls", () => {
    const settings = sanitizeUsageSettings({
      labels: { turn: `x${"y".repeat(MAX_LABEL_LENGTH + 20)}\u001b[31m` },
      quotaName: "Go\nPlus",
    })
    expect(settings.labels.turn.length).toBe(MAX_LABEL_LENGTH)
    expect(settings.labels.turn).not.toContain("\u001b")
    expect(settings.quotaName).toBe("GoPlus")
  })

  test("a patch merges the nested line objects instead of replacing them", () => {
    const current = defaultUsageSettings()
    const next = mergeUsageSettings(current, {
      fields: { cost: false },
      labels: { turn: "step" },
      turnsShown: 12,
    })
    expect(next.fields.cost).toBe(false)
    expect(next.fields.clock).toBe(true)
    expect(next.labels.turn).toBe("step")
    expect(next.labels.session).toBe("sess")
    expect(next.turnsShown).toBe(12)
    expect(next.pricing).toBe(true)
  })

  test("an invalid patch entry does not replace a good value", () => {
    const current = mergeUsageSettings(defaultUsageSettings(), { pricing: false })
    const next = mergeUsageSettings(current, { pricing: "off" as never, turnTotals: "median" as never })
    expect(next.pricing).toBe(false)
    expect(next.turnTotals).toBe("latest")
  })

  test("two patches merge their nested objects", () => {
    const patch = mergeUsagePatches(
      { fields: { cost: false }, labels: { turn: "step" } },
      { fields: { clock: false }, labels: { session: "s" } },
    )
    expect(patch.fields).toEqual({ cost: false, clock: false })
    expect(patch.labels).toEqual({ turn: "step", session: "s" })
  })

  test("an envelope sanitizes both the settings and the policy", () => {
    const envelope = sanitizeSettingsEnvelope({
      settings: { panel: false },
      policy: { maintenance: false, exposePaths: true },
    })
    expect(envelope.settings.panel).toBe(false)
    expect(envelope.policy).toEqual({ maintenance: false, exposePaths: true })
    expect(defaultSettingsEnvelope().policy).toEqual({ maintenance: true, exposePaths: false })
  })

  test("the resolved view derives the format, the clamped limit and the subscription name", () => {
    const settings = sanitizeUsageSettings({ pricing: false, turnsShown: 99, quotaName: "  " })
    const resolved = resolveUsageSettings(settings)
    expect(resolved.format.estimates).toBe(false)
    expect(resolved.format.turnTotals).toBe("latest")
    expect(resolved.turnsShown).toBe(50)
    expect(resolved.quotaName).toBeUndefined()
  })

  test("an older stored sidebarTurns value still fills turnsShown", () => {
    expect(sanitizeUsageSettings({ sidebarTurns: 12 }).turnsShown).toBe(12)
    expect(sanitizeUsageSettings({ sidebarTurns: 12, turnsShown: 5 }).turnsShown).toBe(5)
  })

  test("turns shown validation accepts only whole numbers in range", () => {
    expect(isValidTurnsShown("1")).toBe(true)
    expect(isValidTurnsShown("50")).toBe(true)
    expect(isValidTurnsShown("0")).toBe(false)
    expect(isValidTurnsShown("51")).toBe(false)
    expect(isValidTurnsShown("")).toBe(false)
    expect(isValidTurnsShown("two")).toBe(false)
    expect(parseTurnsShown("12")).toBe(12)
    expect(parseTurnsShown("12.4")).toBeUndefined()
    expect(parseTurnsShown("99")).toBeUndefined()
  })

  test("the settings RPC schema covers every stored setting and line key", () => {
    const schema = (UsageInsightsSettings as unknown as {
      methods: { get: { output: { properties: { settings: { properties: Record<string, any> } } } } }
    }).methods.get.output.properties.settings
    expect(Object.keys(schema.properties).sort()).toEqual(Object.keys(DEFAULT_USAGE_SETTINGS).sort())
    expect(Object.keys(schema.properties.fields.properties).sort()).toEqual(Object.keys(DEFAULT_FIELDS).sort())
    expect(Object.keys(schema.properties.labels.properties).sort()).toEqual(Object.keys(DEFAULT_LABELS).sort())
  })

  test("the server policy is read from the environment with safe defaults", () => {
    expect(serverPolicy({})).toEqual({ maintenance: true, exposePaths: false })
    expect(serverPolicy({ OPENCODE_USAGE_INSIGHTS_MAINTENANCE: "0" })).toEqual({
      maintenance: false,
      exposePaths: false,
    })
    expect(serverPolicy({ OPENCODE_USAGE_INSIGHTS_EXPOSE_PATHS: "1" })).toEqual({
      maintenance: true,
      exposePaths: true,
    })
    expect(serverPolicy({ OPENCODE_USAGE_INSIGHTS_MAINTENANCE: "maybe" }).maintenance).toBe(true)
  })
})
