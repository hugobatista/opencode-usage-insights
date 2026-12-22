import ui from "@opencode/ui"
import type { PanelView } from "./lib/panel-data"

/** The view popover lists every view and scrolls when the host constrains its height. */
export const VIEW_MENU_ID = "usage-views"
export const VIEW_MENU_MAX_HEIGHT = 380

export type ViewPopoverService = {
  Toggle(spec: {
    id: string
    anchorKey: string
    triggerKey?: string
    side?: string
    align?: string
    gap?: number
  }): void
  Close(): void
}

export type ViewMenuOptions = {
  readonly views: readonly PanelView[]
  readonly current: PanelView
  readonly title: string
  readonly labelOf: (view: PanelView) => string
  readonly onPick: (view: PanelView) => void
}

export function renderViewMenu(options: ViewMenuOptions): UiNode {
  return ui.col(
    {
      key: "usage-view-menu",
      w: 232,
      gap: 2,
      pad: 2,
      radius: 8,
      fill: "surface-2",
      border: "border-weak",
      borderWidth: 1,
    },
    [
      ui.listbox(
        {
          key: "usage-view-listbox",
          w: "full",
          maxH: VIEW_MENU_MAX_HEIGHT,
          scrollY: true,
          gap: 2,
          label: options.title,
          focusGroup: true,
        },
        options.views.map((view) => {
          const selected = view === options.current
          const label = options.labelOf(view)
          return ui.option(
            {
              key: `usage-view-option-${view}`,
              w: "full",
              selected,
              ...(selected ? { fill: "surface-selected" } : {}),
              focusable: true,
              label,
              hover: "surface-hover",
              press: "surface-press",
              cursor: "pointer",
              radius: 5,
              px: 2,
              py: 2,
              onPress: () => options.onPick(view),
            },
            [
              ui.row({ w: "full", gap: 6, align: "center", minW: 0 }, [
                ui.text(label, {
                  size: 14,
                  lineHeight: 20,
                  color: "text-chrome",
                  grow: 1,
                  minW: 0,
                  noWrap: true,
                  truncate: true,
                }),
                ...(selected
                  ? [ui.text("✓", { size: 14, lineHeight: 20, color: "text-chrome", noWrap: true })]
                  : []),
              ]),
            ],
          )
        }),
      ),
    ],
  )
}
