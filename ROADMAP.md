# TSX-Scope Roadmap

**Version:** 2.0 (Roadmap Reconciliation Audit)
**Status:** Active — test runner is production-usable; impact engine is an audit-only foundation
**Baseline:** branch `arena/5c6f8983-tsx-scope`, commit `38c6a33` (merge of PR #8)
**Audited:** 2026-12-03 — every item verified against the source, not against documentation

> This roadmap was rebuilt from a full audit of the codebase. The prior planning
> artifacts (`docs/design-specification.md` §111 phases and `docs/implementation-gaps.md`)
> were used as input but treated as claims to be verified, not as truth. Statuses below
> reflect the actual implementation. Items marked **OBSOLETE** were removed; items marked
> **BLOCKED** cannot proceed until a named prerequisite lands.

## How to read this roadmap

Statuses (applied per item, not per phase):

| Status | Meaning |
| --- | --- |
| **IMPLEMENTED** | Code exists and the behavior is present in the source. |
| **TESTED** | IMPLEMENTED plus automated tests exercise the behavior. |
| **VERIFIED** | TESTED plus end-to-end evidence (smoke run, package gate, or external trial) confirms it works in a real invocation. |
| **PARTIAL** | Some of the required behavior exists; the rest does not. |
| **PLANNED** | Required but not started. |
| **BLOCKED** | Cannot start until a named prerequisite is complete. |
| **OBSOLETE** | Should not be done; removed from the roadmap. |

Every phase lists a **Definition of Done** so "complete" is unambiguous.

## Verification evidence (as of this audit)

- `npm run build` — passes (`tsc` + loader copy).
- `npm test` — **171 tests pass**, 0 fail.
- `npm run verify:package` — passes: packed artifact installs into a clean consumer, the `tsx-scope` executable runs, the public API and type declarations compile, and both a direct and an adapter-bridged suite execute with verified registration counts.
- End-to-end smoke run (this audit): `run --all`, `affected --base`, `check`, `--dry-run`, `--print`, `--files`, `--save-log`, `serial` all behave as documented; exit codes 0/1/2/3/5/64 confirmed.
- HTML report confirmed self-contained (embedded JSON, no external resources).

## Current state in one paragraph

The **Test Runner (System A)** is complete and verified: deterministic execution, nested
groups, all four lifecycle hooks, timeouts with an independently configurable hard suite
timeout, per-suite process isolation, parallel workers with fail-fast, assertions, matchers,
spies, call recorders, global stubs, fake timers, catalog discovery and validation, runtime
manifest and registration verification, and a trusted adapter bridge for foreign test APIs.
The **Reporting Engine** produces terminal, JSON, and self-contained interactive HTML
reports from one structured event stream, with a log index, run history, and cache. The
**Impact Engine (System B)** is an **audit-only foundation**: it discovers Git changes,
resolves dependencies statically, collects evidence and uncertainty, and computes
confidence, but it **always selects every candidate suite** and **measured analysis
completeness is hard-coded to 0**. Safe affected-suite narrowing — the feature that would
make TSX-Scope an "intelligent affected-test runner" rather than a conservative one — is
not implemented and is explicitly gated until validated against full runs.

---

## Phase 0 — Correctness and Foundation Fixes (P0)

Dependencies: none. These are bugs in already-shipped behavior. They should land first
because they affect every downstream feature and several are cheap.

| # | Item | Status | Evidence / Done means |
| --- | --- | --- | --- |
| 0.1 | **Fix `cache` config key rejection (GAP-01).** The README documents `cache: { enabled, directory }` and the parser reads `cache.enabled`/`cache.directory`, but the top-level key check rejects `cache`, so any config using it fails with exit 2. Either add `cache` to the top-level allowed keys or remove it from the README. | **IMPLEMENTED** | Done = a config with `cache` parses, the values are honored, and a regression test covers it. **Progress (`4ba25d5`):** `cache` is accepted as a top-level key and `tests/config.test.ts` checks the parsed values. Not yet covered by a test: that `cache.directory` is used at runtime. |
| 0.2 | **Capture expected/received on assertion failures (GAP-02, §76).** Matchers use `assert.ok` with generic messages and `serialize()` keeps only name/message/stack, so failure events lack expected/received values. | **PARTIAL** | Done = failed test events carry `expected` and `received`; terminal, JSON, and HTML show them; tests assert their presence. **Progress (`4ba25d5`):** failure events carry `expected` and `received` (`tests/failure-details.test.ts`). Terminal output does not render them yet; the JSON and HTML event payloads do. |
| 0.3 | **Fix hung-test double reporting (GAP-03).** On suite hard timeout the CLI emits both a `test-fail` row and a separate `timeout` row for the same test; the terminal shows both and the timeout row omits the error text. | **PARTIAL** | Done = a timed-out test appears once, with its error, in terminal/JSON/HTML; a test asserts the single-row behavior. **Progress (`4ba25d5`):** terminal results show the timed-out test once, with its failure reason. JSON and HTML still record both the `test-fail` and `timeout` events. |
| 0.4 | **Resolve the documentation baseline inconsistency.** `docs/implementation-gaps.md` cites baseline commit `2400e1c`, which does not exist in this repository; `main` has advanced to `8e39046` (PR #9). Update the gaps doc baseline and reconcile it with this roadmap so the two do not diverge. | **PLANNED** | Done = `implementation-gaps.md` references a real commit and its items map to roadmap items. **Audit note:** this premise does not hold. `2400e1c` exists in history (base of PR #7), so the gaps doc baseline is accurate for that commit. The real drift is that `main` has moved on; re-scope this item. |

**Phase 0 Definition of Done:** all three P0 bugs fixed and regression-tested; the
documentation baseline is accurate; `npm test` and `npm run verify:package` still pass.

---

## Phase 1 — Event Model and CLI Parity (P1)

Dependencies: Phase 0 (bug fixes should not be mixed into feature work).

The design spec (§46–§49, §41–§42) defines a structured event model and a CLI surface
that the implementation only partially meets. These items close the gap between the
specified contract and what the CLI actually accepts and emits.

| # | Item | Status | Evidence / Done means |
| --- | --- | --- | --- |
| 1.1 | **Emit `suite-discovered` event (GAP-04, §47).** Currently never emitted. | **TESTED** | Done = the event is emitted during discovery and appears in JSON/HTML event streams. **Progress (`718050c`):** `suite-discovered` is emitted per candidate with its discovery source; `tests/events.test.ts` runs the built CLI and checks it in JSON. |
| 1.2 | **Emit `warning` event (GAP-05, §47).** Warnings are stored only in `report.warnings`; the event type is never emitted. | **TESTED** | Done = warnings flow through the event bus as `warning` events and are represented consistently. **Progress (`718050c`):** every recorded warning is also emitted as a `warning` event, in report order (`tests/events.test.ts`). |
| 1.3 | **Add DEBUG level and DEBUG section (GAP-06, §46/§49/§57/§73).** The event bus defines INFO/SUCCESS/WARNING/ERROR only; there is no DEBUG level or dedicated DEBUG terminal section. | **PARTIAL** | Done = DEBUG level exists, debug-only events are gated behind `--debug`, and a DEBUG section appears only in debug output. **Progress (`a9f43ba`):** DEBUG level, debug events and the `--debug` terminal section are in (`tests/debug.test.ts`). Not yet done: debug events are recorded in every run's JSON and HTML rather than only with `--debug`, so the gating in this item's definition of done is not met. |
| 1.4 | **Add standalone `audit` command (GAP-07, §3/§41).** Only `affected --audit` exists; `audit` is rejected as a usage error (exit 64, confirmed). | **PLANNED** | Done = `tsx-scope audit` runs the audit pipeline and produces the same structured output as `affected --audit`. |
| 1.5 | **Add `--quiet`, `--verbose`, `--debug` (GAP-08, §42/§57).** All three are rejected as unknown options (exit 64, confirmed). `--quiet` must retain failures, important warnings, and the final result; `--verbose` adds resolver/coverage/evidence/cache/process detail; `--debug` adds the DEBUG section. | **PARTIAL** | Done = all three flags are accepted and change output as specified; snapshot tests pin each mode. **Progress (`a9f43ba`):** `--debug` is accepted and changes terminal output. `--quiet` and `--verbose` are still rejected. |
| 1.6 | **Make `--no-color` meaningful or remove it (GAP-09, §42).** It is accepted but terminal output has no color at all, so it currently does nothing. | **PLANNED** (confirmed: no ANSI handling in `terminal-reporter.ts`) | Done = either color is implemented with a real `--no-color` toggle, or the flag is removed from the allowed set and the docs. |

**Phase 1 Definition of Done:** every event type in §47 is emitted where applicable;
every CLI option in §42 is accepted and has the specified effect; output-mode snapshot
tests exist for quiet/verbose/debug.

---

## Phase 2 — Terminal Reporter Fidelity (P1)

Dependencies: Phase 1 (the DEBUG section and event model feed this).

The terminal reporter is the sole owner of human-readable output (§49–§58), but several
specified formats are not implemented.

| # | Item | Status | Evidence / Done means |
| --- | --- | --- | --- |
| 2.1 | **SUMMARY Passed/Failed/Skipped/Duration lines (GAP-10, §53).** Currently only Run ID, Command, Suites, and Tests appear; pass/fail/skip/duration show only in the final RESULT line. | **PLANNED** (confirmed in `terminal-reporter.ts` and snapshots) | Done = SUMMARY shows all six fields per §53. |
| 2.2 | **CONFIDENCE column in the selection table (GAP-11, §54).** Rows show status, suite, and reasons only. | **PLANNED** | Done = selection rows show confidence level and percentage. |
| 2.3 | **DURATION column in the results table (GAP-12, §54).** Test result rows omit duration. | **PLANNED** | Done = each test row shows its duration. |
| 2.4 | **Use the canonical bracketed statuses (GAP-13, §51).** `[RUN]`, `[WAIT]`, `[BLOCKED]`, `[EXPAND]` are defined but never used. | **PLANNED** | Done = all nine canonical statuses are used consistently where applicable. |
| 2.5 | **TYPE / LOCATION / MESSAGE error columns (GAP-14, §54).** The errors section prints `[FAIL] CODE path message` lines instead. | **PLANNED** | Done = errors render in the specified column format. |
| 2.6 | **Duration in the final RESULT line (GAP-15, §58).** The RESULT line omits duration. | **PLANNED** | Done = RESULT ends with the run duration. |

**Phase 2 Definition of Done:** terminal output matches §52–§58 section order and table
formats; the existing terminal snapshots are updated and reviewed; new snapshots cover
each new column.

---

## Phase 3 — Configuration Completeness (P1)

Dependencies: Phase 0.0 (the config parser is the shared surface).

| # | Item | Status | Evidence / Done means |
| --- | --- | --- | --- |
| 3.1 | **Support `source.roots` (GAP-16, §38).** Rejected by the parser (confirmed). | **PLANNED** | Done = `source.roots` is parsed and constrains source-scope analysis; tests cover it. |
| 3.2 | **Support `resolver.extensions` (GAP-16, §38).** Rejected (confirmed). | **PLANNED** | Done = the extension list is honored during resolution; tests cover it. |
| 3.3 | **Support `selection.aggressiveness` and `selection.fallback` (GAP-16/§38, also GAP-19).** Rejected (confirmed); the aggressiveness levels (HIGH/MEDIUM/LOW/UNKNOWN) and fallback policy are not implemented. | **PLANNED** — note this is also a P2 selection feature; the config plumbing belongs here, the behavior in Phase 4 | Done = the keys parse and are validated; the semantics land with Phase 4.4. |
| 3.4 | **Support `logging.filename` and `logging.include` (GAP-16, §93).** Rejected (confirmed). | **PLANNED** | Done = filename templating and the `include` flags are honored; tests cover them. |

**Phase 3 Definition of Done:** every key in the §38/§93 config examples parses, is
validated, and is documented in the README; the README's "rest of the proposed
configuration is not implemented yet" caveat is narrowed to what is genuinely still pending.

---

## Phase 4 — Impact Engine Depth (P2) — the critical path

Dependencies: Phase 3 (config), and the validation prerequisites below. This is the
phase that converts the impact engine from an audit-only foundation into a safe
affected-test selector. **It is the project's critical path and its highest risk.**

> **Explicit warning:** safe narrowing must not be enabled until it is validated against
> full runs across supported repositories. The current design deliberately fails closed
> (selects all candidates). Enabling narrowing prematurely would violate the project's
> core safety principle (§2.1: prefer running too many tests rather than too few).

| # | Item | Status | Evidence / Done means |
| --- | --- | --- | --- |
| 4.1 | **Reverse dependency graph (GAP-22, §24/§111 #17).** Analysis traverses forward from each suite; there is no reverse index from changed files to dependents. This is a prerequisite for efficient and correct narrowing. | **PLANNED** | Done = a reverse index maps each file to the suites/files that reach it; tests assert correct reverse lookups including cycles. |
| 4.2 | **Measured analysis completeness (GAP-21, §30/§111 #23).** The measured baseline is hard-coded to 0, so the completeness ceiling can never be reached and narrowing can never be justified. | **PLANNED** — depends on 4.1 and a defined completeness metric | Done = completeness is computed from observed vs. expected graph coverage, is non-zero on a complete graph, and feeds the confidence model. |
| 4.3 | **Subsystem rules (GAP-17, §26.5/§111 #19).** No `SUBSYSTEM` config and no `SUBSYSTEM_MATCH` evidence (score 75). | **PLANNED** — depends on Phase 3 config | Done = subsystem rules are configurable, match changed paths, and produce `SUBSYSTEM_MATCH` evidence with the specified score. |
| 4.4 | **Mandatory suites and selection aggressiveness (GAP-18/GAP-19, §26.6/§33).** No `MANDATORY` config/evidence (score 100); the HIGH/MEDIUM/LOW/UNKNOWN aggressiveness levels and fallback policy are unimplemented. | **PLANNED** — depends on Phase 3 config and 4.3 | Done = mandatory suites always run; aggressiveness levels select per §33; fallback policy is honored and visible in reports. |
| 4.5 | **Safe affected-suite narrowing (GAP-20, §27/§36/§111 #20/#23).** The centerpiece. Currently selection always falls back to all candidates; the narrowing gate is audit-only and disabled. | **BLOCKED** — prerequisites: 4.1 (reverse graph), 4.2 (measured completeness), 4.3, 4.4, and validation against full runs across supported repositories | Done = narrowing is enabled behind a validated gate; a full-run comparison across representative repositories shows no false negatives; reports make fallback/narrowing decisions explicit and explainable. |

**Phase 4 Definition of Done:** narrowing is safe (validated, not assumed), measurable
(completeness is real), and explainable (every selection carries evidence and a visible
fallback decision). Until 4.5 completes, TSX-Scope remains a conservative affected
runner and must continue to select all candidates.

**Critical path:** 4.1 → 4.2 → (4.3, 4.4) → validation → 4.5. Items 4.3 and 4.4 can
proceed in parallel with 4.1/4.2 once their config plumbing (Phase 3) lands.

---

## Phase 5 — HTML Viewer Completion (P3)

Dependencies: Phase 1 (DEBUG filtering), Phase 4 (confidence/selection data to visualize).

The viewer is functional (search, filters, collapsible hierarchy, keyboard navigation,
fragment links, pagination, run history) but several specified features are absent.

| # | Item | Status | Evidence / Done means |
| --- | --- | --- | --- |
| 5.1 | **Theme switching (GAP-23, §87).** Dark is hard-coded; the only light theme is an OS `prefers-color-scheme` media query. No System/Dark/Light control. | **PLANNED** | Done = a System/Dark/Light control exists, defaults to System, and state is persisted per §84. |
| 5.2 | **Confidence visualization (GAP-24, §79).** Confidence is text-only today. | **PLANNED** — depends on Phase 4 confidence data | Done = impact confidence and analysis completeness are visually represented, with the numeric value always present as text and no color-only encoding. |
| 5.3 | **Suite navigation across sections (GAP-25, §74).** Selecting a suite does not navigate/filter across Summary, Changes, Analysis, Selection, Suites, Warnings, Errors, Result. | **PLANNED** | Done = a suite selector filters/navigates the main report across the listed sections. |
| 5.4 | **Global expansion controls (GAP-26, §69).** Expand All/Collapse All/Failures Only exist; the optional Expand Failures, Expand Warnings, Expand Selected do not. | **PLANNED** | Done = the three optional controls are implemented. |
| 5.5 | **Virtualized rendering and indexed search (GAP-27, §88).** Rendering is paginated (50 rows/page) and search is a linear scan. | **PLANNED** | Done = large event sets render without creating all nodes at once; search is indexed; a large-run test confirms acceptable behavior. |
| 5.6 | **Chip filter layout (GAP-28, §64).** Filters use dropdowns, not the specified chip layout. | **PLANNED** | Done = status/level/category filters render as chips per §64. |
| 5.7 | **Performance metrics in verbose output (GAP-29, §100).** Depends on `--verbose` (Phase 1.5). | **PLANNED** — depends on 1.5 | Done = verbose reports include timing/throughput metrics for catalog, parsing, resolution, Git, and rendering. |

**Phase 5 Definition of Done:** the viewer meets §64–§88; `tests/html-viewer.test.ts`
covers each new control; a large-event-set test exercises virtualization and indexed search.

---

## Phase 6 — Cross-Run Comparison and Release (P3)

Dependencies: Phase 5 (viewer) for comparison UI.

| # | Item | Status | Evidence / Done means |
| --- | --- | --- | --- |
| 6.1 | **Cross-run comparison / diffing (GAP-30).** Run history lists and links saved runs but does not diff them; there is no standalone history command. | **PLANNED** | Done = saved runs can be compared (diff of results/selection/confidence) either in a new history view or a dedicated command. |
| 6.2 | **Registry publication (GAP-31, §111 #45).** The `verify:package` gate is prepared and verified; actual registry publication requires owner credentials and is an operational step, not code. | **PLANNED** (operational) | Done = a published `0.1.0` (or chosen version) is on the registry and `npm install tsx-scope` works for consumers. |

**Phase 6 Definition of Done:** published package installs and runs for consumers;
cross-run comparison is available and tested.

---

## What is already complete (no further work required)

These are **VERIFIED** and should not be re-planned:

- **Test API** (`test`, `group`, `skip`, `beforeAll`, `afterAll`, `beforeEach`, `afterEach`, `finish`, `report`, `reset`) — §8, §9.
- **Assertions and matchers** (`objectContaining`, `arrayContaining`, `stringContaining`, `assertMatches` and the negative/close/property variants) — §12. (Failure value capture is a separate P0 gap, Phase 0.2, not a missing matcher.)
- **Spies and call recorders** (`CallRecorder`, `callRecorder`, `spyFunction`, `spyOn`, `SpyFunction`, `SpiedFunction`, call assertions) — §13, §111 #3.
- **Global stubbing** (`stubGlobal`, `unstubAllGlobals`, descriptor preservation, restoration on failure) — §14.
- **Fake timers** (`useFakeTimers`, `advanceTimersByTime`, `runAllTimers`, `clearAllTimers`, `getTimerCount`, handle `refresh`) — §15.
- **Timeouts and process isolation** — per-test/hook timeout, independently configurable hard suite timeout (`--suite-timeout`, `execution.suiteTimeout`), per-suite child process, crash detection — §10, §11.
- **Suite manifests, JSDoc metadata, catalog discovery and validation** — §16–§19, including duplicate/orphan/header-mismatch detection and full-suite manifest validation.
- **Git change analysis** — working-tree and base comparison, rename/copy detection, submodule gitlink inventory, assume-unchanged/skip-worktree flag detection, unmerged-entry detection — §20.
- **Path normalization** (POSIX, repo-relative) — §21.
- **Static dependency analysis** — AST import/require extraction, TypeScript path mappings, workspace packages (npm/Yarn/pnpm), package exports, dynamic-import uncertainty — §22, §23.
- **Explicit coverage** — exact and glob matching, evidence retention — §25.
- **Forward dependency traversal and evidence collection** — `SUITE_CHANGED`, `DIRECT_TEST_IMPORT`, `TRANSITIVE_TEST_IMPORT`, `EXACT/GLOB_COVERAGE_MATCH`, `PRODUCTION_DEPENDENCY` — §26.1–§26.4.
- **Confidence model** — impact confidence (strongest evidence), uncertainty ceilings, repository-wide completeness (min, not averaged) — §27–§32.
- **SelectionResult structure** — §34 (with `fallback` always true in the current implementation).
- **Uncertainty model** — explicit codes, never silently dropped — §35.
- **Safe fallback** — always selects all candidates, fallback explicitly visible — §36 (the narrowing that would reduce this is Phase 4.5).
- **Audit mode** (as `affected --audit`) — §37, §41.
- **Structured events and single reporting pipeline** — §46–§48 (event model gaps are Phase 1, not structural).
- **Terminal, JSON, and HTML reporters** — §59–§63, §89–§92 (format fidelity gaps are Phase 2 and 5).
- **HTML viewer core** — collapsible hierarchy, search, filters, failure navigation, fragment links, keyboard shortcuts, ARIA state, localStorage state, pagination — §66–§86.
- **Run identifiers, save-log, log index, run history** — §43–§45, §94–§96, including concurrent-writer serialization and malformed-index recovery.
- **Cache** — content-addressed syntax extraction, best-effort, never affects verification — §97.
- **Parallelism and fail-fast** — §98, §99.
- **Exit codes** — §102 (0/1/2/3/4/5/64 all wired).
- **Repository independence** — no Forge/Selrun references; aliases resolved only from tsconfig/workspaces — §103, §104, §111 #44.
- **Trusted adapter bridge** — `execution.aliases` with runtime manifest and registration verification — README "Trusted execution aliases".
- **Snapshot and viewer tests** — §107, §108, §111 #41, #42.
- **Publish gate** — `verify:package` — §111 #45 (prepared and verified).

## Explicitly out of scope

Per §4 (Non-Goals) and the audit, the following should **remain out of scope** and are
not roadmap items:

- Being a replacement for Jest, Vitest, Playwright, Cypress, or any browser/GPU/game-engine test framework.
- A build system, deployment system, package manager, or CI provider.
- A replacement for Git.
- A security sandbox for untrusted test code (test code is trusted by design, §101).
- Forge-Engine-specific architecture, aliases, directories, or suite names (§103, §104).
- The `fa-icon-studio` artifact present on `main` (PR #9) — unrelated to TSX-Scope; not carried into this roadmap.

## Key risks and technical debt

1. **Narrowing is the project's core value proposition and is not implemented.** Until
   Phase 4.5 completes and is validated, TSX-Scope is a conservative runner, not an
   intelligent affected-test runner. This is the single largest gap and the critical path.
2. **Measured completeness is hard-coded to 0.** This makes the completeness ceiling
   unreachable and blocks any evidence-based narrowing. It is a deliberate fail-closed
   choice, but it is also the main technical debt holding back Phase 4.
3. **Config surface is narrower than the README implies.** The README documents
   `cache`, `source.roots`, `resolver.extensions`, `selection`, and `logging.filename`/`include`,
   but the parser rejects most of them (Phase 0.1 and Phase 3). Users following the README
   will hit configuration errors.
4. **Terminal output does not match its own specification.** §51–§58 define tables and
   columns the reporter does not render (Phase 2). This is a documentation-vs-implementation
   drift that should be closed in one pass.
5. **Documentation baseline drift.** `implementation-gaps.md` cites a non-existent commit;
   `main` has advanced past the branch. Documentation is not reliably tracking the code
   (Phase 0.4).
6. **The trusted adapter bridge is validated only against a pinned consumer revision.**
   Semantic drift in a consumer's foreign API (timers, spies, assertion messages) is not
   continuously checked. This is acceptable for now but should be re-validated after any
   TSX-Scope or consumer change.

## How this roadmap was derived

- Source of truth: the code in `src/`, `tests/`, and `scripts/`, plus live CLI runs.
- Inputs reviewed and treated as claims: `docs/design-specification.md`, `docs/implementation-gaps.md`,
  `docs/shadow-audit-trials.md`, `README.md`.
- Every gap item in `implementation-gaps.md` was checked against the source; all 31 items
  were confirmed still present except that the cache parser reads `cache.enabled`/`cache.directory`
  internally (GAP-01) — but the top-level key check still rejects it, so GAP-01 remains a live bug.
- No pre-existing `ROADMAP.md` existed; this file is the first. The prior planning artifacts
  are retained as historical input.
