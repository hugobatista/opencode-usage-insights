# Internals

How the plugin works under the hood: the local database, where the identity of a
step comes from, the rules the hot paths keep, and how the clients are tested.
The [README](../README.md) covers what a user sees; this file covers why it
behaves the way it does.

## Database

The recorder writes to the per-user state directory of the current OS:

| OS | Path |
| --- | --- |
| Linux / other | `$XDG_STATE_HOME/opencode/opencode-usage-insights/usage.db` (default `~/.local/state/opencode/opencode-usage-insights/usage.db`) |
| macOS | `~/Library/Application Support/opencode/opencode-usage-insights/usage.db` |
| Windows | `%LOCALAPPDATA%\opencode\opencode-usage-insights\usage.db` |

`OPENCODE_USAGE_INSIGHTS_DB=/path/to/usage.db` overrides the path. The database
is opened with `journal_mode = WAL`, so the worker's reader and the server's
writer never block each other. The TUI and the Desktop GUI never open the file:
they call the server's usage RPC.
Every write is an upsert keyed by message id, which makes recording idempotent:
replayed events, restarts and re-imports never duplicate rows.

Tables: `sessions`, `prompts`, `steps`, `compactions`, `usage`,
`context_items` and `meta` (the schema version). The `steps` table is the interesting one: `message_id` (primary key),
`session_id`, provider/model/variant, input/output/reasoning and
cache-read/cache-write tokens, charged `cost`, list-price `list_cost`,
`created_at`, `first_token_at`, `streamed_at`, `completed_at`, `finish`,
`agent` and `recorded_at`. `prompts` carries `size_chars` and a `kind`
(`prompt`, `notice`, `subagent`, `tool:<name>` for background results);
`context_items` holds tool and skill names with their character sizes; neither
stores content. `compactions` is only the compaction timeline
(session, host event ID and time); the cost and tokens of non-step usage live
in `usage`.
`list_cost` is nullable on purpose: `NULL` means the step was charged or its
price was unknown; `0` means the host's model list knows the model is free; a
positive value is an estimate for a step the host reported as `$0`. Storing zero for a
free model keeps it out of the backfill's "needs an estimate" set without
inventing money.

The rates are not stored: two are derived from the timings. `tps` is
everything the model generated (`output + reasoning`) over the decode window
(`firstToken → streamed`), the same definition OpenCode's TUI and Desktop use;
`rtps` is the same tokens over the request window (`created → streamed`), which
includes TTFT and queueing. `ttft` is `firstToken − created`. A step recorded
before the host exposed `firstToken` falls back to `created` for `tps`, exactly
as the host does. With hidden reasoning, `firstToken` is the first visible
token, so `tps` can overstate; `rtps` is the conservative rate. The `latency`
view computes the p50/p90/p99 of all three from the timings; `streamed` marks
the end of streaming and `completed` the end of the step, which for a tool-call
step happens after the tool calls were handled. A step whose window or produced
tokens are unknown has no rate and is left out of the percentiles.

Two expression indexes carry every ranged view: `steps_at` on
`COALESCE(created_at, recorded_at)` (the step's own clock, falling back to the
recording time for a step that was already in flight when the plugin loaded)
and `steps_session_at` on the same expression scoped to a session, which is what
the per-prompt history and the sidebar read. Without them a range filter is a
full table scan on every panel rebuild.

The file is private to the user: its directory is created `0700` and the file
`0600` (POSIX), re-applied every time either is opened. Schema migrations run on
the server's writer connection. The worker opens a read-only connection for the
panel and the turn history — it can never write, never migrate and never hold
the writer's lock — and prune, wipe, the list-price backfill and compact use a
separate short-lived writer inside the worker with a 250 ms busy timeout, so
maintenance fails fast with a message instead of stalling the recorder.

## Settings

