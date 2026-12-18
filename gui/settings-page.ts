import ui from "@opencode/ui"
import { apiDebug, apiSettings } from "./api"
import { errorMessage, formatBytes } from "./lib/text"
import type { DebugInfo } from "./lib/contracts"
import { DEFAULT_FIELDS, DEFAULT_LABELS, type LineFields, type LineLabels } from "./lib/core"
import { sanitizeText } from "./lib/text"
import {
  MAX_LABEL_LENGTH,
  MAX_QUOTA_NAME_LENGTH,
  isValidSidebarTurns,
  parseSidebarTurns,
  type ServerPolicy,
  type UsageSettings,
  type UsageSettingsEnvelope,
  type UsageSettingsPatch,
} from "./lib/settings"
import { toolButton } from "./ui"

const FIELD_KEYS = Object.keys(DEFAULT_FIELDS) as (keyof LineFields)[]
const LABEL_KEYS = Object.keys(DEFAULT_LABELS) as (keyof LineLabels)[]

export type SettingsPageDeps = {
  readonly server: ServerService
  readonly i18n: I18nService
  readonly system: SystemService
  readonly dialog: DialogService
  readonly toast: ToastService
  readonly changed: ScriptSignal<any[]>
  readonly createEditor: (initial: string) => Editor
  readonly getEnvelope: () => UsageSettingsEnvelope
  readonly updateSettings: (patch: UsageSettingsPatch) => void
  readonly resetSettings: () => Promise<void>
  readonly refreshSettings: () => void
  readonly getServerName: () => string | undefined
  readonly getSettingsError: () => string | undefined
}

