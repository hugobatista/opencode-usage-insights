import { expect, test } from "bun:test"
import pkg from "../package.json"
import { PLUGIN_VERSION as SERVER_VERSION } from "../server/version"
import { PLUGIN_VERSION as TUI_VERSION } from "../tui/version"

test("the server and TUI versions match the package", () => {
  expect(SERVER_VERSION).toBe(pkg.version)
  expect(TUI_VERSION).toBe(pkg.version)
})
