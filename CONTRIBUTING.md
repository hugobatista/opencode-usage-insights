# Contributing to opencode-usage-insights

Thank you for considering contributing to opencode-usage-insights! Before diving in, please read these guidelines carefully.

## Before You Write Any Code

**Open an issue first.** For anything beyond a small bug fix, typo, or documentation improvement, please open an issue and wait for a response before writing code. This can save you hours of work on something that won't be merged.

If an issue already exists, comment on it to signal your intent so work isn't duplicated.

## Pull Request Size

**Keep PRs small and focused on a single concern.**

- **Target under ~300 lines changed** (excluding lock files and generated code)
- **One PR = one thing.** Don't bundle a bug fix with a refactor with a new feature
- If your change is naturally large, break it into a chain of smaller PRs

PRs that are too large to review efficiently will be asked to be split.

## Prerequisites

- **Bun** (installed globally) — see [bun.sh](https://bun.sh)

CI does not pin Bun. It reads the Bun version embedded in the latest stable
OpenCode release and uses it for install, build and tests. The lint and test
jobs also install the matching `@opencode/plugin`/`@opencode/theme` versions on
top of the locked baseline. Run `bun run check:host` to compare your local Bun
with the host.

## Getting Started

1. **Fork the repository** on GitHub
2. **Clone your fork** locally:
   ```bash
   git clone https://github.com/YOUR_USERNAME/opencode-usage-insights.git
   ```
3. **Create a branch** with a descriptive name:
   ```bash
   git checkout -b fix/description-of-fix
   # or
   git checkout -b feat/description-of-feature
   ```
4. Install dependencies:
   ```bash
   bun install
   ```
5. **Make your changes** and validate before pushing:
   ```bash
   bun run typecheck && bun run build && bun test && bun run check:package && bun run check:tarball
   ```
6. **Push and open a PR** against the `main` branch, filling in the PR template completely.

## Ground Rules for This Plugin

- The pure kernel shared by the server, TUI and Desktop lives in `gui/lib/`.
  Those files must stay self-contained: relative imports inside `gui/lib/` only
  and no `bun:*`, `node:*`, `@opencode/*`, `@opentui/*`, `solid-js`, `effect`,
  `@opencode/client`, DOM or `process` access. `test/migration.test.ts` and the
  migration verifier guard that rule. Server/TUI import the kernel with relative
  paths; `server/stats/` stays free of host runtime imports so it remains
  testable without a TUI runtime.
- `gui/` is a zero-build Psychoscript folder loaded by OpenCode 2.6 (local
  sidecar and, from 2.6.7, served by the active server for Desktop remote
  sessions and OpenCode Web; server-delivered plugins are scoped to their origin
  and must not use `{ server: "*" }`/`allServers` filters), not browser code: no npm packages, `@opencode/client`,
  `effect`, `solid-js`, DOM/CSS, Node/Bun APIs, bundler asset queries or Vite.
  It may import only `@opencode/plugin`, `@opencode/ui`, `@rune/signal` and local
  files inside `gui/`. The host-bound `Rpc.define` bindings and worker/TUI
  clients stay in `server/` and `tui/`; pure contracts live in `gui/lib/contracts.ts`. The
  manifest declares only capabilities actually used (`server-write` for the
  plugin RPCs) and the README documents the trust prompt, hash re-approval and
  how to disable the plugin.
- `gui/plugin.toml` and `package.json` versions must stay equal; the unused
  legacy GUI bundle, Vite configs and legacy GUI tsconfigs must not be
  reintroduced. After changing `exports` or the GUI target, note that OpenCode's
  background service caches package entrypoints and needs `opencode service
  restart`.
- The usage RPC (`server/rpc.ts`) is a security boundary. A new method needs a
  closed JSON Schema, a bounded input, a server-side clamp, and a test for the
  read-only and maintenance paths. Do not add SQL, a filesystem path or an
  import/export operation to the RPC.
- The worker is the only reader for the panel and the turn history. Server
  request handlers must not query SQLite directly; go through `server/service.ts`
  and `server/stats-client.ts`, and keep the worker read-only for queries.
- Every view or line change needs a test at the level it lives at: pure text for
  the view models, the shared harness (`test/harness.ts`) for slots, commands
  and the line, and a render test for anything that changes JSX.
- A render test must **drive a reactive update** and assert the new output
  (see `test/plugin.test.ts`): render-once smoke tests cannot catch content that
  is appended on every update. Assertions read the renderable tree (`treeText`),
  because the headless renderer paints a single frame. `test/preload.ts` (wired
  in `bunfig.toml`) resolves `solid-js` to the client build for the same reason;
  without it the tests would pass without any reactivity.
- A line or panel contribution is a *single* renderable filled through its
  `content` property. Passing a `StyledText` as a JSX child accumulates a copy
  of the content per update in the current OpenTUI build.
- Recording must stay observational: never rewrite prompts, requests or
  responses, and never let a telemetry failure surface as a session error.
- A database write must be idempotent (upsert by message id) — replayed events
  and restarts are normal.
- The identity of a step is the provider the model ran through and the model
  itself, both taken from the event stream. Never infer who ran a request from
  anything else: a gateway's upstream is not observable, and a guess would
  label the telemetry with a name no evidence supports.
- Changes that touch the queries, the panel assembly or the line should keep
  `bun run bench` green; changes to paths, the database or maintenance should
  keep `bun run check:platform` green. CI runs the suite on Linux, so run that
  check on macOS or Windows when you touch those.

## Issue reports

- Feature requests: describe the question a new statistics view should answer — the plugin aims to answer questions the host cannot, not to duplicate what OpenCode already shows.
- Bugs about the numbers (tokens, cache, the provider that ran a request): include the output of `bun run report --json` from a checkout, or the relevant rows from the `steps` table. Redact anything private.

## Pre-release checklist

```sh
bun install
bun run typecheck
bun run build
bun test              # whole suite, Linux
bun run check:package
bun run check:tarball
bun run check:platform
bun run bench --full  # budgets at 120k steps
npm pack --dry-run
```

Inspect the pack list (`server/`, `tui/`, `gui/`, `dist/`, `docs/`, `README.md`,
`CONTRIBUTING.md`, `LICENSE` only). Scan for secrets before `npm publish`.
Do not publish, tag or push a release without explicit authorization; the
migration's breaking GUI change needs the frozen `0.6.0` pin for OpenCode
`<2.6` and the background-service restart note in the update notes.

## Response Time Expectations

Reviews may take a few days depending on availability. A PR sitting without a response is not a rejection. Please feel free to leave a polite ping after a week if there's been no activity.

## Thank You

Every contribution makes a real difference. Thank you for taking the time to improve opencode-usage-insights.
