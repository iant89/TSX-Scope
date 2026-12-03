# Implementation gaps

Tracked issue list of features and fixes still needed, compared with
[design-specification.md](design-specification.md). Section numbers (§) refer
to that document.

- **Baseline:** commit `2400e1c` (`main`), branch `arena/a502a860-tsx-scope`.
- **Verified:** build passes and `npm test` passes (171 tests). An end-to-end
  smoke run covered full-suite execution, a failing assertion, a hard-timeout
  hang, `affected` fallback selection, and HTML report generation.
- **Summary:** `affected` is an audit-only foundation. It always selects every
  candidate suite, and measured analysis completeness is hard-coded to 0.

Priority key: **P0** bug or wrong behavior · **P1** spec requirement missing ·
**P2** major feature · **P3** polish or optional.

## P0 — Bugs and wrong behavior

- [x] **GAP-01 · `cache` config key is rejected.** The README's example config
  documents `cache: { enabled, directory }`, but `parse()` in
  `src/config/config.ts` does not list `cache` among the allowed top-level keys.
  Any config that uses it fails with `Unsupported configuration option: cache`
  (exit 2). Fix the parser, or remove the key from the documentation if it is
  not meant to be supported.
  Resolved: `cache` is now an allowed top-level key (`src/config/config.ts`); covered by `tests/config.test.ts`.
- [x] **GAP-02 · Expected and received values are not captured on failure
  (§76).** Matchers in `src/index.ts` use `assert.ok` with generic messages
  (`Values do not match`), and `serialize()` keeps only `name`, `message`, and
  `stack`. Failure events therefore have no expected or received values.
  Resolved: assertion helpers in `src/index.ts` attach expected and received values, and `serialize()` includes them in error events; covered by `tests/failure-details.test.ts`.
- [x] **GAP-03 · Hung test is shown twice in RESULTS.** When the suite hard
  timeout fires, `src/cli.ts` emits a `test-fail` row and a separate `timeout`
  row for the same test. The terminal shows both, and the `timeout` row omits
  the error text.

## P1 — Specification requirements not yet met

### Events
  Resolved: the terminal RESULTS list skips a `timeout` row when the same test already has a `test-fail` row, which carries the reason (`src/reporting/terminal-reporter.ts`); covered by `tests/reporting.test.ts`. JSON and HTML still keep both events.

- [x] **GAP-04 · `suite-discovered` event is never emitted (§47).**
  Resolved: every candidate suite gets a `suite-discovered` event right after `command-start`, naming its discovery source (`src/cli.ts`); covered by `tests/events.test.ts`.
- [x] **GAP-05 · `warning` event is never emitted (§47).** Warnings were stored
  only in `report.warnings`.
  Resolved: all warnings go through one `warn()` helper that also emits a `warning` event, in the same order as `report.warnings`. Warnings recorded after the final `result` event (log index and viewer-open problems) appear after it; covered by `tests/events.test.ts`.
- [x] **GAP-06 · No DEBUG level or DEBUG section (§46, §49, §57, §73).** The
  event bus in `src/events/event-bus.ts` defined INFO, SUCCESS, WARNING, and
  ERROR only.
  Resolved: the bus has a DEBUG level, and the CLI records the resolved root,
  configuration file, timeouts, worker count and TypeScript configuration as
  `debug` events. `--debug` adds a DEBUG section before REPORT and RESULT in
  terminal output only; JSON and HTML keep the events. Covered by
  `tests/debug.test.ts`.

### CLI

- [ ] **GAP-07 · Standalone `audit` command is missing (§3, §41).** Only the
  `affected --audit` flag exists. `audit` is rejected as a usage error.
- [ ] **GAP-08 · `--quiet` and `--verbose` are rejected (§42, §57).** They are
  not in the `allowed` set in `src/cli.ts`, so they fail with `Unknown option`.
  `--quiet` must keep failures, important warnings, and the final result.
  Partly resolved: `--debug` is now accepted (see GAP-06).
- [ ] **GAP-09 · `--no-color` is accepted but does nothing (§42).** Terminal
  output has no color, so this is low priority, but the flag should either
  have an effect or be removed.

### Terminal reporter (§51–§54, §58)

- [ ] **GAP-10 · SUMMARY lacks Passed, Failed, Skipped, and Duration lines
  (§53).** These appear only in the final RESULT line.
- [ ] **GAP-11 · Suite-selection table lacks the CONFIDENCE column (§54).**
  Rows show status, suite, and reasons only.
- [ ] **GAP-12 · Results table lacks the DURATION column (§54).**
- [ ] **GAP-13 · Bracketed statuses `[RUN]`, `[WAIT]`, `[BLOCKED]`, and
  `[EXPAND]` are unused (§51).**
- [ ] **GAP-14 · Errors section does not use TYPE / LOCATION / MESSAGE columns
  (§54).** It prints `[FAIL] CODE path message` lines instead.
- [ ] **GAP-15 · Final RESULT line omits duration (§58).**

### Configuration (§38, §93)

- [ ] **GAP-16 · Unsupported configuration sections and keys.** `source.roots`,
  `resolver.extensions`, `selection` (aggressiveness and fallback), and
  `logging.filename` / `logging.include` are all rejected by the parser.

## P2 — Major features

- [ ] **GAP-17 · Subsystem rules (§26.5, §111 #19).** No `SUBSYSTEM` rule
  configuration and no `SUBSYSTEM_MATCH` evidence (score 75, §29).
- [ ] **GAP-18 · Mandatory suites (§26.6).** No `MANDATORY` configuration and
  no `MANDATORY` evidence (score 100, §29). Mandatory suites must always run.
- [ ] **GAP-19 · Selection aggressiveness and fallback policy (§33, §38).**
  Levels HIGH, MEDIUM, LOW, and UNKNOWN are not implemented.
- [ ] **GAP-20 · Safe affected-suite narrowing (§27, §36, §111 #20, #23).**
  Selection always falls back to all candidates. Enabling narrowing requires
  validation against full runs across supported repositories first.
- [ ] **GAP-21 · Measured analysis completeness (§30, §111 #23).** The measured
  baseline is fixed at 0, so the 100 ceiling for a complete static graph can
  never be reached.
- [ ] **GAP-22 · Reverse dependency graph (§24, §111 #17).** Analysis traverses
  forward from each suite. There is no reverse index from changed files to
  dependents.

## P3 — HTML viewer and other polish

- [ ] **GAP-23 · Theme switching (§87).** Dark is hard-coded. The only light
  theme is an OS `prefers-color-scheme` media query. There is no System, Dark,
  or Light control.
- [ ] **GAP-24 · Confidence visualization beyond text (§79).**
- [ ] **GAP-25 · Suite navigation across report sections (§74).**
- [ ] **GAP-26 · Optional global controls: Expand Failures, Expand Warnings,
  Expand Selected (§69).**
- [ ] **GAP-27 · Virtualized event rendering and indexed search (§88).**
  Rendering is paginated (50 rows per page), and search is a linear scan.
- [ ] **GAP-28 · Filter UI uses dropdowns rather than the chip layout (§64).**
- [ ] **GAP-29 · Performance metrics in verbose output (§100).** Depends on
  GAP-08.
- [ ] **GAP-30 · Cross-run comparison (README limitations).** Run history lists
  and links saved runs but does not diff them.
- [ ] **GAP-31 · Registry publication (§111 #45).** The `verify:package` gate
  is prepared. Publishing requires owner credentials.
