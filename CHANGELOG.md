# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.19.0] - 2026-09-30

### Added
- **OpenCode V2 support (dual-version plugin).** The package now serves both hosts from
  one bundle: V2 loads `default.setup()` (new `@opencode/plugin` API — `Plugin.define`,
  `ctx.tool.transform` with JSON Schema, `ctx.tool.hook("execute.before")`,
  `ctx.session.hook("context"/"compaction"/"title")` for coaching injection, event
  subscription with cleanup), while V1 keeps using `server()` / the named
  `UsageCoachPlugin` factory exactly as before. Tool definitions, descriptions, JSON
  Schemas, and execute bodies live in a version-agnostic `tool-defs.ts` single source;
  session operations route through a `SessionOps` facade with `v1-session.ts` /
  `v2-session.ts` adapters (the V2 adapter restores the V1 completion contract via
  switchModel → prompt → wait → context).
- **Cancellation for sub-sessions.** `runModel` accepts an `AbortSignal` (V2 tool
  executors receive `context.signal` and all 9 generate/grade/investigate call sites
  thread it through): a stopped session now aborts its harness sub-session immediately
  instead of grinding to the wall clock.
- **`generateText` fast path (V2).** One-shot text generation without a session is
  exposed on the SessionOps facade (V2 `ctx.generate.text`), replacing the V1
  summarize+delete cleanup round-trip where available.

### Changed
- Quota state machine (codexbar fetch, thresholds, coach decisions, TTL dedup,
  model-change invalidation) extracted to `src/quota.ts` as `createQuotaMachine()`,
  shared by both adapters. Behavior preserved; one documented micro-difference: a
  resolveAgent cache hit with a *different* model now invalidates the quota TTL
  (previously only cache misses did).

## [0.18.0] - 2026-09-30

### Added
- **Deterministic grade checks** — `grade()` and `grade_batch()` accept a `checks`
  array (`file-exists`, `grep` + `minCount`, `grep-absent`, `line-count`). When
  present, checks are evaluated locally (milliseconds, no model call) and the
  verdict is computed from them — the grader model is skipped entirely. Addresses
  the observed harness bottleneck where mechanical tasks (conversions,
  extractions, scaffolds) paid a full grader round-trip for what a grep can
  prove. Directory grep walks skip `node_modules`/`.git`/`dist`/`coverage`,
  cap file size (2MB) and file count (2000); invalid regex / unknown check
  types / empty check lists are FAILs, not crashes. Deterministic verdicts are
  CLEAR verdicts and pay into the reward loop like model verdicts.

### Changed
- Step-limit abort errors now include the elapsed time and a split-before-start
  rule of thumb, reflecting the observed retry cost of oversized tasks.

## [0.17.1] - 2026-09-16

### Docs
- README now documents the v0.15–v0.17 domain-knowledge pipeline: BM25/IDF ranking with
  Hangul bigrams, graph hygiene (dead-edge sweep, fanout cap, autoLink off), the reward
  closed loop (injection provenance -> confidence +/-delta on clear verdicts, reward-aware
  TTL), generate_batch stall detection, and the <=0.14 upgrade path (migrate-v016.mjs).

## [0.17.0] - 2026-09-16

### Fixed
- **`generate_batch` intermittent stalls.** A wedged sub-session (message stream frozen —
  observed in the wild as a 14-minute run producing only reasoning parts and no text) used to
  hold its batch slot until the 30-minute wall clock. The watchdog poller now performs
  **stall detection**: if the messages endpoint keeps responding but neither the step count nor
  the last-message timestamp changes for `UC_STALL_MIN` minutes (default 12, `0` disables), the
  sub-session is aborted early and the task returns `ERROR: stalled — ...` so the batch's
  sequential retry can re-run it. Poll failures disable stall detection (progress is
  unobservable) and fall back to the wall clock as before.
- **Reward/GC contradiction — shared nodes now get access tracking.** `touchNodes` previously
  updated only the project layer, so every shared node's `lastAccessed` stayed at its creation
  time forever and the 60-day shared TTL (v0.16.1) would evict useful nodes regardless of
  reward or usage — the reward loop said "keep" while the clock said "kill". `touchNodes` is
  now layer-aware (same rewrite pattern as `evictSharedStale`; no cross-layer duplication),
  and `applyReward` stamps `lastAccessed` on rewarded nodes even when confidence is clamped at
  a bound. Net semantics: the shared TTL now reads **"60 days without injection or reward"** —
  salience emerges from the reward loop without a static type schema.

## [0.16.1] - 2026-09-16

### Fixed
- **`evictSharedStale` was dead code** — the shared-layer worm (60d TTL, size cap) existed
  since v0.14 but was never wired into the `session.idle` maintenance path, so the shared DB
  grew unbounded (the v1 diagnosis pathology). Now runs next to `evictStale` + `sweepDeadEdges`
  with env-tunable constants `UC_SHARED_WORM_MAX_AGE_DAYS` (default 60) and
  `UC_SHARED_WORM_MAX_NODES` (default 3000). On the live DB this retires 212 nodes already
  past 60d on the first idle event.

## [0.16.0] - 2026-09-16

### Changed
- **Graph hygiene (Phase 2).** `sweepDeadEdges()` runs on `session.idle` next to `evictStale`:
  removes edges whose `from`/`to` endpoints are missing from the **union of both node layers**
  (project + shared — cross-layer edges survive). Rewrites only the layer that shrank.
  Measured on the live DB: 6,139 dangling edges (63.5%) removed; the remaining 9,893 are all
  keyword-sharing `auto:` edges.
- **Hub fanout cap.** `traverseNeighborhood` now follows at most `UC_FANOUT_CAP` (default 12,
  tuning candidate) neighbors per node, chosen deterministically (target-node `ts` desc + id
  tiebreak) instead of file order — hub nodes (max degree 49) no longer flood BFS expansion.
