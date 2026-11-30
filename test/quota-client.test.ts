import { describe, expect, test } from "bun:test"
import { fetchGoQuota, normalizeQuota } from "../src/quota-client"

const DATA = {
  workspace: { id: "wrk_test", name: "Default", usageURL: "https://opencode.ai/console/wrk_test/activity/overview" },
  go: {
    rolling: { percent: 2, limited: false, resetsAt: 1_000 },
    weekly: { percent: 9, limited: false, resetsAt: 2_000 },
    monthly: { percent: 40, limited: false, resetsAt: 3_000 },
  },
  budgets: [],
}

describe("normalizeQuota", () => {
  test("maps a full payload into the plugin's quota type", () => {
    const result = normalizeQuota(DATA, 500)
    expect(result).toEqual({
      kind: "ok",
      quota: {
        workspace: { id: "wrk_test", name: "Default", usageURL: "https://opencode.ai/console/wrk_test/activity/overview" },
        rolling: { percent: 2, limited: false, resetsAt: 1_000 },
        weekly: { percent: 9, limited: false, resetsAt: 2_000 },
        monthly: { percent: 40, limited: false, resetsAt: 3_000 },
        observedAt: 500,
      },
    })
  })

  test("null means the Console is not connected", () => {
    expect(normalizeQuota(null)).toEqual({ kind: "none", reason: "console" })
    expect(normalizeQuota(undefined)).toEqual({ kind: "none", reason: "console" })
  })

  test("a workspace without go means there is no Go subscription", () => {
    expect(normalizeQuota({ workspace: { id: "wrk" } })).toEqual({ kind: "none", reason: "subscription" })
    expect(normalizeQuota({ workspace: { id: "wrk" }, go: null })).toEqual({ kind: "none", reason: "subscription" })
  })

  test("a partial meter set is not a usable Go subscription", () => {
    expect(normalizeQuota({ ...DATA, go: { ...DATA.go, monthly: undefined } })).toEqual({
      kind: "none",
      reason: "subscription",
    })
  })

  test("clamps percentages and drops unknown workspace fields", () => {
    const result = normalizeQuota(
      {
        ...DATA,
        workspace: { id: "wrk", name: 42, usageURL: null },
        go: { ...DATA.go, monthly: { percent: 140, limited: true, resetsAt: 3_000 } },
      },
      1,
    )
    expect(result).toEqual({
      kind: "ok",
      quota: {
        workspace: { id: "wrk" },
        rolling: { percent: 2, limited: false, resetsAt: 1_000 },
        weekly: { percent: 9, limited: false, resetsAt: 2_000 },
        monthly: { percent: 100, limited: true, resetsAt: 3_000 },
        observedAt: 1,
      },
    })
  })
})

describe("fetchGoQuota", () => {
  test("calls the host's experimental usage endpoint with the location", async () => {
    const calls: unknown[][] = []
    const client = {
      experimental: {
        usage: {
          limits: (...args: unknown[]) => {
            calls.push(args)
            return Promise.resolve({ location: { directory: "/project" }, data: DATA })
          },
        },
      },
    }
    const result = await fetchGoQuota(client as never, { directory: "/project" })
    expect(result.kind).toBe("ok")
    expect(calls).toEqual([[{ location: { directory: "/project" } }, undefined]])
  })

  test("keeps the abort signal on the request", async () => {
    const controller = new AbortController()
    let received: unknown
    const client = {
      experimental: {
        usage: {
          limits: (_input: unknown, options: { signal?: AbortSignal }) => {
            received = options?.signal
            return Promise.resolve({ data: DATA })
          },
        },
      },
    }
    await fetchGoQuota(client as never, undefined, controller.signal)
    expect(received).toBe(controller.signal)
  })

  test("explains a host without the endpoint", async () => {
    await expect(fetchGoQuota({} as never)).rejects.toThrow("does not expose Go usage limits")
  })

  test("propagates a host error", async () => {
    const client = {
      experimental: { usage: { limits: () => Promise.reject(new Error("forbidden")) } },
    }
    await expect(fetchGoQuota(client as never)).rejects.toThrow("forbidden")
  })
})
