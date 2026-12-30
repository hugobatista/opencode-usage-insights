# Costs and estimates

**Charged money is never recalculated.** `steps.cost` is what the host reports.
When it is `0` or missing and the model has a price in the host's model list, the
plugin stores a list-price estimate in `steps.list_cost` (USD per 1M tokens).
`≈` marks an estimate, never a charge.

| Surface | Price source |
| --- | --- |
| Server recorder and backfill | `ctx.model.list()` |
| Live line (TUI and Desktop tooltip) | `data.location.model.list(location)` |
| Panel, sidebar, NDJSON, CLI | stored `steps.list_cost` |
| Desktop badge | stored `steps.cost` + `usage.cost` and `steps.list_cost`, the same as the Session insights session block |
| `sess` segment (TUI) | `listCost` over the `sessionTotals` RPC |

The host resolves provider config/overrides. The plugin does not read
`~/.cache/opencode/models.json`, does not use `opencode models` for prices, and
makes no network call. `list_cost` is `NULL` for charged or unknown, `0` for a
known free model, and positive for an estimate. An unknown or inapplicable price
means no estimate; an all-zero price means free. The formula, context tiers and
worked example are in
[internals.md](internals.md#list-price-estimates).

| Situation | Line | Panel |
| --- | --- | --- |
| Charged | `cost $0.12` | `$0.12` |
| Covered (host `0`, price known) | `cost ≈ $3.40` | `≈$3.40` |
| Mixed | `cost $0.12 + ≈ $3.40` | `$0.12 + ≈ $3.40`; table `≈$3.52` |
| Compaction/title | in the host `sess` total | overview `other`; session/period cost |
| Known free / price unknown | cost omitted | `$0` |

The host also reports compaction and title usage with no assistant step. It is
stored in `usage`, keyed by the host event ID, and included in the overview,
periods and sessions totals; it is not attributed to a model because the host
record carries none. See [internals.md](internals.md#non-step-usage).

The live line's turn estimate uses the client's current model list; the Desktop
badge and the historical views use the stored totals and list estimates, which
freeze the price at recording time. The TUI `sess` segment uses the host charged
total plus the stored estimate. If the plugin started mid-session, the badge and
the panel can be incomplete where the TUI `sess` charged total still follows the
host.

Turning **List-price estimates** off in Settings hides estimates and disables the
backfill without deleting data. The `db` view counts `$0` steps without an
estimate and can backfill them at today's list price (`e` in the TUI, **Backfill**
in the Desktop panel).
