/**
 * Package smoke check, run after `bun run build`.
 *
 * It verifies that every published export points at a file, that the
 * zero-build Psychoscript GUI folder and its manifest are present, that
 * `plugin.toml` stays in sync with `package.json`, and that the emitted
 * server/TUI/RPC/worker outputs and declarations exist. This catches a stale
 * package manifest or a forgotten build step; `verify-migration.mjs` checks
 * the GUI static rules.
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import { join, relative } from "node:path"

const root = join(import.meta.dir, "..")
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  version?: string
  exports?: Record<string, unknown>
  files?: string[]
}

function fail(message: string): never {
  console.error(`check:package FAIL ${message}`)
  process.exit(1)
}

function fileOf(entry: unknown): string | undefined {
  if (typeof entry === "string") return entry
  if (entry !== null && typeof entry === "object") {
    const record = entry as Record<string, unknown>
    for (const key of ["import", "default", "types"]) {
      const value = record[key]
      if (typeof value === "string") return value
    }
  }
  return undefined
}

for (const [name, entry] of Object.entries(pkg.exports ?? {})) {
  const file = fileOf(entry)
  if (file === undefined) fail(`export ${name} has no file`)
  if (!existsSync(join(root, file))) fail(`export ${name} points at missing ${file}`)
}

if (!pkg.files?.includes("gui")) fail('package.json "files" must include the GUI manifest folder (gui)')
if (!existsSync(join(root, "gui", "plugin.toml"))) fail("missing gui/plugin.toml")
if (!existsSync(join(root, "gui", "init.tsx"))) fail("missing gui/init.tsx")
if (!existsSync(join(root, "gui", "tsconfig.json"))) fail("missing gui/tsconfig.json")

const manifest = readFileSync(join(root, "gui", "plugin.toml"), "utf8")
const version = /^version\s*=\s*"([^"]+)"/m.exec(manifest)?.[1]
if (version === undefined) fail("gui/plugin.toml has no version")
if (version !== pkg.version) fail(`gui/plugin.toml version ${version} does not match package.json ${pkg.version}`)

for (const required of [
  "dist/server/stats-worker.js",
  "dist/server/rpc.js",
  "dist/server/index.js",
  "dist/tui/index.js",
  "dist/server/index.d.ts",
  "dist/tui/index.d.ts",
  "dist/server/rpc.d.ts",
  "dist/gui/lib/contracts.d.ts",
]) {
  if (!existsSync(join(root, required))) fail(`missing ${required}`)
}
if (existsSync(join(root, "dist", "gui-experimental.cjs"))) {
  fail("legacy dist/gui-experimental.cjs is still present")
}

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue
    const path = join(dir, name)
    if (statSync(path).isDirectory()) walk(path, out)
    else if (/\.(?:ts|tsx|js|jsx)$/.test(name)) out.push(path)
  }
  return out
}

for (const file of walk(join(root, "gui"))) {
  const source = readFileSync(file, "utf8")
  if (/\bserver\s*:\s*["']\*["']|\ballServers\s*:\s*true\b/.test(source)) {
    fail(
      `GUI must not subscribe to or request every server (server: "*" / allServers); omit the filter (a server-delivered plugin is pinned to its origin) and filter event.serverId: ${relative(root, file)}`,
    )
  }
}

console.log(
  `check:package ok · ${Object.keys(pkg.exports ?? {}).length} exports · GUI gui/plugin.toml · version ${version}`,
)
