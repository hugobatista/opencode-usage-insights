# opencode-usage-insights 📊

[![GitHub Tag](https://img.shields.io/github/v/tag/hugobatista/opencode-usage-insights?logo=github&label=latest)](https://github.com/hugobatista/opencode-usage-insights/releases)
[![CI](https://img.shields.io/github/actions/workflow/status/hugobatista/opencode-usage-insights/ci.yml?label=CI)](https://go.hugobatista.com/gh/opencode-usage-insights/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/opencode-usage-insights.svg)](https://www.npmjs.com/package/opencode-usage-insights)
[![Check my other OpenCode addons](https://img.shields.io/badge/Check_my_other-OpenCode_addons-1f6feb?logo=opencode&logoColor=white)](https://github.com/stars/hugobatista/lists/my-opencode-addons)

**See what each turn costs.** OpenCode knows the price of every request; this
plugin keeps it in view. A telemetry line after each turn, the session's running
spend, and a `/usage-insights` panel for cost, tokens, prompt-cache reuse and
latency — in the TUI and in OpenCode Desktop.

<img src="docs/images/desktop-overview-annotated.png" alt="Annotated Overview: Usage insights panel, all-time cache and totals, activity and this session totals" width="460">

```sh
opencode plugin add opencode-usage-insights
```

Restart OpenCode and send a prompt: the line appears above the composer.
`/usage-insights` opens the panel. Settings are shared by every TUI and Desktop
window connected to the server. Manual config and local checkout are in
[docs/configuration.md](docs/configuration.md#install).

### Upgrading from the legacy Desktop GUI (0.6.x / OpenCode 2.5)

**Release notes (0.7.0):** the Desktop GUI is now a zero-build Psychoscript
folder (`gui/`); the migrated release requires OpenCode `>=2.6.3` (Desktop
2.6.3+ for the GUI), keeps the existing server, TUI, RPC, settings, debug and
database formats, and needs a background-service restart after upgrading from
the legacy bundle.

OpenCode 2.6 Desktop ignores the legacy 2.5 CommonJS GUI bundle and loads the
zero-build Psychoscript folder `gui/` instead. The migrated release (`0.7.0`)
requires OpenCode `>=2.6.3` (Desktop 2.6.3+ for the GUI). The last legacy
release stays frozen for older hosts:

| Host | Install |
| --- | --- |
| OpenCode `<2.6` | pin `opencode-usage-insights@0.6.0` (2.5 line, legacy GUI) |
| OpenCode `>=2.6.3` | current release (`0.7.0`+), zero-build GUI in `gui/` |

OpenCode 2.6.0–2.6.2 are not supported by this release; `0.6.0` still provides
its server/TUI parts there, without the Desktop GUI. Shared server settings,
history and database formats are preserved; the legacy Desktop panel's local
view/sort/filter state is not carried over to the new plain JSON store and
resets once.

**Restart the background service after upgrading.** OpenCode's background
service caches package entrypoints from `package.json` at startup. After
installing a release that changes `exports` or the GUI target (legacy
`dist/gui-experimental.cjs` → `gui/plugin.toml`), restart the service
(`opencode service restart`, or stop/start the service/app), not only the
Desktop window. A stale cache logs `Unsupported ./gui-experimental target` or
`ignoring invalid ./gui-experimental export` pointing at the old bundle.

## Permissions and trust

The Desktop GUI is a zero-build Psychoscript folder (`gui/`). On OpenCode
2.6.7+ it is served by the active server: Desktop reads local-path plugins from
its local sidecar and server-delivered plugins from the active remote
`opencode serve` server, and OpenCode Web loads the page server's copy (2.6.0
to 2.6.6 load it only from the local sidecar). Its manifest (`gui/plugin.toml`)
requests one capability:

- `server-write` — allows mutating requests to OpenCode servers, including the
  settings, debug and usage `Server.RpcAsync` calls and the maintenance actions
  (`prune`, `wipe`, `vacuum`, `backfill`, `backfillHost`).

OpenCode Desktop's trust prompt lists the manifest folder's provenance and asks
you to enable the plugin and grant this capability. Approval is tied to the
SHA-256 hash of the manifest folder's files, so editing any GUI file asks
again. Disable or remove the plugin in **Settings → Extensions → Plugins** (or
remove it from `opencode.json(c)`). Trust approval is requested separately on
each server. Server-delivered GUI plugins are isolated per originating server
(trust, settings, RPC/HTTP requests and sessions); the GUI never uses
`{ server: "*" }` filters because the 2.6.7 host rejects wildcard subscriptions
for server-delivered plugins. A plugin from the hub/page server stays mounted
while another server is active but is confined to the hub
(`Sessions.Routed()` and `Servers.Current()` are `null`) and cannot read or
observe that server; install the plugin on each server for its sessions.
Local-path plugins configured in Desktop's local `opencode.json(c)` keep access
across the window's servers. Cross-server live data is not supported in 2.6.7
(`anomalyco/opencode#74029`).

## What you get

- **Cost per turn and session.** What the host charged; list-price estimates,
  marked `≈`, when a Go subscription covers a paid model.
- **Prompt cache, explained.** Reuse, expiry and the cache a provider switch
  costs.
- **Latency you can compare.** TPS, request TPS and TTFT (p50/p90/p99) by model
  and provider.
- **OpenCode Go allowance.** 5-hour, weekly and monthly meters, a monthly
  forecast with the average daily pace and the exact renewal time.
- **Ten views, five ranges.** Overview, models (by model, provider or agent),
  tokens (merged live Context section with host categories, Setup & rules per
  request, growth/re-read, start cost and advice), cache with a hit-rate chart,
  periods, latency, sessions (with the largest conversations), turns, database
  and Go — with drill-downs and filters.
- **Tokens view.** A merged Context section: the host's live categories and
  composition, Setup & rules weighted per request across agent/project samples,
  growth/re-read in the range, Added over time, the cost to start a session per
  agent, and up to five selectable recommendations with affected items in their
  detail. Every Context row opens its items and refs.
- **Private by design.** SQLite on your server, no prompts or responses stored,
  no third-party requests. TUI and server parts work local or remote; the
  Desktop GUI works on the local sidecar and, from OpenCode 2.6.7, when served
  by a remote server in Desktop or by the page server in OpenCode Web (scoped
  to that server). An explicit maintenance action can
  copy derived agent names, tool names and sizes from OpenCode's own database;
  never its content.

## See it in action

<img src="docs/images/desktop-turns-annotated.png" alt="Annotated Turns insights: session summary, tokens per turn chart and turn cards" width="460">

*Turns insights: the session summary, the tokens-per-turn chart and one compact card per turn with cost, tokens, cache hit, TPS, RTPS, TTFT and Δ.*

<img src="docs/images/panel-overview.png" alt="The TUI overview: steps, tokens, cache hit rate, TPS, TTFT and cost" width="760">

*The TUI overview: cost, cache and rates at a glance.*

<img src="docs/images/desktop-tokens.png" alt="The tokens view in OpenCode Desktop: merged Context section, Setup &amp; rules and growth/re-read, start cost and advice" width="460">

*The tokens view: live host Context composition, the Setup & rules prefix every request carries, growth/re-read, start cost and advice.*

[More screenshots →](docs/demo.md)

## The line

```text
14:32:07 · Δ 3m12s · opencode-go/deepseek-v4.1-flash max · in 85.4k (1.62M), cached 1.53M, out 3.7k, cost $0.21 · sess in 2.1M (14.5M), cached 12.4M, out 88k, cost $1.90 · ⚠ cache expired (−11.7k)
```

Time, the gap since the previous prompt, the provider and model, the turn's
tokens and cost, the session totals, and a warning when the cache or provider
changed. A cost of `$0` is left out, so a free model reads as free. `≈` marks a
list-price estimate, never a charge. [Every segment →](docs/tui.md#the-line)

## Settings

Shared by every TUI and Desktop window on the server. Open **Settings → Usage
insights** in the Desktop, or run `/insights-settings` in the TUI. [All settings
→](docs/configuration.md#settings)

## Documentation

| | |
| --- | --- |
| [TUI line and panel](docs/tui.md) | Every segment, key, view and rate |
| [OpenCode Desktop](docs/desktop.md) | Badge, panels, settings, remote servers |
| [Settings and server policy](docs/configuration.md) | Shared settings, install variants, environment |
| [Costs and estimates](docs/costs.md) | Charged vs list-price, backfill, non-step usage |
| [Privacy and security](docs/privacy.md) | What is stored, database path, RPC surface |
| [CLI report](docs/cli.md) | `report`, JSON, NDJSON export/import |
| [Internals](docs/internals.md) | Schema, performance, testing |

## Requirements

- **OpenCode** `>=2.6.3`; OpenCode Desktop 2.6.3+ for the GUI part. Legacy
  OpenCode `<2.6`: pin `opencode-usage-insights@0.6.0`.
- **Bun** only for development. SQLite comes from `bun:sqlite`: nothing to
  compile on install.
- Linux, macOS and Windows. The database lives in the per-user state directory.

## Development

```sh
bun install
bun run typecheck     # root server/TUI + gui/ Psychoscript program
bun run build         # server/TUI/RPC/worker + declarations; the GUI is zero-build
bun test
bun run check:package
bun run demo          # print the line and every view from a seeded database
bun run docs:images   # re-render the TUI screenshots (needs ImageMagick)
bun run docs:annotate # add callouts to the Desktop/sidebar captures (needs Pillow)
```

The Desktop GUI is zero-build source in `gui/`: `plugin.toml`, `init.tsx`,
`panels.ts`, `settings-page.ts`, `api.ts`, `ui.ts`, `locales/en.json`,
`icons/usage.svg` and the shared pure kernel in `gui/lib/`. Reload it directly
with `opencode-desktop --plugin-dir ./gui --plugin-hot` (or edit and approve the
new folder hash in Desktop); there is no Vite or CommonJS bundle step.
`bun run build` still emits the server, TUI, RPC, worker and declaration outputs
in `dist/`.

The pure layers shared by the server, TUI and GUI live in `gui/lib/` (`core`,
`line`, `panel-data`, `pricing`, `quota`, `settings`, `fixed-context`,
`insights-lines`, `text`, `limits`, `types`, `usage`, `contracts`); they have no
host imports. They live inside the manifest folder because Psychoscript can
only import files inside that folder. The server side is in `server/`:
`server/index.ts`, `server/recorder.ts`, `server/rpc.ts`, `server/settings-rpc.ts`,
`server/debug-rpc.ts`, `server/service.ts`, `server/stats-client.ts`,
`server/stats-worker.ts` and `server/stats/`; the TUI is `tui/index.tsx`,
`tui/panel.tsx`, `tui/sidebar.tsx` and its TUI-only clients.

See [CONTRIBUTING.md](CONTRIBUTING.md) for the ground rules and the pre-release
checklist, and [docs/internals.md](docs/internals.md) for the schema, performance
rules and client tests.

## License

MIT — see [LICENSE](./LICENSE). Author: Hugo Batista
(<https://github.com/hugobatista>).