- **`autoLinkKeywords` is OFF by default.** Auto `related-to` mesh edges ("keyword soup"
  amplifiers) are no longer created on `saveInvestigationResult`. **Behavior change** — enable
  via `UC_AUTOLINK=1` or `harness.config.json` `domainAutoLink: true` (config overrides env at
  init). Node saves themselves are unchanged.

### Added
- **Reward closed loop (minimal).** `applyReward(outcome, note?)` drains every unclaimed
  injection record (`injections.ndjson`, logged by v0.15.0) and pays confidence ±`UC_REWARD_DELTA`
  (default 0.05, clamped 0..1) on the injected nodes, appending a claim to `rewards.ndjson`
  (`{ts, outcome, nodeIds, delta, note, claimedInjectionTs}` — append-only, sync claim check).
  Wired into `grade` and `grade_batch` (per-task, note `batch #<id> <title>`) **only on clear
  PASS/FAIL verdicts**; `verify_diagnosis` is intentionally not wired. Double-claim safe.
- **`scripts/migrate-v016.mjs`** — one-shot maintenance: backs up `shared/*.ndjson`, sweeps
  dead edges (line-tolerant parsing — bad lines are skipped and counted, never nuke-on-parse),
  and with `--purge-auto` removes all `related-to` edges whose note starts with `auto:`.
  `--dry-run` prints stats only.

### Migration
Run `node scripts/migrate-v016.mjs --purge-auto` once after upgrading to drop the 9,893
legacy auto edges (the graph stays empty of mesh edges until the learning loop creates
curated ones — intended end state of the redesign).

## [0.15.0] - 2026-09-16

### Changed
- **`queryDomain` rewritten: tokenized BM25/IDF ranking replaces substring counting.**
  Queries and node text are now tokenized (lowercase split on non-alphanumeric; Hangul
  runs become bigrams, e.g. "다크모드" → 다크/크모/모드), scored with BM25 (k1=1.2, b=0.75)
  over an inverted index plus recency/confidence/access priors, instead of counting
  keyword-substring hits. **Intended semantic change: partial substring matches removed**
  ("test" no longer matches "latest"; Hangul partial matching is naturally restored via
  bigrams). Tests asserting the old substring semantics were updated accordingly.
- **Injection cap lowered: `domainMaxNodes` default is now 12** (was 20) at the two
  injection call sites in `index.ts`. `queryDomain`'s internal default stays 20 so
  `autoLinkKeywords`/`queryDomainGraph` candidate pools are unchanged. Set via
  `harness.config.json` or `coach_config({ domainMaxNodes })`.

### Added
- **Injection provenance logging** — `logDomainInjection()` appends one record per
  injection query to the shared `injections.ndjson` (`{ts, keywords, nodeIds}`),
  including misses (`nodeIds: []`), so recall and ghost-rate can be measured over time.
- **Stat-based inverted-index cache** — the index fingerprint comes from file
  mtime+size (not re-parsing the NDJSON), so append-only growth by any process
  triggers a rebuild while repeated queries skip parsing entirely (~57× faster than
  substring scanning at current DB size). Division guards for empty DB, zero avgdl,
  empty query, and zero-max normalization (no NaN scores).
- **Ranking priors tunable via env**: `UC_RANK_ALPHA` (confidence, 0.3),
  `UC_RANK_BETA` (recency, 0.2), `UC_RANK_GAMMA` (log-access, 0.1).
- `test/domain-rank.test.ts` — tokenizer, IDF damping, priors, cache invalidation,
  API compatibility (caps + `queryDomainGraph` maxDepth=0 parity), Hangul bigram
  regression, NaN/empty-DB guards. 365 total.

## [0.14.1] - 2026-08-26

### Fixed
- **Domain DB prompt flooding.** Real-world logs showed a 100% domain-query hit rate
  dumping an average of 420 nodes (~600KB, up to 1MB) into every generate prompt:
  - `extractKeywords` now strips slash-paths before tokenizing — task prompts'
    "Working directory: /home/..." lines were polluting keywords with generic path
    fragments (`home`, `lhjnano`, `services`), matching half the graph on every query.
  - `queryDomain` caps results: top 20 nodes ranked by distinct-keyword match count
    (ties broken by recency), max 60 edges (internal edges first). Configurable via
    `domainMaxNodes` in `harness.config.json` or `coach_config({ domainMaxNodes })`.
  - `queryDomainGraph` forwards the same caps.

### Added
- 5 regression tests (`test/query-cap.test.ts`) — path stripping, node cap, relevance
  ranking. 351 total.

## [0.14.0] - 2026-08-26

### Added
- **File-overlap detection in `generate_batch`** — tasks may now declare an optional
  `files: string[]` (the files they will MODIFY). When any two tasks in a batch declare
  overlapping files, concurrency is forced to 1 (sequential) to prevent parallel
  grade-attribution problems. Priority: overlap (1) > THROTTLE (2) > GO (all parallel).
  Paths are normalized (`./` prefix stripped, lowercased) so `./A.ts` and `a.ts` count
  as the same file. New pure exports: `normalizeFilePath`, `resolveBatchLimit`.
- **Grading verification protocol** — `grade` and `grade_batch` prompts are now wrapped
  by `buildGradePrompt()`, which enforces evidence-based verdicts:
  PASS requires `file:line` citations, tests must be run (or the reason stated),
  and the grader is explicitly instructed to look for what is NOT visible
  (WYSIATI countermeasure). The first-line `PASS`/`FAIL` output contract is preserved.
- 23 new tests (`test/batch-isolation.test.ts`, `test/grade-enforcement.test.ts`) — 346 total.

### Fixed
- ESLint `no-console` exemption for `src/cli.ts` (a CLI legitimately prints to stdout).
- Useless `isDir` initialization in `src/cli.ts` (`no-useless-assignment`).

## [0.13.3] - 2026-07-17

