/** @jsxImportSource solid-js */
import { Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import { usePlugin, type IconName, type MountedSession } from "@opencode/plugin/gui"
import { QUOTA_POLL_MS, quotaSeverity, type QuotaFetch, type QuotaSeverity } from "../quota"
import { fetchGoQuota } from "../quota-client"
import type { GuiBadge } from "./line"

/**
 * The usage insights chip in the session header, next to the peak/off-peak
 * badge. It shows the session's accumulated spend; the full telemetry line is
 * the hover title, and a click opens the Turns insights tab. The text follows
 * the worst allowance state when the quota is enabled.
 */
export function UsageBadge(props: {
  readonly view: () => GuiBadge | undefined
  readonly icon: IconName
  readonly compact: boolean
  readonly panelEnabled: boolean
  readonly open: () => void
  /** Warning/danger when any meter or the forecast leaves `normal`. */
  readonly severity?: (() => QuotaSeverity | undefined) | undefined
}) {
  const ctx = usePlugin()
  const view = createMemo(() => props.view())
  const label = createMemo(() => view()?.label)
  const title = createMemo(() => view()?.title ?? "")
  const severity = (): QuotaSeverity | undefined => {
    const value = props.severity?.()
    return value === undefined || value === "normal" ? undefined : value
  }

  const content = () => (
    <>
      <ctx.ui.Icon name={props.icon} size="small" />
      <Show when={!props.compact}>
        <span data-slot="oui-header-badge-label">{label()}</span>
      </Show>
    </>
  )

  return (
    <Show when={label()}>
      <Show
        when={props.panelEnabled}
        fallback={
          <span data-component="oui-header-badge" data-severity={severity()} title={title()} aria-label={title()}>
            {content()}
          </span>
        }
      >
        <button
          type="button"
          data-component="oui-header-badge"
          data-severity={severity()}
          title={title()}
          aria-label={props.compact ? title() : undefined}
          onClick={() => props.open()}
        >
          {content()}
        </button>
      </Show>
    </Show>
  )
}

/**
 * The header badge plus its own live quota read. The badge is mounted per
 * session header, so the read is keyed to that session's server and workspace;
 * a different session never inherits the previous tone while its read lands.
 */
export function SessionUsageBadge(props: {
  readonly session: MountedSession
  readonly view: () => GuiBadge | undefined
  readonly icon: IconName
  readonly compact: boolean
  readonly panelEnabled: boolean
  readonly quotaEnabled: boolean
  readonly open: () => void
}) {
  const [state, setState] = createSignal<{ key: string; value: QuotaFetch } | undefined>(undefined)
  const [tick, setTick] = createSignal(0)
  const key = () => `${props.session.server.id}\n${props.session.directory}\n${props.session.id}`
  let generation = 0

  createEffect(() => {
    if (!props.quotaEnabled) {
      generation += 1
      setState(undefined)
      return
    }
    const sessionKey = key()
    tick()
    const current = ++generation
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    void fetchGoQuota(props.session.server.client, { directory: props.session.directory }, controller.signal)
      .then((value) => {
        if (current !== generation) return
        setState({ key: sessionKey, value })
      })
      .catch(() => {
        // A failed read keeps the last known tone; the panel explains the error.
      })
  })

  createEffect(() => {
    if (!props.quotaEnabled) return
    const timer = setInterval(() => setTick((value) => value + 1), QUOTA_POLL_MS)
    onCleanup(() => clearInterval(timer))
  })

  const severity = createMemo<QuotaSeverity | undefined>(() => {
    if (!props.quotaEnabled) return undefined
    const current = state()
    if (current === undefined || current.key !== key()) return undefined
    return current.value.kind === "ok" ? quotaSeverity(current.value.quota, Date.now()) : undefined
  })

  return (
    <UsageBadge
      view={props.view}
      icon={props.icon}
      compact={props.compact}
      panelEnabled={props.panelEnabled}
      open={props.open}
      severity={severity}
    />
  )
}
