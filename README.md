# opencode-usage-insights 📊

[![GitHub Tag](https://img.shields.io/github/v/tag/hugobatista/opencode-usage-insights?logo=github&label=latest)](https://github.com/hugobatista/opencode-usage-insights/releases)
[![Test](https://img.shields.io/github/actions/workflow/status/hugobatista/opencode-usage-insights/test.yml?label=Test)](https://github.com/hugobatista/opencode-usage-insights/actions/workflows/test.yml)
[![Lint](https://img.shields.io/github/actions/workflow/status/hugobatista/opencode-usage-insights/lint.yml?label=Lint)](https://github.com/hugobatista/opencode-usage-insights/actions/workflows/lint.yml)
[![npm](https://img.shields.io/npm/v/opencode-usage-insights.svg)](https://www.npmjs.com/package/opencode-usage-insights)

**See what each turn costs.** OpenCode knows the price of every request; this
plugin keeps it in view. A telemetry line after each turn, the session's running
spend, and a `/usage-insights` panel for cost, tokens, prompt-cache reuse and
latency — in the TUI and in OpenCode Desktop.

![Annotated Overview: turn spend, Usage insights, session totals and data coverage](docs/images/desktop-overview-annotated.png)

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
  forecast and the exact renewal time.
- **Ten views, five ranges.** Overview, models, providers, cache, periods,
  latency, sessions, turns, database and Go — with drill-downs and filters.
- **Private by design.** SQLite on your server, no prompts or responses stored,
  no third-party requests. TUI and Desktop, local or remote.

## The line

```text
14:32:07 · Δ 3m12s · opencode-go/deepseek-v4.1-flash max · in 85.4k (1.62M), cached 1.53M, out 3.7k, cost $0.21 · sess in 2.1M (14.5M), cached 12.4M, out 88k, cost $1.90 · ⚠ cache expired (−11.7k)
```

Time, the gap since the previous prompt, the provider and model, the turn's
tokens and cost, the session totals, and a warning when the cache or provider
changed. A cost of `$0` is left out, so a free model reads as free. `≈` marks a
list-price estimate, never a charge. [Every segment →](docs/tui.md#the-line)

## See it in action

![Annotated Turns insights: session summary, request TPS/TTFT/spend and one line per finished turn](docs/images/desktop-turns-annotated.png)

*Turns insights: the session summary with request TPS and TTFT, then one line
per turn with tokens, cache hit, TPS, TTFT and cost. The Go forecast block
appears above the summary when the allowance is on.*

![Annotated TUI session sidebar: Go forecast, renewal, request TPS and TTFT](docs/images/sidebar-annotated.png)

*The session sidebar: the Go forecast and renewal date, request TPS and TTFT,
then the latest turns.*

![The TUI overview: steps, tokens, cache hit rate, TPS, TTFT and cost](docs/images/panel-overview.png)

*The TUI overview: cost, cache and rates at a glance.*

[More screenshots →](docs/demo.md)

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

- **OpenCode V2** `>=2.4.2`; OpenCode Desktop 2.4+ for the GUI part.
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

See [CONTRIBUTING.md](CONTRIBUTING.md) for the ground rules and
[docs/internals.md](docs/internals.md) for the schema, performance rules and
client tests.

## License

MIT — see [LICENSE](./LICENSE). Author: Hugo Batista
(<https://github.com/hugobatista>).
