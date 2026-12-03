import { For, Show, createEffect, createSignal, type Accessor } from "solid-js"
import { usePlugin, type Context } from "@opencode/plugin/gui"
import { DEFAULT_FIELDS, DEFAULT_LABELS, type LineFields, type LineLabels } from "../core"
import { sanitizeText } from "../text"
import {
  MAX_LABEL_LENGTH,
  MAX_QUOTA_NAME_LENGTH,
  isValidSidebarTurns,
  parseSidebarTurns,
  type ServerPolicy,
  type UsageSettings,
  type UsageSettingsPatch,
} from "../settings"

/**
 * Settings → Usage insights. The TUI edits the same shared object through its
 * own dialogs, so a change in either surface applies to both immediately.
 */

export type UsageSettingsSectionsProps = {
  readonly settings: Accessor<UsageSettings>
  readonly policy: Accessor<ServerPolicy>
  readonly serverName: Accessor<string | undefined>
  readonly update: (patch: UsageSettingsPatch) => void
  readonly reset: () => void
  readonly refresh: () => void
  readonly error: Accessor<string | undefined>
}

const FIELD_KEYS = Object.keys(DEFAULT_FIELDS) as (keyof LineFields)[]
const LABEL_KEYS = Object.keys(DEFAULT_LABELS) as (keyof LineLabels)[]

export function UsageSettingsSections(props: UsageSettingsSectionsProps) {
  const ctx = usePlugin()
  const ui = ctx.ui

  return (
    <>
      <Show when={props.error()}>
        {(message) => (
          <ui.SettingsSection title={ctx.t("usageSettings.connection")}>
            <ui.SettingsRow id="usage-settings-error" title={ctx.t("usageSettings.unavailable")} description={message()}>
              <ui.Button size="small" onClick={props.refresh}>
                {ctx.t("usageSettings.retry")}
              </ui.Button>
            </ui.SettingsRow>
          </ui.SettingsSection>
        )}
      </Show>

      <ui.SettingsSection title={ctx.t("usageSettings.recording")}>
        <ui.SettingsRow
          id="usage-settings-pricing"
          title={ctx.t("usageSettings.pricing")}
          description={ctx.t("usageSettings.pricing.description")}
        >
          <ui.Switch
            label={ctx.t("usageSettings.pricing")}
            hideLabel
            checked={props.settings().pricing}
            onChange={(checked) => props.update({ pricing: checked })}
          />
        </ui.SettingsRow>
      </ui.SettingsSection>

      <ui.SettingsSection title={ctx.t("usageSettings.line")}>
        <ui.SettingsRow
          id="usage-settings-turn-totals"
          title={ctx.t("usageSettings.turnTotals")}
          description={ctx.t("usageSettings.turnTotals.description")}
        >
          <div style={{ width: "180px" }}>
            <ui.Select
              label={ctx.t("usageSettings.turnTotals")}
              value={props.settings().turnTotals}
              options={[
                { value: "latest", label: ctx.t("usageSettings.turnTotals.latest") },
                { value: "sum", label: ctx.t("usageSettings.turnTotals.sum") },
              ]}
              onChange={(value) => props.update({ turnTotals: value })}
            />
          </div>
        </ui.SettingsRow>
        <ui.SettingsRow
          id="usage-settings-fields"
          title={ctx.t("usageSettings.fields")}
          description={ctx.t("usageSettings.fields.description")}
        />
        <For each={FIELD_KEYS}>
          {(key) => (
            <ui.SettingsRow id={`usage-settings-field-${key}`} title={ctx.t(`usageSettings.field.${key}`)}>
              <ui.Switch
                label={ctx.t(`usageSettings.field.${key}`)}
                hideLabel
                checked={props.settings().fields[key]}
                onChange={(checked) => props.update({ fields: { [key]: checked } })}
              />
            </ui.SettingsRow>
          )}
        </For>
      </ui.SettingsSection>

      <ui.SettingsSection title={ctx.t("usageSettings.labels")}>
        <ui.SettingsRow
          id="usage-settings-labels"
          title={ctx.t("usageSettings.labels")}
          description={ctx.t("usageSettings.labels.description")}
        />
        <For each={LABEL_KEYS}>
          {(key) => (
            <ui.SettingsRow id={`usage-settings-label-${key}`} title={ctx.t(`usageSettings.label.${key}`)}>
              <div style={{ width: "220px", "max-width": "100%" }}>
                <ui.TextInput
                  label={ctx.t(`usageSettings.label.${key}`)}
                  value={props.settings().labels[key]}
                  onInput={(value) => props.update({ labels: { [key]: sanitizeText(value, MAX_LABEL_LENGTH) } })}
                />
              </div>
            </ui.SettingsRow>
          )}
        </For>
      </ui.SettingsSection>

      <ui.SettingsSection title={ctx.t("usageSettings.panels")}>
        <ui.SettingsRow
          id="usage-settings-panel"
          title={ctx.t("usageSettings.panel")}
          description={ctx.t("usageSettings.panel.description")}
        >
          <ui.Switch
            label={ctx.t("usageSettings.panel")}
            hideLabel
            checked={props.settings().panel}
            onChange={(checked) => props.update({ panel: checked })}
          />
        </ui.SettingsRow>
        <ui.SettingsRow
          id="usage-settings-sidebar"
          title={ctx.t("usageSettings.sidebar")}
          description={ctx.t("usageSettings.sidebar.description")}
        >
          <ui.Switch
            label={ctx.t("usageSettings.sidebar")}
            hideLabel
            checked={props.settings().sidebar}
            onChange={(checked) => props.update({ sidebar: checked })}
          />
        </ui.SettingsRow>
        <SidebarTurnsRow settings={props.settings} update={props.update} />
      </ui.SettingsSection>

      <ui.SettingsSection title={ctx.t("usageSettings.allowance")}>
        <ui.SettingsRow
          id="usage-settings-quota"
          title={ctx.t("usageSettings.quota")}
          description={ctx.t("usageSettings.quota.description")}
        >
          <ui.Switch
            label={ctx.t("usageSettings.quota")}
            hideLabel
            checked={props.settings().quota}
            onChange={(checked) => props.update({ quota: checked })}
          />
        </ui.SettingsRow>
        <ui.SettingsRow
          id="usage-settings-quota-name"
          title={ctx.t("usageSettings.quotaName")}
          description={ctx.t("usageSettings.quotaName.description")}
        >
          <div style={{ width: "220px", "max-width": "100%" }}>
            <ui.TextInput
              label={ctx.t("usageSettings.quotaName")}
              value={props.settings().quotaName}
              placeholder={ctx.t("usageSettings.quotaName.placeholder")}
              onInput={(value) => props.update({ quotaName: sanitizeText(value.trim(), MAX_QUOTA_NAME_LENGTH) })}
            />
          </div>
        </ui.SettingsRow>
      </ui.SettingsSection>

      <ui.SettingsSection title={ctx.t("usageSettings.serverPolicy")}>
        <ui.SettingsRow
          id="usage-settings-server"
          title={ctx.t("usageSettings.server")}
          description={props.serverName() ?? ctx.t("usageSettings.server.unknown")}
        />
        <ui.SettingsRow
          id="usage-settings-maintenance"
          title={ctx.t("usageSettings.maintenance")}
          description={ctx.t("usageSettings.maintenance.description")}
        >
          <span>{props.policy().maintenance ? ctx.t("usageSettings.allowed") : ctx.t("usageSettings.disabled")}</span>
        </ui.SettingsRow>
        <ui.SettingsRow
          id="usage-settings-expose-paths"
          title={ctx.t("usageSettings.exposePaths")}
          description={ctx.t("usageSettings.exposePaths.description")}
        >
          <span>{props.policy().exposePaths ? ctx.t("usageSettings.yes") : ctx.t("usageSettings.no")}</span>
        </ui.SettingsRow>
        <ui.SettingsRow
          id="usage-settings-db"
          title={ctx.t("usageSettings.db")}
          description={ctx.t("usageSettings.db.description")}
        />
      </ui.SettingsSection>

      <ui.SettingsSection title={ctx.t("usageSettings.reset")}>
        <ui.SettingsRow
          id="usage-settings-reset"
          title={ctx.t("usageSettings.reset")}
          description={ctx.t("usageSettings.reset.description")}
        >
          <ui.Button size="small" onClick={() => void confirmReset(ctx, props)}>
            {ctx.t("usageSettings.reset")}
          </ui.Button>
        </ui.SettingsRow>
      </ui.SettingsSection>
    </>
  )
}

