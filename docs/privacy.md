# Privacy and security

The recorder writes to the per-user state directory:

| OS | Path |
| --- | --- |
| Linux / other | `$XDG_STATE_HOME/opencode/opencode-usage-insights/usage.db` (default `~/.local/state/opencode/opencode-usage-insights/usage.db`) |
| macOS | `~/Library/Application Support/opencode/opencode-usage-insights/usage.db` |
| Windows | `%LOCALAPPDATA%\opencode\opencode-usage-insights\usage.db` |

`OPENCODE_USAGE_INSIGHTS_DB=/path/to/usage.db` overrides the path. The directory
is created `0700` and the file `0600` (POSIX), re-applied on every open.

Per step the database holds tokens, charged cost, the list-price estimate when
the host reported `$0`, timings, finish reason, the configured provider, the
model it ran through and the agent name, plus the session title and working
directory. For the tokens view the recorder also stores metadata only: prompt
and notice sizes in characters, tool names and output sizes, skill activation
ids and sizes. **Prompts, responses, tool outputs, skill content and file paths
are not stored**, and the plugin sends nothing to a third party. The Go view
reads the usage limits the host already fetched from the OpenCode Console; the
plugin never sees the API key.

Fixed context is measured client-side through OpenCode's experimental
context-usage endpoint without `includeText`; the skill catalog is reduced to
id, name, description and autoinvoke before it leaves memory. The measurement —
rows, counts and names — stays in client memory for display and row details; it
is never sent to the server or stored in the database. Only the agent/directory
samples used to choose sessions are returned by the RPC.

The **host backfill** (`i` in the `db` view, or the button in the Desktop) is an
explicit maintenance action. It opens OpenCode's own SQLite database read-only
and imports only derived metadata into the plugin database: the agent of known
steps, prompt/notice sizes and tool names/output sizes. It never copies prompt,
response or tool content, nor skill content or file paths.

The TUI and the Desktop GUI never open the file. They call the usage RPC; the
server's worker holds a read-only connection for the panel and the history, so a
view can never write, migrate or take the recorder's lock. Prune, backfill and
compact use a separate short-lived writer inside the worker. The Desktop GUI is
a local zero-build Psychoscript folder (`gui/`) whose manifest asks only for
`server-write`; its host HTTP reads for the Go allowance, transcript tail, model
catalog and context usage go through the local OpenCode server, never a
third-party service. The server applies schema migrations on open; after an
upgrade, start it once before opening the panel if the file predates the new
schema, and restart the background service after changing `exports` or the GUI
target.

## RPC surface

The usage and settings RPCs are served by the OpenCode server and inherit its
authentication. They are not new unauthenticated endpoints, but they are a new
authenticated surface: any client that can call the server API can call them,
and the RPC handler has no caller identity.

- **Read-only by default for queries.** `panel`, `sessionInsights`, `sessionTotals`, `filters`
  and `dbInfo` run on the worker's read-only SQLite connection. The only writes
  are `prune`, `wipe`, `vacuum`, `backfill` and `backfillHost`, gated by the
  maintenance policy and an explicit confirmation.
- **No free-form access.** There is no SQL, path, import or export method.
  Inputs are validated by JSON Schema with closed objects, enums, length limits
  and numeric clamps; the service validates them again. SQL is parameterized.
- **Minimal output.** The RPC returns usage metadata — session titles,
  directories, models, providers, agents, tokens, costs, fixed-context sample counts, a
  bounded list of agent/directory samples and the database shape — never prompts
  or responses. Database paths are returned as a file name unless
  `OPENCODE_USAGE_INSIGHTS_EXPOSE_PATHS=1`.
- **Availability.** The worker keeps panel queries off the server's event loop;
  the client queue is bounded while the worker is in use. Reads have a 10 s
  watchdog; maintenance gets five minutes. Generic errors are returned; details
  stay in the server log.

For a server reachable from another machine, set
`OPENCODE_USAGE_INSIGHTS_MAINTENANCE=0` unless you need the maintenance buttons
there. The RPC is only as protected as the server: do not expose an OpenCode
server without its password/auth. The usage database is per server user; every
authenticated client on that server sees the same sessions and aggregates. If
you need per-user or per-tenant isolation, do not expose the RPC until the
database carries that dimension.

The schema, indexes, identity rules and more security notes are in
[internals.md](internals.md#privacy-and-security).