The server owns the canonical settings object in the plugin's KV
(`ctx.storage`, key `settings`). A separate RPC (`usage-insights.settings`)
provides `get`, a partial `set`, `reset`, a read-only `version` and an `updated`
event. It is deliberately independent of the usage-data RPC: a database that
cannot open must not take the settings editors with it, so the user can still
change the line or turn the panels off while the panel data itself reports why
it is unavailable.

The TUI uses `tui/settings-client.ts`; the Desktop GUI has its own sync helper in
`gui/init.tsx` because Psychoscript cannot import `@opencode/client`. Both keep
the same behaviour: a save is optimistic in the UI and sends only the changed
patch; the server merges it, sanitizes the result, writes the full object and
emits the canonical envelope. Both ignore an event while they have an edit in
flight and compare their own echo, so a remote update cannot overwrite text a
user is typing. The Desktop reconnects/reloads on `Server.Connected` and drops
stale responses with a generation token when the routed session's server
changes. The settings RPC also returns the installed plugin version for the
Desktop **About** row, so the GUI never imports `package.json` or `server/version.ts`.

The first `get` is a load barrier. Neither the TUI nor the Desktop starts the Go
poll against the built-in defaults while the server's value is in flight, and
the initial value does not bump the panel refresh: the first real write event
must not be throttled by the load.

Settings are **per server**. The TUI reads the server it is connected to; the
Desktop follows the routed session's server and falls back to its built-in
server on Home.

Three values are server policy, not shared settings, and come from the
environment at startup: `OPENCODE_USAGE_INSIGHTS_DB`,
`OPENCODE_USAGE_INSIGHTS_MAINTENANCE` and
`OPENCODE_USAGE_INSIGHTS_EXPOSE_PATHS`. `maintenance` is a safety switch for a
server reachable from another machine and `exposePaths` controls whether
filesystem paths leave the server at all, so neither is editable over the RPC.
A pricing or format change reconfigures the worker; the recorder's price
function reads the current settings on every step, so a live toggle needs no
rebuild of the event stream. The database path is fixed for the life of the
server process; change it with the environment and restart. If the database is
unavailable at startup, the event stream stays alive and the next data request
retries the open; only events after that open are recorded, because the host
event stream is not replayed.

## Shared pure kernel

OpenCode 2.6 Desktop loads a Psychoscript plugin only from the folder containing
`gui/plugin.toml`, and that folder may import only files inside itself (plus
`@opencode/plugin`, `@opencode/ui` and documented runtime helpers). The
formatting, validation, settings, quota and view-model modules shared by the
server, TUI and GUI therefore live in `gui/lib/`. Server and TUI imports point at
`../gui/lib/*` (or `../../gui/lib/*` from `server/stats/`); there is one source and
no duplicated copy. `gui/lib` must stay pure: relative imports inside the folder
only, with no `bun:*`, `node:*`, `@opencode/*`, `@opentui/*`, `solid-js`,
`effect`, `@opencode/client`, DOM or `process` access. Host-bound bindings
(`Rpc.define`, worker/service clients, TUI context) stay in `server/` and
`tui/`; the TUI binds the same pure contracts locally in `tui/bindings.ts`, and
server and TUI do not import each other. Pure RPC contracts live in
`gui/lib/contracts.ts`. `test/migration.test.ts`
and the migration verifier guard the purity rule, the manifest/version sync and
the no-legacy-GUI boundary. The declarations in `dist/` mirror the source layout:
`dist/server/index.d.ts`, `dist/server/rpc.d.ts`, `dist/tui/index.d.ts`,
`dist/server/stats/` and `dist/gui/lib/`.

## The identity of a step

Every view groups a step by one thing: the **provider the model ran through**,
as OpenCode is configured (`provider_id` in the table, `opencode`,
`opencode-go`, `deepseek`, …), and the model itself.

