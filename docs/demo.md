# Demo output

Generated with `bun run demo 100` against a seeded throwaway database (times
render in the local timezone). `bun run docs:images` captures the TUI
screenshots from the same database, through the same components the TUI
renders. The annotated images are produced by `bun run docs:annotate` (needs
Pillow). The TUI sidebar capture uses a demo OpenCode Go subscription so the
forecast and renewal are visible. The Desktop overview, Turns insights and
tokens images are captured from OpenCode Web against the same demo dataset; the
settings image remains illustrative. See [desktop.md](desktop.md).

## The line

![The telemetry line after a turn](images/line.png)

## The sidebar

![The session sidebar with the Go forecast and the latest turns](images/sidebar.png)

## The panel

![The /usage-insights overview view](images/panel-overview.png)

![The /usage-insights latency view: wall, stream, TTFT, TPS and request TPS](images/panel-latency.png)

![The /usage-insights models view with the provider breakdown](images/panel-models-provider.png)

![The /usage-insights tokens view: merged Context section, Setup & rules per request, growth/re-read, start cost and advice](images/panel-tokens.png)

![The /usage-insights cache view: hit-rate chart with loss markers, grouped losses and reuse by model](images/panel-cache.png)

![The help overlay, including the TPS, request TPS and TTFT definitions](images/panel-help.png)

## Desktop

The Desktop images use the same demo dataset; the overview and the history are
annotated.

![Annotated Usage insights: Usage insights panel, all-time cache and totals, activity and this session totals](images/desktop-overview-annotated.png)

![Annotated Turns insights: session summary, tokens per turn chart and turn cards](images/desktop-turns-annotated.png)

![Usage insights in OpenCode Desktop: the tokens view](images/desktop-tokens.png)

![Settings · Usage insights in OpenCode Desktop](images/desktop-settings.png)

## Full output

