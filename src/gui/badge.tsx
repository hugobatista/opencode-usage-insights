/** @jsxImportSource solid-js */
import { Show, createMemo } from "solid-js"
import { usePlugin, type IconName } from "@opencode/plugin/gui"
import type { GuiBadge } from "./line"

/**
 * The usage insights chip in the session header, next to the peak/off-peak
 * badge. It shows the finished turn's spend, or the session's accumulated spend
 * while a turn runs; the full telemetry line is the hover title, and a click
 * opens the Turns insights tab.
 */
export function UsageBadge(props: {
  readonly view: () => GuiBadge | undefined
  readonly icon: IconName
  readonly compact: boolean
  readonly panelEnabled: boolean
  readonly open: () => void
}) {
  const ctx = usePlugin()
  const view = createMemo(() => props.view())
  const label = createMemo(() => view()?.label)
  const title = createMemo(() => view()?.title ?? "")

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
          <span data-component="oui-header-badge" title={title()} aria-label={title()}>
            {content()}
          </span>
        }
      >
        <button
          type="button"
          data-component="oui-header-badge"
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
