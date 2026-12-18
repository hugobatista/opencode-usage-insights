import type { Context } from "@opencode/plugin/tui/context"
import { DEFAULT_FIELDS, DEFAULT_LABELS, type LineFields, type LineLabels } from "../gui/lib/core"
import { sanitizeText } from "../gui/lib/text"
import { formatBytes, type DebugInfo } from "./debug-client"
import { PLUGIN_VERSION } from "./version"
import {
  MAX_LABEL_LENGTH,
  MAX_QUOTA_NAME_LENGTH,
  parseSidebarTurns,
  type ServerPolicy,
  type UsageSettings,
  type UsageSettingsPatch,
} from "../gui/lib/settings"

/**
 * The TUI's settings editor. The TUI SDK has no plugin settings page, so the
 * editor is a command (`/insights-settings` or the command palette) that opens
 * the host's native select/prompt/confirm dialogs. Every change goes through
 * the shared settings RPC, so the Desktop and every other TUI follow it
 * immediately.
 */

export type SettingsDialogState = {
  readonly settings: () => UsageSettings
  readonly policy: () => ServerPolicy
  readonly error: () => string | undefined
  refresh(): Promise<void>
  update(patch: UsageSettingsPatch): Promise<void>
  reset(): Promise<void>
  readonly debugInfo: () => DebugInfo | undefined
  clearDebug(): Promise<void>
}

type MainChoice =
  | "enabled"
  | "capture"
  | "pricing"
  | "turnTotals"
  | "fields"
  | "labels"
  | "panel"
  | "sidebar"
  | "sidebarTurns"
  | "quota"
  | "quotaName"
  | "debug"
  | "debugInfo"
  | "debugClear"
  | "retry"
  | "reset"
  | "done"

const FIELD_TITLES: Record<keyof LineFields, string> = {
  clock: "Clock",
  delta: "Time since previous prompt",
  model: "Provider and model",
  variant: "Model variant",
  turn: "Turn label prefix",
  session: "Session totals",
  reasoning: "Reasoning tokens",
  cost: "Cost",
  cacheExpiry: "Cache expiry warning",
}

const LABEL_TITLES: Record<keyof LineLabels, string> = {
  delta: "Time since previous prompt",
  turn: "Turn prefix",
  session: "Session prefix",
  step: "Single step",
  steps: "Several steps",
  input: "Uncached input",
  cached: "Cached input",
  output: "Output",
  reasoning: "Reasoning",
  cost: "Cost",
  estimate: "Estimate marker",
  cacheExpired: "Cache expired warning",
  providerChanged: "Provider changed warning",
  modelChanged: "Model changed warning",
}

function onOff(value: boolean): string {
  return value ? "on" : "off"
}

function fieldsSummary(settings: UsageSettings): string {
  const enabled = Object.keys(DEFAULT_FIELDS).filter((key) => settings.fields[key as keyof LineFields]).length
  return `${enabled}/${Object.keys(DEFAULT_FIELDS).length} on`
}

function labelsSummary(settings: UsageSettings): string {
  const custom = Object.keys(DEFAULT_LABELS).filter((key) => {
    const name = key as keyof LineLabels
    return settings.labels[name] !== DEFAULT_LABELS[name]
  }).length
  return custom === 0 ? "defaults" : `${custom} custom`
}