```text
turn · prompt cache survived (the provider and model that ran the turn)
────────────────────────────────────────────────────────────────────────────────────────────────────
09:29:00 · Δ 24m00s · opencode/deepseek-v4.1-flash-free · in 9.4k (1.62M), cached 1.61M, out 1.25k, cost $0.0600 · sess in 107.1k (3M), cached 2.89M, out 7k, cost $0.2700

turn · prompt cache expired after an idle gap
────────────────────────────────────────────────────────────────────────────────────────────────────
15:09:00 · Δ 1d0h · opencode/glm-5.3-flash · in 63.7k (76.1k), cached 12.4k, out 4.8k, cost $0.4400 · sess in 121.7k (754.1k), cached 632.4k, out 9.9k, cost $0.7600 · ⚠ cache expired (−607.6k)

turn · provider changed (opencode → anthropic)
────────────────────────────────────────────────────────────────────────────────────────────────────
09:52:00 · Δ 17m00s · anthropic/claude-opus-4.6 · changed · in 12.8k (108.8k), cached 96k, out 3.3k, cost $1.42 · sess in 130.3k (3.37M), cached 3.24M, out 8.25k, cost $1.69

turn · tool-call loop, latest view (the prompt size the turn ended with)
────────────────────────────────────────────────────────────────────────────────────────────────────
21:27:00 · opencode/deepseek-v4.1-flash-free · 3 steps · in 1.02k (292.6k), cached 291.6k, out 1.49k, cost $0.0900 · sess in 107.1k (3M), cached 2.89M, out 7k, cost $0.2700

turn · tool-call loop, sum view (turnTotals: "sum" — every step of the turn)
────────────────────────────────────────────────────────────────────────────────────────────────────
21:27:00 · opencode/deepseek-v4.1-flash-free · 3 steps · in 2.67k (875.2k), cached 872.6k, out 2.23k, cost $0.0900 · sess in 107.1k (3M), cached 2.89M, out 7k, cost $0.2700

turn · response still streaming (no line until the response ends)
────────────────────────────────────────────────────────────────────────────────────────────────────
(no line yet)

sidebar (the session's totals, then the turns — three lines each, plus the model at both ends of the block and on every change)
────────────────────────────────────────────────────────────────────────────────────────────────────
session
  3 steps · in 130.3k
  cached 3.24M · out 8.25k
  hit 96.1% · 2171 tps · 1618 rtps
  ttft p50 400ms · $1.69

turns
09:42 anthropic · 1m14s
  claude-opus-4.6
  in 23.8k · out 3.3k · hit 80.1%
  1500 tps · 1179 rtps · $1.42
09:24 opencode · 23m20s
  deepseek-v4.1-flash-free
  in 10.3k · out 1.25k · hit 99.4%
  3094 tps · 2152 rtps · $0.2700

/usage-insights overview
────────────────────────────────────────────────────────────────────────────────────────────────────
all time · 7 steps · 3 sessions · 6 prompts
steps      7                                      in         287.1k
prompt     4.87M                                  cached     4.58M
hit        94.1%                                  out        26.6k
write      45.6k                                  reasoning  900
tps        3792.9/s                               rtps       2709.2/s
ttft p50   400ms                                  cost       $2.70
first      12/10/2026, 09:01:00                   last       15/10/2026, 07:20:31

activity █▁▁▁▁▁▁▁▁▁▃▁▁▁▁▁▁▁▃▁▁▁▁▁▆  25 buckets

this session
steps      3                                      in         130.3k
prompt     3.37M                                  cached     3.24M
hit        96.1%                                  out        8.25k
write      23.9k                                  reasoning  900
tps        2171.1/s                               rtps       1617.6/s
ttft p50   400ms                                  cost       $1.69

data coverage
models     4 · unknown 0.0%                       providers  3
unsettled  0 · no tps 0.0%                        no ttft    0.0%
window     12/10/2026, 09:01:00 → 15/10/2026, 07:20:00

/usage-insights models
────────────────────────────────────────────────────────────────────────────────────────────────────
model                                 steps     prompt     cached     hit       out      cost
deepseek-v4.1-flash-free                  3      3.59M      3.45M   96.3%     11.3k   $0.4500
                                     p50 hit 94.1%
glm-5.3-flash                             2     754.1k     632.4k   83.9%      9.9k   $0.7600
                                     p50 hit 14.6%
deepseek-v4.1-flash                       1     410.6k       402k   97.9%      2.1k   $0.0700
                                     p50 hit 97.9% · 1 switch (1 provider)
claude-opus-4.6                           1     119.8k        96k   80.1%      3.3k     $1.42
                                     p50 hit 80.1% · 1 switch (1 provider)

/usage-insights tokens
────────────────────────────────────────────────────────────────────────────────────────────────────
tokens
4.9M tokens · 7 steps · 3 conversations · 0 sub-agents · cache 94%
last 5h 0 tokens · 0/hour
context mean 695.9k · max 1.63M · 5 steps over 300k

what entered the context
growth between steps, shared by item size and carried to later re-reads (≈ estimate)
source                            count    entered    re-read  share
prompt                                1     ≈1.64k         ≈0      –
read                                  1     ≈66.2k         ≈0      –

fixed context is measured live by the TUI and Desktop client

cost to start a session
agent                            median tokens new sessions
build                                     669k            3

what to do
open a recommendation to see the affected items and the exact threshold
1. build: median first request is 669k tokens across 3 new sessions
   Review the tools and instructions that build inherits
2. context reaches 1.63M tokens (5 of 7 steps over 300k)
   Compact earlier: set compaction.buffer lower (mean context is about 5× 150k) · setting compactio…

/usage-insights cache
────────────────────────────────────────────────────────────────────────────────────────────────────
reuse losses  1 event · 607.6k tokens
  expired    1 · 607.6k

reuse by model
model                           steps     prompt     cached    write     hit   hit p50
deepseek-v4.1-flash-free            3      3.59M      3.45M    16.9k   96.3%     94.1%
glm-5.3-flash                       2     754.1k     632.4k      17k   83.9%     14.6%
deepseek-v4.1-flash                 1     410.6k       402k      700   97.9%     97.9%
claude-opus-4.6                     1     119.8k        96k      11k   80.1%     80.1%

cache survival against idle time
gap           pairs    kept   drops     lost
20–30m            1    100%       0        0
>6h               1      0%       1   607.6k

observed cache TTL bounds
model                                        hits up to drops from samples
opencode/deepseek-v4.1-flash-free                   23m          –       1
opencode/glm-5.3-flash                                –      24.0h       1

recent losses
when     provider/model                            tokens idle
15:00:00 opencode/glm-5.3-flash                   −607.6k 24.0h idle · expired

/usage-insights periods
────────────────────────────────────────────────────────────────────────────────────────────────────
per day · 4 periods · 7 steps · hit 94.1%
steps   █▃▃▆
cached  █▂▁▃
cost    █▂▃▂
period                    steps   sess     prompt     cached     hit       out      cost
2026-10-15                    2      1     747.1k       712k     95%      8.4k   $0.2500
2026-10-14                    1      1      85.1k      12.4k     15%      4.8k   $0.4400
2026-10-13                    1      1       669k       620k     93%      5.1k   $0.3200
2026-10-12                    3      1      3.37M      3.24M     96%     8.25k     $1.69

total                         7      3      4.87M      4.58M     94%     26.6k     $2.70

/usage-insights latency
────────────────────────────────────────────────────────────────────────────────────────────────────
wall       p50  58.0s     p90  1m28s     p99  1m28s     n 7
stream     p50  1.2s      p90  2.8s      p99  2.8s
ttft       p50  400ms     p90  600ms     p99  600ms
tps        p50  3818.2/s  p90  7875.0/s  p99  7875.0/s
rtps       p50  2642.9/s  p90  5250.0/s  p99  5250.0/s

wall = request to completed · stream = request to last chunk
ttft = request to first token · tps = first token to last chunk · rtps = request to last chunk

by group
group                               n wall p50  wall p90  stream  tps p50  tps p90 ttft p50     cost
deepseek-v4.1-flash-free            3    52.0s     1m28s    1.2s 3700.0/s 7875.0/s    400ms  $0.4500
glm-5.3-flash                       2    58.0s     1m01s    1.1s 4363.6/s 6800.0/s    350ms  $0.7600
claude-opus-4.6                     1    1m14s     1m14s    2.8s 1500.0/s 1500.0/s    600ms    $1.42
deepseek-v4.1-flash                 1    31.0s     31.0s   800ms 3818.2/s 3818.2/s    250ms  $0.0700
n < 5 is dimmed: too few samples to compare

/usage-insights sessions
────────────────────────────────────────────────────────────────────────────────────────────────────
title                                             steps     prompt    cached    hit     out     cost
Docs pass                                             2     747.1k      712k    95%    8.4k  $0.2500
  /code/opencode-usage-insights · 2 models
Fix the cache regression                              2     754.1k    632.4k    84%    9.9k  $0.7600
  /code/opencode-usage-insights
Refactor the recorder                                 3      3.37M     3.24M    96%   8.25k    $1.69
  /code/opencode-usage-insights · 2 models

largest conversations
title                                folder                sess agents        tokens  share     cost
Refactor the recorder                opencode-usage-insi…     1 build, plan    3.38M    69%    $1.69
Fix the cache regression             opencode-usage-insi…     1 build           764k    16%  $0.7600
Docs pass                            opencode-usage-insi…     1 build, plan   755.5k    15%  $0.2500

/usage-insights turns
────────────────────────────────────────────────────────────────────────────────────────────────────
6 turns · newest first · 1 turn with a cache loss
Docs pass  07:20:31 opencode-go/deepseek-v4.1-flash · in 8.6k (410.6k), cached 402k · cost $0.0700
Docs pass  07:01:28 opencode/deepseek-v4.1-flash-free · in 26.5k (336.5k) · cost $0.1800
Fix the cache reg…  15:00:58 opencode/glm-5.3-flash · ⚠ cache expired (−607.6k) · cost $0.4400
Fix the cache reg…  15:03:01 opencode/glm-5.3-flash · in 49k (669k), cached 620k · cost $0.3200
Refactor the reco…  09:42:14 anthropic/claude-opus-4.6 · in 23.8k (119.8k), cached 96k · cost $1.42
Refactor the reco…  09:24:20 opencode/deepseek-v4.1-flash-free · in 10.3k (1.62M) · cost $0.2700

/usage-insights db
────────────────────────────────────────────────────────────────────────────────────────────────────
/tmp/usage-insights-demo-70Q03y/usage.db
0.0 MB + 0.6 MB wal · schema v15

what it holds
  sessions      3 rows
  prompts       6 rows
  compactions   0 rows
  steps         7 rows
  usage         0 rows
  context_items 5 rows
  window      12/10/2026 → 15/10/2026

actions
  ↑↓ pick an action · enter runs it (asks first) · e/i/v are shortcuts
prune         removes older than
30 days       0 steps 16/09/2026
90 days       0 steps 18/07/2026
365 days      0 steps 16/10/2025
  backfill list-price estimates · every $0 step has a price
  backfill from OpenCode database · agents, prompt and tool sizes, no content
  compact database · rewrite the file to reclaim deleted space
  wipe everything · 7 steps · 3 sessions · cannot be undone
```

The `go` view is not part of this database demo: it is live OpenCode Go
allowance read by the TUI/Desktop client from the host, so it has no rows in
the demo database. Run `/usage-insights go` in the TUI or open the Desktop panel
to see it.
