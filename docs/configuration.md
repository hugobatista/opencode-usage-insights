# Settings and installation

## Install

```sh
opencode plugin add opencode-usage-insights
```

The package entry is a string and loads every part: the server recorder and RPC,
the TUI contributions and the Desktop GUI. Manual configuration:

```jsonc
// ~/.config/opencode/opencode.jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["opencode-usage-insights"]
}
```

The plugin's settings live on the server and are edited in the app; `options` in
`opencode.json(c)` are no longer read. If an older entry used the object form,
replace it with the package string.

Desktop reads only `opencode.json(c)`. If the plugin is in
`~/.config/opencode/cli.json`, move that entry to `opencode.json(c)` and remove
it from `cli.json`; keeping both loads the TUI part twice.

To register a local checkout, point at the package root, not `server/`, `tui/` or
`gui/`. The server, TUI and RPC exports load `server/`/`tui/` source directly,
and the Desktop GUI is the zero-build
Psychoscript folder `gui/` referenced by `exports["./gui-experimental"]` →
`gui/plugin.toml`, so GUI source edits need no bundle step. Install dependencies
once with `bun install`; `bun run build` only regenerates the `dist/` server/TUI/
RPC/worker outputs and declarations used for packaging.

```sh
cd /home/you/code/projects/opencode-usage-insights
bun install
```

```jsonc
// ~/.config/opencode/opencode.jsonc
{ "plugins": [{ "package": "/home/you/code/projects/opencode-usage-insights" }] }
```

After changing server/TUI/RPC sources, reload the plugin (or restart the
background service with `opencode service restart`). After changing `exports` or
the GUI target — including upgrading from the legacy CommonJS bundle — restart
the background service (`opencode service restart`, or stop/start the
service/app), not only Desktop, because the service caches package entrypoints
at startup. Stale logs show `Unsupported ./gui-experimental target` or
`ignoring invalid ./gui-experimental export` for the old bundle.

