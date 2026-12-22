# OpenCode Desktop

The Desktop part is a spend badge in the session header and two side-region
panels. In OpenCode 2.6 it is a zero-build Psychoscript folder (`gui/`); OpenCode
2.6.7+ serves it from the active server (local sidecar for local-path plugins,
remote `opencode serve` in Desktop, the page server in OpenCode Web), while
2.6.0 to 2.6.6 load it from the local sidecar only. The window has no Bun, no
`bun:sqlite`, no
Node filesystem, no `@opencode/client`, no `effect`, Solid or DOM/CSS: it is
built from `@opencode/ui` nodes and semantic theme tokens. The recorder,
database and worker stay in the server, and the window calls the same RPCs the
TUI uses over `Server.RpcAsync` plus the host's local HTTP routes for
the Go allowance, transcript tail, model catalog and fixed-context measurement.
The overview, Turns insights and tokens images below were captured from
OpenCode Web against the demo dataset; the settings image remains illustrative.
See [demo.md](demo.md) for the rest.

The manifest requests one capability, `server-write`, for RPC calls and
maintenance actions. Desktop's trust prompt shows the manifest folder provenance
and asks again when any file in the folder changes, because approval is tied to
the folder's SHA-256 hash. Disable or remove the plugin in **Settings →
Extensions → Plugins**. The panel measures the pane width from the host's
`PanelProps.width` with an estimated 0.6em monospace cell for the shared report
layout; the native Desktop grid also uses `widthPx` for its responsive metric
columns.

Both panels render natively. When the Desktop requests the panel or turn
history it sends `native: true`; the server builds the monospace `lines` and a
structured `view` model in the same query pass. The Desktop draws `view` with
`@opencode/ui` nodes — rounded cards, semantic-colour composition bars, native
stacked column charts, metric grids, list rows with drill-down, native aligned data tables with rounded meters and band
bars, warning badges and the shared `⚠ cache loss` marker — while the TUI and older
servers keep the
line renderer (and any response without `view` falls back to it). All
drill-down details are native too, except the client-only fixed-context rows
which the Desktop builds from the same live measurement. The Go forecast bars
are native `ui.box` tracks and fills with the same severity bands rather than
CSS gradients; the compact Go block in Turns insights is native as well.

![Annotated Usage insights: Usage insights panel, all-time cache and totals, activity and this session totals](images/desktop-overview-annotated.png)

*1 Usage insights panel · 2 all-time cache and totals · 3 activity chart · 4 this session totals.*

## The cost badge

Next to the peak/off-peak badge, the usage insights badge shows the session's
accumulated spend (`≈ $1.90` on a Go session; `$0.1200 + ≈ $3.40` when charged
and covered steps mix). It reads the same recorded totals as the Turns insights
session block, so their cost agrees. When the allowance read is on and any of
the 5-hour, weekly or monthly meters, or the monthly forecast, leaves the normal
band, the badge text and icon take the warning or danger colour; danger wins.
Hovering shows the full telemetry line; clicking it opens **Turns insights**.
The shared line settings apply to the line, the badge label/tooltip and the
panel: turning off the cost field hides the badge, and turning off the session
field makes it show the finished turn's spend instead (and hides it while a turn
runs).

## Usage insights and Turns insights

`/usage-insights` (alias `/insights`) opens **Usage insights** in the side
region. It has the same ten views, five ranges, drill-downs, sorting and filters
as the TUI, plus the database view's maintenance buttons. The `models` view has
a breakdown selector (model / provider / agent); the `tokens` view runs the same
live host `contextUsage` measurement (the open session snapshot and the
range-weighted Setup & rules samples) against the session's server, shows the
same merged Context section with native categories, growth/re-read and Added
over time, the same recommendations, and makes Context rows and recommendations
clickable for the same details as the TUI. Live context is client-side in both
clients; the CLI report shows every database-backed section but cannot measure
it live.
The database view offers the same maintenance actions as the TUI, as buttons in
the same order. The view menu lists
**OpenCode Go** immediately after **Overview** and opens as a scrollable popover
that shows every view (falling back to the host select on older hosts). In the
`go` view each meter's value and fill use the same warning/danger band as the
forecast: accent normally, warning from 90%, danger at 100% or when the host
marks the meter limited. The monthly forecast card carries the projected
percentage even past the limit (`~113% at reset`), the cycle's average pace
(`Averaging 3.5% a day`) and, when the allowance runs out early, the exhaustion
instant. The compact Go block in Turns insights colours each of the three meter
values independently and opens the `go` view in Usage insights when clicked.

Every chart column, composition segment, legend, metric, table header/cell, KV
pair and Go meter has a hover explanation with the underlying values: Activity
shows the bucket range, steps, prompt tokens and cache split; Cache hit rate
shows the step range, hit, prompt tokens and losses; Tokens per period shows the
period, steps, prompt, cache split and cost; Added over time shows the step span,
added context and primary item. Data coverage explains each row and measures
providers and TTFT with the correct denominators (TTFT over TPS-eligible steps).