export async function openUsageInsightsSettings(ctx: Context, state: SettingsDialogState): Promise<void> {
  for (;;) {
    const current = state.settings()
    const error = state.error()
    if (!current.enabled) {
      const choice = await ctx.ui.dialog.select<"enabled" | "done">({
        title: "Usage insights settings",
        options: [
          { title: "Enabled", value: "enabled", description: "off", category: "General" },
          {
            title: "Version",
            value: "done",
            description: `v${PLUGIN_VERSION}`,
            category: "About",
            disabled: true,
          },
          { title: "Done", value: "done", category: "Actions" },
        ],
      })
      if (choice === "enabled") await state.update({ enabled: true })
      return
    }
    const choice = await ctx.ui.dialog.select<MainChoice>({
      title: "Usage insights settings",
      placeholder: "Filter settings",
      options: [
        {
          title: "Enabled",
          value: "enabled",
          description: onOff(current.enabled),
          category: "General",
        },
        {
          title: "Capture new usage",
          value: "capture",
          description: onOff(current.capture),
          category: "General",
        },
        ...(error === undefined
          ? []
          : [
              {
                title: "Settings service unavailable",
                value: "done" as const,
                description: error,
                category: "Connection",
                disabled: true,
              },
              {
                title: "Retry connection",
                value: "retry" as const,
                description: "Reload the shared settings",
                category: "Connection",
              },
            ]),
        {
          title: "List-price estimates",
          value: "pricing",
          description: onOff(current.pricing),
          category: "Recording",
        },
        {
          title: "Turn totals",
          value: "turnTotals",
          description: current.turnTotals === "sum" ? "sum every step" : "latest step",
          category: "Line",
        },
        {
          title: "Fields",
          value: "fields",
          description: fieldsSummary(current),
          category: "Line",
        },
        {
          title: "Labels",
          value: "labels",
          description: labelsSummary(current),
          category: "Line",
        },
        {
          title: "Panel",
          value: "panel",
          description: onOff(current.panel),
          category: "Surfaces",
        },
        {
          title: "Sidebar history",
          value: "sidebar",
          description: onOff(current.sidebar),
          category: "Surfaces",
        },
        {
          title: "Sidebar turns",
          value: "sidebarTurns",
          description: String(current.sidebarTurns),
          category: "Surfaces",
        },
        {
          title: "OpenCode Go allowance",
          value: "quota",
          description: onOff(current.quota),
          category: "Allowance",
        },
        {
          title: "Allowance label",
          value: "quotaName",
          description: current.quotaName || "provider default",
          category: "Allowance",
        },
        {
          title: "Server maintenance",
          value: "done",
          description: state.policy().maintenance ? "allowed" : "disabled by the server policy",
          category: "Server policy",
          disabled: true,
        },
        {
          title: "Expose database paths",
          value: "done",
          description: state.policy().exposePaths ? "yes" : "no",
          category: "Server policy",
          disabled: true,
        },
        {
          title: "Database path",
          value: "done",
          description: "OPENCODE_USAGE_INSIGHTS_DB",
          category: "Server policy",
          disabled: true,
        },
        {
          title: "Reset settings",
          value: "reset",
          description: "Restore every shared setting",
          category: "Reset",
        },
        {
          title: "Debug logging",
          value: "debug",
          description: onOff(current.debug),
          category: "Debug",
        },
        {
          title: "Log file",
          value: "debugInfo",
          description: state.debugInfo() === undefined
            ? "loading…"
            : `${state.debugInfo()!.path} · ${formatBytes(state.debugInfo()!.bytes)}`,
          category: "Debug",
          disabled: true,
        },
        {
          title: "Clear debug log",
          value: "debugClear",
          description: "Remove the current debug log file",
          category: "Debug",
        },
        {
          title: "Version",
          value: "done",
          description: `v${PLUGIN_VERSION}`,
          category: "About",
          disabled: true,
        },
        { title: "Done", value: "done", category: "Actions" },
      ],
    })
    if (choice === undefined || choice === "done") return

    switch (choice) {
      case "enabled":
        await state.update({ enabled: !current.enabled })
        break
      case "capture":
        await state.update({ capture: !current.capture })
        break
      case "pricing":
        await state.update({ pricing: !current.pricing })
        break
      case "turnTotals":
        await editTurnTotals(ctx, state, current)
        break
      case "fields":
        await editFields(ctx, state, current)
        break
      case "labels":
        await editLabels(ctx, state, current)
        break
      case "panel":
        await state.update({ panel: !current.panel })
        break
      case "sidebar":
        await state.update({ sidebar: !current.sidebar })
        break
      case "sidebarTurns":
        await editSidebarTurns(ctx, state, current)
        break
      case "quota":
        await state.update({ quota: !current.quota })
        break
      case "quotaName":
        await editQuotaName(ctx, state, current)
        break
      case "retry":
        await state.refresh()
        break
      case "reset":
        await reset(ctx, state)
        break
      case "debug":
        await state.update({ debug: !current.debug })
        break
      case "debugInfo":
        const info = state.debugInfo()
        await ctx.ui.dialog.alert({
          title: "Debug log",
          message: info === undefined ? "The log is not available yet." : `${info.path} · ${formatBytes(info.bytes)}`,
        })
        break
      case "debugClear":
        await state.clearDebug()
        ctx.ui.toast.show({ message: "Debug log cleared", variant: "success" })
        break
    }
  }
}

