# CLI report

From a checkout, the database can be read without opening the TUI:

```sh
bun run report                          # overview over all time
bun run report models 7d                # one view, one range
bun run report all                      # every view
bun run report providers --model deepseek-v4.1-flash   # alias: models --dimension provider
bun run report models 7d --dimension agent
bun run report tokens 7d
bun run report tokens 7d --hidden
bun run report periods --granularity month
bun run report models --provider opencode-go
bun run report --no-estimates           # charged money only
bun run report --json                   # raw rows and every analysis
bun run report --ndjson > backup.jsonl  # export the whole database
bun run report --import backup.jsonl    # merge an export (idempotent)
bun run report --help
```

The views come from the same `buildPanel` the TUI and the Desktop render, so the
terminal and the panels never drift apart. `tokens` prints every database-backed
section (attribution, standing history, start cost, recommendations); the live
standing table is measured by the TUI and Desktop only and appears as a
placeholder line here. `--json` adds `agents`, `conversations` and `context`
(attribution, start cost, last-5-h burn, recommendations, standing history). Run this on the server that owns the
database; it is the local CLI counterpart to the RPC. `--width`,
`--granularity`, `--model`, `--provider`, `--sort` and `--asc` mirror what the
panel's controls do. The NDJSON export contains the whole database and `--import`
merges it back on another machine.
