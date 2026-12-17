# opencode-usage-insights 📊

[![GitHub Tag](https://img.shields.io/github/v/tag/hugobatista/opencode-usage-insights?logo=github&label=latest)](https://github.com/hugobatista/opencode-usage-insights/releases)
[![CI](https://img.shields.io/github/actions/workflow/status/hugobatista/opencode-usage-insights/ci.yml?label=CI)](https://go.hugobatista.com/gh/opencode-usage-insights/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/opencode-usage-insights.svg)](https://www.npmjs.com/package/opencode-usage-insights)
[![Check my other OpenCode addons](https://img.shields.io/badge/Check_my_other-OpenCode_addons-1f6feb?logo=opencode&logoColor=white)](https://github.com/stars/hugobatista/lists/my-opencode-addons)

**See what each turn costs.** OpenCode knows the price of every request; this
plugin keeps it in view. A telemetry line after each turn, the session's running
spend, and a `/usage-insights` panel for cost, tokens, prompt-cache reuse and
latency — in the TUI and in OpenCode Desktop.

![Annotated Overview: session spend, Usage insights, session totals and data coverage](docs/images/desktop-overview-annotated.png)

```sh
opencode plugin add opencode-usage-insights
```

Restart OpenCode and send a prompt: the line appears above the composer.
`/usage-insights` opens the panel. Settings are shared by every TUI and Desktop
window connected to the server. Manual config and local checkout are in
[docs/configuration.md](docs/configuration.md#install).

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
  tokens (context composition, fixed context per request, start cost and advice), cache,
  periods, latency, sessions (with the largest conversations), turns, database
  and Go — with drill-downs and filters.
- **Tokens view.** What entered the context between steps, the fixed context
  every request carries (measured live by the host, with row drill-downs), the
  cost to start a session per agent, and up to five selectable recommendations
  with affected items in their detail.
- **Private by design.** SQLite on your server, no prompts or responses stored,
  no third-party requests. TUI and Desktop, local or remote. An explicit
  maintenance action can copy derived agent names, tool names and sizes from
  OpenCode's own database; never its content.

## See it in action

![Annotated Turns insights: Go forecast and renewal, request TPS/TTFT/spend and one line per turn](docs/images/desktop-turns-go-annotated.png)

*Turns insights: the Go forecast and renewal, the session rates, then one line
per turn with tokens, cache hit, TPS, RTPS, TTFT and cost.*

![The TUI overview: steps, tokens, cache hit rate, TPS, TTFT and cost](docs/images/panel-overview.png)

*The TUI overview: cost, cache and rates at a glance.*

![The tokens view in OpenCode Desktop: what entered the context, fixed context, start cost and advice](docs/images/desktop-tokens.png)

*The tokens view: context sources, the fixed context every request carries, start cost and advice.*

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

- **OpenCode V2** `>=2.5.0`; OpenCode Desktop 2.5+ for the GUI part.
- **Bun** only for development. SQLite comes from `bun:sqlite`: nothing to
  compile on install.
- Linux, macOS and Windows. The database lives in the per-user state directory.

## Development

```sh
bun install
bun run typecheck
bun run build
bun test
bun run check:package
bun run demo         # print the line and every view from a seeded database
bun run docs:images  # re-render the TUI screenshots (needs ImageMagick)
bun run docs:annotate # add callouts to the Desktop/sidebar captures (needs Pillow)
bun run dev:gui      # rebuild the Desktop part on change
```

The pure layers (`src/core.ts`, `src/line.ts`, `src/panel-data.ts`, `src/stats/`)
have no host imports. The recorder is `src/recorder.ts`; the RPC, service and
worker are `src/rpc*.ts`, `src/service.ts`, `src/stats-worker.ts` and
`src/stats-client.ts`; the TUI is `src/tui.tsx`, `src/panel.tsx` and
`src/sidebar.tsx`; the Desktop is `src/gui.tsx` and `src/gui/`.

See [CONTRIBUTING.md](CONTRIBUTING.md) for the ground rules and the pre-release
checklist, and [docs/internals.md](docs/internals.md) for the schema, performance
rules and client tests.

## License

MIT — see [LICENSE](./LICENSE). Author: Hugo Batista
(<https://github.com/hugobatista>).