function SidebarTurnsRow(props: {
  readonly settings: Accessor<UsageSettings>
  readonly update: (patch: UsageSettingsPatch) => void
}) {
  const ctx = usePlugin()
  const ui = ctx.ui
  const [text, setText] = createSignal(String(props.settings().sidebarTurns))

  // A save from the TUI or another window replaces the value under the field.
  createEffect(() => setText(String(props.settings().sidebarTurns)))

  const apply = (value: string): void => {
    setText(value)
    const parsed = parseSidebarTurns(value)
    if (parsed !== undefined) props.update({ sidebarTurns: parsed })
  }

  return (
    <ui.SettingsRow
      id="usage-settings-sidebar-turns"
      title={ctx.t("usageSettings.sidebarTurns")}
      description={ctx.t("usageSettings.sidebarTurns.description")}
    >
      <div style={{ width: "100px" }}>
        <ui.TextInput
          label={ctx.t("usageSettings.sidebarTurns")}
          value={text()}
          invalid={!isValidSidebarTurns(text())}
          onInput={apply}
          onSubmit={apply}
        />
      </div>
    </ui.SettingsRow>
  )
}

async function confirmReset(ctx: Context, props: UsageSettingsSectionsProps): Promise<void> {
  const confirmed = await ctx.dialogs.confirm({
    title: ctx.t("usageSettings.reset.confirm"),
    description: ctx.t("usageSettings.reset.description"),
    confirm: ctx.t("usageSettings.reset"),
    cancel: ctx.t("usageSettings.cancel"),
    danger: true,
  })
  if (confirmed) props.reset()
}
