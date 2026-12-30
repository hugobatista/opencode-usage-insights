# TUI

The plugin adds a line above the composer, a session sidebar and the
`/usage-insights` panel. They read the same recorded steps, so a number in one
place means the same in the others. More screenshots in [demo.md](demo.md).

## The line

```text
14:32:07 · Δ 3m12s · opencode-go/deepseek-v4.1-flash max · ⚠ cache expired (−11.7k) · in 85.4k (1.62M), cached 1.53M, out 3.7k, cost $0.21 · sess in 2.1M (14.5M), cached 12.4M, out 88k, cost $1.90
```

| Segment | Meaning |
| --- | --- |
| `14:32:07` | When the response ended (`completed`, else `streamed`, else `created`). |
| `Δ 3m12s` | Time since the previous prompt of the same session. |
| `opencode-go/deepseek-v4.1-flash max` | The identity of the turn: the configured provider the model ran through and the model. The variant is a trailing word; the provider/model and variant fields can be hidden in Settings. Yellow with `changed` when the provider differs from the previous prompt, `model changed` when only the model does. |
| `in 85.4k (1.62M), cached 1.53M, out 3.7k, cost $0.21` | `in` is the uncached prompt; the parenthesised value is the whole prompt (only when different); `cached` its cached part; `out` generated tokens (visible + reasoning); `cost` the bill. Several steps read `3 steps · …` and report the last step's tokens (`latest`); cost sums the turn. **Turn totals → Sum every step** in Settings sums every step. |
| `cost $0.21` | Money, not tokens: a turn sums every step's cost whatever the token view shows. A cost of zero is left out, so a free model reads as free. Turn the cost field off in Settings to hide it. |
| `cost ≈ $0.21` | A list-price estimate, not money charged. When the host reports `cost: 0` for a paid model (OpenCode 2.2.0+ with an OpenCode Go subscription), the plugin prices the step from the host's model list. A turn mixing covered and paid steps keeps both parts visible: `cost $0.12 + ≈ $3.40`. **List-price estimates** in Settings hides estimates everywhere; the cost field hides both. |
| `sess in 2.1M (14.5M), cached 12.4M, out 88k, cost $1.90` | The session totals: tokens and charged money come from the host (including its compaction and title generations), and the list estimate comes from the steps the plugin recorded. A Go session reads `cost ≈ $3.40`; a session mixing charged and covered steps keeps both parts, `cost $0.12 + ≈ $3.40`. |
| `⚠ cache expired (−11.7k)` | Yellow. The prompt cache read fell by that many tokens against a comparable previous step; `×N` when several steps in the turn lost cache. |

The turn segment carries no label by default — the numbers are the turn's, and
`sess` marks the session's; the turn label in Settings (e.g. `"turn"`) brings a
prefix back. The line belongs to finished work, so it stays hidden while a turn
runs. It is mounted in the `session.composer.top` slot.

`≈` marks a list-price estimate, never a charge. The `sess` segment and
historical views use the stored per-step estimate; a live turn uses the client's
current catalog and can differ after a price change. See
[costs.md](costs.md) for the price sources and the backfill.

A turn is every consecutive assistant step after a prompt. Compaction, shell,
`idle` and info messages do not split a turn; `user`, `synthetic` and `system`
messages do. From a checkout, `bun run demo` prints one example per case,
including the streaming one and both turn-total views.

## The panel

`/usage-insights [view] [range]` opens the panel; without arguments it reopens
the last view, or `overview` over `all` the first time. While the panel is open
it owns input: `escape` closes it, `f` toggles full screen, and the palette entry
(`ctrl+p` → **Usage insights**) toggles it closed. With the composer focused,
`/usage-insights` with no arguments also toggles it closed; any argument —
including an unknown token, which is ignored — keeps it open. There is no
default key binding, so the command never shadows a key you use. `/usage` stays
the host's native usage-limits dialog.

![The models view with the provider breakdown](images/panel-models-provider.png)