![The tokens view in OpenCode Desktop: merged Context section, live host categories, Setup & rules per request and growth/re-read, start cost and advice](images/desktop-tokens.png)

**Turns insights** shows the current session's history in the native layout:
the Go block, the session summary (same totals as the header badge, with
`first` and `last` and hover help on every value), a native tokens-per-turn
chart with the shared `⚠ cache loss` marker and per-column hover detail (turn
span, prompt, hit, cost and losses) and one compact native card per turn
(header with the cost on the right, hit bar, tokens, rates, Δ and any
`⚠ cache expired` warning). Turn stats keep fixed slots so values align across
cards, and each stat explains itself on hover. `/usage-insights turns` opens the
same native history inside Usage insights, where the session/all-sessions scope
is available and turn rows open their details. Both panels link to each other:
**Open turns insights** in the Usage insights footer, **Open usage insights**
in Turns insights.

| Where | What it shows |
| --- | --- |
| Session header badge | The session spend and the full line on hover; click opens Turns insights. |
| Turns insights tab | The current session's complete history — graphical summary, tokens-per-turn chart and compact turn cards — with the same compact Go forecast block as the TUI sidebar. `/usage-insights turns` adds the session/all-sessions scope. |
| Side panel `+` menu | **Usage insights** and **Turns insights** launchers. |

The TUI's always-visible sidebar has no Desktop slot. Panel state is stored
separately from the TUI: opening the Desktop panel does not move the TUI panel,
and vice versa.

![Annotated Turns insights: session summary, tokens per turn chart and turn cards](images/desktop-turns-annotated.png)

*1 Turns insights panel · 2 session summary · 3 tokens per turn · 4 turn cards with cost and stats.*

## Settings

**Settings → Usage insights** edits the same shared settings as the TUI's
`/insights-settings` command: list-price estimates, turn totals, every line
field and label, the panels, the sidebar, the Go allowance and its label.
Changes apply live to every open TUI and Desktop window. The page also documents
the rate windows, the formulas and the fallback for old steps.

The server is the single source of truth. Settings are per server, so a TUI or
Desktop connected to another server reads and writes that server's value. The
database path and the two security switches are server policy, not app settings.
See [configuration.md](configuration.md#settings) for the full list.

![The rates and formulas section of Settings · Usage insights](images/desktop-settings.png)

## Server side

The server registers the usage RPC and the settings RPC, and starts a database
worker. The worker owns a read-only SQLite connection for the panel and the turn
history, and opens a short write connection for `prune`, `wipe`, `vacuum` and
`backfill`. Panel queries never block the agent's event loop, and the TUI does
not open SQLite either.

The worker starts lazily on the first usage request (the panel, the history or
the header badge totals). If it cannot start, the server falls back to an
in-process service and logs it; the plugin still works, but the fallback shares
the server's event loop.

OpenCode's background service caches package entrypoints from `package.json` at
startup. After installing or upgrading a release that changes `exports` or the
GUI target (especially the legacy 2.5 `dist/gui-experimental.cjs` → 2.6
`gui/plugin.toml`), restart the background service (`opencode service restart`,
or stop/start the service/app) and reopen the Desktop window; restarting only
the window leaves the old target cached. Stale logs show
`Unsupported ./gui-experimental target` or
`ignoring invalid ./gui-experimental export` pointing at the old bundle.

## Remote servers, the Web and the hub

The TUI and the plugin's server part work with remote servers: a TUI connected to
a remote server shows that server's usage over RPC. On OpenCode 2.6.7+ the GUI
is served by the active server: Desktop reads local-path plugins from its local
sidecar and server-delivered plugins from the active remote server, and OpenCode
Web loads the page server's copy. On 2.6.0 to 2.6.6 only the local sidecar loads
it. The plugin's server part must be installed on the server that owns the
session; if it is not, the badge stays hidden, the panel explains that usage
data is unavailable, and the settings editors fall back to defaults.

Server-delivered GUI plugins are confined to their originating server (trust,
settings, RPC/HTTP requests and sessions). The GUI never uses `{ server: "*" }`
filters; the 2.6.7 host rejects wildcard subscriptions for server-delivered
plugins and pins subscriptions to the origin. A plugin from the hub/page server
stays mounted while another server's session is active, but it is confined to
the hub (`Sessions.Routed()` and `Servers.Current()` are `null`) and cannot read
or observe that server. Install the plugin on each server for its sessions;
cross-server live data is not supported in 2.6.7 (`anomalyco/opencode#74029`).
Local-path plugins configured in Desktop's local `opencode.json(c)` keep access
across the window's servers.

Server policy and the maintenance switch are in
[configuration.md](configuration.md#server-policy).
