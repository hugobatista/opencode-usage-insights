/** @jsxImportSource @opentui/solid */
import type { ResolvedTheme } from "@opencode/theme/tui"
import { StyledText, fg, type ColorInput } from "@opentui/core"
import { createRenderEffect } from "solid-js"
import type { PanelLine } from "../gui/lib/panel-data"
import { panelToneColor } from "./tone"

type LineNode = { content: StyledText | string }

/**
 * One panel or sidebar line. A line with `parts` is rendered as coloured runs;
 * a plain line stays one run in its own tone. The content is replaced through
 * the renderable property because this OpenTUI build appends StyledText
 * children on every update instead of replacing them.
 */
export function TuiPanelLine(props: {
  readonly line: PanelLine
  readonly theme: ResolvedTheme
  readonly id?: string | undefined
  readonly bg?: ColorInput | undefined
  readonly attributes?: number | undefined
}) {
  const parts = () => props.line.parts ?? [{ text: props.line.text, tone: props.line.tone }]
  let node: LineNode | undefined

  const element = (
    <text
      id={props.id}
      bg={props.bg}
      attributes={props.attributes}
      ref={(target: unknown) => {
        node = target as LineNode
      }}
    />
  )

  createRenderEffect(() => {
    const rendered = node
    if (rendered === undefined) return
    const runs = parts()
    rendered.content =
      runs.every((part) => part.text === "")
        ? ""
        : new StyledText(
            runs.map((part) => fg(panelToneColor(props.theme, part.tone ?? props.line.tone))(part.text)),
          )
  })

  return element
}
