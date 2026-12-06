/** @jsxImportSource solid-js */
import { For, createMemo } from "solid-js"
import type { PanelLine, PanelPart } from "../panel-data"
import { toneClass } from "./line"

/** One panel line; `parts` keeps the tone of each value inside it. */
export function PanelLineText(props: { readonly line: PanelLine }) {
  const parts = createMemo<readonly PanelPart[]>(
    () =>
      props.line.parts ?? [
        {
          text: props.line.text,
          ...(props.line.tone !== undefined ? { tone: props.line.tone } : {}),
        },
      ],
  )
  return (
    <For each={parts()}>
      {(part) => <span class={toneClass(part.tone ?? props.line.tone)}>{part.text}</span>}
    </For>
  )
}