### Added
- **`grade_batch` tool** — grade multiple tasks IN PARALLEL instead of one-by-one.
  Same quota-aware pattern as `generate_batch`: GO = full parallel, THROTTLE = capped at 2,
  STOP = refused. Failed grades are retried sequentially. Use after `generate_batch` in PATH A
  (INDEPENDENT tasks) for a significant speedup — N tasks grade in the time of 1.
  PATH B (DEPENDENT) still uses single `grade()` since tasks are sequential.

### Changed
- **Harness loop prompt updated** — PATH A now uses `grade_batch` instead of sequential `grade`.
  PATH B (sequential) still uses single `grade()`.

## [0.13.2] - 2026-07-15

### Fixed
- **TUI plugin resolution broken.** `opencode-usage-coach/tui` subpath in `tui.json` caused
  `NpmInstallFailedError`. `usage-coach setup` now auto-resolves the absolute `dist/tui.js` path
  and writes it into `tui.json` non-destructively (preserves existing plugins).
- **Broken exports map.** Removed non-existent `.d.ts` `types` fields from `package.json` exports
  that could cause TUI subpath resolution failures.
- **README/docs contradiction on TUI loading.** README recommended subpath (broken);
  `docs/configuration.md` required file path. Both now consistently use absolute file path via
  `usage-coach setup`.

### Added
- `resolveTuiPath()` and `configureTui()` exports in CLI — testable, injected seams.
- `prepublishOnly` script gates publish on lint + typecheck + test.
- README rewritten with clear 3-step install guide + codexbar install instructions + troubleshooting.
- Setup now reports TUI config status (configured / exists / not-found / write-error).

## [0.13.1] - 2026-07-15

### Fixed
- **CRITICAL: opencode crashes on plugin load (named export bug).** opencode calls ALL named exports
  as plugin factory functions. `buildGapPrompt(undefined)` → `tasks.map()` → TypeError → TUI crash.
  Fixed: tsup `onSuccess` strips named exports from dist, leaving only `server` and `default`.
- **Dynamic quota window mapping.** `parseQuotaResponse()` now classifies windows by
  `windowMinutes`/`resetDescription` instead of positional slots. Handles 2-window plans
  (5h + monthly, no weekly). TUI conditionally hides `-1` windows.

## [0.13.0] - 2026-07-14

### Added
- **`usage-coach setup` CLI command** — auto-generates `harness.config.json`, detects codexbar,
  copies agent file. `--json` flag for machine-readable output.
- **ENOENT short-circuit** — `codexbarMissing` flag skips all codexbar spawns after first ENOENT,
  preventing repeated process spawn errors.

## [0.12.1] - 2026-07-13

### Fixed
- **web-search errors leaking into the TUI.** Replaced all 6 `console.error` calls with a file
  logger (`wsLog`) that writes to `~/.cache/opencode-usage-coach/web-search.log` instead of stderr.
- **GitHub Search API 256-character query limit exceeded.** Tier 1 appends `org:orgname` to the
  sanitized query, which could push the total length past GitHub's 256-char limit. Now truncates
  `cleanQuery` by the org qualifier length before composing the full query.
- Added ESLint `no-console: error` rule for `src/` — CI fails on any `console.*` usage. Prevents
  future stderr/stdout leaks into the TUI.
- Removed unused `readProjectEdges` / `readSharedEdges` helper functions from `domain.ts`.

## [0.12.0] - 2026-07-13

### Added
- **Domain DB mesh auto-formation.** `saveInvestigationResult` now auto-creates `related-to` edges
  between nodes that share 2+ keywords. Caps at 8 links per node to prevent hub explosion.
- **Cross-project shared knowledge layer.** Investigation results are written to
  `~/.cache/opencode-usage-coach/shared/` and shared across all projects. `readNodes`/`readEdges`
  merge both project-specific and shared layers.
- `evictSharedStale()` — GC function for the shared layer.
- `getSharedDir()` export — returns the shared directory path.

### Changed
- **`extractKeywords` improved.** Expanded stop-word list (~80 generic terms), reduced keyword cap
  from 16 to 8. Keeps only technical/discriminative terms. Fixes garbage sentence-blob node names.
- `saveInvestigationResult` writes to the shared layer (was: project layer).
- `touchNodes` / `evictStale` only modify the project layer — prevents shared nodes from being
  duplicated into project files (cross-layer contamination bug).

### Tests
- Added `test/domain-mesh.test.ts` — 9 tests (shared layer, auto-linking, layer isolation, keyword storage).
- 273 tests total, 0 failures.

## [0.11.0] - 2026-07-12

### Added
- **3-tier web search in `unknown_scan`.** The investigation phase now fetches authoritative
  references from the web before model gap analysis:
  - **Tier 1 — Official docs**: Static framework→docs URL mapping + org-scoped GitHub issue
    search (e.g., `org:cloudflare`). Activated when frameworks are detected from the codebase.
  - **Tier 2 — GitHub issues**: General GitHub Issues Search API (`/search/issues`), always runs.
  - **Tier 3 — GitHub code search**: `/search/code` (requires `GITHUB_TOKEN`/`GH_TOKEN`, auto-skipped if absent).
  - Results are injected into `buildGapPrompt` and displayed in the scan report.
  - No DuckDuckGo dependency — uses `fetch()` to GitHub REST API only.
  - 8s total timeout, sequential tier execution (avoids GitHub secondary rate limits).
  - Strictly additive: if all tiers fail, `unknown_scan` works exactly as before.

### Fixed
- **`mutateHarness` minimum timeout**: `Math.max(500, …)` → `Math.max(100, …)` so tests can
  verify sub-500ms timeout behavior.

## [0.10.2] - 2026-07-11

### Fixed
- **Parallel harness race condition.** When `generate_batch` runs tasks in parallel, each task's
  poller independently calls `updateSubSession` / `clearSubSession` to write progress to
  `harness.json`. The old read-modify-write pattern (`readHarness` → modify → `writeHarness`)
  was not atomic — concurrent pollers could read stale state and overwrite each other's writes,
  causing completed tasks' `subElapsed` to keep ticking (the "time flows together" bug).
  Added `mutateHarness()` — a per-session promise-chained queue that serializes mutations so
  they execute one-after-another, never interleaved.

