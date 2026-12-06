/** @jsxImportSource solid-js */
import { Show, createMemo } from "solid-js"
import { usePlugin, type MountedSession } from "@opencode/plugin/gui"
import { formatCountdown, formatRenewal, meterSeverity, quotaChart, quotaNameOf, quotaStatus, type GoMeter, type QuotaFetch } from "../quota"

/**
 * The Desktop `go` view. The native Usage dialog already lists the three
 * meters, so this view adds the part it does not show: a current-versus-
 * forecast bar and the exact renewal instant. The bars are plain DOM/CSS and
 * use the app's v2 theme tokens; no chart dependency is involved.
 */

/** The host provider label, when the provider list is available. */
export function providerSubscriptionName(session: MountedSession): string | undefined {
  try {
    return session.server.data.location.provider.list(session.location)?.find((provider) => provider.id === "opencode-go")?.name
  } catch {
    return undefined
  }
}

/** The full subscription label: explicit option, provider label, then default. */
export function subscriptionName(session: MountedSession, explicit?: string | undefined): string {
  return quotaNameOf(explicit, providerSubscriptionName(session))
}

type Props = {
  readonly state: QuotaFetch | undefined
  readonly loading: boolean
  readonly error: string | undefined
  readonly name: string
  readonly now: () => number
}

function whole(value: number): number {
  return Math.min(100, Math.max(0, Math.round(Number.isFinite(value) ? value : 0)))
}

function MeterRow(props: { readonly label: string; readonly meter: GoMeter; readonly now: number }) {
  const percent = () => whole(props.meter.percent)
  const severity = () => meterSeverity(props.meter)
  const reached = () => props.meter.limited || percent() >= 100
  const countdown = () => formatCountdown(props.meter.resetsAt, props.now)
  return (
    <div data-slot="oui-go-meter">
      <div data-slot="oui-go-meter-head">
        <span data-slot="oui-go-meter-label">{props.label}</span>
        <span data-slot="oui-go-meter-value" data-severity={severity() === "normal" ? undefined : severity()}>
          {reached() ? "rate-limited" : `${percent()}% used`} · {countdown() === "due" ? "resets due" : `resets in ${countdown()}`}
        </span>
      </div>
      <div
        data-slot="oui-go-track"
        role="img"
        aria-label={`${props.label}: ${percent()}% used`}
        data-severity={severity() === "normal" ? undefined : severity()}
      >
        <div data-slot="oui-go-fill" style={{ width: `${percent()}%` }} />
      </div>
    </div>
  )
}

