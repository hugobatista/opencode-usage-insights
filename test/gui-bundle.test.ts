import { describe, expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

/**
 * Load the published desktop bundle the way the app does: a real CommonJS
 * loader whose `require` only serves the app's shared modules. A child process
 * is needed because the host modules are ESM-only and `solid-js` must resolve
 * to the client build; those conditions can only be selected at process start.
 *
 * This catches a bundle that builds but fails at startup (a module-scope DOM
 * call, a missing shared module, a broken `Plugin.define`) before a Desktop
 * window sees it.
 */

const root = join(import.meta.dir, "..")
const bundlePath = join(root, "dist", "gui-experimental.cjs")
const runnerPath = join(import.meta.dir, "gui-bundle-runner.ts")
const hostSpecifiers = ["effect", "solid-js", "solid-js/web", "@opencode/plugin/gui", "@opencode/plugin/rpc"] as const
const marker = "GUI_BUNDLE_RESULT "

// A fresh checkout has no `dist`; `bun run build` creates it. The test runs in
// CI after the build and in prepublish after the build, and stays out of the
// way for a plain `bun test` in a source tree.
if (existsSync(bundlePath)) {
  describe("the built Desktop bundle", () => {
    test("requires only the host modules", () => {
      const required = [...readFileSync(bundlePath, "utf8").matchAll(/require\(\s*["']([^"']+)["']\s*\)/g)]
        .map((match) => match[1])
        .filter((name): name is string => name !== undefined)
      expect([...new Set(required)].sort()).toEqual([...hostSpecifiers].sort())
    })

    test("evaluates to a Plugin.define with the published declarations", () => {
      const result = Bun.spawnSync(
        [process.execPath, "--conditions=browser", "--conditions=import", runnerPath],
        { cwd: root, stdout: "pipe", stderr: "pipe" },
      )
      const stderr = result.stderr.toString()
      if (result.exitCode !== 0) {
        throw new Error(`the GUI bundle runner failed:\n${stderr}`)
      }
      const line = result.stdout
        .toString()
        .split("\n")
        .find((entry) => entry.startsWith(marker))
      expect(line).toBeDefined()
      const payload: unknown = JSON.parse((line as string).slice(marker.length))
      expect(payload).toEqual({ setup: "function", stores: true, icons: true, i18n: true })
    })
  })
}
