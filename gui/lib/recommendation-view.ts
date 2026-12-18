import { formatCost, formatMoney, formatTokens } from "./core"
import {
  count,
  formatCount,
  formatGap,
  formatPercent,
} from "./panel-data"
import { RULE_DETAIL } from "./recommendations"
import { billedTokens } from "./usage"
import type {
  ContextStats,
  ConversationUsage,
  SourceAttribution,
  StartCostRow,
} from "./types"
import type { NativeBlock, NativeRow, NativeStat, NativeView } from "./view-model"

export type RecommendationDetailData =
  | { rule: "long-context"; stats: ContextStats }
  | { rule: "shell-output" | "subagent-reports" | "unused-skill"; attribution: SourceAttribution }
  | { rule: "heavy-start"; start: readonly StartCostRow[] }
  | { rule: "long-conversation"; conversations: readonly ConversationUsage[] }

function money(usage: { cost: number; listCost: number }, estimates: boolean): string {
  return (estimates ? formatMoney(usage.cost, usage.listCost) : undefined) ?? formatCost(usage.cost)
}

function titleOf(title: string): string {
  return title.trim() || "Untitled"
}

export function recommendationDetailView(
  title: string,
  rule: string,
  data: RecommendationDetailData | undefined,
  estimates = true,
): NativeView {
  const info = RULE_DETAIL[rule]
  const blocks: NativeBlock[] = []
  if (info === undefined) {
    blocks.push({ kind: "text", text: "no detail is available for this rule" })
    return { title, blocks }
  }
  blocks.push({ kind: "text", text: info.why, tone: "muted" })
  blocks.push({ kind: "text", text: info.action, tone: "base" })
  if (info.setting !== undefined) blocks.push({ kind: "text", text: `setting: ${info.setting}`, tone: "muted" })

  if (rule === "long-context") {
    const stats = data !== undefined && data.rule === "long-context" ? data.stats : undefined
    if (stats !== undefined) {
      blocks.push({
        kind: "metrics",
        title: "Measured context",
        metrics: [
          { label: "mean context", text: formatTokens(stats.meanContext), value: stats.meanContext },
          { label: "max context", text: formatTokens(stats.maxContext), value: stats.maxContext },
          {
            label: "over 300k",
            text: `${formatCount(stats.stepsOver300k)} of ${formatCount(stats.steps)} steps`,
            value: stats.stepsOver300k,
          },
        ],
      })
      blocks.push({ kind: "text", text: "threshold: max context > 300k and mean context at least ~300k (2 × 150k)" })
    }
  } else if (rule === "shell-output" || rule === "subagent-reports" || rule === "unused-skill") {
    const attribution = data !== undefined && "attribution" in data ? data.attribution : undefined
    if (attribution === undefined) return { title, blocks }
    if (attribution.truncated) {
      blocks.push({ kind: "callout", tone: "warning", text: "the period is too large to attribute sources without truncation" })
      return { title, blocks }
    }
    const totalDown = attribution.rows.reduce((sum, row) => sum + row.downstream, 0)
    const shareOf = (row: { downstream: number }): number | undefined =>
      totalDown > 0 ? row.downstream / totalDown : undefined
    const share = (row: { downstream: number }): NativeStat => ({
      label: "share",
      text: formatPercent(shareOf(row), 0),
      meter: shareOf(row) === undefined ? undefined : Math.max(0, Math.min(1, shareOf(row) ?? 0)),
      meterTone: "accent",
    })
    if (rule === "shell-output" || rule === "subagent-reports") {
      const key = rule === "shell-output" ? "shell" : "subagent result"
      const label = rule === "shell-output" ? "shell" : "sub-agent results"
      const row = attribution.rows.find((entry) => entry.key === key)
      blocks.push({
        kind: "rows",
        title: label,
        items:
          row === undefined
            ? []
            : [
                {
                  key: row.key,
                  title: label,
                  stats: [
                    { label: "items", text: formatCount(row.count) },
                    { label: "entered", text: `≈${formatTokens(row.growth)}` },
                    { label: "re-read", text: `≈${formatTokens(row.downstream)}` },
                    share(row),
                  ],
                },
              ],
        empty:
          rule === "shell-output"
            ? "no shell output attributed in this range"
            : "no sub-agent results attributed in this range",
      })
      blocks.push({
        kind: "text",
        text:
          rule === "shell-output"
            ? "threshold: shell accounts for more than 25% of re-read cost"
            : "threshold: sub-agent results account for more than 20% of re-read cost",
      })
    } else {
      const skills = attribution.rows
        .filter((entry) => entry.key === "skill" || entry.key.startsWith("skill:"))
        .sort((a, b) => b.count - a.count || a.downstream - b.downstream)
      const items: NativeRow[] = skills.slice(0, 20).map((entry) => ({
        key: entry.key,
        title: entry.key.startsWith("skill:") ? entry.key.slice(6) : "unnamed skill",
        stats: [
          { label: "loaded", text: formatCount(entry.count) },
          { label: "entered", text: `≈${formatTokens(entry.growth)}` },
          { label: "re-read", text: `≈${formatTokens(entry.downstream)}` },
          share(entry),
        ],
      }))
      blocks.push({
        kind: "rows",
        title: "Skills",
        items,
        ...(skills.length === 0 ? { empty: "no skill loads were attributed in this range" } : {}),
        ...(skills.length > 20 ? { more: `… ${count(skills.length - 20, "more skill")}` } : {}),
      })
      blocks.push({ kind: "text", text: "threshold: loaded at least 3 times and under 1% of re-read cost" })
      if (skills.some((entry) => entry.key === "skill")) {
        blocks.push({
          kind: "text",
          text: "Historical host data exposes only the generic skill tool, so those loads cannot be attributed to a specific skill; live skill activations record the skill name.",
        })
      }
    }
  } else if (rule === "heavy-start") {
    const start = data !== undefined && data.rule === "heavy-start" ? data.start : []
    const items: NativeRow[] = start.slice(0, 20).map((entry) => ({
      key: entry.agent,
      title: entry.agent,
      tone: entry.median > 40_000 ? "base" : "muted",
      stats: [
        { label: "median", text: `${formatTokens(entry.median)} tokens`, tone: entry.median > 40_000 ? "accent" : "muted" },
        { label: "new sessions", text: formatCount(entry.samples) },
      ],
      ...(entry.median > 40_000 ? { note: "above 40k" } : {}),
    }))
    blocks.push({
      kind: "rows",
      title: "Cost to start a session",
      items,
      ...(start.length === 0 ? { empty: "no new sessions started in this range" } : {}),
    })
    blocks.push({ kind: "text", text: "threshold: median first request above 40k tokens" })
  } else if (rule === "long-conversation") {
    const convs = data !== undefined && data.rule === "long-conversation" ? data.conversations : []
    const total = convs.reduce((sum, entry) => sum + billedTokens(entry.usage), 0)
    const long = convs
      .filter((entry) => entry.spanMs > 86_400_000)
      .sort((a, b) => billedTokens(b.usage) - billedTokens(a.usage))
    const items: NativeRow[] = long.slice(0, 15).map((entry) => {
      const tokens = billedTokens(entry.usage)
      const share = total > 0 ? tokens / total : undefined
      return {
        key: entry.rootID,
        title: titleOf(entry.title),
        subtitle: `${formatGap(entry.spanMs)}${entry.agents.length > 0 ? ` · ${entry.agents.join(", ")}` : ""}`,
        stats: [
          { label: "tokens", text: formatTokens(tokens) },
          {
            label: "share",
            text: formatPercent(share, 0),
            ...(share === undefined
              ? {}
              : { meter: Math.max(0, Math.min(1, share)), meterTone: "accent" as const }),
          },
          { label: "cost", text: money(entry.usage, estimates) },
        ],
        row: { kind: "conversation", value: entry.rootID },
      }
    })
    blocks.push({
      kind: "rows",
      title: "Conversations over 24 hours",
      items,
      ...(long.length === 0 ? { empty: "no conversation over 24 hours in this range" } : {}),
      ...(long.length > 15 ? { more: `… ${count(long.length - 15, "more conversation")}` } : {}),
    })
    blocks.push({ kind: "text", text: "threshold: span between the first and last step above 24 h" })
  }
  return { title, blocks }
}
