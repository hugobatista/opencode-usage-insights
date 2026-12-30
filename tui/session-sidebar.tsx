/** @jsxImportSource @opentui/solid */
import type { Context } from "@opencode/plugin/tui/context"
import { For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import { goSidebarLines, type PanelLine, type PanelTone } from "../gui/lib/panel-data"
import type { QuotaFetch } from "../gui/lib/quota"
import { usageApi } from "./rpc-client"
import type { SessionInsightsOutput } from "../gui/lib/contracts"
import { TuiPanelLine } from "./tui-line.tsx"

/**
 * Session sidebar: the session's accumulated usage, then the last finished
 * turns — when and through which provider, the model when it changed, and the
 * prompt volumes. The lines are formatted by the server's RPC from the same
 * database the panel uses; the sidebar only renders them.
 */

export type SessionSidebarDeps = {
  /** Bumped by the TUI when a step or an execution ends. */
  refresh: () => number
  /** How many turns to show, read reactively so a settings edit applies. */
  limit: () => number
  /** Column budget of the sidebar, shared with the summary. */
  budget?: number | undefined
}

export function SessionSidebar(props: {
  readonly sessionID: string
  readonly ctx: Context
  readonly deps: SessionSidebarDeps
  /** Live Go allowance; omitted when the shared allowance setting is off. */
  readonly quota?: (() => QuotaFetch | undefined) | undefined
  /** Full subscription label. */
  readonly quotaName?: string | undefined
}) {
  const [data, setData] = createSignal<SessionInsightsOutput | undefined>(undefined)
  const [error, setError] = createSignal<unknown>(undefined)
  const [loading, setLoading] = createSignal(false)
  let generation = 0

  createEffect(() => {
    props.deps.refresh()
    const input = {
      sessionID: props.sessionID,
      limit: props.deps.limit(),
      width: props.deps.budget ?? 34,
    }
    const current = ++generation
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    setLoading(true)
    void usageApi(props.ctx.client, props.ctx.location)
      .sessionInsights(input, controller.signal)
      .then((result) => {
        if (current !== generation) return
        setData(result)
        setError(undefined)
      })
      .catch((cause: unknown) => {
        if (current !== generation) return
        setError(cause)
      })
      .finally(() => {
        if (current === generation) setLoading(false)
      })
  })

  const lines = createMemo<PanelLine[]>(() => {
    const budget = props.deps.budget ?? 34
    const quotaLines =
      props.quota === undefined ? [] : goSidebarLines(props.quota(), Date.now(), budget, props.quotaName)
    const result = data()
    if (result === undefined) {
      if (error() !== undefined) return [...quotaLines, { text: "usage history unavailable", tone: "muted" }]
      return quotaLines
    }
    return [
      ...(quotaLines.length > 0 ? [...quotaLines, { text: "", tone: "muted" as PanelTone }] : []),
      ...result.summary,
      { text: "turns", tone: "accent" as PanelTone },
      ...result.history,
    ]
  })

  return (
    <box flexDirection="column" paddingLeft={1} paddingRight={1}>
      <For each={lines()}>{(line) => <TuiPanelLine line={line} theme={props.ctx.theme} />}</For>
      <Show when={loading() && data() !== undefined}>
        <text fg={props.ctx.theme.text.muted}>…</text>
      </Show>
    </box>
  )
}