async function editTurnTotals(ctx: Context, state: SettingsDialogState, current: UsageSettings): Promise<void> {
  const value = await ctx.ui.dialog.select<"latest" | "sum">({
    title: "Turn totals",
    current: current.turnTotals,
    options: [
      {
        title: "Latest step",
        value: "latest",
        description: "The prompt size the turn ended with",
        category: "Current",
      },
      {
        title: "Sum every step",
        value: "sum",
        description: "Add the prompt of each step in the turn",
        category: "Current",
      },
    ],
  })
  if (value === undefined) return
  await state.update({ turnTotals: value })
}

async function editFields(ctx: Context, state: SettingsDialogState, current: UsageSettings): Promise<void> {
  const key = await ctx.ui.dialog.select<keyof LineFields>({
    title: "Line fields",
    current: undefined,
    options: (Object.keys(DEFAULT_FIELDS) as (keyof LineFields)[]).map((name) => ({
      title: FIELD_TITLES[name],
      value: name,
      description: onOff(current.fields[name]),
      category: "Current",
    })),
  })
  if (key === undefined) return
  await state.update({ fields: { [key]: !current.fields[key] } })
}

async function editLabels(ctx: Context, state: SettingsDialogState, current: UsageSettings): Promise<void> {
  const key = await ctx.ui.dialog.select<keyof LineLabels>({
    title: "Line labels",
    placeholder: "Filter labels",
    current: undefined,
    options: (Object.keys(DEFAULT_LABELS) as (keyof LineLabels)[]).map((name) => ({
      title: LABEL_TITLES[name],
      value: name,
      description: current.labels[name] || "(empty)",
      category: "Current",
    })),
  })
  if (key === undefined) return

  const value = await ctx.ui.dialog.prompt({
    title: LABEL_TITLES[key],
    description: "Text shown on the line. Leave it empty to hide the label.",
    value: current.labels[key],
  })
  if (value === undefined) return
  await state.update({ labels: { [key]: sanitizeText(value, MAX_LABEL_LENGTH) } })
}

async function editSidebarTurns(ctx: Context, state: SettingsDialogState, current: UsageSettings): Promise<void> {
  const value = await ctx.ui.dialog.prompt({
    title: "Sidebar turns",
    description: "How many turns the TUI sidebar and the Desktop Turns tab show (1-50).",
    value: String(current.sidebarTurns),
  })
  if (value === undefined) return
  const turns = parseSidebarTurns(value)
  if (turns === undefined) {
    await ctx.ui.dialog.alert({
      title: "Invalid number of turns",
      message: "Use a whole number from 1 to 50. No change was saved.",
    })
    return
  }
  await state.update({ sidebarTurns: turns })
}

async function editQuotaName(ctx: Context, state: SettingsDialogState, current: UsageSettings): Promise<void> {
  const value = await ctx.ui.dialog.prompt({
    title: "Allowance label",
    description: "Shown above the Go meters. Leave it empty for the provider name or OpenCode Go.",
    value: current.quotaName,
  })
  if (value === undefined) return
  await state.update({ quotaName: sanitizeText(value.trim(), MAX_QUOTA_NAME_LENGTH) })
}

async function reset(ctx: Context, state: SettingsDialogState): Promise<void> {
  const current = state.policy()
  const confirmed = await ctx.ui.dialog.confirm({
    title: "Reset Usage insights settings",
    message: `Restore the built-in line, panel and allowance settings${current.maintenance ? "" : " (server maintenance is disabled)"}?`,
    label: { confirm: "Reset", cancel: "Cancel" },
  })
  if (confirmed) await state.reset()
}
