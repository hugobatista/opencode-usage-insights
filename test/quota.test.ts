import { describe, expect, test } from "bun:test"
import {
  previousCycleStart,
  forecastMonthly,
  meterSeverity,
  metersSeverity,
  quotaSeverity,
  quotaBar,
  quotaChart,
  quotaStatus,
  formatRenewal,
  formatRenewalCompact,
  formatCountdown,
  type GoMeter,
  type GoQuota,
} from "../gui/lib/quota"

const DAY = 24 * 60 * 60 * 1000
const END = Date.UTC(2026, 11, 15, 0, 0, 0)
const START = Date.UTC(2026, 10, 15, 0, 0, 0)

function meter(overrides: Partial<GoMeter> = {}): GoMeter {
  return { percent: 40, limited: false, resetsAt: END, ...overrides }
}

function quota(overrides: Partial<GoQuota> = {}): GoQuota {
  return {
    rolling: meter({ percent: 2, resetsAt: END }),
    weekly: meter({ percent: 9, resetsAt: END }),
    monthly: meter(),
    observedAt: END - DAY,
    ...overrides,
  }
}

describe("previousCycleStart", () => {
  test("uses the same day in the previous month", () => {
    expect(new Date(previousCycleStart(END)).toISOString()).toBe(new Date(START).toISOString())
  })

  test("clamps to the last day of a shorter month", () => {
    const end = Date.UTC(2026, 2, 31, 12, 30)
    expect(new Date(previousCycleStart(end)).toISOString()).toBe(new Date(Date.UTC(2026, 1, 28, 12, 30)).toISOString())
  })

  test("handles January without overflowing the year", () => {
    const end = Date.UTC(2027, 0, 10, 8, 0)
    expect(new Date(previousCycleStart(end)).toISOString()).toBe(new Date(Date.UTC(2026, 11, 10, 8, 0)).toISOString())
  })
})

describe("monthly forecast", () => {
  test("projects the cycle's average pace to the reset", () => {
    // 16 days used of a 30/31-day cycle, 14 days left.
    const now = Date.UTC(2026, 11, 1, 0, 0)
    const forecast = forecastMonthly(meter(), now)
    expect(forecast.available).toBe(true)
    expect(forecast.startAt).toBe(START)
    expect(forecast.endAt).toBe(END)
    expect(forecast.ratePerDay).toBeCloseTo(2.5, 5)
    expect(forecast.projectedPercent).toBeCloseTo(75, 5)
    expect(forecast.willExhaust).toBe(false)
    expect(forecast.exhaustAt).toBeUndefined()
  })

  test("finds the exhaustion instant when the pace passes 100%", () => {
    // 24 of 30 days elapsed, 6 days left, 90% used: 3.75%/day.
    const now = Date.UTC(2026, 11, 9, 0, 0)
    const forecast = forecastMonthly(meter({ percent: 90 }), now)
    expect(forecast.available).toBe(true)
    expect(forecast.projectedPercent).toBeCloseTo(112.5, 5)
    expect(forecast.willExhaust).toBe(true)
    expect(forecast.exhaustAt).toBeCloseTo(now + (10 / 3.75) * DAY, 0)
  })

  test("does not invent a forecast before the cycle has any signal", () => {
    const now = START + 10 * 60 * 1000
    const forecast = forecastMonthly(meter({ percent: 2 }), now)
    expect(forecast.available).toBe(false)
    expect(forecast.willExhaust).toBe(false)
    expect(forecast.ratePerDay).toBe(0)
  })

  test("zero usage is a valid projection", () => {
    const now = Date.UTC(2026, 11, 1, 0, 0)
    const forecast = forecastMonthly(meter({ percent: 0 }), now)
    expect(forecast.available).toBe(true)
    expect(forecast.projectedPercent).toBe(0)
    expect(forecast.willExhaust).toBe(false)
  })

  test("a limited meter is reached and has no projection", () => {
    const forecast = forecastMonthly(meter({ percent: 100, limited: true }), Date.UTC(2026, 11, 1, 0, 0))
    expect(forecast.reached).toBe(true)
    expect(forecast.available).toBe(false)
    expect(forecast.projectedPercent).toBe(100)
    expect(forecast.willExhaust).toBe(false)
  })

  test("a passed reset is not projected", () => {
    const forecast = forecastMonthly(meter(), END + DAY)
    expect(forecast.available).toBe(false)
    expect(forecast.remainingMs).toBe(0)
  })
})

describe("forecast severity", () => {
  test("is normal below 90% at the reset", () => {
    const forecast = forecastMonthly(meter(), Date.UTC(2026, 11, 1, 0, 0))
    expect(forecast.projectedPercent).toBeCloseTo(75, 5)
    expect(forecast.severity).toBe("normal")
  })

  test("warns from 90% at the reset", () => {
    const forecast = forecastMonthly(meter({ percent: 75 }), Date.UTC(2026, 11, 9, 0, 0))
    expect(forecast.projectedPercent).toBeCloseTo(93.75, 5)
    expect(forecast.severity).toBe("warning")
  })

  test("turns danger when the allowance runs out before the reset", () => {
    const forecast = forecastMonthly(meter({ percent: 90 }), Date.UTC(2026, 11, 9, 0, 0))
    expect(forecast.willExhaust).toBe(true)
    expect(forecast.severity).toBe("danger")
  })

  test("a reached meter is danger", () => {
    const forecast = forecastMonthly(meter({ percent: 100, limited: true }), Date.UTC(2026, 11, 1, 0, 0))
    expect(forecast.severity).toBe("danger")
  })

  test("a cycle too young for a projection stays normal", () => {
    const forecast = forecastMonthly(meter({ percent: 2 }), START + 10 * 60 * 1000)
    expect(forecast.available).toBe(false)
    expect(forecast.severity).toBe("normal")
  })
})