export function GoQuotaView(props: Props) {
  const ctx = usePlugin()
  const quota = createMemo(() => (props.state?.kind === "ok" ? props.state.quota : undefined))
  const chart = createMemo(() => {
    const value = quota()
    return value === undefined ? undefined : quotaChart(value.monthly, props.now())
  })
  const workspace = createMemo(() => quota()?.workspace?.name ?? quota()?.workspace?.id ?? "workspace")
  const status = createMemo(() => {
    const value = quota()
    return value === undefined ? undefined : quotaStatus(value)
  })
  const current = () => chart()?.current ?? 0
  const projected = () => chart()?.forecast ?? 0
  const projectedPercent = () => chart()?.projectedPercent ?? 0
  const delta = () => Math.max(0, projected() - current())
  const over = () => chart()?.over === true
  const reached = () => chart()?.reached === true
  const available = () => chart()?.available === true
  const noUsage = () => quota()?.monthly.percent === 0
  const severity = () => chart()?.severity ?? "normal"
  const average = () => {
    const value = quota()
    const currentChart = chart()
    if (value === undefined || currentChart === undefined) return undefined
    if (!currentChart.available || currentChart.reached || value.monthly.percent <= 0) return undefined
    return currentChart.ratePerDay.toFixed(1)
  }
  const renewal = () => {
    const value = quota()
    return value === undefined ? "–" : formatRenewal(value.monthly.resetsAt)
  }
  const renewalCountdown = () => {
    const value = quota()
    return value === undefined ? "–" : formatCountdown(value.monthly.resetsAt, props.now())
  }

  return (
    <div data-slot="oui-go">
      <Show
        when={quota()}
        fallback={
          <Show
            when={props.error === undefined}
            fallback={<div data-slot="oui-error">Go quota unavailable: {props.error}</div>}
          >
            <Show
              when={props.state?.kind === "none"}
              fallback={<div data-slot="oui-loading">Reading OpenCode Go quota…</div>}
            >
              <div data-slot="oui-go-empty">
                <div data-slot="oui-go-empty-title">{props.name}</div>
                <div data-slot="oui-go-empty-body">
                  {props.state?.kind === "none" && props.state.reason === "console"
                    ? "Connect OpenCode Console with /connect to see your Go allowance."
                    : "This workspace has no active OpenCode Go subscription."}
                </div>
              </div>
            </Show>
          </Show>
        }
      >
        {(value) => (
          <>
            <div data-slot="oui-go-header">
              <div data-slot="oui-go-title-row">
                <span data-slot="oui-go-title">{props.name}</span>
                <span data-slot="oui-go-workspace">· {workspace()}</span>
              </div>
              <span data-slot="oui-go-status" data-severity={status() !== "active" ? "danger" : undefined}>
                {status()}
              </span>
            </div>

            <div data-slot="oui-go-meters">
              <MeterRow label="Rolling" meter={value().rolling} now={props.now()} />
              <MeterRow label="Weekly" meter={value().weekly} now={props.now()} />
              <MeterRow label="Monthly" meter={value().monthly} now={props.now()} />
            </div>

            <div data-slot="oui-go-forecast">
              <div data-slot="oui-go-forecast-head">
                <span data-slot="oui-go-forecast-title">Forecast at renewal</span>
                <span data-slot="oui-go-forecast-value" data-severity={severity() === "normal" ? undefined : severity()}>
                  {reached()
                    ? "Monthly limit reached"
                    : noUsage()
                      ? "No monthly usage yet"
                      : !available()
                        ? "Too early in the cycle"
                        : `~${projectedPercent()}% at reset · ${Math.max(0, 100 - projectedPercent())}% headroom`}
                </span>
              </div>
              <div
                data-slot="oui-go-track"
                data-forecast="true"
                data-reached={reached() ? "true" : undefined}
                role="img"
                aria-label={`Monthly forecast: ${current()}% now, ~${projectedPercent()}% at reset`}
              >
                <div data-slot="oui-go-fill" style={{ width: `${current()}%` }} />
                <div
                  data-slot="oui-go-projection"
                  data-over={over() ? "true" : undefined}
                  style={{ left: `${current()}%`, width: `${delta()}%` }}
                />
                <div data-slot="oui-go-limit" />
              </div>
              <div data-slot="oui-go-legend">
                <span>Now {current()}%</span>
                <span>Forecast ~{projectedPercent()}%</span>
                <span>{Math.max(0, 100 - projectedPercent())}% headroom</span>
              </div>
              <Show when={average()}>
                {(value) => <div data-slot="oui-go-average">Averaging {value()}% a day</div>}
              </Show>
              <div data-slot="oui-go-renewal">
                {reached()
                  ? `Renews ${renewal()}`
                  : `Renews ${renewal()} · ${renewalCountdown() === "due" ? "renewal due" : `in ${renewalCountdown()}`}`}
              </div>
              <div data-slot="oui-go-note">
                {reached()
                  ? "The monthly allowance is used up."
                  : noUsage()
                    ? "The monthly cycle has no usage yet."
                    : !available()
                      ? "The cycle is too young for a reliable average pace."
                      : over() && chart()?.exhaustAt !== undefined
                        ? `At this pace the allowance runs out around ${formatRenewal(chart()!.exhaustAt!)}.`
                        : "Based on the average pace since the monthly cycle started."}
              </div>
            </div>

            <div data-slot="oui-go-footer">
              <Show when={value().workspace?.usageURL}>
                {(url) => (
                  <ctx.ui.Button size="small" variant="neutral" onClick={() => ctx.system.openExternal(url())}>
                    {ctx.t("panel.go.open")}
                  </ctx.ui.Button>
                )}
              </Show>
              <Show when={props.loading}>
                <span data-slot="oui-go-updated">Refreshing…</span>
              </Show>
              <Show when={props.error}>
                {(error) => <span data-slot="oui-go-updated" data-warning="true">Refresh failed: {error()}</span>}
              </Show>
            </div>
          </>
        )}
      </Show>
    </div>
  )
}
