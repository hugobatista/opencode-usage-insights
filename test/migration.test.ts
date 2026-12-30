import { describe, expect, test } from "bun:test"
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import { dirname, join, normalize, relative, sep } from "node:path"

const root = join(import.meta.dir, "..")
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  version: string
  files: string[]
  exports: Record<string, unknown>
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry.startsWith(".")) continue
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) walk(full, out)
    else out.push(full)
  }
  return out
}

function specifiers(text: string): string[] {
  const out: string[] = []
  for (const match of text.matchAll(/\bfrom\s+["']([^"']+)["']/g)) out.push(match[1]!)
  for (const match of text.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g)) out.push(match[1]!)
  for (const match of text.matchAll(/\brequire\s*\(\s*["']([^"']+)["']\s*\)/g)) out.push(match[1]!)
  return out
}

const manifest = readFileSync(join(root, "gui", "plugin.toml"), "utf8")
const field = (name: string): string | undefined => new RegExp(`^${name}\\s*=\\s*"([^"]*)"`, "m").exec(manifest)?.[1]

describe("the OpenCode 2.6 migration contract", () => {
  test("the manifest is published, versioned in sync and self-contained", () => {
    expect(pkg.files).toContain("gui")
    expect(pkg.exports["./gui-experimental"]).toBe("./gui/plugin.toml")
    expect(existsSync(join(root, "gui", "plugin.toml"))).toBe(true)
    expect(field("id")).toBe("usage-insights")
    expect(field("version")).toBe(pkg.version)
    expect(field("contract")).toBe("1.21")
    expect(field("entry")).toBe("init.tsx")
    expect(existsSync(join(root, "gui", "init.tsx"))).toBe(true)
    expect(manifest).toMatch(/^capabilities\s*=\s*\["server-write"\]/m)
    expect(manifest).toMatch(/\[\[stores\]\][\s\S]*?name\s*=\s*"panel"/)
    expect(existsSync(join(root, "gui", "tsconfig.json"))).toBe(true)
    expect(existsSync(join(root, "gui", "locales", "en.json"))).toBe(true)
    expect(existsSync(join(root, "gui", "icons", "usage.svg"))).toBe(true)
  })

  test("the shared pure kernel imports only sibling files inside gui/lib", () => {
    const libDir = join(root, "gui", "lib")
    const files = walk(libDir).filter((file) => file.endsWith(".ts") && !file.endsWith(".d.ts"))
    expect(files.length).toBeGreaterThan(10)
    for (const file of files) {
      const text = readFileSync(file, "utf8")
      const rel = relative(root, file).split(sep).join("/")
      for (const spec of specifiers(text)) {
        expect(spec.startsWith("."), `${rel} imports non-local ${spec}`).toBe(true)
        const resolved = normalize(join(dirname(file), spec))
        const fromLib = relative(libDir, resolved)
        expect(fromLib.startsWith("..") || fromLib === "", `${rel} escapes gui/lib via ${spec}`).toBe(false)
        expect(existsSync(`${resolved}.ts`) || existsSync(resolved), `${rel} has a missing import ${spec}`).toBe(true)
      }
      expect(text, `${rel} references process/Bun/DOM/Intl`).not.toMatch(/\bprocess\.env\b|\bBun\.[A-Za-z]|\bIntl\s*\.|\b(?:document\.(?:querySelector|querySelectorAll|getElementById|createElement|body|documentElement|addEventListener|dispatchEvent)|window\.(?:location|history|addEventListener|dispatchEvent|requestAnimationFrame|getComputedStyle|document))\b/)
    }
  })

  test("the Psychoscript GUI uses only host modules and local files, with no CSS/DOM bundle", () => {
    const guiDir = join(root, "gui")
    const files = walk(guiDir)
    expect(files.some((file) => file.endsWith(".css"))).toBe(false)
    const scripts = files.filter((file) => /\.(?:ts|tsx|js|jsx)$/.test(file) && !file.endsWith(".d.ts"))
    for (const file of scripts) {
      const text = readFileSync(file, "utf8")
      const rel = relative(root, file).split(sep).join("/")
      for (const spec of specifiers(text)) {
        if (spec.startsWith(".")) {
          const resolved = normalize(join(dirname(file), spec))
          expect(relative(guiDir, resolved).startsWith(".."), `${rel} escapes the manifest folder via ${spec}`).toBe(false)
          continue
        }
        expect(["@opencode/plugin", "@opencode/ui", "@rune/signal"], `${rel} imports ${spec}`).toContain(spec)
      }
      expect(text, `${rel} uses a DOM/browser global`).not.toMatch(
        /\b(?:ResizeObserver|MutationObserver|IntersectionObserver|HTMLElement|XMLHttpRequest|WebSocket|localStorage|sessionStorage)\b/,
      )
      expect(text, `${rel} uses the global Intl object`).not.toMatch(/\bIntl\s*\./)
      expect(text, `${rel} uses process/Bun globals`).not.toMatch(/\bprocess\.env\b|\bBun\.[A-Za-z]/)
      expect(text, `${rel} uses a bundler asset query`).not.toMatch(/\?(?:inline|raw)\b/)
    }
    const entry = readFileSync(join(root, "gui", "init.tsx"), "utf8")
    expect(entry).toContain('Store.Value("panel"')
    expect(entry).toContain("plugin.defineWindow")
    expect(entry).toContain("Server.OnEvent")
    expect(entry).toContain("Layout.OpenPanel")
    const contracts = readFileSync(join(root, "gui", "lib", "contracts.ts"), "utf8")
    expect(contracts).toContain('id: "usage-insights.settings"')
    expect(contracts).toMatch(/version:\s*\{\s*input:/)
  })

  test("each Desktop panel registers its launcher once through AddPanel", () => {
    const entry = readFileSync(join(root, "gui", "init.tsx"), "utf8")
    expect(entry).not.toContain('menu: "session.panel"')
    expect(entry.match(/ctx\.AddPanel\(/g) ?? []).toHaveLength(2)
    expect(entry).toContain("id: USAGE_PANEL_ID")
    expect(entry).toContain("id: SESSION_PANEL_ID")
    expect(entry).toContain('description: t("panel.usage.description")')
    expect(entry).toContain('description: t("panel.sessionInsights.description")')
  })

  test("the RPC bindings stay host-side while the contracts are shared", () => {
    for (const file of ["server/rpc.ts", "server/settings-rpc.ts", "server/debug-rpc.ts"]) {
      const text = readFileSync(join(root, file), "utf8")
      expect(text).toContain('from "@opencode/plugin/rpc"')
      expect(text).toContain("../gui/lib/contracts")
    }
    const server = readFileSync(join(root, "server", "index.ts"), "utf8")
    expect(server).toContain("version: async () => ({ version: PLUGIN_VERSION })")
  })

  test("the server and TUI stay decoupled and bind the shared contracts locally", () => {
    const bindings = readFileSync(join(root, "tui", "bindings.ts"), "utf8")
    expect(bindings).toContain('from "@opencode/plugin/rpc"')
    expect(bindings).toContain('../gui/lib/contracts')
    for (const dir of ["server", "tui"]) {
      for (const file of walk(join(root, dir)).filter((entry) => /\.tsx?$/.test(entry))) {
        if (file.startsWith(join(root, "server", "stats") + sep)) continue
        const text = readFileSync(file, "utf8")
        const rel = relative(root, file).split(sep).join("/")
        const forbidden = dir === "server" ? "../tui/" : "../server/"
        for (const spec of specifiers(text)) {
          expect(spec.startsWith(forbidden), `${rel} reaches across the boundary via ${spec}`).toBe(false)
        }
      }
    }
  })

  test("the legacy GUI artefacts and build steps are gone", () => {
    for (const file of [
      "vite.config.ts",
      "tsconfig.gui.json",
      "src/gui.tsx",
      "src/debug-section.tsx",
      "dist/gui-experimental.cjs",
    ]) {
      expect(existsSync(join(root, file)), `${file} should be gone`).toBe(false)
    }
    expect(existsSync(join(root, "src", "gui"))).toBe(false)
    expect(existsSync(join(root, "src"))).toBe(false)
    expect(existsSync(join(root, "server", "index.ts"))).toBe(true)
    expect(existsSync(join(root, "tui", "index.tsx"))).toBe(true)
  })

  test("the README documents the capability, trust prompt and service restart", () => {
    const readme = readFileSync(join(root, "README.md"), "utf8")
    expect(readme).toContain("server-write")
    expect(readme).toContain("SHA-256")
    expect(readme).toContain("opencode service restart")
    expect(readme).toContain("Unsupported ./gui-experimental target")
    expect(readme).toContain("ignoring invalid ./gui-experimental export")
    expect(readme).toContain("Settings → Extensions → Plugins")
    expect(readme).toContain("opencode-usage-insights@0.6.0")
    expect(readme).toContain(">=2.6.3")
  })
})
