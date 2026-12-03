# OpenCode Desktop

The Desktop side of the plugin is a side-region panel and a page under
**Settings**. The images below use the demo dataset and show the numbers the
panel reads.

## Usage insights

![Usage insights in OpenCode Desktop](images/desktop-overview.png)

The panel is the same server-formatted text as the TUI, with native controls for
the view, range, sort and filters. The rates behave exactly as they do in the
TUI:

- **`tps`** is OpenCode's decode rate: `output + reasoning` over the window from
  the first streamed token to the last chunk.
- **`rtps`** is the request rate: the same tokens over the window from request
  dispatch to the last chunk, including TTFT and queueing.
- **`ttft p50`** is the median wait for the first token.

The data coverage block reports the share of steps without a first token as
**`no ttft`**. Those steps fall back to `created` for `tps`, exactly as the host
does; their `ttft` is unknown, not zero.

## Turns insights

![Turns insights in OpenCode Desktop](images/desktop-turns.png)

The session summary carries both rates (`2171 tps · 1618 rtps`) and the median
TTFT. A turn carries `tps` and the TTFT that separates it from the session's
request rate: `1500 tps · 600ms ttft`. `rtps` is deliberately a session/aggregate
number; the per-turn block keeps the two pieces a turn can report.

## Settings

![The rates and formulas section of Settings · Usage insights in OpenCode Desktop](images/desktop-settings.png)

**Settings → Usage insights** edits the shared line, panel and Go allowance
settings, and documents the three measures, the formulas, the fallback for old
steps and the hidden-reasoning caveat. The same value is used by the TUI's
`/insights-settings` command; changes apply live to every connected window (see
the [Settings](../README.md#settings) section). The database path and the two
security switches are server policy, not editable here.
