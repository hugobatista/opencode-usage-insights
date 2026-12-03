/**
 * Load the built Desktop bundle in its own Bun process, then report the
 * exported plugin shape as one JSON line. It runs as a child of
 * `test/gui-bundle.test.ts` because the bundle needs a CommonJS loader with the
 * app's module conditions: the host modules (`@opencode/plugin/gui` and
 * `/rpc`) are ESM-only, while `solid-js` must resolve to the client build.
 * Those conditions can only be selected at process start.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { join } from "node:path"

const marker = "GUI_BUNDLE_RESULT "
const bundlePath = join(import.meta.dir, "..", "dist", "gui-experimental.cjs")

GlobalRegistrator.register()
try {
  const bundle = require(bundlePath) as {
    default?: { setup?: unknown; stores?: unknown; icons?: unknown; i18n?: unknown }
  }
  const plugin = bundle.default
  console.log(
    marker +
      JSON.stringify({
        setup: typeof plugin?.setup,
        stores: plugin?.stores !== undefined,
        icons: plugin?.icons !== undefined,
        i18n: plugin?.i18n !== undefined,
      }),
  )
} catch (error) {
  console.error(error)
  process.exitCode = 1
} finally {
  GlobalRegistrator.unregister()
}
