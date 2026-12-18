import type { ResolvedTheme } from "@opencode/theme/tui"
import type { RGBA } from "@opentui/core"
import type { PanelTone } from "../gui/lib/panel-data"

/**
 * The theme colour a panel line tone paints with. The panel and the sidebar
 * share it so a new tone cannot drift between the two.
 */
export function panelToneColor(theme: ResolvedTheme, tone: PanelTone | undefined): RGBA {
  switch (tone) {
    case "muted":
      return theme.text.muted
    case "warning":
      return theme.text.feedback.warning.base
    case "danger":
      return theme.text.feedback.error.base
    case "accent":
      return theme.text.feedback.info.base
    case "success":
      return theme.text.feedback.success?.base ?? theme.text.base
    default:
      return theme.text.base
  }
}
