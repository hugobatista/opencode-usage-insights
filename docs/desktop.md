# OpenCode Desktop

The Desktop part is a spend badge in the session header and two side-region
panels. The window is Electron/Chromium: it has no Bun, no `bun:sqlite` and no
Node filesystem. The recorder, database and worker stay in the server, and the
window reads them over the same RPC the TUI uses. The images below use the demo
dataset; see [demo.md](demo.md) for the rest.

![Annotated Usage insights in OpenCode Desktop](images/desktop-overview-annotated.png)

*1 turn or session spend · 2 Usage insights panel · 3 session totals · 4 data
coverage.*

## The cost badge

Next to the peak/off-peak badge, the usage insights badge shows the finished
turn's spend (`$0.0210` or `≈$0.0210`). Hovering shows the full telemetry line.
While a turn runs the badge shows the session's accumulated spend instead
(`≈$1.90`) and returns to the turn's spend when it ends. Clicking it opens
**Turns insights**. The shared line settings apply to the line, the badge
tooltip and the panel; turning off the cost field hides the badge, and turning
off the session field keeps it hidden while a turn runs.

## Usage insights and Turns insights

`/usage-insights` (alias `/insights`) opens **Usage insights** in the side
region. It has the same ten views, five ranges, drill-downs, sorting and filters
as the TUI, plus the database view's maintenance buttons. The view menu lists
**OpenCode Go** immediately after **Overview**.

**Turns insights** shows the current session's history. `/usage-insights turns`
opens the same history inside Usage insights, where the session/all-sessions
scope is available. Both panels link to each other: **Open turns insights** in
the Usage insights footer, **Open usage insights** in Turns insights.

| Where | What it shows |
| --- | --- |
| Session header badge | The turn spend and the full line on hover; click opens Turns insights. |
| Turns insights tab | The current session's complete history, with the same compact Go forecast block as the TUI sidebar. `/usage-insights turns` adds the session/all-sessions scope. |
| Side panel `+` menu | **Usage insights** and **Turns insights** launchers. |

The TUI's always-visible sidebar has no Desktop slot. Panel state is stored
separately from the TUI: opening the Desktop panel does not move the TUI panel,
and vice versa.

![Annotated Turns insights in OpenCode Desktop](images/desktop-turns-go-annotated.png)

*1 the Go forecast · 2 the renewal date · 3 request TPS, TTFT and spend ·
4 one line per turn.*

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
the header badge estimate). If it cannot start, the server falls back to an
in-process service and logs it; the plugin still works, but the fallback shares
the server's event loop.

If the plugin was installed before it gained the GUI part, restart the
background service once (`opencode service restart`) and reopen the Desktop
window. The plugin inventory caches the package's parts.

## Remote servers

The TUI and Desktop call the RPC on the server that owns the session. A TUI
connected to a remote server shows that server's usage; the Desktop panel and
the shared settings target the session's server. The plugin's server part must
be installed on that server. If it is not, the panel explains that usage data is
unavailable, and the settings editors fall back to defaults. Server policy and
the maintenance switch are in
[configuration.md](configuration.md#server-policy).
