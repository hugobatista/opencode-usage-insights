/** @jsxImportSource solid-js */
import { For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import { createLatest, usePanel, usePlugin, type MountedSession } from "@opencode/plugin/gui"
import { MAX_HISTORY_WIDTH } from "../limits"
import { goSidebarLines, type PanelLine } from "../panel-data"
import { QUOTA_POLL_MS } from "../quota"
import { fetchGoQuota } from "../quota-client"
import { usageApi } from "../rpc-client"
import { subscriptionName } from "./go"
import { toneClass } from "./line"
import { PanelLineText } from "./line-text"
import { createPanelMeasure } from "./measure"

/**
 * The dedicated Turns insights tab. It is the full session history — the TUI
 * sidebar's content — in the side region, without the usage panel's view
 * selector. It is the one to keep open. Like the TUI sidebar, it carries the
 * compact OpenCode Go forecast before the session summary and the turns.
 */
export function TurnsPanel(props: {
  readonly session: MountedSession
  readonly refresh: () => number
  readonly limit: number
  readonly quotaEnabled: boolean
  readonly quotaName?: string | undefined
}) {
  const ctx = usePlugin()
  const panel = usePanel()
  const [columns, setColumns] = createSignal(0)
  const measure = createPanelMeasure({
    font: () => ctx.appearance.font("mono"),
    animate: () => panel.animate(),
  })

  const source = createMemo(() => {
    if (!panel.visible() || columns() === 0) return undefined
    return {
      client: props.session.server.client,
      id: props.session.id,
      directory: props.session.directory,
      refresh: props.refresh(),
      width: Math.min(MAX_HISTORY_WIDTH, columns()),
    }
  })

  const result = createLatest(source, (value, signal) =>
    usageApi(value.client, { directory: value.directory }).turns(
      { sessionID: value.id, limit: props.limit, width: value.width },
      signal,
    ),
  )

  // One request in flight, like the usage panel: the width that settles while
  // a reply is on its way is applied when that reply lands.
  createEffect(() => {
    const next = measure.columns()
    if (next === 0 || result.loading) return
    if (next !== columns()) setColumns(next)
  })

  const [quotaTick, setQuotaTick] = createSignal(0)
  createEffect(() => {
    if (!props.quotaEnabled || !panel.visible()) return
    const timer = setInterval(() => setQuotaTick((value) => value + 1), QUOTA_POLL_MS)
    onCleanup(() => clearInterval(timer))
  })
  const quotaSource = createMemo(() => {
    if (!props.quotaEnabled || !panel.visible()) return undefined
    return {
      client: props.session.server.client,
      directory: props.session.directory,
      tick: quotaTick(),
    }
  })
  const quota = createLatest(quotaSource, (value, signal) =>
    fetchGoQuota(value.client, { directory: value.directory }, signal),
  )
  const subscription = createMemo(() => subscriptionName(props.session, props.quotaName))
  const quotaLines = createMemo(() => goSidebarLines(quota.latest, Date.now(), columns(), subscription()))

  const lines = (source: readonly PanelLine[]): PanelLine[] => source.filter((line) => line.hint !== true)

  const QuotaBlock = () => (
    <Show when={quotaLines().length > 0}>
      <For each={quotaLines()}>
        {(line) => (
          <div data-slot="oui-line" class={toneClass(line.tone)}>
            <PanelLineText line={line} />
          </div>
        )}
      </For>
      <div data-slot="oui-divider" aria-hidden="true" />
    </Show>
  )

  return (
    <div data-component="oui-panel">
      <span data-slot="oui-ruler-wrap" aria-hidden="true">
        <span data-slot="oui-ruler" ref={measure.ruler}>
          {"0".repeat(100)}
        </span>
      </span>
      <div data-slot="oui-header">
        <div data-slot="oui-title-row">
          <span data-slot="oui-title">{ctx.t("panel.turns")}</span>
          <span data-slot="oui-subtitle">{result.loading ? "…" : ""}</span>
        </div>
      </div>

      <div data-slot="oui-body" data-scrollable ref={measure.body}>
        <Show
          when={result.latest}
          fallback={
            <>
              <div data-slot="oui-lines" style={{ "font-family": ctx.appearance.font("mono") }}>
                <QuotaBlock />
              </div>
              <Show
                when={result.error !== undefined}
                fallback={<div data-slot="oui-loading">{ctx.t("panel.loading")}</div>}
              >
                <div data-slot="oui-error">{ctx.t("panel.unavailable")}</div>
              </Show>
            </>
          }
        >
          {(latest) => (
            <div data-slot="oui-lines" style={{ "font-family": ctx.appearance.font("mono") }}>
              <QuotaBlock />
              <For each={lines(latest().summary)}>
                {(line) => (
                  <div data-slot="oui-line" class={toneClass(line.tone)}>
                    <PanelLineText line={line} />
                  </div>
                )}
              </For>
              <Show
                when={latest().history.length > 0}
                fallback={<div data-slot="oui-empty">{ctx.t("panel.noTurns")}</div>}
              >
                <div data-slot="oui-divider" aria-hidden="true" />
                <For each={lines(latest().history)}>
                  {(line) => (
                    <div data-slot="oui-line" class={toneClass(line.tone)}>
                      <PanelLineText line={line} />
                    </div>
                  )}
                </For>
              </Show>
            </div>
          )}
        </Show>
      </div>

      <div data-slot="oui-actions">
        <ctx.ui.Button
          size="small"
          variant="neutral"
          onClick={() => ctx.layout.open(`${ctx.id}:usage`, props.session, { tab: "select" })}
        >
          {ctx.t("panel.openUsage")}
        </ctx.ui.Button>
      </div>
    </div>
  )
}
