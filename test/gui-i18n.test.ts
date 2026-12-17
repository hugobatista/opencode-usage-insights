import { expect, test } from "bun:test"
import en from "../src/gui/i18n/en"

test("the desktop panels use their product names", () => {
  expect(en["panel.title"]).toBe("Usage insights")
  expect(en["panel.turns"]).toBe("Turns insights")
  expect(en["panel.view"]).toBe("View")
  expect(en["panel.scope"]).toBe("Scope")
  expect(en["panel.granularity"]).toBe("Granularity")
  expect(en["panel.wipe"]).toBe("Wipe all history")
  expect(en["view.go"]).toBe("OpenCode Go")
  expect(en["view.tokens"]).toBe("Tokens")
  expect((en as Record<string, string>)["view.providers"]).toBeUndefined()
  expect(en["panel.dimension"]).toBe("Breakdown")
  expect(en["panel.hideNames"]).toBe("Hide names")
  expect(en["panel.backfillHost"]).toBe("Backfill host metadata")
  expect(en["panel.pruned"]).toContain("context items")
  expect(en["panel.pruned"]).toContain("standing snapshots")
  expect(en["panel.wiped"]).toContain("context items")
  expect(en["panel.wiped"]).toContain("standing snapshots")
  expect(en["dimension.agent"]).toBe("Agent")
  expect(en["panel.go.open"]).toBe("Open usage page")
})

test("the settings page names its About section", () => {
  expect(en["usageSettings.about"]).toBe("About")
  expect(en["usageSettings.version"]).toBe("Version")
  expect(en["usageSettings.version.description"]).toContain("plugin version")
})
