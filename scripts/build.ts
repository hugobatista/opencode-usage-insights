// Build the npm entrypoints: the server, the TUI, the RPC contract and the
// database worker with Bun, plus their TypeScript declarations. The Desktop GUI
// is a zero-build Psychoscript folder (`gui/`) and is not bundled here.
// Host-provided modules stay external so the plugin uses the host runtime.
import solidPlugin from "@opentui/solid/bun-plugin"
import { existsSync, renameSync, rmSync } from "node:fs"
import { join } from "node:path"

const root = join(import.meta.dir, "..")
const dist = join(root, "dist")
const staging = join(root, ".dist-build")
const previous = join(root, ".dist-old")

// Build into a staging directory and swap it into place only after every step
// succeeded. A running plugin service watches `dist`; deleting it in place
// makes it observe missing entrypoints for the whole build.
rmSync(staging, { recursive: true, force: true })

const result = await Bun.build({
  entrypoints: ["server/index.ts", "tui/index.tsx", "server/rpc.ts", "server/stats-worker.ts"],
  outdir: staging,
  target: "bun",
  format: "esm",
  sourcemap: "external",
  // Compiles JSX away via babel-preset-solid. Without this, bun emits a
  // jsx-dev-runtime import that has no runtime behind it inside node_modules.
  plugins: [solidPlugin],
  external: [
    "@opencode/plugin",
    "@opencode/plugin/tui",
    "@opencode/plugin/tui/context",
    "@opencode/plugin/rpc",
    "@opencode/theme",
    "@opentui/core",
    "@opentui/solid",
    "solid-js",
  ],
})

for (const log of result.logs) {
  if (log.level === "error") console.error(log.message)
}
if (!result.success) {
  console.error("bun build failed")
  process.exit(1)
}

// Run the TypeScript entry directly: `tsc` on PATH depends on node_modules/.bin
// and resolves to a .cmd shim on Windows, which spawn cannot execute.
// Declarations are emitted from the repository root so the shared pure kernel
// in `gui/lib` is included; the layout mirrors the source tree
// (`dist/server/`, `dist/tui/`, `dist/gui/lib/`).
const tsc = join(root, "node_modules", "typescript", "lib", "tsc.js")
const declarations = Bun.spawnSync([process.execPath, tsc, "-p", "tsconfig.build.json", "--outDir", staging], {
  cwd: root,
  stdio: ["ignore", "inherit", "inherit"],
})
if (declarations.exitCode !== 0) {
  console.error("tsc declarations failed")
  process.exit(1)
}

// Swap the complete staging directory in one rename. The old tree is moved
// aside first, then restored if the final rename fails, so a failed build
// leaves the last working `dist` intact.
rmSync(previous, { recursive: true, force: true })
try {
  if (existsSync(dist)) renameSync(dist, previous)
  renameSync(staging, dist)
} catch (error) {
  if (!existsSync(dist) && existsSync(previous)) renameSync(previous, dist)
  console.error(`could not replace dist: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}
rmSync(previous, { recursive: true, force: true })

console.log(
  "built dist/server/index.js + dist/tui/index.js + dist/server/rpc.js + dist/server/stats-worker.js + declarations (zero-build GUI in gui/)",
)