That is the whole answer available, and it is deliberate. For a while the plugin
also recorded the *routing endpoint* a gateway named in a response header
(`x-opencode-endpoint-id`), which said which downstream operator actually ran the
inference behind a gateway. The Zen routes stopped publishing it — the header
came from a legacy handler that was removed when the routes became a thin
forwarding proxy ([anomalyco/opencode#54563](https://github.com/anomalyco/opencode/pull/54563))
— and no other source names that upstream: the response body of a routed request
is provider-neutral, the request host is the gateway, and the host binary
contains no reference to the header. So there is nothing left to discover, and
nothing is inferred in its place.

What the recorder writes is what the event stream carries. `recordStep` takes
the provider from the step's own model reference (or, for a step that started
before the plugin loaded, from the last model the session selected), and
validates it as a single token (letters, digits, `. _ : / -`, at most 64
characters) before it becomes a grouping key: a value that is not a provider id
is stored as absent rather than splitting the views on a typo. Case is left
alone — the provider reads the way it is configured.

Two consequences are load-bearing in the analysis layer:

- **A provider switch forfeits the cache.** The prompt cache belongs to the
  provider that holds it, so `cacheDrop` — the rule shared with the live line —
  takes a scope. The switch and loss reports measure a drop across a provider
  switch (`"model"`: the model is the same, so the two steps share a cache to
  lose), while the survival report and the TTL evidence keep the strict
  `"provider"` scope: two providers are two caches, and a switch between them is
  not an idle-gap sample.
- **A model that ran through two providers is one model with two rows.** The
  `models` view keeps the family together and names the providers in a column;
  its provider and agent dimensions lead with the configured provider or the
  step's agent. The `tokens` view reads the local database only: source
  attribution walks each session's steps and items in linear time with a
  two-pointer window and a precomputed next-compaction boundary, the
  fixed-context table is measured live by the client through OpenCode's experimental
  context-usage endpoint and represented in the panel by one `slot: "fixedContext"`
  line that both clients replace with the shared pure formatter. The measurement
  stays in client memory and is not stored. Host backfill is an explicit
  maintenance read of OpenCode's SQLite tables and writes only agent names, sizes
  and tool names.

## What the line counts

The line has two totals groups — the turn and the session — and they follow
different rules on purpose:

- **Tokens follow the view.** `turnTotals: "latest"` (the default) reports the
  prompt the turn ended with: summing `input`/`cached` over the steps of a
  tool-call loop would count the same re-sent prompt once per step, which is not
  what a context view means. `"sum"` adds every step instead, which is the
  billing view of the tokens.
- **Money is always summed.** Every step of a turn is paid for, so the turn's
  cost is the sum over its steps whatever the token view shows (`totalsText`
  takes the cost explicitly for that reason, never the `latest` step's share).
  For the TUI `sess` segment, the charged cost is the one the host reports; the
  list estimate is `SUM(list_cost)` over the plugin's recorded steps, fetched
  over the RPC and cached by the client, invalidated on every write event. The
  Desktop badge uses the recorded totals instead (see below), so it matches the
  Session insights session block.
- **A zero cost is left out.** A free model reads as free instead of repeating
  `$0`; `fields.cost: false` hides both charged cost and estimate.
- **A list estimate is labelled.** OpenCode 2.2.0 trusts a reported `cost: 0`
  instead of falling back to its model list, and OpenCode Go reports `0` for
  subscription-covered requests. The recorder keeps that charged `0` and stores
  the model-list price in `list_cost`; the line renders `cost ≈ $0.0344`. A turn
  that mixes charged and estimated steps renders both parts
  (`cost $0.12 + ≈ $3.40`) rather than adding them silently. The TUI `sess`
  segment applies the same rule: the host's charged total plus the estimate
  summed from the recorded steps, so a Go session shows its list cost there
  too. The Desktop badge reads the recorded session totals, including the
  non-step usage, so its value is the one the Session insights summary shows.
- **Switches the line warns about are between turns.** A provider change against
  the previous prompt is `changed`, a model change inside one provider is
  `model changed`; the same comparison between *steps* is what the `models`
  view's detail line counts.

## List-price estimates

The “catalog” is the model list exposed by the OpenCode process that is
currently serving the session — not a file and not a plugin-owned network
request. The host resolves provider configuration and overrides before
exposing it. Prices are USD per 1,000,000 tokens. `steps.cost` is always the
host's reported charge; the plugin does not recalculate it.

| Surface | Source |
| --- | --- |
| Server recorder and backfill | `ctx.model.list()` → `ModelListOutput.data: ModelInfo[]` |
| Live line (TUI and Desktop tooltip) | TUI: `data.location.model.list(location)`; Desktop: `/api/model` via `Server.RequestAsync` → `ModelInfo[]` |
| Panel, sidebar, NDJSON, CLI report | stored `steps.list_cost` |
| Desktop badge | stored `steps.cost` + `usage.cost` and `steps.list_cost`, served over `sessionTotals` |
| `sess` segment (TUI) | `listCost` from the `sessionTotals` RPC |

Each `ModelInfo` carries the prices in `cost: ModelCost[]`, with
`input`, `output`, `cache.read`, `cache.write` and an optional
`tier: { type: "context", size }`. The plugin keys its table by
`providerID/modelID`; variants do not change the price.

The plugin deliberately does **not** read `~/.cache/opencode/models.json`, does
**not** use `opencode models` for prices (that command lists model IDs only),
and makes no external network call of its own. The `go` view's local read of
the host's usage-limits endpoint is the only host API call; it never reaches the
Console.

The server loads the list without blocking the recorder, refreshes it on
`model.updated` and on a coarse TTL, and keeps the previous table when a refresh
fails. The backfill uses that table. The TUI and the Desktop build their own
table for the live line, with the same event invalidation and TTL; a missing
table means no estimate. The historical views never consult it: they read
`steps.list_cost`, which is why they work without a host runtime.

The estimate is the host's own `cost` fallback:

```text
input       tokens.input (fresh, uncached prompt)
cache.read  tokens.cache.read
cache.write tokens.cache.write
output      visible output tokens
reasoning   reasoning tokens

prompt = input + cache.read + cache.write
tier   = the largest tier with tier.type === "context" and prompt > tier.size
         else the untiered entry
cost   = (input * inputPrice
          + (output + reasoning) * outputPrice
          + cache.read * cacheReadPrice
          + cache.write * cacheWritePrice) / 1e6
```

Reasoning is billed at the output price. For a model with context tiers, the
strict `>` matters: at exactly the tier size the untiered price applies. No
applicable tier or an unknown model means no estimate; an all-zero applicable
price returns `0`, which records a known free model.

These are the same buckets the line folds for display: `in = input +
cache.write`, `cached = cache.read`, `out = output + reasoning`, and `prompt =
in + cached`. In particular, the formula's `input` is **not** the line's `in`;
using the displayed `in` would count cache writes twice.

A worked example with the `opencode-go/deepseek-v4.1-flash` prices
(`input 0.15`, `output 0.6`, `cache.read 0.003`):

```text
2,591 × 0.15 + (564 + 3,239) × 0.6 + 514,944 × 0.003
= 4,215.282 per 1,000,000 tokens = $0.004215282
```

`list_cost` is `NULL` when the step was charged or its price is unknown, `0`
for a known free model, and positive for an estimate. The line omits a zero
cost; the panel has a cell to fill, so it shows `$0` for a free or unknown-price
step.

The estimate is stored instead of recomputed on read for a practical reason:
the panel, the sidebar, the NDJSON export and `bun run report` read the database
without a host runtime. `list_cost` freezes the price at record time; the live
turn prices from the client's current model list, which may be newer. The
maintenance backfill intentionally uses today's model list and is user-triggered,
because a model that was free when the step ran may not be free now.

The session segment follows a split rule: its charged total is the host's, and
its estimate is `SUM(list_cost)` over the plugin's recorded steps, fetched over
the RPC and cached by the client, invalidated on every write event. If the
plugin began recording mid-session, the estimate covers only the recorded steps;
the charged total still comes from the host. If the database is unavailable, the
line falls back to the host total with no estimate.

The backfill only considers steps with a provider, a model and at least one
token; it prices free models as `0` and leaves models the host's current model
list no longer contains as `NULL`, so `e` can be retried after the list changes.
Turning **List-price estimates** off stops new estimates, hides stored ones in
the line, panel and sidebar, and disables the backfill. It does not delete the
column.

## Non-step usage

The host also publishes `session.usage.recorded` with `source: "compaction"` or
`source: "title"` for generation that has no assistant step of its own. The
recorder stores it in the `usage` table (`id` = host event ID, `session_id`,
`source`, `at`, `cost`, and the token buckets). The primary key makes a
replayed event a no-op. The compaction timeline is kept in `compactions` for
the cache-loss reason, keyed by its own host ID; only the session and time are
read, so its payload is not stored.

The host includes this usage in the session's own `cost` and token totals, so
the views that claim to describe a whole selection include its cost: the
`overview`, the `periods` buckets and the session rows. The overview names the
part as `other`; a session row names it on its detail line. Tokens and the
cache views stay step-based (the `input`/`cache_read` columns are summed over
steps only), because the non-step record carries no model and no cache
comparison.

The `models` view (model and provider dimensions) and `turns` rows stay step-based: the host's non-step
usage record carries no model, and a title generation has none at all, so
attributing the money to a model would invent an identity. The `sess` segment is
unaffected: it already reads the host's session total, which includes this
usage; the estimate half is still `SUM(list_cost)` over steps, so nothing is
added twice.

This is host money, not a list-price estimate, so turning estimates off does
not hide it. A database written by an older plugin is healed at open: the stored
compaction events already carry `cost` and `tokens`, so a migration recovers
them with a stable synthetic ID. Title usage was never stored anywhere before
the upgrade and stays missing; the line keeps showing the host's whole session
total meanwhile.

### Compaction idempotency

A compaction with a host ID is stored with `message_id`; a partial unique index
on `message_id` turns a replay into `INSERT OR IGNORE`. A migration
deduplicates compaction rows an older recorder inserted on every delivery
before the index is created, so the timeline count and the usage recovered
from their payload stay honest.

## OpenCode Go allowance

The `go` view is the one panel view that does not read SQLite. The host publishes
the Go allowance at `GET /api/experimental/usage/limits` and exposes the same
call to clients as `client.experimental.usage.limits()`. The plugin reads it
from the TUI and the Desktop; the server part's plugin context does not expose
that endpoint, so a server-rendered view would have no data. A caller that asks
the RPC for `go` gets an explanatory line instead of a table.

The payload has one meter per window:

```json
{
  "go": {
    "rolling": { "percent": 2, "limited": false, "resetsAt": 1796067785000 },
    "weekly": { "percent": 9, "limited": false, "resetsAt": 1796601600000 },
    "monthly": { "percent": 40, "limited": false, "resetsAt": 1797285964000 }
  }
}
```

`percent` is a whole number, `limited` is Go refusing requests, and `resetsAt`
is the window's reset. The monthly reset is also the paid-period renewal; the UI
calls it `renews` and prints the exact local date and time. The payload carries
neither a cycle start nor a plan type: Go, Go Plus and Go Teams share the same
meters. The UI therefore shows the **Allowance label** setting when configured,
else the host provider name, else the full `OpenCode Go`; a Go Plus/Teams user
can set the label to their plan name. The compact blocks show that name before
the numbers.

The payload carries no cycle start, so the forecast infers it as one calendar
month before the reset:

```text
start     = previousCycleStart(monthly.resetsAt)
elapsed   = now - start
rate      = percent / elapsedDays
projected = percent + rate * remainingDays
exhaustAt = now + (100 - percent) / rate
```

The projection is shown only after 30 minutes of the cycle, and only when the
percent is a useful signal; a fresh cycle reads `too early to project`. A
limited or 100% meter reads `monthly limit reached` instead of a projection.
The same severity band is shared by the clients: `normal` below 90%,
`warning` from 90% and `danger` at 100% or when a meter is limited. For the
forecast the percentage is the projection at the reset; for the three live
meters it is the current percentage. The forecast line uses it as a colour
while keeping the percentage in the text, so a monochrome terminal still shows
the state. The Desktop header badge takes the worst of the three meters and the
forecast, so the session spend follows the allowance state.
There is deliberately no sample history: the host exposes one current value, so
a line chart would imply observations the plugin never took. The Desktop draws
current-versus-forecast bars from this single sample, with the unclamped
projection beside it (`~113% at reset`) and the same average daily pace the TUI
shows. If a real trend chart is ever wanted, the clients must record quota
samples first.

OpenCode also has its own **Usage** dialog: Desktop's **View usage** lists
the Go meters and Console budgets; the TUI `/usage` lists Console budgets and
per-model remaining. The plugin does not duplicate the Console budget section;
it adds the forecast, the average pace, the exact renewal, the TUI sidebar
block, the Desktop Session insights block and the panel bars. The
plugin's command is `/usage-insights` (alias `/insights`) so the host keeps
`/usage`.

## Privacy and security

The plugin is local by construction: no external network client, no
subprocess, no credentials, no telemetry. Everything it records stays in the
SQLite file in the user's own state directory. The one extra call is local: the
`go` view asks the OpenCode server for the allowance the host already fetched
from the OpenCode Console. The plugin never sees the Console API key and never
contacts the Console itself; turning the **Allowance view** setting off stops
that read.

**What is stored.** Per step: timings, token counts, charged cost and the
list-price estimate when the host reported `$0`, the provider/model/variant it
ran as, the finish reason, the session id and the parent session id, and the
session's title and working directory as the host reports them. Per compaction
or title generation: the host event ID, its source, time, cost and token
counts. Prompt
text and generated text are never stored, including for those records.
**Prompts and responses are not stored**: the recorder reads event payloads for
numbers and identifiers and keeps nothing else — no message text, no tool
arguments, no file contents, no environment variables.

**What protects it.**

- **Private files.** The database directory is created `0700` and the file
  `0600` (POSIX), re-applied on every open; on Windows the file inherits the
  user profile's ACL.
- **The Go allowance is read, not stored.** The `go` view keeps the meters and
  the inferred forecast in memory only. No workspace id, usage URL or quota
  sample is written to the database or sent over the plugin RPC.
- **A read-only reader.** The worker opens the database read-only, so panel and
  history queries can never write, migrate or take the recorder's lock. Prune,
  wipe and compact open a short-lived writer inside the worker with a 250 ms
  busy timeout: a maintenance action that cannot take the lock tells the user
  and stops, instead of stalling the request pipeline that records usage.
- **A bounded, validated RPC.** The TUI and the Desktop GUI read the worker
  through JSON-Schema-validated methods with closed objects, enums and clamps.
  There is no SQL, path, import or export method. Maintenance is gated by the
  `OPENCODE_USAGE_INSIGHTS_MAINTENANCE` server policy and an explicit
  confirmation; the worker runs every query off the server's event loop and the
  client queue is bounded while the worker is in use. Reads have a 10 s
  watchdog; prune, wipe, vacuum and backfill get
  five minutes because rewriting a large file is legitimately slower. The
  in-process fallback shares the server's event loop and has no separate queue.
- **Validated input.** Anything that reaches the database from outside — a
  provider id the host reports, a session title, an imported NDJSON dump — is
  validated as an identifier token or stripped of control characters and capped
  in length, both when it is stored and again when it is rendered. A terminal
  escape sequence in a title cannot reach the terminal, and a dump cannot import
  a value that does not fit its column.
- **Parameterized SQL everywhere**, and no dynamic table or column names taken
  from data.

## Performance

The plugin sits on paths the host waits for: the recorder's event handlers, the
TUI line and the Desktop header badge. The rules it keeps are:

- **Writes are small and rare.** A step is one upsert, written when it ends;
  nothing is written on a response, because the response carries nothing the
  views read.
- **Reads are index-driven.** Every range filter compares the expression the
  `steps_at` index covers, and the per-prompt history starts from the newest
  prompts. It widens only until it holds the requested number of finished
  turns, so a session with enough history stays bounded; a session with fewer
  finished turns can walk its history once. The line never scans a session's
  whole history.
- **Clients read through the worker, at most 300 ms apart.** The TUI and the
  Desktop GUI each call the RPC; a burst of step events is coalesced into one
  request, and the worker runs the query off the server's event loop. The
  panel's and the history's rows are shared; the file's own numbers (`dbInfo`)
  are only asked for by the `db` view.
- **The Desktop badge reads the recorded session totals.** The label is the
  `sessionTotals` RPC — one indexed aggregate over the session's steps plus the
  non-step usage — and never the transcript. Only the idle tooltip walks the
  transcript tail to add the last turn's details.
- **The panel's cost is the range it shows.** A view folds the steps of its
  range — in SQLite where the answer is a sum or a count, in JavaScript where it
  is a percentile or a comparison between consecutive steps. That is why the
  range is a first-class setting, why each view reads the rows once and shares
  them between its reports, and why the budgets in `scripts/bench.ts` are per
  view.

Two rules came out of measuring, and the bench enforces both:

- **Aggregate in SQL, fold in JS.** `overview` and the `sessions` and `turns`
  views are sums and counts: they never move a row into JavaScript
  (`coverageOf` is one SQL statement). Percentiles and pair comparisons read the
  four to sixteen columns they use and fold them in JS, because SQLite's window
  functions cost several times more per row than the projection does.
- **One read per report per view.** `test/panel-build.test.ts` counts the
  statements a view prepares, and fails if one view asks the database for the
  steps more than twice.

`bun run bench` is the check: it fails on a budget overrun or on a read that
stopped using an index. `bun run bench` checks the budgets on 20k steps,
`bun run bench --full` on 120k, and `--explain` prints the query plans.

## Testing the clients

The TUI harness is the same one the tests and the documentation images use. The
Desktop line helpers have their own pure tests (`test/gui-line.test.ts`);
`test/migration.test.ts` checks the Psychoscript folder boundary, shared-kernel
purity, manifest/version sync and the documented capability/restart notes;
`test/server.test.ts` drives the real server RPC through the worker.
`test/limits.test.ts` keeps the client clamps and the RPC schema bounds in step,
and `test/stats-client.test.ts` covers the worker start/shutdown and the
separate read/maintenance watchdogs. `bun test` runs through `bunfig.toml`, which
preloads `test/preload.ts`. The Desktop GUI has no bundle test: `bun run
typecheck` checks `gui/tsconfig.json` against the host contract, the migration
verifier covers its static rules, and the Desktop trust prompt/manual checklist
validates the live window.
Bun resolves the bare `solid-js` specifier to the package's server build, where
signals do not track and render effects run once; the host resolves the client
build (the one `@opentui/solid` uses internally). The preload points the
specifier at the client build so the harness, the plugin and the renderer share
one instance — otherwise every re-render assertion would pass vacuously.
`scripts/screenshot.ts` does the same alignment before it loads the harness, so
the documentation images are rendered by the real components.

Two consequences for render tests:

- The headless renderer paints a single frame, so assertions read the
  **renderable tree** (`treeText` in `test/plugin.test.ts`) after an update
  rather than the frame buffer.
- A render test must **drive an update** and check that the output was replaced,
  not appended. The line regressed once exactly that way: a `StyledText` passed
  as a child of `<text>` is appended as chunks that are never removed, so each
  reactive update added another full copy of the line. `bun run demo` shows the
  same cases as plain text.

## Releasing

Release checks are in the
[pre-release checklist](../CONTRIBUTING.md#pre-release-checklist).
