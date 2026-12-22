import { formatCost, formatMoney, formatTokens } from "./core"
import { count, formatCount, formatGap, formatPercent } from "./panel-data"
import { RULE_DETAIL } from "./recommendations"
import { billedTokens } from "./usage"
import type { ContextStats, ConversationUsage, SourceAttribution, StartCostRow } from "./types"
import type {
  NativeBlock,
  NativeTableCell,
  NativeTableColumn,
  NativeTableRow,
  NativeView,
} from "./view-model"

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

function textCell(text: string, tone?: "base" | "muted" | "accent" | "success" | "warning" | "danger"): NativeTableCell {
  return { text, ...(tone !== undefined ? { tone } : {}) }
}

const SOURCE_FIELDS: readonly NativeTableColumn[] = [
  { key: "source", label: "source", grow: 1.8, help: "Context source attributed to the recommendation." },
  { key: "items", label: "items", align: "right", grow: 0.75, hideBelow: 320, help: "Items or events attributed to this source." },
  { key: "entered", label: "entered", align: "right", grow: 1.05, help: "Context growth entered by this source (≈ attributed by size)." },
  { key: "reread", label: "re-read", align: "right", grow: 1.05, help: "Growth carried into later steps of the same chain (≈)." },
  { key: "share", label: "share", align: "right", grow: 1.2, help: "Share of the re-read cost attributed to this source." },
]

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
        help: "Context size measured across the steps in the selected range.",
        metrics: [
          {
            label: "mean context",
            text: formatTokens(stats.meanContext),
            value: stats.meanContext,
            help: "Mean prompt size per step in the range.",
          },
          {
            label: "max context",
            text: formatTokens(stats.maxContext),
            value: stats.maxContext,
            help: "Largest prompt recorded in a step in the range.",
          },
          {
            label: "over 300k",
            text: `${formatCount(stats.stepsOver300k)} of ${formatCount(stats.steps)} steps`,
            value: stats.stepsOver300k,
            help: "Steps whose prompt exceeded 300k tokens.",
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
    const shareCell = (row: { downstream: number }): NativeTableCell => {
      const ratio = shareOf(row)
      return {
        text: formatPercent(ratio, rule === "unused-skill" ? 1 : 0),
        ...(ratio !== undefined ? { meter: Math.max(0, Math.min(1, ratio)), meterTone: "accent" as const } : {}),
      }
    }
    if (rule === "shell-output" || rule === "subagent-reports") {
      const key = rule === "shell-output" ? "shell" : "subagent result"
      const label = rule === "shell-output" ? "shell" : "sub-agent results"
      const row = attribution.rows.find((entry) => entry.key === key)
      blocks.push({
        kind: "table",
        title: "Affected source",
        fields: SOURCE_FIELDS,
        rows:
          row === undefined
            ? []
            : [
                {
                  key: row.key,
                  cells: [
                    textCell(label),
                    textCell(formatCount(row.count)),
                    textCell(`≈${formatTokens(row.growth)}`),
                    textCell(`≈${formatTokens(row.downstream)}`),
                    shareCell(row),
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
      const rows: NativeTableRow[] = skills.slice(0, 20).map((entry) => ({
        key: entry.key,
        cells: [
          textCell(entry.key.startsWith("skill:") ? entry.key.slice(6) : "unnamed skill"),
          textCell(formatCount(entry.count)),
          textCell(`≈${formatTokens(entry.growth)}`),
          textCell(`≈${formatTokens(entry.downstream)}`),
          shareCell(entry),
        ],
      }))
      blocks.push({
        kind: "table",
        title: "Skills",
        fields: SOURCE_FIELDS,
        rows,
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
    const fields: readonly NativeTableColumn[] = [
      { key: "agent", label: "agent", grow: 1.8, help: "Agent that started the session." },
      {
        key: "median",
        label: "median tokens",
        align: "right",
        grow: 1.4,
        help: "Median prompt tokens of the first step of a new session, before your message.",
      },
      { key: "samples", label: "new sessions", align: "right", grow: 1, hideBelow: 320, help: "New sessions sampled for this agent." },
    ]
    const rows: NativeTableRow[] = start.slice(0, 20).map((entry) => {
      const heavy = entry.median > 40_000
      return {
        key: entry.agent,
        cells: [
          textCell(entry.agent),
          textCell(formatTokens(entry.median), heavy ? "accent" : "muted"),
          textCell(formatCount(entry.samples)),
        ],
        ...(heavy ? { note: "above 40k", noteTone: "warning" } : {}),
        ...(heavy ? {} : { tone: "muted" }),
      }
    })
    blocks.push({
      kind: "table",
      title: "Cost to start a session",
      fields,
      rows,
      ...(start.length === 0 ? { empty: "no new sessions started in this range" } : {}),
    })
    blocks.push({ kind: "text", text: "threshold: median first request above 40k tokens" })
  } else if (rule === "long-conversation") {
    const convs = data !== undefined && data.rule === "long-conversation" ? data.conversations : []
    const total = convs.reduce((sum, entry) => sum + billedTokens(entry.usage), 0)
    const long = convs
      .filter((entry) => entry.spanMs > 86_400_000)
      .sort((a, b) => billedTokens(b.usage) - billedTokens(a.usage))
    const fields: readonly NativeTableColumn[] = [
      { key: "title", label: "title", grow: 1.8, help: "Conversation title (root prompt)." },
      { key: "span", label: "span", align: "right", grow: 0.9, hideBelow: 380, help: "Time between the first and last step." },
      { key: "tokens", label: "tokens", align: "right", grow: 0.95, help: "Billed tokens: prompt + output (with reasoning)." },
      { key: "share", label: "share", align: "right", grow: 1.2, hideBelow: 340, help: "Share of billed tokens in the range." },
      { key: "cost", label: "cost", align: "right", grow: 0.95, help: "Money, not tokens: $0 is left out." },
    ]
    const rows: NativeTableRow[] = long.slice(0, 15).map((entry) => {
      const tokens = billedTokens(entry.usage)
      const share = total > 0 ? tokens / total : undefined
      return {
        key: entry.rootID,
        cells: [
          textCell(titleOf(entry.title)),
          textCell(formatGap(entry.spanMs)),
          textCell(formatTokens(tokens)),
          {
            text: formatPercent(share, 0),
            ...(share === undefined ? {} : { meter: Math.max(0, Math.min(1, share)), meterTone: "accent" as const }),
          },
          textCell(money(entry.usage, estimates)),
        ],
        ...(entry.agents.length > 0 ? { note: entry.agents.join(", ") } : {}),
        row: { kind: "conversation", value: entry.rootID },
      }
    })
    blocks.push({
      kind: "table",
      title: "Conversations over 24 hours",
      fields,
      rows,
      ...(long.length === 0 ? { empty: "no conversation over 24 hours in this range" } : {}),
      ...(long.length > 15 ? { more: `… ${count(long.length - 15, "more conversation")}` } : {}),
    })
    blocks.push({ kind: "text", text: "threshold: span between the first and last step above 24 h" })
  }
  return { title, blocks }
}