describe("meter severity", () => {
  test("is normal below the shared 90% band", () => {
    expect(meterSeverity(meter({ percent: 0 }))).toBe("normal")
    expect(meterSeverity(meter({ percent: 89 }))).toBe("normal")
  })

  test("warns from 90%", () => {
    expect(meterSeverity(meter({ percent: 90 }))).toBe("warning")
    expect(meterSeverity(meter({ percent: 99 }))).toBe("warning")
  })

  test("turns danger at 100% or when the host limits the meter", () => {
    expect(meterSeverity(meter({ percent: 100 }))).toBe("danger")
    expect(meterSeverity(meter({ percent: 12, limited: true }))).toBe("danger")
  })

  test("does not trust a non-finite percentage", () => {
    expect(meterSeverity(meter({ percent: Number.NaN }))).toBe("normal")
  })
})

describe("quota severity", () => {
  test("takes the worst of the three meters", () => {
    expect(metersSeverity(quota())).toBe("normal")
    expect(metersSeverity(quota({ weekly: meter({ percent: 90 }) }))).toBe("warning")
    expect(metersSeverity(quota({ rolling: meter({ percent: 100, limited: true }) }))).toBe("danger")
    expect(metersSeverity(quota({ monthly: meter({ percent: 100, limited: true }) }))).toBe("danger")
  })

  test("keeps the forecast out of the meters-only severity", () => {
    const now = Date.UTC(2026, 11, 9, 0, 0)
    // 90% at day 24 of 30 projects 112.5%: the forecast is danger while the
    // current monthly meter is only warning.
    expect(metersSeverity(quota({ monthly: meter({ percent: 90 }) }))).toBe("warning")
    expect(quotaSeverity(quota({ monthly: meter({ percent: 90 }) }), now)).toBe("danger")
  })

  test("a warning forecast lifts the badge without a warning meter", () => {
    const now = Date.UTC(2026, 11, 9, 0, 0)
    const value = quota({ monthly: meter({ percent: 75 }) })
    expect(metersSeverity(value)).toBe("normal")
    expect(quotaSeverity(value, now)).toBe("warning")
  })

  test("is normal when every meter and the forecast are normal", () => {
    expect(quotaSeverity(quota(), Date.UTC(2026, 11, 1, 0, 0))).toBe("normal")
  })

  test("a warning meter lifts the whole badge to warning", () => {
    expect(quotaSeverity(quota({ rolling: meter({ percent: 92 }) }), Date.UTC(2026, 11, 1, 0, 0))).toBe("warning")
  })
})

describe("chart and formatting", () => {
  test("clamps the projection into a 0-100 track and marks overshoot", () => {
    const now = Date.UTC(2026, 11, 9, 0, 0)
    const chart = quotaChart(meter({ percent: 90 }), now)
    expect(chart.current).toBe(90)
    expect(chart.forecast).toBe(100)
    expect(chart.projectedPercent).toBe(113)
    expect(chart.ratePerDay).toBeCloseTo(3.75, 5)
    expect(chart.headroom).toBe(0)
    expect(chart.over).toBe(true)
    expect(chart.reached).toBe(false)
    expect(chart.severity).toBe("danger")
  })

  test("keeps the unclamped projection for the text beside the track", () => {
    const now = Date.UTC(2026, 11, 1, 0, 0)
    const chart = quotaChart(meter(), now)
    expect(chart.current).toBe(40)
    expect(chart.forecast).toBe(75)
    expect(chart.projectedPercent).toBe(75)
    expect(chart.ratePerDay).toBeCloseTo(2.5, 5)
    expect(chart.headroom).toBe(25)
    expect(chart.over).toBe(false)
  })

  test("formats the renewal in the requested zone", () => {
    const at = Date.UTC(2026, 11, 15, 22, 6)
    expect(formatRenewal(at, "UTC")).toBe("15 Dec 2026 22:06")
    expect(formatRenewalCompact(at, "UTC")).toBe("15 Dec 22:06")
    expect(formatRenewal(Number.NaN, "UTC")).toBe("–")
  })

  test("pads the renewal fields and rejects invalid dates", () => {
    const at = Date.UTC(2026, 0, 5, 0, 7)
    expect(formatRenewal(at, "UTC")).toBe("05 Jan 2026 00:07")
    expect(formatRenewalCompact(at, "UTC")).toBe("05 Jan 00:07")
    expect(formatRenewal(Number.POSITIVE_INFINITY, "UTC")).toBe("–")
    expect(formatRenewal(8_640_000_000_000_001, "UTC")).toBe("–")
    expect(formatRenewalCompact(8_640_000_000_000_001, "UTC")).toBe("–")
  })

  test("renders a ten-cell bar and a countdown", () => {
    expect(quotaBar(40, 10)).toBe("[####------]")
    expect(quotaBar(2, 10)).toBe("[#---------]")
    expect(quotaBar(0, 10)).toBe("[----------]")
    expect(quotaBar(100, 10)).toBe("[##########]")
    expect(formatCountdown(END, END - 2 * DAY - 4 * 60 * 60 * 1000)).toBe("2d4h")
    expect(formatCountdown(END, END + 1)).toBe("due")
  })

  test("names the window that reached its limit", () => {
    expect(quotaStatus(quota())).toBe("active")
    expect(quotaStatus(quota({ monthly: meter({ percent: 100, limited: true }) }))).toBe("monthly limit reached")
    expect(
      quotaStatus(
        quota({
          rolling: meter({ percent: 100, limited: true }),
          weekly: meter({ percent: 100, limited: true }),
        }),
      ),
    ).toBe("5-hour / weekly limit reached")
  })
})