## [0.10.1] - 2026-07-11

### Fixed
- **Server plugin not loading in opencode.** opencode requires a `.ts` entry point for file-based
  plugins — compiled `.js` files in `plugins/` are imported but the plugin function is never called.
  Added a thin `.ts` wrapper (`opencode-usage-coach.ts`) alongside the compiled `.js`.
- **`server` named export missing.** `PluginModule.server` is the expected export format per
  `@opencode-ai/plugin` types. Added `export { UsageCoachPlugin as server }` alongside `default`.
- **Silent init failure.** `UsageCoachPlugin` now logs `pipeLog` on entry and on catch, so failures
  are visible in `pipeline.log` (previously swallowed silently → `NOOP_HOOKS` returned with no trace).

## [0.10.0] - 2026-07-11

### Added
- **`coach_config` tool.** View and update harness model configuration at runtime without manually
  editing JSON. Call with no args to view current config; pass `generator` / `grader` / `lighterModel`
  / `provider` to update. Changes merge with existing config (partial updates don't erase other fields)
  and take effect immediately for new `generate` / `grade` calls.
- **`/coach-config` command.** Slash command for interactive config management. Type `/coach-config`
  in the TUI to view current models, then ask the AI to change any field.

### Changed
- `writeHarnessCfg()` helper: writes to the global config path
  (`~/.config/opencode-usage-coach/harness.config.json`) with merge semantics.
- `readHarnessCfg` and `writeHarnessCfg` exported for testing.

## [0.9.1] - 2026-07-11

### Fixed
- **CI pipeline failures.** Three root causes resolved:
  - `@types/node` missing from devDependencies — fresh `bun install` (as CI does) couldn't resolve
    `node:*` module imports or `process` references during `tsc --noEmit`. Added explicitly.
  - ESLint `no-undef` on `scripts/coverage-badge.mjs` — eslint flat config didn't cover `.mjs` files.
    Added `scripts/**/*.mjs` config block with Node.js globals.
  - ESLint `no-async-promise-executor` on `fetchQuotaWithRetry` — refactored from
    `new Promise(async ...)` to plain `async function`.
- **CI coverage badge push permission.** Default `GITHUB_TOKEN` lacked `contents: write`.
  Added `permissions: contents: write` to workflow.

## [0.9.0] - 2026-07-11

### Fixed
- **`coach(NaN)` silently returned GO.** `NaN >= threshold` is always `false` in JS, so invalid quota
  data (NaN usedPercent from malformed API responses) bypassed all STOP/THROTTLE thresholds and
  produced a GO decision. Added `Number.isNaN` guard → returns THROTTLE with 0 values.
- **`barFill(NaN)` / `barEmpty(NaN)` bypassed the `p <= 0` guard.** `NaN <= 0` is `false`, so NaN
  propagated through `Math.max/min` and `"█".repeat(NaN)` coerced to `""`, hiding the progress bar
  entirely. Added `!Number.isFinite(p)` check to both functions.
- **`providerToCodexbar("-openai")` returned `""`.** `"-openai".split("-")[0]` = `""`, silently losing
  the provider name. Now falls back to the full provider string when the first segment is empty.
- **`isHarnessVisible` treated `active=undefined` as visible.** Changed from `h.active === false` to
  `h.active !== true` — an incompletely initialized harness is now hidden.

### Added
- **`question` tool.** Two-phase interactive question gate: presents questions to the user, then stores
  answers. `checkScanGate` is now 3-stage: (1) scan not done → warning, (2) unresolved questions →
  prompt to ask them, (3) resolved → answers injected into generate prompt.
- **`parseQuotaResponse` exported as pure function.** Extracted from inline closure in
  `fetchQuotaWithRetry` — no longer depends on `spawnSync`. Enables direct unit testing.
- **`lastKnownQuota` cache.** Successful quota fetches are cached and used as fallback on transient
  failures, preventing the TUI from flickering to `-2` on a single network blip.
- **`fetchQuotaWithRetry`.** 3 attempts with 1s/2s exponential backoff before giving up.
- **Harness termination on missing generator.** `generate` / `generate_batch` now set `h.active=false`
  when no generator model is configured, instead of leaving the harness stuck in "generating" forever.
- **`taskQuotaPct` loading vs failed labels.** TUI shows `…` for loading (-1) and `retry` for failed
  (< -1), instead of always `0%`.
- **Wall-clock timeout for `runModel`.** `WALL_TIMEOUT_MS` (default 30 min, override via
  `UC_WALL_TIMEOUT_MIN`) aborts hung sub-sessions even if step counting fails.
- **`pollerDone` guard in `runModel`.** Prevents stale `setInterval` callbacks from writing to
  harness.json after the prompt has resolved or timed out. Fixes the "subElapsed 49000s" zombie poller
  bug where aborted generate calls left a poller running forever.

### Changed
- **`coach(null)` returns `weekly: -2`** (fetch failed), distinct from `-1` (still loading). This lets
  the TUI distinguish "retrying" from "first load" states.
- **254 tests** (up from 180). New test files:
  - `test/adversarial.test.ts` (74 tests): exception-path coverage — NaN, Infinity, null, undefined,
    empty strings, malformed JSON, corrupt state files, boundary conditions. Found 4 real bugs (fixed).
  - `test/tool-lifecycle.test.ts` (16 tests): integration — gate enforcement, state transitions,
    concurrency stress, stale detection.
  - `test/tui-render.test.ts` (76 tests): staleness thresholds, progress bars, task status rendering,
    visibility rules.
- **`src/tui-logic.ts`** extracted: pure rendering functions (computeStaleness, isHarnessVisible,
  computeTaskDisplay, barFill, barEmpty, taskQuotaPct, computeHarnessRender) separated from tui.tsx
  for testability.

## [0.8.5] - 2026-07-10

### Fixed
- **unknown_scan find output leaking to TUI.** `input.$` (BunShell) was used to run `find` for
  codebase profiling — its stdout leaked into the opencode TUI, flooding it with file listings
  (including `~/.zai/` log files). Switched to `spawnSync` (same pattern as the codexbar fix).
  Added `spawnSync` to imports.

## [0.8.4] - 2026-07-10

### Changed
- **README rewritten** (269 → 93 lines). Clean open-source style: badges (npm, license, coverage,
  Ko-fi, GitHub Sponsors), Features bullet list, Quick Start, links to docs/ for detail.
- **docs/ restructured**: Unknowns Matrix design docs (3 files) removed. README detail sections
  moved to `docs/architecture.md`, `docs/configuration.md`, `docs/troubleshooting.md`.

### Added
- `.github/FUNDING.yml` (Ko-fi: lhjnano, GitHub Sponsors: lhjnano).
- README badges: npm version, license, coverage (planned), Ko-fi, GitHub Sponsors.

## [0.8.3] - 2026-07-09

### Added
- **TUI staleness detection.** Abandoned harnesses (interrupted without `harness_done`) are
  detected via `updatedAt` + `STALE_MS` (5 min). Non-terminal tasks show `STALE` label.
  After `HIDE_MS` (30 min), the entire harness section is hidden. Prevents stale "generating"
  tasks from showing forever when a session is abandoned.
- **Completed harness hiding.** `h.active !== false` check added — `harness_done()` sets
  `active=false`, and the TUI now hides completed harnesses instead of leaving them visible.

## [0.8.2] - 2026-07-09

### Added
- **Diagnosis gate (enforcement, not advisory).** `harness_start` sets `scanRequired=true` in
  harness.json. `unknown_scan` sets `scanDone=true` + `scanSummary`. `generate`/`generate_batch`
  call `checkScanGate()` — if scan was required but not done, a `⚠ DIAGNOSIS GATE` warning is
  injected into the sub-session prompt. If scan was done, findings (`scanSummary`) are injected
  so the sub-session knows about blind spots without manual copying. Does NOT block (revisions
  and trivial tasks can skip), but forces conscious choice over forgetfulness.
- `buildScanSummary()`: compact summary of unknown unknowns + implicit knowledge + questions.
- `checkScanGate()`: returns `{ warning, summary }` based on harness.json scan flags.
- **Rules**: "Diagnose before acting" + "unknown_scan is mandatory" written to rules.md.
- **Agent definition**: step 2 changed from "PRE-FLIGHT (advisory)" to "DIAGNOSIS GATE (REQUIRED)".
  Added "Diagnose before acting" as first rule.
- **Design doc** (`docs/unknown-scan-design.md` §4): updated from advisory to enforced design.

### Changed
- `harness_start` return message: `⚠ DIAGNOSIS GATE — unknown_scan is REQUIRED` (was advisory).
- `HarnessJson` type: added `scanRequired?`, `scanDone?`, `scanSummary?` fields.
- `writeUnknownScan()`: now also sets `scanDone=true` and `scanSummary`.

## [0.8.1] - 2026-07-09

### Changed
- **generate_batch resilience.** `Promise.all` → `Promise.allSettled` (one rejection no longer
  kills the entire batch). Failed tasks are automatically retried sequentially (once). If retry
  also fails, `[usage-coach NEXT]` directs the orchestrator to fall back to sequential `generate()`.

## [0.8.0] - 2026-07-09

### Added
- **Unknowns Matrix tools** (3 tools implemented in `src/index.ts`):
  - `unknown_scan`: pre-flight gap analysis — scans codebase, queries domain graph, runs model-assisted
    gap analysis, stores findings to domain DB, returns structured report. 5-phase pipeline.
  - `reverse_interview`: stateful Q&A — generates priority-ranked questions, records answers,
    completes with summary. Graph-enhanced question prioritization via `queryDomainGraph`.
  - `impl_notes`: `<impl-notes>` XML extraction from generate output → `impl-notes.md` + domain DB
    nodes (confidence 0.5) + edge promotion. `IMPL_NOTE_INSTRUCTION` injected into all generate calls.
- **Domain graph functions** (`src/domain.ts`):
  - `traverseNeighborhood()`: multi-hop BFS (bidirectional, maxDepth, maxNodes cap, cycle-safe).
  - `queryDomainGraph()`: keyword-match seeds → BFS-expand neighbors. Drop-in superset of `queryDomain`.
  - `writeEdges()`: batch edge append (single syscall).
  - New Relation types: `related-to`, `includes`, `references`.
  - `distance?` field on DomainNode (transient, not persisted).
- **Helper functions**: `parseFileList`, `buildGapPrompt`, `parseGapAnalysis`, `formatReport`,
  `writeUnknownScan`, `extractKeywords`, `extractImplNotes`, `readImplNotes`, `readImplNotesByGraph`,
  `appendImplNotes`, `linkImplNoteToDomain`, `readInterview`, `writeInterview`, `completeInterview`.
- **Design docs**: `unknown-scan-design.md`, `reverse-interview-design.md`, `impl-notes-design.md`.

## [0.7.1] - 2026-07-09

### Added
- **Step limit enforcement.** `runModel` monitors sub-session assistant turns via a watchdog
  poller (every `UC_WATCHDOG_POLL_MS` = 3s). If turns exceed `UC_MAX_STEPS` (default 30), the
  session is aborted and the caller is told to split the task. Prevents runaway tasks from
  burning quota.
- **Sub-session observability.** Watchdog poller writes live progress (step count, elapsed time)
  to `harness.json` → TUI displays `step:N` and `Ns` per task. Warning color when elapsed > 300s.
- `updateSubSession()` / `clearSubSession()`: harness.json task fields for live TUI progress.

## [0.7.0] - 2026-07-09

### Added
- **Model-aware quota tracking.** `resolveAgent()` detects the session's model + provider from
  `client.session.get`. `isFreeModel()` short-circuits quota fetch for free models (provider
  `opencode` or model name contains `free`). `providerToCodexbar()` maps opencode provider IDs
  (e.g. `zai-coding-plan`) to codexbar provider names (e.g. `zai`).
- **Model change detection.** `modelChanged` flag bypasses TTL cache for immediate quota refresh
  when the session switches models.
- `tool.execute.before` now calls `resolveAgent` on ALL tools (not just harness tools), so the
  quota panel always reflects the current model.

### Changed
- **TUI display**: free model → `usage-coach [free] {model}` (one line). Paid model →
  `usage-coach [ok] {model}` + quota bars. Model name in `textMuted` color.
- **Agent gating removed**: quota panel always visible (was hidden for non-harness agents).
- **`active` check removed** from harness section (completed harnesses stay visible). *(Note:
  partially reverted in 0.8.3 — completed harnesses now hidden.)*
- `state.json`: now includes `model`, `provider`, `isFree`, `agent` fields.

## [0.6.2] - 2026-07-09

### Fixed
- Revert of v0.6.1 (broken state). Restores v0.6.0 behavior.

## [0.6.1] - 2026-07-09

### Changed
- *(Reverted in v0.6.2 — broken state.)*

## [0.6.0] - 2026-07-08

### Changed
- ladybugDB migration groundwork, docs reorganization. Consolidated design docs under `docs/`.

## [0.5.0] - 2026-07-08

### Added
- **Domain-DB worm (GC).** Domain nodes now track `lastAccessed`/`accessCount` (touched on
  every `queryDomain`); `evictStale` drops stale + caps size, run on each `session.idle`.
  Keeps the domain knowledge base from growing unbounded with stale/forgotten facts.
  Configurable via env:
  - `UC_WORM_MAX_AGE_DAYS` (default **180** ≈ 6 months) — drop nodes not accessed in N days
  - `UC_WORM_MAX_NODES` (default **100000**) — cap node count, evict oldest-accessed beyond it
- New domain helpers: `touchNodes`, `evictStale`, `writeNodes`. Tests for access tracking
  and time/size eviction.

## [0.4.0] - 2026-07-08

### Added
- **Agent-mode scoping.** Harness tools (`generate`, `generate_batch`, `grade`, `investigate`,
  `verify_diagnosis`, `generalize`, `record_failure`, `harness_start`, `task_update`,
  `harness_done`) and quota system-prompt coaching are now restricted to the
  `usage-coach-harness` agent mode. Other modes (build, general, custom agents) get **no** harness
  tools and **no** quota injection — they stay completely clean. Controlled by `UC_HARNESS_AGENT`
  (default `Usage-Coach-Harness`, case-insensitive, comma-separated for multiple modes).
- **ESLint** (flat config) + `lint` / `lint:fix` scripts. TypeScript + Solid.js rules.

### Fixed
- **`agents/usage-coach-harness.md` missing 5 tool permissions.** `generate_batch`,
  `investigate`, `verify_diagnosis`, `generalize`, `record_failure` were absent from the agent's
  `permission` allowlist — so even the harness mode couldn't use them. All 10 harness tools are
  now explicitly allowed in that mode (and only that mode).
- Lint cleanup: removed unused `DEBUG`/`HARNESS_FILE`/`TICON`/`short`, fixed
  `no-useless-assignment` initializers, simplified a Solid slot callback to a single return.

### Changed
- **`tool.execute.before`** now (1) resolves the session's agent via `client.session.get` and
  rejects non-harness modes, then (2) applies the STOP quota gate. General tools (read/edit/bash/
  grep/task) are never gated in any mode. Result: the `[opencode-usage-coach] QUOTA…` system-prompt
  line and harness tool availability no longer leak into other agent modes.

## [0.3.5] - 2026-07-07

### Fixed
- **Hard gate scoped to harness tools only.** STOP quota previously blocked ALL tools (read/edit/bash/grep) in ALL agent modes — now only blocks harness tools (generate/grade/investigate/etc.) that consume model quota. General tools work freely even at STOP.
- **Sub-session cleanup**: `session.remove` → `session.delete` (correct SDK method). Sub-sessions (uc-harness-sub) no longer pile up in `/session`.

### Added
- `session.summarize` called before sub-session delete — logs activity summary to coach.log for visibility.

### Changed
- TUI: monthly (mo) gauge removed — rarely hits limits, reduces clutter.

## [0.3.4] - 2026-07-07

### Added
- **Learning loop tools (Stages 1-4)**: `record_failure` (→ failures.ndjson), `investigate` (root-cause via generator), `verify_diagnosis` (verify via grader), `generalize` (→ rules.md). Stage 5 (reference: generate reads rules.md) landed in 0.3.3.
- **grade FAIL NEXT** now points to the learning loop when revisions are exhausted (record_failure → investigate → verify_diagnosis → generalize → failed).

### Fixed
- **TUI session isolation**: opencode TUI `ctx` does NOT carry `session_id` (only `theme`). The panel now reads the current session from `api.route.current.params.sessionID` and shows only that session's harness. Previously fell back to a broad scan → other sessions' harnesses leaked in.
- **TUI task title**: full title shown (was truncated to 12 chars with `…`).
- **TUI quota display**: shows `n/a` when quota data is unavailable (was showing -1%).
- **TUI task elapsed time**: shows seconds in current status (e.g. `gen 30s`).
- TUI: `appendFileSync` was missing from imports → all debug logging silently failed. Fixed.

## [0.3.3] - 2026-07-07

### Changed
- **runModel rewritten — polling removed.** Per SDK docs, `session.prompt()` blocks until the sub-session completes and returns the `AssistantMessage` directly. Previous versions polled `session.messages()` (because we wrongly assumed prompt returned immediately), which caused duplicate waiting and frequent `Tool execution aborted`. Now runModel just reads the response parts — simpler, faster, abort-resistant.
- `generate` now prepends accumulated rules (`rules.md`) to the prompt — Stage 5 of the learning loop. Empty at first; grows as failures are analyzed.

### Added
- Learning loop design (`learning-loop-design.md`) — 5 stages: Record → Investigate → Verify → Generalize → Reference. Plus a domain knowledge base extension (declarative learning, connected/graph storage, structure TBD).
- `readRules()` / `rulesFile()` / `failuresFile()` helpers (Stage 5 reference + Stage 1 record plumbing).
- `task_update` records `startedAt`; TUI shows elapsed time per task (e.g. `gen 30s`).
- TUI session isolation: panel shows the **current session's** harness only (no cross-session leakage).
- TUI task quota now reads from coaching `state` (was always 0% — `h.quotas` was never populated).
- README: "generate aborted" troubleshooting (platform tool timeout), updated multi-session section.
- ROADMAP P3 expanded to "Accumulated judgment" — procedural (rules.md) + declarative (domain DB).

## [0.3.2] - 2026-07-06

### Added
- **Deterministic harness loop via NEXT directives.** `harness_start`, `generate`, and `grade` each append a `[usage-coach NEXT]` line telling the agent exactly what to call next. The agent follows NEXT instead of improvising the sequence — closer to a deterministic state machine (Agent-Factory-Coordinator style).
- **harness_start distinguishes INDEPENDENT (parallel via `generate_batch`) vs DEPENDENT (sequential) tasks** — parallel was accidentally dropped when the deterministic sequence was introduced; now restored as PATH A.
- README: "Prompting the harness" section (triggering, independent vs dependent, NEXT directives, quota-aware).

### Changed
- `generate` return value appends `[usage-coach NEXT] call task_update(grading) + grade`.
- `grade` return value appends NEXT based on verdict (PASS→completed, FAIL→revise/failed).

## [0.3.1] - 2026-07-06

### Added
- **P1: quota-aware harness tools.** `generate` and `generate_batch` now read the live quota decision and adjust automatically — no agent judgment needed for model selection:
  - **GO** → strong generator, `generate_batch` runs all tasks in parallel.
  - **THROTTLE** → auto-switch to `lighterModel` (if configured), `generate_batch` caps concurrency at 2.
  - **STOP** → `generate_batch` refuses and directs the agent to halt the loop.
- `agents/usage-coach-harness.md`: quota-aware loop strategy guidance (agent picks task size/parallelism, tools pick the model).

### Changed
- `.gitignore`: also exclude `roadmap-audit.md` and `competitor-analysis.md` (strategy docs, like ROADMAP.md).

## [0.3.0] - 2026-07-06

### Fixed
- **Harness loop now works end-to-end.** Root cause: `session.status` does not track sub-sessions (returns the main session's state), so `runModel` never detected completion → infinite poll → timeout. Switched to **messages-based polling** — watch for the assistant reply text directly.
- `runModel` session id extraction: `data.info.id` → `data.id` fallback (the response has no `info` wrapper).
- TUI harness panel: added fallback to most-recent active harness when `ctx.session_id` is empty/mismatched (was showing nothing in multi-session).

### Added
- `runModel` returns diagnostic strings (`ERROR: ...`) on failure instead of `null` — no longer need `UC_DEBUG` to see why a sub-session failed.
- Always-on file logging (`coach.log`) — no longer gated on `UC_DEBUG=1`.
- `grade` tool normalizes the verdict: enforces `PASS`/`FAIL` on the first line even if the grader model doesn't follow the format.
- README: Troubleshooting section (TUI / model selection / parallel execution / multi-session), harness trigger docs, provider-agnostic examples.
- `agents/usage-coach-harness.md`: clarified `generate_batch`, file verification after generate, error handling for TIMEOUT/ERROR.

### Removed
- Stale `taskTimeoutMs` / `maxRevisions` / `parallel` config fields and `UC_TASK_TIMEOUT_MS` / `UC_MAX_REVISIONS` env vars (were documented but never read by code).

## [0.2.5] - 2026-07-06

### Fixed
- `runModel` early exit on undefined status — loop now breaks only on explicit idle/completed/error.
- TUI harness path mismatch (session-scoped harness discovery).
- Normalize grader verdict to strict `PASS`/`FAIL`.

### Added
- `runModel` observability logging (`UC_DEBUG=1`).
- README Troubleshooting section, harness trigger docs, provider-agnostic examples.
- Agent guidance for `generate_batch`, file verification, and error handling.

## [0.2.4] - 2026-07-05

### Changed
- Provider-agnostic config: `provider`/`lighter`/`generator`/`grader` are config-driven (removed z.ai model hardcoding).

### Removed
- Dead config (`taskTimeoutMs`, `maxRevisions`, `UC_TASK_TIMEOUT_MS`, `UC_MAX_REVISIONS`).
- Killed prototypes (`reference/`) and stale tarball.
- `PLAN.md` (absorbed into README + ROADMAP).

## [0.2.3] - 2026-07-05

### Fixed
- `runModel` now waits for the agent loop — polls `session.status` until idle before reading the final assistant message. (`session.prompt` returns only the first response; tool-use loops continue server-side, so file writes now complete.)

## [0.19.1] - 2026-10-20

### Fixed
- **TUI panel ported to the OpenCode V2 terminal.** The V1 `{ tui }` plugin
  (api.slots.register sidebar_footer) does not load in the V2 terminal client —
  the usage panel silently disappeared after the host upgraded to v2.x.
  `tui.tsx` is now a V2 CLI plugin (`Plugin.define` from `@opencode/plugin/tui`,
  `context.ui.slot({ append: "sidebar.footer" })`, keymap-layer Alt+H toggle,
  router-probed per-session harness lookup). Rendering JSX and `tui-logic.ts`
  are reused unchanged; theme tokens are resolved defensively across the V1
  flat-record and V2 semantic-token shapes (unstyled fallback keeps the panel
  readable). `@opencode/plugin/tui` added to the TUI externals.

## [0.19.2] - 2026-10-20

### Fixed
- **TUI panel visibility under the OpenCode V2 terminal.** The plugin now also
  registers a compact one-line variant on the `home.footer.status` bottom
  status bar (always visible, even when `session.sidebar: auto` collapses the
  sidebar), alongside the full `sidebar.footer` panel. First-render and slot
  registration markers land in `tui-loaded.txt` so load vs render failures are
  distinguishable from the log alone.

### Changed
- **Plugin installation layout**: the V2 host discovers server+TUI entrypoints
  as a directory (`<global-config>/plugins/opencode-usage-coach/{index,tui}.js`),
  replacing the flat single-file bundle. cli.json no longer needs a plugins
  entry — the terminal loads the TUI entrypoint from the server's active
  plugin list.

## [0.19.3] - 2026-11-24

### Added
- **UC-3 quota freshness guard** — a codexbar payload whose `updatedAt` is older
  than `UC_QUOTA_STALE_MIN` (default 30, `0` disables) can no longer issue a hard
  STOP: the verdict is downgraded to THROTTLE with a `[STALE payload — age Nm]`
  marker. Directly prevents the 2026-09-30 incident class (stale weekly=100% on
  an unlimited plan hard-blocking the harness). `parseQuotaResponse` now captures
  the payload's `updatedAt`.
- **UC-2 step-limit elapsed logging** — `STEP LIMIT exceeded` log lines now
  include the sub-session's elapsed seconds, unblocking the bottleneck-ladder
  unit-cost measurement for the #2 ceiling (282 events, cost unmeasured).

Both changes originate from the performance-analysis ledger (사실 33~36 ·
기각 11~13 · 사다리 opencode-usage-coach-하니스루프.csv · UC-2/UC-3 in
[작업] 후보 리스트).

## [0.19.4] - 2026-11-24

### Added
- **UC-1 hang-signature instrument** — WALL-CLOCK and STALLED abort log lines now
  carry `WALLDUMP[n=.. asst=.. textMsgs=k/N last=assistant[reasoningx2(1.4kB)] tsAge=..s]`:
  the poller's last view of the message stream, capturing whether it ever produced
  a non-empty TEXT part. This is the missing evidence channel for redefining the
  stall signature (사실 34 · 기각 11 — the current progress rule sees reasoning-only
  streams as progress). Bounded one-liner; malformed messages degrade to sig-err.

### Analysis
- UC-4 closed (확정): wall-clock hang rate degrades monotonically across glm
  generations (5.1 3.1% → 5.2 5.5% → 5.3 7.1%; 5.4 preliminary 35.7% at n=14);
  free-tier is bimodal (mimo 0.5% vs x-preview 25%). September's absolute spike
  (74) = 5.3/flash volume surge compounded by the rate increase. 사실 37.

## [0.19.5] - 2026-11-24

### Fixed
- **V2 message-shape blindness (사실 38) — the root cause of STALLED=0.** The
  watchdog probed only `role`/`parts`/`ts`, but the V2 session context returns
  `{type, content, time:{created}}`: step counts read 0, timestamps read none,
  and the per-poll `lastTs = now()` fallback made "progress" always true — so
  stall detection could structurally never fire and only the 30-minute wall cut
  hangs. Now: dual-shape probes everywhere, `messages()` normalizes V2 items to
  the canonical shape, and a missing ts no longer refreshes the stall baseline.
  Regression test: a frozen V2 stream with UC_STALL_MIN=1 now takes the STALLED
  branch (~60s) with a meaningful WALLDUMP — impossible before this fix.
- WALLDUMP (`summarizeMsgs`) reads the V2 shape (`type`/`content`/`time.created`).

### Analysis
- UC-1 first verdict (부분 확정): "no text part" cannot identify hangs — the
  context endpoint does not stream part content live, so healthy long
  generations look identical mid-flight (verified by completing the same task
  and diffing the transcript: 39kB reasoning materialized only at the end).
  Observable progress = item-count changes (per completed turn); single-turn
  marathons remain a blind spot (next: event-stream/log-endpoint micro-signals).

## [0.19.6] - 2026-11-24

### Added
- **UC-6 file-mtime progress signal (사실 40)** — when a task declares its
  output files (`generate.files`, new optional; `generate_batch` tasks already
  declare `files`), the watchdog treats max-mtime changes on those files as
  live progress: each change resets the stall baseline, so a healthy marathon
  single-turn generation that keeps writing files survives past UC_STALL_MIN
  instead of being aborted as a stall. This closes the observation gap proven
  by the channel probe: during a marathon turn NO API channel moves (context
  items, /log seq all frozen) — side effects are the only live signal.
  Progress resets are logged (`UC-6 file progress` lines). Undeclared-file
  tasks remain covered by the transcript-based stall only.

## [0.19.7] - 2026-12-18

### Added
- **`command` grade-check type — semantic-level deterministic grading.**
  `{type:"command", run:"npm test --silent", expectExit?, timeoutMs?, stdoutPattern?, stdoutAbsent?, cwd?}`
  executes a real local shell command (bash, cwd rooted at the task dir) and
  judges by exit code + stdout regexes — the verdict contract ("tests actually
  pass", "lint actually clean") that grep-level checks could not express.
  Absorbs the lasting value of the ECC coexistence study (its run-tests/
  lint-check tools) with no ECC dependency: the command IS the check.
  Timeouts capped at 120s; FAIL details carry an output tail for diagnosis.
- **`UC_COACH_AGENTS` — quota coaching injection audience.** Comma-separated
  agent names (e.g. "build,reviewer") that also receive GO/THROTTLE/STOP
  coaching lines; harness agents remain always-on. TOOL GATING stays
  harness-only by design — local/inspection tools are never quota-blocked.

### Analysis
- ECC coexistence study recorded: official ECC v2.2.3 is rejected by the V2
  host (loose-function export, schema error reproduced); the community V2 port
  coexists cleanly (24 tools, 7 hooks, zero conflicts, quota panel tracks ECC
  activity live). ECC removed after the study — its value lives on in the
  command check above.