export function createSettingsPage(deps: SettingsPageDeps) {
  const initial = deps.getEnvelope().settings
  const sidebarTurnsEditor = deps.createEditor(String(initial.sidebarTurns))
  const quotaNameEditor = deps.createEditor(initial.quotaName)
  const labelEditors = {} as Record<keyof LineLabels, Editor>
  for (const key of LABEL_KEYS) labelEditors[key] = deps.createEditor(String(initial.labels[key]))
  const syncing = new Set<Editor>()

  let debugInfo: DebugInfo | undefined
  let debugInfoLoaded = false
  let debugInfoLoading = false
  let debugInfoError: string | undefined
  let pluginVersion: string | undefined
  let versionLoaded = false
  let versionLoading = false
  let versionError: string | undefined

  function t(key: string, args?: Record<string, any>): string {
    return deps.i18n.T(key, args)
  }

  sidebarTurnsEditor.Changed.Connect((value) => {
    if (syncing.has(sidebarTurnsEditor)) return
    const parsed = parseSidebarTurns(value)
    if (parsed !== undefined && parsed !== deps.getEnvelope().settings.sidebarTurns) {
      deps.updateSettings({ sidebarTurns: parsed })
    }
    deps.changed.Fire()
  })

  quotaNameEditor.Changed.Connect((value) => {
    if (syncing.has(quotaNameEditor)) return
    const next = sanitizeText(value.trim(), MAX_QUOTA_NAME_LENGTH)
    if (next !== deps.getEnvelope().settings.quotaName) deps.updateSettings({ quotaName: next })
  })

  for (const key of LABEL_KEYS) {
    const editor = labelEditors[key]
    editor.Changed.Connect((value) => {
      if (syncing.has(editor)) return
      const next = sanitizeText(value, MAX_LABEL_LENGTH)
      if (next !== deps.getEnvelope().settings.labels[key]) deps.updateSettings({ labels: { [key]: next } })
    })
  }

  function setEditor(editor: Editor, value: string, force: boolean): void {
    if (!force && editor.Focused()) return
    if (editor.Text() === value) return
    syncing.add(editor)
    try {
      editor.SetText(value)
    } finally {
      syncing.delete(editor)
    }
  }

  function syncEditors(force = false): void {
    const settings = deps.getEnvelope().settings
    setEditor(sidebarTurnsEditor, String(settings.sidebarTurns), force)
    setEditor(quotaNameEditor, settings.quotaName, force)
    for (const key of LABEL_KEYS) setEditor(labelEditors[key], String(settings.labels[key]), force)
  }

  for (const editor of [sidebarTurnsEditor, quotaNameEditor, ...LABEL_KEYS.map((key) => labelEditors[key])]) {
    editor.FocusChanged.Connect((focused) => {
      if (!focused) {
        syncEditors()
        deps.changed.Fire()
      }
    })
  }

  function loadDebugInfo(force = false): void {
    if (debugInfoLoading) return
    if (debugInfoLoaded && !force) return
    debugInfoLoading = true
    const api = apiDebug(deps.server)
    task.defer(() => {
      void api
        .info()
        .then((info) => {
          debugInfo = info
          debugInfoError = undefined
        })
        .catch((cause) => {
          debugInfoError = errorMessage(cause)
        })
        .finally(() => {
          debugInfoLoaded = true
          debugInfoLoading = false
          deps.changed.Fire()
        })
    })
  }

  async function copyDebugPath(): Promise<void> {
    const path = debugInfo?.path
    if (path === undefined) return
    try {
      deps.system.CopyText(path)
      deps.toast.Info("Usage insights", "Debug log path copied to the clipboard.")
    } catch {
      deps.toast.Error("Usage insights", "Could not copy the debug log path.")
    }
  }

  async function revealDebugPath(): Promise<void> {
    const path = debugInfo?.path
    if (path === undefined) return
    try {
      deps.system.Reveal(path)
    } catch {
      await copyDebugPath()
    }
  }

  async function clearDebugLog(): Promise<void> {
    try {
      await apiDebug(deps.server).clear()
      debugInfoLoaded = false
      loadDebugInfo(true)
      deps.toast.Success("Usage insights", "Debug log cleared.")
    } catch {
      deps.toast.Error("Usage insights", "Could not clear the debug log.")
    }
  }

  function loadVersion(): void {
    if (versionLoading || versionLoaded) return
    versionLoading = true
    task.defer(() => {
      void apiSettings(deps.server)
        .version()
        .then((result) => {
          if (typeof result?.version === "string" && result.version !== "") pluginVersion = result.version
          versionError = undefined
        })
        .catch((cause) => {
          versionError = errorMessage(cause)
        })
        .finally(() => {
          versionLoaded = true
          versionLoading = false
          deps.changed.Fire()
        })
    })
  }

  function row(id: string, title: string, description?: string, control?: UiNode): UiNode {
    const props = { id, title, ...(description !== undefined ? { description } : {}) }
    return control === undefined ? ui.settingsRow(props) : ui.settingsRow(props, control)
  }

  function switchNode(label: string, checked: boolean, onChange: (checked: boolean) => void): UiNode {
    return ui.switch({
      label,
      checked,
      onChange: (event) => {
        if (typeof event.checked === "boolean") onChange(event.checked)
      },
    })
  }

  function selectNode(label: string, value: string, options: Array<{ value: string; label: string }>, onChange: (value: string) => void, width = 160): UiNode {
    return ui.select({
      label,
      value,
      options,
      w: width,
      onChange: (event) => {
        if (event.value !== undefined) onChange(event.value)
      },
    })
  }

  async function confirmReset(): Promise<void> {
    const confirmed = await deps.dialog.ConfirmAsync({
      title: t("usageSettings.reset.confirm"),
      body: t("usageSettings.reset.description"),
      confirmLabel: t("usageSettings.reset"),
      cancelLabel: t("usageSettings.cancel"),
      destructive: true,
    })
    if (confirmed) await deps.resetSettings()
  }

  function renderPage(view: View, _props: SettingsPageProps): UiNode | null | undefined {
    const revision = [
      deps.changed.Version(),
      deps.i18n.Locale().id,
      sidebarTurnsEditor.Version(),
    ].join("|")
    return view.Memo("usage-settings-page", revision, () => {
      loadDebugInfo()
      loadVersion()
      const envelope = deps.getEnvelope()
      const settings: UsageSettings = envelope.settings
      const policy: ServerPolicy = envelope.policy
      const sections: UiNode[] = []

      const settingsError = deps.getSettingsError()
      if (settingsError !== undefined) {
        sections.push(
          ui.settingsList({ title: t("usageSettings.connection") }, [
            row(
              "usage-settings-error",
              t("usageSettings.unavailable"),
              settingsError,
              toolButton(t("usageSettings.retry"), () => deps.refreshSettings(), { variant: "neutral", key: "usage-settings-retry" }),
            ),
          ]),
        )
      }

      const generalRows: UiNode[] = [
        row(
          "usage-settings-enabled",
          t("usageSettings.enabled"),
          t("usageSettings.enabled.description"),
          switchNode(t("usageSettings.enabled"), settings.enabled, (checked) => deps.updateSettings({ enabled: checked })),
        ),
      ]
      if (settings.enabled) {
        generalRows.push(
          row(
            "usage-settings-capture",
            t("usageSettings.capture"),
            t("usageSettings.capture.description"),
            switchNode(t("usageSettings.capture"), settings.capture, (checked) => deps.updateSettings({ capture: checked })),
          ),
        )
      }
      sections.push(ui.settingsList({ title: t("usageSettings.general") }, generalRows))

      if (settings.enabled) {
        sections.push(
          ui.settingsList({ title: t("usageSettings.recording") }, [
            row(
              "usage-settings-pricing",
              t("usageSettings.pricing"),
              t("usageSettings.pricing.description"),
              switchNode(t("usageSettings.pricing"), settings.pricing, (checked) => deps.updateSettings({ pricing: checked })),
            ),
          ]),
        )

        const lineRows: UiNode[] = [
          row(
            "usage-settings-turn-totals",
            t("usageSettings.turnTotals"),
            t("usageSettings.turnTotals.description"),
            selectNode(
              t("usageSettings.turnTotals"),
              settings.turnTotals,
              [
                { value: "latest", label: t("usageSettings.turnTotals.latest") },
                { value: "sum", label: t("usageSettings.turnTotals.sum") },
              ],
              (value) => {
                if (value === "latest" || value === "sum") deps.updateSettings({ turnTotals: value })
              },
              180,
            ),
          ),
          row("usage-settings-fields", t("usageSettings.fields"), t("usageSettings.fields.description")),
        ]
        for (const key of FIELD_KEYS) {
          lineRows.push(
            row(
              `usage-settings-field-${key}`,
              t(`usageSettings.field.${key}`),
              undefined,
              switchNode(t(`usageSettings.field.${key}`), settings.fields[key], (checked) =>
                deps.updateSettings({ fields: { [key]: checked } }),
              ),
            ),
          )
        }
        sections.push(ui.settingsList({ title: t("usageSettings.line") }, lineRows))

        const labelRows: UiNode[] = [
          row("usage-settings-labels", t("usageSettings.labels"), t("usageSettings.labels.description")),
        ]
        for (const key of LABEL_KEYS) {
          labelRows.push(
            row(
              `usage-settings-label-${key}`,
              t(`usageSettings.label.${key}`),
              undefined,
              ui.field({
                label: t(`usageSettings.label.${key}`),
                editor: labelEditors[key],
                w: "full",
                maxW: 220,
                size: "small",
              }),
            ),
          )
        }
        sections.push(ui.settingsList({ title: t("usageSettings.labels") }, labelRows))

        sections.push(
          ui.settingsList({ title: t("usageSettings.panels") }, [
            row(
              "usage-settings-panel",
              t("usageSettings.panel"),
              t("usageSettings.panel.description"),
              switchNode(t("usageSettings.panel"), settings.panel, (checked) => deps.updateSettings({ panel: checked })),
            ),
            row(
              "usage-settings-sidebar",
              t("usageSettings.sidebar"),
              t("usageSettings.sidebar.description"),
              switchNode(t("usageSettings.sidebar"), settings.sidebar, (checked) => deps.updateSettings({ sidebar: checked })),
            ),
            row(
              "usage-settings-sidebar-turns",
              t("usageSettings.sidebarTurns"),
              t("usageSettings.sidebarTurns.description"),
              ui.field({
                label: t("usageSettings.sidebarTurns"),
                editor: sidebarTurnsEditor,
                w: 100,
                invalid: !isValidSidebarTurns(sidebarTurnsEditor.Text()),
                size: "small",
              }),
            ),
          ]),
        )

        sections.push(
          ui.settingsList({ title: t("usageSettings.allowance") }, [
            row(
              "usage-settings-quota",
              t("usageSettings.quota"),
              t("usageSettings.quota.description"),
              switchNode(t("usageSettings.quota"), settings.quota, (checked) => deps.updateSettings({ quota: checked })),
            ),
            row(
              "usage-settings-quota-name",
              t("usageSettings.quotaName"),
              t("usageSettings.quotaName.description"),
              ui.field({
                label: t("usageSettings.quotaName"),
                editor: quotaNameEditor,
                placeholder: t("usageSettings.quotaName.placeholder"),
                w: "full",
                maxW: 220,
                size: "small",
              }),
            ),
          ]),
        )

        sections.push(
          ui.settingsList({ title: t("usageSettings.serverPolicy") }, [
            row(
              "usage-settings-server",
              t("usageSettings.server"),
              deps.getServerName() ?? t("usageSettings.server.unknown"),
            ),
            row(
              "usage-settings-maintenance",
              t("usageSettings.maintenance"),
              t("usageSettings.maintenance.description"),
              ui.text(policy.maintenance ? t("usageSettings.allowed") : t("usageSettings.disabled"), {
                size: 12,
                color: policy.maintenance ? "text-base" : "text-muted",
              }),
            ),
            row(
              "usage-settings-expose-paths",
              t("usageSettings.exposePaths"),
              t("usageSettings.exposePaths.description"),
              ui.text(policy.exposePaths ? t("usageSettings.yes") : t("usageSettings.no"), {
                size: 12,
                color: "text-base",
              }),
            ),
            row("usage-settings-db", t("usageSettings.db"), t("usageSettings.db.description")),
          ]),
        )

        sections.push(renderDebugSection(settings))

        sections.push(
          ui.settingsList({ title: t("usageSettings.reset") }, [
            row(
              "usage-settings-reset",
              t("usageSettings.reset"),
              t("usageSettings.reset.description"),
              toolButton(t("usageSettings.reset"), () => void confirmReset(), {
                variant: "neutral",
                key: "usage-settings-reset-button",
              }),
            ),
          ]),
        )
      }

      sections.push(
        ui.settingsList({ title: t("settings.rates") }, [
          row("settings-usage-tps", t("settings.tps.title"), t("settings.tps.description")),
          row("settings-usage-rtps", t("settings.rtps.title"), t("settings.rtps.description")),
          row("settings-usage-ttft", t("settings.ttft.title"), t("settings.ttft.description")),
        ]),
      )

      sections.push(
        ui.col({ w: "full", gap: 8 }, [
          ui.settingsList({ title: t("settings.formulas") }, [
            row("settings-usage-formulas", t("settings.formulas")),
          ]),
          ui.code({ content: t("settings.formula.tps"), language: "text", w: "full" }),
          ui.code({ content: t("settings.formula.rtps"), language: "text", w: "full" }),
          ui.code({ content: t("settings.formula.ttft"), language: "text", w: "full" }),
          ui.text(t("settings.note"), { size: 11, lineHeight: 15, color: "text-muted", wrap: true }),
        ]),
      )

      sections.push(
        ui.settingsList({ title: t("usageSettings.about") }, [
          row(
            "usage-settings-version",
            t("usageSettings.version"),
            t("usageSettings.version.description"),
            ui.text(versionLabel(), { size: 12, color: "text-muted", noWrap: true }),
          ),
        ]),
      )

      return ui.col({ w: "full", gap: 16, pad: 16, scrollY: true }, sections)
    })
  }

  function versionLabel(): string {
    if (pluginVersion !== undefined) return `v${pluginVersion}`
    if (versionError !== undefined) return "unavailable"
    return "…"
  }

  function renderDebugSection(settings: UsageSettings): UiNode {
    const pathText =
      debugInfoError !== undefined
        ? `Debug log unavailable: ${debugInfoError}`
        : debugInfo !== undefined
          ? `${debugInfo.path} · ${formatBytes(debugInfo.bytes)}`
          : "Loading…"
    return ui.settingsList({ title: "Debug" }, [
      row(
        "usage-insights-debug",
        "Debug logging",
        "Write [usage-insights] diagnostic lines to the log file on the server. The log never includes prompts, command output, tokens or credentials.",
        switchNode("Debug logging", settings.debug, (checked) => deps.updateSettings({ debug: checked })),
      ),
      row(
        "usage-insights-debug-path",
        "Log file",
        pathText,
        ui.row({ gap: 6, align: "center", wrap: true }, [
          toolButton("Copy", () => void copyDebugPath(), { variant: "ghost", key: "debug-copy", disabled: debugInfo === undefined }),
          toolButton("Reveal", () => void revealDebugPath(), { variant: "ghost", key: "debug-reveal", disabled: debugInfo === undefined }),
        ]),
      ),
      row(
        "usage-insights-debug-clear",
        "Clear debug log",
        "Remove the current debug log file. The next debug line creates it again.",
        toolButton("Clear", () => void clearDebugLog(), { variant: "danger", key: "debug-clear" }),
      ),
    ])
  }

  return {
    renderPage,
    syncEditors,
  }
}

export type SettingsPageController = ReturnType<typeof createSettingsPage>