For GUI development, reload the folder directly with
`opencode-desktop --plugin-dir ./gui --plugin-hot` (or edit and approve the new
folder hash in the Desktop trust prompt). Saving a GUI file reloads it in place
and asks for trust approval again when the folder's SHA-256 hash changes. On
OpenCode 2.6.7+ the GUI is served by the active server (local sidecar for
local-path plugins, active remote server in Desktop, page server in OpenCode
Web), scoped to that server; 2.6.0 to 2.6.6 load it from the local sidecar
only. See [desktop.md](desktop.md#remote-servers-the-web-and-the-hub) for the
Web/remote/hub rules. The host's `/usage` command stays the place for Console
budget details; the plugin command is `/usage-insights`.

Restart OpenCode and send a prompt to verify: the line appears above the
composer, the Desktop badge appears in the session header, and `/usage-insights`
(alias `/insights`) opens the panel.

## Settings

Settings live in the plugin's server KV and are shared by every TUI and Desktop
window connected to that server. A save in one updates the others live. They are
per server: a client connected to another server reads that server's value.

- **Desktop:** Settings → Usage insights.
- **TUI:** command palette → **Usage insights settings**, or
  `/insights-settings` (`/usage-insights-settings` also works).
- **Reset settings:** both editors can restore the table below.

Both editors show the installed plugin version in their **About** entry. When the plugin is disabled, only **General → Enabled** and **About** remain; enable it to edit the other settings.

| Setting | Default | Meaning |
| --- | --- | --- |
| `enabled` | `true` | Master switch. Off hides the views and stops the recorder; settings stay available. |
| `capture` | `true` | Record new turns and session events. Off keeps the existing history and views available. |
| `pricing` | `true` | Price steps the host reports as free, and show the `≈` estimates. Off hides them everywhere and disables the historical backfill without deleting data. |
| `turnTotals` | `"latest"` | `latest` shows the prompt size the turn ended with; `sum` adds every step of the turn. |
| `fields` | all on except `reasoning` | Which segments the telemetry line shows. The `session` field also controls the Desktop badge: on shows the session total, off shows the finished turn (and hides the badge while a turn runs). |
| `labels` | the built-in English labels | Text shown for each line segment. An empty label hides it. |
| `panel` | `true` | Show the Usage insights and Session insights panels and their commands. |
| `sidebar` | `true` | TUI only: show the session summary and recent turns in the session sidebar. The Desktop history is the Session insights panel. |
| `turnsShown` | `8` | How many turns the TUI sidebar and the Desktop Session insights panel show (`1`–`50`; values outside are clamped). |
| `quota` | `true` | Read the host's OpenCode Go meters and show the `go` view, sidebar block and forecast. Off makes no usage-limits request. |
| `quotaName` | empty | Full subscription label. Empty uses the provider display name, then `OpenCode Go`. |
| `debug` | `false` | Write `[usage-insights]` diagnostic lines to the plugin log file on the server. |

Panel view, range, sort, bucket and filter state stay local to each client: they
are view state, not configuration, so two windows on different sessions do not
move each other's panel.

### Debug log

**Debug logging** writes settings, database and maintenance events and errors to
a per-user file. It never includes prompts, usage content, tokens or credentials.

- Linux: `$XDG_STATE_HOME/opencode/usage-insights/debug.log`, falling back to
  `~/.local/state/opencode/usage-insights/debug.log`.
- macOS: `~/Library/Application Support/opencode/usage-insights/debug.log`.
- Windows: `%LOCALAPPDATA%\opencode\usage-insights\debug.log`.

The file is capped at 1 MiB and rotated to `debug.log.1`. The Desktop **Debug**
section shows its server-side path and can copy, reveal or clear it; the TUI
dialog shows the same path and can clear it. Errors are written even when debug
logging is off.

### Line fields and labels

The line is edited field by field in the settings UI. **Fields:** `clock`,
`delta`, `model`, `variant`, `turn`, `session`, `reasoning`, `cost`,
`cacheExpiry`. **Labels:** `delta`, `turn`, `session`, `step`, `steps`, `input`,
`cached`, `output`, `reasoning`, `cost`, `estimate`, `cacheExpired`,
`providerChanged`, `modelChanged`. An empty label hides that segment; the turn
segment is empty by default, and `delta` defaults to `Δ`.

## Server policy

Three things are not editable over the RPC. They are read from the environment
when the server part starts:

| Variable | Default | Meaning |
| --- | --- | --- |
| `OPENCODE_USAGE_INSIGHTS_DB` | per-OS state path | SQLite path override, resolved by the server. |
| `OPENCODE_USAGE_INSIGHTS_MAINTENANCE` | `true` | `0`/`false` disables `prune`, `wipe`, `vacuum` and `backfill`. |
| `OPENCODE_USAGE_INSIGHTS_EXPOSE_PATHS` | `false` | `1`/`true` returns the absolute database path in the `db` view. |

The explicit host backfill reads OpenCode's own database at `OPENCODE_DB` when
set (relative paths resolve inside OpenCode's data directory), otherwise the
per-OS data directory (`$XDG_DATA_HOME/opencode` or `~/.local/share/opencode`
on Linux, `~/Library/Application Support/opencode` on macOS,
`%LOCALAPPDATA%\opencode` on Windows). It copies only agent names, prompt
sizes, tool names and tool-output sizes into the plugin database.

The settings editors show the active policy read-only. Set maintenance off on a
server reachable from other machines unless you need the destructive buttons
there. Changing a policy needs a server restart; shared settings do not.

## Upgrading from options

There is no automatic migration. Keep the package entry as a string and re-enter
any customization in Settings → Usage insights or `/insights-settings`. A stale
options object logs a warning on the server. Removing the package entry is the
way to disable the plugin; the old `enabled` option is gone.