![The tokens view: merged Context section, Setup & rules per request, growth/re-read, start cost and advice](images/panel-tokens.png)

![The latency view: wall, stream, TTFT, TPS and request TPS](images/panel-latency.png)

The view bar at the top names every view and brackets the active one. `?` opens
a help overlay that repeats the keys and defines every number, including the
rate windows ([help screenshot](images/panel-help.png)). The view, range, sort,
bucket, scope and filters are stored through the host's durable storage, so the
panel reopens where it was left.

### Keys

| Key | Does |
| --- | --- |
| `↑` `↓` / `j` `k` | Move the cursor; the row under it is highlighted. |
| `pageup` `pagedown` / `home` `end` | Move by ten rows / to the first or last row. |
| `enter` | Drill into the row: a model → the providers it ran through and their latency; a provider → the models it served and its latency; a session → its turns; a period → the providers of the period; in `tokens`, a Context row (a live category from the host snapshot or a Setup & rules row) → its items and refs, a recommendation → the affected items and threshold. In `db`, every action is a selectable row: pruning cutoffs, list-price backfill, host metadata backfill, compact and wipe (all ask first). |
| `backspace` | Go back from a drill-down. |
| `1`–`9` `0` / `[` `]` | Pick a view (`1` overview, `2` models, `3` tokens, `4` cache, `5` periods, `6` latency, `7` sessions, `8` turns, `9` db, `0` go) / cycle views. |
| `d` | `models`: cycle the breakdown dimension: model → provider → agent. |
| `t` / `shift+t` | Next / previous range. |
| `s` / `shift+s` | Cycle the sort column / reverse it. |
| `b` | `periods` bucket: day → week → month. |
| `a` | `turns` scope: this session ↔ every session (only with a time range; the `this session` range already pins one session). |
| `m` `p` | Filter by model or by provider (a picker of the values actually observed). |
| `x` | Clear the filters. |
| `r` | Re-read the database; in `go`, refresh the live allowance. |
| `e` | `db`: shortcut for the backfill list-price estimates row (asks first; uses today's model list). |
| `v` | `db`: shortcut for the compact database row. |
| `?` | Help overlay. |
| `f` / `escape` | Full screen / close. |

### Views

| View | Answers |
| --- | --- |
| `overview` | Graphical summary: cache hit with a `cached / fresh / write` composition bar and legend, then `prompt`, `in`, `out`, `reasoning`, cost (with an `other` row naming the compaction/title part), `tps`/`rtps`/`ttft p50`, steps, sessions, prompts and first/last, each value once. **activity** draws stacked prompt-token columns per bucket; **this session** repeats the same graphical block for the open session with the subagent rollup; **data coverage** shows models, providers, unsettled steps, missing TTFT and the window with coverage bars. |
| `models` | One table with three dimensions (`d` switches model → provider → agent), with a stacked share-of-prompt bar above the model table. **models:** every model with its cache (`hit` mini-bar, per-step `hit p50`), tokens, cost, the providers it ran through, share bar and model/provider switches — with the cache a provider switch cost; `enter` opens per-provider detail. **providers:** one row per configured provider with its models, steps, share bar, prompt, cached, `hit` bar, p50 TPS/TTFT, wall time and cost; `enter` lists the models it served. **agents:** steps, sessions, prompt, cached, hit bar, output, cost and share bar per agent. Cost is assistant steps only. |
| `tokens` | Context diagnostics in one **context** section. The host `contextUsage` snapshot for the open session gives the window meter (`measured / limit`, trigger, reserve, compaction count, last output/thinking, sequence), cache hit and the native category breakdown (Shell, Thinking, Files, Checkpoint, Messages, Images, Code Mode, Sub-agents, Notices / Setup & rules: Tool catalog, Skills, MCP instructions, System, AGENTS.md global/local) with `now`, range growth ≈, re-read ≈ and a share bar; every row opens a detail with its items and refs. **Added over time** draws the step deltas coloured by primary category. Setup & rules is measured live on up to six agent/project samples, weighted by steps (`per request`, `in period`, share, `≈` when estimated); the same table adds observed growth/re-read in period. Below: **cost to start a session** (median first-step context per agent) and **what to do** (up to five selectable recommendations; `enter` shows the affected conversations, skills, agents or sources and the threshold). Model/provider filters do not apply to this view. |
| `cache` | Graphical summary (cache hit, cached/fresh/write bar and legend, `hit p50`), a **Cache hit rate** column chart per step where every cache loss carries the shared `⚠ cache loss` marker above its column, reuse losses grouped by reason (`expired`, `compaction`, `unknown`) with share bars, reuse by model with hit bars, cache survival against idle time and per provider with kept bars, the observed TTL bounds (`hits up to` / `drops from`) and the most recent losses with `⚠ <reason>` markers. |
| `periods` | Day, week or month totals — steps, sessions, prompt, cached, `hit` bar, out, cost and share bar (including compaction/title usage) — with stacked `cached / fresh / write` token columns per period and a totals row. `enter` lists the providers of a period with share/hit bars. |
| `latency` | Wall time, streaming window, TTFT, TPS and request TPS as p50/p90/p99 overall with horizontal range bars (solid p50→p90, tail p90→p99); the per-model table (per provider when a model is filtered) adds the TTFT p50 beside TPS and a wall p50→p90 band column. `n < 5` is dimmed. |
| `sessions` | Each session with steps, prompt, cached, `hit` bar, out, cost, share bar (including compaction/title usage, named on the detail line), its directory and how many models it used; subagent sessions are indented under their parent and rolled up. Below the list, **largest conversations** rolls root sessions and their sub-agents into one row (tokens, share bar, cost, agents); `enter` opens the root session's graphical turn cards. |
| `turns` | Graphical per-prompt history: aggregate hit/composition summary, a **tokens per turn** column chart with the shared `⚠ cache loss` marker, then compact cards — the live-line row (clock, provider/model, steps, Δ, in/cached/out, cost, cache warning) followed by a hit bar and the turn rates (tps, rtps, ttft). `enter` opens the session/turn detail; `a` widens it to every session, titled. Cost is assistant steps only. |
| `db` | File name (full path with `OPENCODE_USAGE_INSIGHTS_EXPOSE_PATHS=1`), contents and age, then one **actions** list where every action is a selectable row and the keys `e`/`i`/`v` are shortcuts: `30`/`90`/`365`-day prunes with step counts and cutoff, backfill list-price estimates, backfill from OpenCode's database (agents, prompt sizes and tool-output sizes only — never content), compact database, and wipe everything (all ask first). The Desktop offers the same actions as buttons in the same order. |
| `go` | Live OpenCode Go allowance: the 5-hour (`rolling`), weekly and monthly meters, their reset countdowns, and a forecast of the monthly percentage at its renewal from the cycle's average pace. It also names the exact renewal instant. Read by the client from the host's usage-limits endpoint; no database rows. The TUI sidebar and the Desktop Session insights tab carry the compact form, and the Desktop view draws the current-versus-forecast bars. |

The panel sums the stored per-step buckets over the selected range, so a number
read in one place means the same in the other: `prompt` is everything the
provider saw (`cached + fresh + writes`), `in` the uncached part, `hit` is
`cached / prompt`, and `out` everything generated (visible output + reasoning).

The identity of a step is the configured provider the model ran through —
`opencode`, `opencode-go`, `deepseek`, whatever the provider is called in the
OpenCode configuration — and the model itself. That is what every view groups
by. A gateway may route a request to another operator, but that upstream is not
observable, so it is not guessed. The same model through `deepseek` and through
`opencode-go` is two rows, two caches and two latency profiles, and a switch
between them forfeits the cache the previous one held.

### Rates

Every view reports two rates and the wait that separates them:

| Metric | Formula | Window |
| --- | --- | --- |
| `tps` | `Σ(output + reasoning) / Σ(streamed − firstToken)` | first streamed token → last chunk |
| `rtps` | `Σ(output + reasoning) / Σ(streamed − created)` | request dispatch → last chunk |
| `ttft` | `firstToken − created` | request dispatch → first streamed token |

`tps` is OpenCode's definition: it excludes the wait for the first token. `rtps`
(request TPS) includes TTFT and queueing and is the conservative reading. The
difference is exactly TTFT: `rtps = P / (P / tps + ttft)` over the steps. A step
recorded before the host exposed `firstToken` falls back to `created` for `tps`,
as OpenCode does; the data coverage block reports that share.

A turn shows `200 tps · 167 rtps · 2.1s ttft` while the width allows it, dropping
TTFT first on a tight line; the session block and the overview show
`200 tps · 167 rtps` and `ttft p50`; the latency view reports p50/p90/p99 for all
three. Tables use separate `tps p50` and `ttft p50` columns. With hidden
reasoning, `firstToken` is the first visible token and `tps` can overstate;
`rtps` is the conservative rate.

`wall` and `stream` are durations: request → completed step and request → last
chunk. The sidebar's turn header shows the turn's wall time — the first request
to the last completed step, so any tool wait inside the turn counts — while its
rates use the windows above. The rates are weighted: produced tokens divided by
the summed windows, not the mean of the per-step rates the `latency` view
reports as p50/p90/p99.

## OpenCode Go

OpenCode already has a native usage dialog. The plugin's `go` view adds the
monthly forecast, the average daily pace, the exact renewal instant, and
current-versus-forecast bars in the Desktop panel. `/usage` remains the host's
command; the plugin command is `/usage-insights`.

The forecast uses the average pace of the current monthly cycle:

```text
start     = monthly resetsAt - 1 calendar month (inferred)
elapsed   = now - start
rate      = percent / elapsedDays
projected = percent + rate * remainingDays
exhaustAt = now + (100 - percent) / rate
```

It is a percentage projection, not a dollar amount or a token estimate. The host
exposes whole-number percentages and the reset instant, but not the start of the
cycle, so the start is inferred. When nothing has been used yet it reads `no
monthly usage yet`; when the cycle is younger than 30 minutes it says it is too
early to project. The `renews` line is the exact `monthly.resetsAt` in local
time, with its countdown. The forecast line carries the projection even when it
passes 100% (`~113% at reset`), so the client never hides the number behind a
generic "limit" label. It also carries the cycle's average pace (`3.8%/day`);
the Desktop card shows that pace as `Averaging 3.8% a day`. The forecast line is
muted below 90%, uses the theme's warning colour from 90% and its danger colour
from 100%; the colour reinforces the percentage rather than replacing it, so the
line still reads in a monochrome terminal. The three current meters use the same
band: default below 90%, warning from 90%, danger at 100% or when the host marks
the meter limited. The `status` line turns danger when a meter has reached its
limit.

The TUI sidebar and the Desktop **Session insights** tab show the compact form:

```text
OpenCode Go
5h 2% · week 9% · month 40%
~75% at reset · 2.5%/day
renews 17 Dec 12:25
```

Each value in the compact meter line carries its own tone, so a limited 5-hour
window does not paint the weekly window; the separators stay muted. The block
keeps the same four lines. The forecast line carries the projection even past
100% (`~113% at reset`) and the average pace; when it passes 100% it uses the
danger colour, so the warning, the projection and the pace live on the same
line.

The values come from the host's local usage-limits endpoint. The plugin never
reads the Console API key and makes no external request; turning **Allowance
view** off in Settings hides the view, the TUI sidebar block and the Desktop
Session insights block, and stops the poll. The host payload names the meters but not the
paid plan; the UI uses the provider display name or the **Allowance label**
setting, and falls back to `OpenCode Go`.
