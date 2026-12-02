# TSX-Scope Software Design Specification

**Version:** 2.0  
**Status:** Proposed Standalone Architecture  
**Project / repository / CLI / package:** TSX-Scope / tsx-scope  
**Configuration:** `tsx-scope.config.ts`  
**State directory:** `.tsx-scope/`  
**Primary language / runtime:** TypeScript / Node.js  
**Supported test files:** TypeScript / JavaScript  
**License:** MIT

> This document records the proposed design, not a description of the current implementation. See the README for implementation status.

## 1. Purpose

TSX-Scope is a standalone, repository-agnostic TypeScript/JavaScript test execution and test-impact-analysis system.

It provides two primary systems:

- **System A — Test Runner:** Determines what actually happened when tests execute.
- **System B — Impact Engine:** Determines which tests should execute based on repository changes.

These systems are supported by:

- **Confidence Engine:** Determines how strong the evidence is that a selected test is affected and how complete the analysis is.
- **Reporting Engine:** Converts structured execution events into human-readable and machine-readable reports.
- **HTML Report Viewer:** Produces a self-contained, interactive HTML artifact containing the complete structured execution data and a rich browser-based report viewer.

TSX-Scope is designed to be useful both as a standalone deterministic test runner and as an intelligent affected-test runner for large TypeScript/JavaScript repositories.

## 2. Design Philosophy

1. **The full suite is authoritative.** The complete test suite represents the ultimate source of truth. Affected testing is an optimization. If TSX-Scope cannot confidently determine the affected test scope, it MUST prefer running too many tests rather than too few.
2. **Impact is evidence-based.** A test is not selected merely because a heuristic “looks reasonable.” Every affected-test selection SHOULD contain evidence explaining why the test or suite was selected.
3. **Confidence and completeness are different.** TSX-Scope MUST distinguish “How confident are we that this suite is affected?” from “How complete was our analysis when determining what is affected?”
4. **Execution and presentation are separate.** The test runner produces structured execution events. Reporters consume those events. No subsystem other than the reporting layer may directly format terminal output.
5. **Output must be predictable.** Information MUST always appear in predictable locations. Human-readable output MUST use a consistent visual language. JSON output MUST contain structured data only. HTML reports MUST be self-contained.

## 3. Goals

TSX-Scope MUST provide:

- **Test execution:** deterministic test ordering, nested test groups, beforeAll, afterAll, beforeEach, afterEach, test and hook timeouts, process isolation, failure reporting, skip support, and exit codes.
- **Assertions:** deep equality, partial object matching, array containment, string containment, regular-expression matching, approximate numeric matching, property assertions, and positive and negative variants.
- **Test doubles:** call recorders, spies, spy-on functionality, call-count assertions, global stubbing, and descriptor preservation.
- **Time control:** fake timers, setTimeout interception, clearTimeout interception, setInterval interception, and clearInterval interception.
- **Test organization:** suite manifests, suite catalogs, suite validation, explicit coverage metadata, and an authoritative full-suite manifest.
- **Impact analysis:** Git working-tree analysis, Git base comparison, rename detection, copy detection, static dependency analysis, TypeScript path aliases, workspace packages, explicit coverage, subsystem matching, mandatory suites, and safe fallback.
- **Confidence:** impact confidence, analysis completeness, evidence collection, uncertainty tracking, confidence levels, and confidence-aware fallback.
- **Reporting:** professional terminal output, JSON output, self-contained HTML reports, interactive HTML search and filtering, expand/collapse hierarchy, failure navigation, and persistent report-viewer state.
- **CLI:** `run --all`, `serial`, `affected`, `check`, `audit`, log generation, configurable root, configuration file and timeout, and parallel execution.
- **Repository independence:** no Forge-Engine assumptions, hardcoded repository aliases, hardcoded source directories, hardcoded suite names, or hardcoded Forge package names.

## 4. Non-Goals

TSX-Scope is NOT intended to be Jest, Vitest, Playwright, Cypress, a browser automation framework, a GPU testing framework, a game-engine testing framework, a build system, a deployment system, a package manager, a CI provider, or a replacement for Git.

## 5. High-Level Architecture

```text
                                  TSX-SCOPE
                                      |
          +---------------------------+---------------------------+
          |                           |                           |
          v                           v                           v
    TEST RUNNER                 IMPACT ENGINE              CATALOG SYSTEM
          |                           |                           |
          +---------------------------+---------------------------+
                                      |
                                      v
                              CONFIDENCE ENGINE
                                      |
                                      v
                              STRUCTURED EVENTS
                                      |
                 +--------------------+--------------------+
                 |                    |                    |
                 v                    v                    v
          TERMINAL REPORTER     JSON REPORTER       HTML REPORTER
                 |                    |                    |
                 v                    v                    v
             TERMINAL              STDOUT           HTML ARTIFACT
                                                           |
                                                           v
                                                   INTERACTIVE VIEWER
```

## 6. Core Architectural Systems

### 6.1 Test Runner

Responsible for loading test suites, registering tests, executing lifecycle hooks and tests, enforcing timeouts, capturing failures and skips, and producing structured execution events.

The Test Runner MUST NOT determine Git impact, select affected suites, directly print terminal output, generate HTML, or contain repository-specific assumptions.

### 6.2 Impact Engine

Responsible for detecting repository changes, resolving changed files, building dependency relationships, applying suite coverage, determining affected suites, recording evidence and uncertainty, and producing SelectionResult objects.

The Impact Engine MUST NOT execute tests. Its responsibility is: “What should run?”

### 6.3 Confidence Engine

Responsible for calculating impact confidence and analysis completeness, combining evidence, applying confidence ceilings, detecting uncertainty, and determining whether fallback is required.

The Confidence Engine MUST NOT silently alter selections. Selection decisions MUST remain explainable.

### 6.4 Catalog System

Responsible for discovering suites, parsing suite metadata, validating suite manifests and full-suite registration, validating coverage, detecting duplicate suite names and orphaned suites, and validating report counts.

### 6.5 Reporting Engine

All subsystems communicate through structured events. The Reporting Engine consumes those events and produces terminal output, JSON output, and HTML reports.

## 7. Project Structure

Recommended standalone repository:

```text
tsx-scope/
├── src/
│   ├── index.ts
│   ├── cli.ts
│   ├── runner/       runner.ts, process-runner.ts, lifecycle.ts, timeout.ts
│   ├── assertions/   assertions.ts, matchers.ts
│   ├── mocks/        recorder.ts, spy.ts, globals.ts
│   ├── timers/       fake-timers.ts
│   ├── catalog/      catalog.ts, manifest.ts, validator.ts
│   ├── git/          changes.ts, parser.ts
│   ├── analysis/     dependency-graph.ts, resolver.ts, imports.ts, coverage.ts, subsystem.ts
│   ├── selection/    selector.ts, confidence.ts, fallback.ts, evidence.ts
│   ├── events/       events.ts, event-bus.ts
│   ├── reporting/    reporter.ts, terminal-reporter.ts, json-reporter.ts, html-reporter.ts
│   ├── html/         template.ts, viewer.ts, styles.ts
│   └── config/       config.ts, defaults.ts
├── tests/
├── package.json
├── tsconfig.json
├── README.md
└── LICENSE
```

## 8. Test API

The core API MUST provide:

```text
test(name, body)
group(name, body)
skip(name, why)
beforeEach(body)
afterEach(body)
beforeAll(body, timeoutMs?)
afterAll(body, timeoutMs?)
finish()
report(suiteCount)
```

## 9. Test Lifecycle

Tests MUST execute deterministically. For nested scopes:

- beforeAll: root → nested
- beforeEach: root → nested
- tests: declaration order
- afterEach: nested → root, reverse hook declaration order
- afterAll: nested → root

Example:

```text
ROOT beforeAll
    GROUP beforeAll
        beforeEach
        TEST
        afterEach
        beforeEach
        TEST
        afterEach
    GROUP afterAll
ROOT afterAll
```

## 10. Timeouts

Default test timeout: 20 seconds. Default hook timeout: 20 seconds. Timeouts MUST be configurable. A timeout MUST terminate the test execution process when possible. Promise.race alone MUST NOT be considered sufficient hard-timeout enforcement because the underlying asynchronous operation may continue executing after the Promise.race rejects. Suite execution SHOULD occur in an isolated child process. A hard process-level timeout MUST be available, and it MUST be configurable independently of the per-test and per-hook timeout: a suite containing many tests, or a hook that blocks the event loop so that a raced timeout cannot fire, needs a larger process budget without weakening per-test deadlines.

## 11. Process Isolation

Each suite SHOULD execute in its own Node.js process. Benefits include preventing global state, timer, and stub leakage; reliable timeout termination; crash isolation; and suite-level parallelism.

The parent process is responsible for starting and monitoring the child, capturing stdout/stderr, receiving structured results, enforcing hard timeouts, detecting crashes, and reporting exit status.

## 12. Assertion System

TSX-Scope MUST provide `objectContaining`, `arrayContaining`, `stringContaining`, `assertMatches`, `assertNotMatches`, `assertMatchObject`, `assertNotMatchObject`, `assertContains`, `assertNotContains`, `assertCloseTo`, `assertNotCloseTo`, `assertHasProperty`, and `assertNotHasProperty`.

Matching MUST support exact deep equality, partial recursive object matching, array containment, string containment, and regular-expression matching.

## 13. Spies and Call Recorders

TSX-Scope MUST provide `CallRecorder`, `callRecorder`, `SpyFunction`, `SpiedFunction`, `spyFunction`, `spyOn`, `assertCalled`, `assertNotCalled`, and `assertCallCount`.

Call records SHOULD contain invocation count, arguments, return value, thrown exception, and invocation timestamp.

## 14. Global Stubbing

TSX-Scope MUST support temporary replacement of global values with `stubGlobal()` and `unstubAllGlobals()`. Original property descriptors MUST be preserved. Restoration MUST occur even when a test fails. The system MUST avoid leaving modified global state between tests.

## 15. Fake Timers

TSX-Scope MUST support interception of `setTimeout`, `clearTimeout`, `setInterval`, and `clearInterval`. Fake timers MUST preserve enough native behavior to allow deterministic testing. Timer state MUST be reset between isolated test processes.

## 16. Suite Manifest

Every suite SHOULD provide:

```ts
export const suite = {
  name: 'engine.physics',
  group: 'engine',
  desc: 'Physics subsystem tests',
  covers: ['engine/src/physics/**']
};
```

## 17. JSDoc Metadata

Optional JSDoc directives: `@suite`, `@group`, `@desc`, `@covers`.

```ts
/**
 * @suite engine.physics
 * @group engine
 * @desc Physics subsystem tests
 * @covers engine/src/physics/**
 */
```

## 18. Suite Catalog

The catalog MUST be authoritative. The catalog validator MUST detect parse errors, missing manifests, missing coverage, duplicate suite names, invalid suite paths, invalid group names, invalid coverage paths, orphaned suites, suites missing from the full suite, full-suite report count mismatches, and header/manifest disagreement. The full suite MUST explicitly register every discovered suite.

## 19. Full Suite

The full suite is the authoritative safety net. Example:

```ts
const linkedSuites = [
  ['tests/engine/core.test.ts', import('./engine/core.test.ts')],
  ['tests/engine/physics.test.ts', import('./engine/physics.test.ts')]
];
```

The full suite MUST execute all registered suites in deterministic order and MUST report the exact expected suite count.

## 20. Git Change Analysis

Supported modes:

- **Working tree:** modified, added, deleted, renamed, copied, and untracked files.
- **Base comparison:** e.g. `tsx-scope affected --base origin/main`, representing `origin/main...HEAD`.

## 21. Path Normalization

All internal repository paths MUST use POSIX separators (e.g. `src/foo/bar.ts`, not `src\foo\bar.ts`). Paths MUST be relative to the repository root unless explicitly represented as absolute paths in diagnostic metadata.

## 22. Dependency Analysis

TSX-Scope MUST analyze static dependencies using TypeScript/JavaScript ASTs. Supported static forms SHOULD include:

```ts
import x from 'x';
import { x } from 'x';
export { x } from 'x';
export * from 'x';
import('x'); // when statically resolvable
require('x');
import x = require('x');
```

Dynamic imports that cannot be statically resolved MUST generate uncertainty. For example, `import(moduleName)` MUST NOT be treated as a known dependency unless the value can be statically resolved.

## 23. Module Resolution

TSX-Scope MUST NOT contain Forge-specific aliases. Resolution SHOULD support relative imports, absolute repository imports where configured, TypeScript paths, tsconfig paths, workspace packages, package exports, common TypeScript and JavaScript extensions, and index files. Resolver configuration MUST be repository-specific.

## 24. Dependency Graph

The dependency graph represents source files and their imports. The Impact Engine MAY traverse the graph in reverse: changed production file → dependents → tests → suites.

## 25. Explicit Coverage

Suites MAY explicitly declare coverage, e.g. `covers: ['src/foo/**', 'src/bar.ts']`. Coverage matching MUST support exact paths and glob patterns. Coverage evidence MUST be retained in SelectionResult.

## 26. Impact Selection Rules

Selection priority:

1. `SUITE_CHANGED`: if a suite file itself changed, SELECT.
2. `EXPLICIT_COVERAGE`: if a changed path matches a suite's coverage, SELECT.
3. `TEST_IMPORT`: if a changed test file belongs to or statically imports a suite, SELECT.
4. `DEPENDENCY`: if a changed production file is transitively connected to a suite, SELECT.
5. `SUBSYSTEM`: configured subsystem rules MAY select related suites.
6. `MANDATORY`: configured mandatory suites MUST always run.
7. `FALLBACK`: if analysis cannot safely determine affected scope, SELECT configured fallback suites or SELECT FULL SUITE.

## 27. Confidence Model

TSX-Scope MUST track two separate metrics:

- `impactConfidence`: confidence that the selected suite is actually affected.
- `analysisCompleteness`: confidence that the analysis was sufficiently complete to discover all affected suites.

## 28. Confidence Levels

| Level | Score |
| --- | --- |
| HIGH | 90–100 |
| MEDIUM | 70–89 |
| LOW | 1–69 |
| UNKNOWN | 0 |

## 29. Default Evidence Scores

| Evidence | Score |
| --- | ---: |
| SUITE_CHANGED | 100 |
| DIRECT_TEST_IMPORT | 100 |
| TRANSITIVE_TEST_IMPORT | 95 |
| EXACT_COVERAGE_MATCH | 95 |
| GLOB_COVERAGE_MATCH | 90 |
| PRODUCTION_DEPENDENCY | 90 |
| SUBSYSTEM_MATCH | 75 |
| MANDATORY | 100 |

## 30. Confidence Ceilings

| Condition | Ceiling |
| --- | ---: |
| Complete static graph | 100 |
| Known dynamic import | 85 |
| Unresolved local import | 70 |
| Deleted dependency with incomplete graph | 60 |
| Ambiguous alias | 60 |
| Incomplete analysis | 50 |
| Analysis error | 0 |

## 31. Evidence Combination

Multiple evidence sources MUST be retained. The final confidence MUST NOT simply average all values. TSX-Scope SHOULD use the strongest relevant evidence while applying uncertainty and completeness constraints. Strong direct evidence plus an incomplete graph can intentionally yield HIGH impact confidence and LOW analysis completeness.

## 32. Repository-Wide Confidence

Repository-wide confidence MUST be conservative. The system MUST NOT calculate repository confidence as a simple arithmetic average of suite confidence. Critical analysis failures MUST influence the overall result. If ten suites are analyzed successfully but one critical subsystem is unresolved, overall analysis completeness MUST reflect the unresolved subsystem.

## 33. Selection Aggressiveness

- **HIGH:** Select only strongly affected suites.
- **MEDIUM:** Select affected suites plus configured expansion.
- **LOW:** Select affected suites plus mandatory suites and configured area expansion.
- **UNKNOWN:** Run the full suite.

## 34. Selection Result

SelectionResult SHOULD contain `suite`, `selected`, `reasons`, `evidence`, `uncertainties`, `impactConfidence`, `analysisCompleteness`, `confidenceLevel`, and `fallback`.

```json
{
  "suite": "engine.physics",
  "selected": true,
  "reasons": ["DEPENDENCY"],
  "evidence": [],
  "uncertainties": [],
  "impactConfidence": 95,
  "analysisCompleteness": 98,
  "confidenceLevel": "HIGH",
  "fallback": false
}
```

## 35. Uncertainty Model

The system MUST explicitly record uncertainty, including examples `UNRESOLVED_IMPORT`, `DYNAMIC_IMPORT`, `AMBIGUOUS_ALIAS`, `MISSING_SOURCE`, `INCOMPLETE_GRAPH`, `PARSE_FAILURE`, `DELETED_DEPENDENCY`, and `CONFIGURATION_GAP`. Uncertainty MUST NOT silently disappear.

## 36. Safe Fallback

TSX-Scope MUST prioritize false positives over false negatives. If analysis is insufficient, SELECT MORE TESTS. Never pretend analysis was complete. Fallback MUST be explicitly visible in reports.

## 37. Audit Mode

`tsx-scope affected --audit` MUST explain changed files, resolver decisions, dependency paths, coverage matches, selected and skipped suites, evidence, confidence, uncertainty, and fallback decisions. Audit mode is intended for debugging TSX-Scope itself.

## 38. Configuration

Configuration file: `tsx-scope.config.ts`. Alternatives: `tsx-scope.config.js`, `tsx-scope.config.mjs`, `tsx-scope.config.json`.

```ts
export default {
  tests: { roots: ['tests'], patterns: ['**/*.test.ts'] },
  source: { roots: ['src'] },
  resolver: {
    tsconfig: './tsconfig.json',
    extensions: ['.ts', '.tsx', '.js', '.jsx', '.mts', '.cts', '.mjs', '.cjs']
  },
  git: { defaultBase: 'origin/main' },
  selection: { aggressiveness: 'MEDIUM', fallback: 'full-suite' },
  logging: { saveHtml: false, directory: '.tsx-scope/logs', openAfterRun: false }
};
```

## 39. Configuration Precedence

Highest priority: CLI arguments; then configuration file; then built-in defaults. `--save-log` MUST override `logging.saveHtml = false`; `--no-save-log` MUST override `logging.saveHtml = true`.

## 40. Root Discovery

Root resolution precedence: (1) `--root`, (2) configuration file location, (3) Git repository root, (4) package root, (5) current working directory.

## 41. CLI

Primary commands:

```text
tsx-scope run --all
tsx-scope run --all --timeout 20000 --suite-timeout 120000
tsx-scope serial
tsx-scope affected
tsx-scope affected --base origin/main
tsx-scope affected --print
tsx-scope affected --json
tsx-scope affected --audit
tsx-scope check
```

## 42. CLI Options

- General: `--root <DIR>`, `--config <FILE>`, `--files <FILES>`, `--full`, `--dry-run`, `--timeout <MS>`, `--max-workers <N>`, `--fail-fast`, `--quiet`, `--verbose`, `--debug`, `--no-color`.
- Logging: `--save-log`, `--no-save-log`, `--log-dir <DIR>`, `--open-log`.
- Affected testing: `--base <REF>`, `--audit`, `--print`.
- Output: `--json`.

## 43. Save-Log

TSX-Scope MUST provide persistent HTML run reports. Examples: `tsx-scope affected --save-log`, `tsx-scope affected --save-log ./reports`, and `tsx-scope affected --save-log --open-log`.

`--save-log` MUST generate a complete self-contained HTML report. The report MUST NOT require a web server, network connectivity, external JavaScript, external CSS, CDN resources, npm packages, or runtime dependencies.

## 44. Log Directory

Default: `.tsx-scope/logs/`. Recommended structure:

```text
.tsx-scope/
├── logs/
│   └── 2026-12-01/
│       ├── 20261201-100731-a8f42c-affected.html
│       ├── 20261201-104522-7c821f-run-all.html
│       └── 20261201-110103-c9e11d-check.html
├── cache/
└── state/
```

## 45. Run Identifiers

Every execution MUST have a unique run ID, e.g. `20261201-100731-a8f42c`. It MUST be included in terminal output, JSON output, HTML report, HTML filename, and internal event metadata.

## 46. Structured Event Model

All execution information MUST pass through a structured event system. Example:

```json
{
  "id": 184,
  "timestamp": "2026-12-01T10:07:35.812Z",
  "type": "test-fail",
  "level": "ERROR",
  "suite": "engine.physics",
  "test": "collision resolves overlap",
  "durationMs": 7,
  "message": "Assertion failed",
  "error": {}
}
```

## 47. Event Types

Required: `command-start`, `command-complete`, `change-discovered`, `analysis-start`, `analysis-complete`, `analysis-warning`, `analysis-error`, `suite-discovered`, `suite-selected`, `suite-skipped`, `fallback-start`, `fallback-complete`, `test-start`, `test-pass`, `test-fail`, `test-skip`, `hook-fail`, `timeout`, `process-crash`, `warning`, `error`, `summary`, and `result`.

## 48. Single Reporting Pipeline

Subsystems MUST NOT directly print to stdout/stderr for normal reporting. Instead they emit structured events (e.g. `eventBus.emit({ type: 'test-start', ... })`). Reporters consume events, ensuring terminal, JSON, and HTML represent the same underlying execution.

## 49. Terminal Output

All terminal output MUST be professional, uniform, predictable, scannable, deterministic, and accessible without color. The TerminalReporter is the sole owner of human-readable terminal formatting.

## 50. Terminal Visual Semantics

Semantic roles: HEADER, TITLE, SECTION, LABEL, VALUE, MUTED, SUCCESS, WARNING, ERROR, INFO, EMPHASIS.

## 51. Canonical Statuses

Canonical statuses: `[PASS]`, `[FAIL]`, `[SKIP]`, `[WARN]`, `[RUN]`, `[WAIT]`, `[BLOCKED]`, `[SELECT]`, `[EXPAND]`. The bracketed representation MUST be used consistently throughout human-readable terminal output and report tables.

## 52. Terminal Section Order

Sections MUST appear in this order when applicable: SUMMARY, CHANGES, ANALYSIS, CONFIDENCE, SELECTION, FALLBACK, RESULTS, WARNINGS, ERRORS, RESULT.

## 53. Terminal Section Format

```text
SUMMARY
--------------------------------------------------------------------------

Suites        5 selected / 12 total
Tests         187
Passed        184
Failed        0
Skipped       3
Duration      12.42s
```

## 54. Terminal Tables

Suite selection:

```text
STATUS     SUITE                  CONFIDENCE     REASON
[SELECT]   engine.physics         HIGH 100%      TEST_IMPORT
[SELECT]   engine.core            HIGH 95%       DEPENDENCY
[SKIP]     engine.render          HIGH 100%      NO_IMPACT
```

Test results:

```text
STATUS     TEST                                    DURATION
[PASS]     collision resolves overlap              4ms
[PASS]     collision separates bodies              2ms
[FAIL]     collision handles zero mass             7ms
```

Changes use STATUS and PATH columns (`M`, `A`, `D`, `R` with old → new paths). Errors use TYPE, LOCATION, and MESSAGE columns.

## 55. Terminal Width

TSX-Scope MUST detect terminal width. Minimum design target: 80 columns. Long paths MUST be truncated intelligently, preserving the filename whenever possible. Important status and values MUST NOT be truncated.

## 56. TTY / CI Behavior

Interactive TTY: color MAY be enabled, progress MAY be shown, tables MAY be enhanced, and animation MAY be used sparingly. CI / redirected output: no animation, no unstable spinners, deterministic output, and the same information hierarchy.

## 57. Quiet / Verbose / Debug

- `--quiet` MUST retain failures, important warnings, and final result.
- `--verbose` MAY add dependency paths, resolver details, coverage details, confidence evidence, cache activity, and process information.
- `--debug` MUST add a dedicated DEBUG section. Debug information MUST NOT randomly appear throughout normal output.

## 58. Final Result

Every human-readable command MUST end with a RESULT section, e.g. `[PASS] 184 passed · 0 failed · 3 skipped`. The RESULT section MUST be the final human-readable output.

## 59. JSON Output

`tsx-scope affected --json` MUST contain structured JSON only: no ANSI escape codes, decorative separators, human-readable banners, or spinner output.

## 60. JSON Schema

The JSON schema MUST be versioned. Top-level structure:

```json
{
  "schemaVersion": 1,
  "tsxScopeVersion": "...",
  "run": {},
  "repository": {},
  "configuration": {},
  "summary": {},
  "confidence": {},
  "changes": [],
  "selection": [],
  "events": [],
  "result": {}
}
```

## 61. HTML Report

The HTML report is a self-contained TSX-Scope Run Artifact, e.g. `20261201-100731-a8f42c-affected.html`. The document MUST contain complete CSS, complete JavaScript, embedded execution JSON, report metadata, and an interactive viewer.

## 62. HTML Data Storage

Execution data MUST be embedded in the HTML document. Recommended structure:

```html
<script type="application/json" id="tsx-scope-log-data">
  { "schemaVersion": 1 }
</script>
```

The JSON MUST represent the execution data independently of the viewer.

## 63. HTML Viewer Architecture

The HTML viewer MUST separate execution data from presentation state. Execution data contains tests, events, changes, analysis, confidence, selection, errors, and results. Presentation state contains expanded sections, search query, active filters, selected event, theme, and navigation state.

## 64. HTML Viewer Design

Primary layout:

```text
TSX-SCOPE                              RUN a8f42c
Test Execution & Impact Analysis      [PASS] 12.42s

SUMMARY
184 PASS     0 FAIL     3 SKIP     12 SUITES     12.42s

[ Expand All ] [ Collapse All ] [ Failures Only ]
[ Search tests, events, files, errors...                ] [Filters]
[ALL] [PASS] [FAIL] [SKIP] [WARN] [INFO] [DEBUG]
```

## 65. HTML Report Sections

Primary sections: SUMMARY, CHANGES, ANALYSIS, CONFIDENCE, SELECTION, SUITES, WARNINGS, ERRORS, RESULT. RUN HISTORY appears only when the saved run has prior entries in the log index.

## 66. Collapsible Sections

Every major section MUST support collapsing and expanding. The viewer MUST use actual accessible controls rather than clickable non-semantic containers.

## 67. Nested Collapsing

Collapsing MUST operate at multiple levels (sections, suites, and files). Each level MUST maintain independent expansion state.

## 68. Default Expansion State

| Element | Default |
| --- | --- |
| SUMMARY | Expanded |
| CHANGES | Collapsed |
| ANALYSIS | Collapsed |
| CONFIDENCE | Expanded |
| SELECTION | Expanded |
| SUCCESSFUL SUITES | Collapsed |
| FAILED SUITES | Expanded |
| PASSING TESTS | Collapsed |
| FAILED TESTS | Expanded |
| SKIPPED TESTS | Collapsed |
| RUN HISTORY | Collapsed |
| WARNINGS | Collapsed |
| ERRORS | Expanded |
| RESULT | Expanded |

## 69. Global Expansion Controls

The viewer MUST provide Expand All, Collapse All, and Failures Only. Optional: Expand Failures, Expand Warnings, Expand Selected.

## 70. Failure-Only Mode

Failures Only MUST collapse unrelated sections, identify all failures, expand all ancestors of failures, expand failed tests, and scroll to the first failure.

## 71. Search

The HTML viewer MUST provide global search over test names, suite names, event messages, file paths, errors, stack traces, assertion output, Git changes, dependency paths, and confidence explanations.

## 72. Search Behavior

Search MUST update results immediately, display match count, highlight matches, expand matching ancestors, and allow navigation between matches. Clearing search MUST restore the user's previous expansion state.

## 73. Filtering

Filters MUST support:

- **Level:** INFO, SUCCESS, WARNING, ERROR, DEBUG.
- **Status:** PASS, FAIL, SKIP.
- **Category:** Tests, Analysis, Selection, Git, Lifecycle, Errors, System.

## 74. Suite Navigation

The viewer SHOULD provide suite navigation across Summary, Changes, Analysis, Selection, Suites, Warnings, Errors, and Result. Selecting a suite MUST filter or navigate the main report.

## 75. Test Results View

The report MUST provide a dedicated test-results presentation with status, test name, and duration. Selecting a test MUST open its detailed execution record.

## 76. Failure Details

Failed tests MUST provide test name, suite, error type, error message, expected value, received value, assertion details, stack trace, duration, and related events.

## 77. Analysis View

The HTML viewer MUST provide analysis information, such as changed files, files analyzed, imports resolved and unresolved, dynamic imports, coverage matches, and analysis completeness.

## 78. Selection View

The selection view shows status, suite, confidence, and reason. Expanding a selection SHOULD display evidence, dependency paths, coverage matches, confidence calculation, and uncertainty.

## 79. Confidence Visualization

The HTML report SHOULD visually represent impact confidence and analysis completeness. The numerical value MUST always be represented as text. The visualization MUST NOT rely exclusively on color.

## 80. Event Stream

Raw execution events MUST be available and expandable, e.g. timestamp, level/status, and category or test name.

## 81. Event Detail

Expanded events SHOULD provide structured details such as suite, test, duration, error type, expected, received, and stack trace.

## 82. Stable HTML Identifiers

Important report elements MUST have stable fragment identifiers, e.g. `#summary`, `#changes`, `#analysis`, `#confidence`, `#selection`, `#suite-engine-physics`, `#test-engine-physics-collision`, `#event-184`, and `#failure-3`.

## 83. Fragment Navigation

Navigating to a report fragment MUST locate the target, expand required ancestors, scroll the target into view, and temporarily highlight the target.

## 84. HTML Viewer State

Viewer state MAY be persisted using localStorage. State MUST be keyed by TSX-Scope run ID, e.g. `tsx-scope-report-state:20261201-100731-a8f42c`. Persisted state MAY include expanded sections, active filters, search query, selected item, and theme. Execution data MUST NEVER depend on localStorage.

## 85. Keyboard Shortcuts

Required shortcuts SHOULD include:

| Key | Action |
| --- | --- |
| `/` | Focus search |
| Escape | Clear search |
| E | Expand all |
| C | Collapse all |
| F | Failures only |
| Arrow Up | Previous item |
| Arrow Down | Next item |
| Arrow Right | Expand |
| Arrow Left | Collapse |
| Enter | Expand/collapse selected item |
| `?` | Show keyboard shortcuts |

## 86. Accessibility

The HTML viewer MUST support keyboard navigation, visible focus, ARIA labels, `aria-expanded`, `aria-controls`, screen-reader compatible controls, text-based status information, sufficient contrast, and reduced-motion preference.

## 87. Theming

The viewer SHOULD support System, Dark, and Light. Default: System. Primary developer presentation: Dark.

## 88. HTML Performance

Large test runs may produce hundreds of thousands of events. The viewer MUST avoid creating DOM nodes for every event simultaneously. The implementation SHOULD support virtualized event rendering, lazy event expansion, lazy stack-trace rendering, lazy JSON rendering, indexed search, incremental DOM updates, and collapsed groups by default.

## 89. HTML Security

All user-controlled content MUST be escaped before insertion into HTML, including file names, test names, suite names, error messages, stack traces, Git branch names, commit messages, and configuration values. The viewer MUST prevent HTML injection, script injection, terminal control sequence injection, and unsafe URL handling.

## 90. HTML Report Content

A report SHOULD contain metadata, repository information, configuration summary, Git changes, analysis, confidence, selection, test results, failures, warnings, errors, event timeline, and final result.

## 91. HTML File Format

Recommended document:

```html
<!DOCTYPE html>
<html>
<head>...</head>
<body>
  <div id="tsx-scope-app">...</div>
  <script type="application/json" id="tsx-scope-log-data">{...}</script>
  <script>...</script>
</body>
</html>
```

## 92. Report File Naming

Default filename: `{date}-{time}-{runId}-{command}.html`, e.g. `20261201-100731-a8f42c-affected.html`.

## 93. Log Configuration

```ts
logging: {
  saveHtml: true,
  directory: '.tsx-scope/logs',
  filename: '{date}-{time}-{runId}-{command}.html',
  openAfterRun: false,
  include: {
    debug: true,
    stackTraces: true,
    dependencyGraph: true,
    resolverDetails: true,
    cacheDetails: true
  }
}
```

## 94. Log CLI

```text
tsx-scope affected --save-log
tsx-scope run --all --save-log
tsx-scope serial --save-log
tsx-scope check --save-log
tsx-scope affected --save-log ./reports
tsx-scope affected --save-log --open-log
```

## 95. Log Index

TSX-Scope maintains `<log directory>/index.json` for saved runs. Entries include the fields below plus suite/test counts and duration:

```json
{
  "reports": [
    {
      "runId": "20261201-100731-a8f42c",
      "command": "affected",
      "result": "PASS",
      "timestamp": "...",
      "path": "2026-12-01/20261201-100731-a8f42c-affected.html"
    }
  ]
}
```

The index also feeds the HTML report's Run History section, which lists previously saved runs with a link when the recorded report file still exists. Readers never trust the index: entries are validated, and only an existing regular file inside the log directory becomes a link. Writers use a lock file and atomic rename so concurrent runs preserve entries; a malformed existing index is preserved as `index.json.invalid-<timestamp>` before rebuilding.

## 96. Run History

Each saved report MAY list date, command, result, test count, and duration for previous runs. TSX-Scope embeds up to the 50 most recent other entries of `<log directory>/index.json`, newest first, in a Run History section of the report, and adds a truncation record plus a warning when older entries were left out. An entry links to its report only when the recorded path is a relative `.html` path that resolves to an existing regular file inside the log directory; otherwise it is listed without a link, so deleted or relocated reports remain visible. Run history is a navigation aid embedded at save time: it is a snapshot, not a live index, and it never changes execution, selection or verification results.

## 97. Cache

TSX-Scope caches content-addressed syntax extraction (specifiers, parse diagnostics and conservative runtime-input observations) keyed by path, content hash, cache schema version and TypeScript version. Dependency resolution, workspace discovery, Git analysis, coverage and selection are deliberately recomputed. Cache information is included in JSON analysis and terminal output. Cache files are advisory and never affect scope verification or selection.

## 98. Parallelism

Independent suites MAY execute concurrently. `--max-workers <N>` sets maximum workers; the default SHOULD be based on available CPU resources. Parallel execution MUST NOT change suite identity, test identity, deterministic result ordering, or final report ordering.

## 99. Fail-Fast

Optional `--fail-fast`: new suites SHOULD stop starting after a failure; already running suites MAY complete; final output MUST clearly identify that execution was interrupted.

## 100. Performance

TSX-Scope SHOULD optimize catalog discovery, AST parsing, dependency resolution, graph traversal, Git analysis, suite startup, and HTML rendering. Performance metrics SHOULD be included in verbose reports.

## 101. Security

TSX-Scope executes arbitrary repository code. Therefore it MUST assume test code is trusted, clearly document execution privileges, avoid executing repository files during catalog analysis unless explicitly required, sanitize report output, and avoid shell injection when invoking Git or child processes. Paths MUST be passed using safe process APIs rather than shell concatenation.

## 102. Exit Codes

| Code | Meaning |
| ---: | --- |
| 0 | Success |
| 1 | Test failure |
| 2 | Configuration error |
| 3 | Catalog error |
| 4 | Analysis error |
| 5 | Incomplete verification / unsafe selection |
| 64 | CLI usage error |

## 103. Migration from Forge-Engine

The original Selrun implementation originated inside Forge-Engine. The standalone TSX-Scope implementation SHOULD preserve useful concepts without copying Forge-specific architecture verbatim.

Extract: test API, assertions, matchers, spies, call recorders, global stubbing, fake timers, lifecycle management, process runner, catalog, Git analysis, and dependency analysis.

Remove: Forge-specific aliases, directories, suite names, source roots and package assumptions; GPU-specific functionality; browser/game-engine-specific functionality.

## 104. Forge-Specific Aliases to Remove

The original implementation contains aliases such as `@forge/engine`, `@forge/editor`, and `selrun`. TSX-Scope MUST NOT hardcode these. Aliases MUST be obtained from tsconfig, workspace configuration, or TSX-Scope configuration.

## 105. Selection Implementation

The standalone implementation MUST preserve concepts from the original selection system: Git change discovery, suite-file matching, explicit coverage, static import analysis, transitive dependency analysis, rename handling, and untracked-file handling.

It MUST be redesigned around repository configuration, confidence, analysis completeness, evidence, uncertainty, fallback, and structured reporting.

## 106. Testing TSX-Scope Itself

TSX-Scope MUST test its own test runner, lifecycle, assertions, spies, stubs, fake timers, process isolation, catalog, Git parser, dependency resolver, impact engine, confidence engine, terminal reporter, JSON reporter, HTML reporter, and HTML viewer behavior.

## 107. Snapshot Testing

Terminal output SHOULD have snapshot tests. HTML output SHOULD have structural tests. Required checks SHOULD include required sections, valid embedded JSON, schema version, representation of every failure and selected suite, stable IDs, correct collapsible-section state, and `aria-expanded` matching visual state.

## 108. HTML Report Testing

The HTML reporter MUST be tested for valid HTML generation, JSON embedding, escaping, search, filtering, expand/collapse, Expand All, Collapse All, failure-only mode, fragment navigation, keyboard navigation, localStorage state, and large event sets.

## 109. Determinism

Given identical repository state, configuration, test inputs, and environment, TSX-Scope SHOULD produce deterministic suite ordering, test ordering, selection ordering, confidence calculations, JSON structure, and terminal structure. HTML timestamps and run IDs are naturally variable and SHOULD be treated as metadata rather than deterministic content.

## 110. Internal Data Flow

```text
Repository
    ↓
Git Change Discovery
    ↓
Changed File Set
    ↓
Dependency / Coverage / Subsystem Analysis
    ↓
Evidence Collection
    ↓
Confidence Engine
    ↓
Selection Engine
    ↓
Selected Suites
    ↓
Test Runner
    ↓
Structured Execution Events
    ├── Terminal Reporter → Terminal
    ├── JSON Reporter → stdout
    └── HTML Reporter → Self-contained HTML artifact
```

## 111. Implementation Phases

1. Extract test API.
2. Extract assertions.
3. [Implemented] Extract spies and recorders: `CallRecorder`, `callRecorder`, `spyFunction`, `spyOn` and the call assertions are public, with exported `SpyFunction` and `SpiedFunction` types so a spied function keeps its signature, records `calls`, and restores.
4. Extract global stubbing.
5. Extract fake timers.
6. Implement lifecycle engine.
7. Implement isolated process runner.
8. Implement timeout enforcement.
9. Implement standalone CLI.
10. Implement configuration discovery.
11. Implement suite manifests.
12. Implement catalog discovery.
13. Implement catalog validation.
14. Implement Git change detection.
15. Implement configurable module resolution.
16. Implement AST dependency analysis.
17. Implement reverse dependency graph.
18. Implement explicit coverage.
19. Implement subsystem rules.
20. Implement selection engine.
21. Implement evidence model.
22. Implement confidence engine.
23. Implement analysis completeness.
24. Implement safe fallback.
25. Implement centralized structured events.
26. Implement terminal reporter.
27. Implement JSON reporter.
28. Implement HTML reporter.
29. Implement interactive HTML viewer.
30. Implement collapsible hierarchy.
31. Implement search and filtering.
32. Implement failure-only navigation.
33. Implement HTML fragment navigation.
34. Implement persistent viewer state.
35. Implement `--save-log`.
36. [Implemented] `--open-log` (with `--no-open-log`, `logging.openAfterRun`, and opener-failure warnings).
37. [Implemented] Log index plus Run History report section: saved runs append/replace entries in `.tsx-scope/logs/index.json`, and each report lists the 50 most recent prior runs (date, command, result, counts, duration) with links only to reports that still exist inside the log directory. Cross-run comparison, diffing and a standalone history command are not implemented.
38. [Partially implemented] Cache content-addressed syntax extraction in `.tsx-scope/cache`; resolution/workspace/Git/coverage state is not cached.
39. Implement parallel execution.
40. Implement audit mode.
41. [Implemented] Add terminal snapshots (`tests/snapshots/`, `npm run update-snapshots`).
42. [Implemented] Add HTML viewer tests, keyboard navigation, shortcut help and ARIA expansion state.
43. [Implemented] Static Forge-Engine compatibility plus full-catalog trusted-adapter execution: with a consumer-owned bridge (exact `execution.aliases` mapping plus `resolver.tsconfig`), all 170 manifest suites ran with per-suite parity against the consumer's native runner (2391 of 2398 checks passed; the same 7 pre-existing failures), while full-suite process verification, registration verification and metadata checks stayed in force. The bridge is validated only for the pinned revision, and safe affected-suite narrowing remains out of scope.
44. [Implemented] No Forge/Selrun references in implementation, package metadata or tests; consumer-specific aliases are resolved only from tsconfig/workspaces.
45. [Prepared] Publish gate: `npm run verify:package` installs the packed artifact in a clean consumer. Actual registry publication requires owner credentials.

## 112. Initial CLI Examples

```text
tsx-scope run --all
tsx-scope run --all --timeout 20000 --suite-timeout 120000
tsx-scope serial
tsx-scope affected
tsx-scope affected --base origin/main
tsx-scope affected --print
tsx-scope affected --audit
tsx-scope affected --json
tsx-scope affected --save-log
tsx-scope affected --save-log --open-log
tsx-scope check
tsx-scope affected --full
tsx-scope affected --verbose --debug
```

## 113. Example Terminal Session

```text
$ tsx-scope affected --base origin/main --save-log

TSX-SCOPE
Test Execution & Impact Analysis

SUMMARY
--------------------------------------------------------------------------
Run ID        20261201-100731-a8f42c
Command       affected
Base          origin/main
Suites        5 selected / 12 total
Tests         187

CHANGES
--------------------------------------------------------------------------
M          src/physics/Collision.ts
M          src/physics/Body.ts
A          src/physics/Material.ts

ANALYSIS
--------------------------------------------------------------------------
Files        1842 analyzed
Imports      4721 resolved
Unresolved   2
Dynamic      1
Completeness HIGH 97%

CONFIDENCE
--------------------------------------------------------------------------
Impact       HIGH 94%
Analysis     HIGH 97%

SELECTION
--------------------------------------------------------------------------
[SELECT]   engine.physics       HIGH 100%     TEST_IMPORT
[SELECT]   engine.collision     HIGH 95%      DEPENDENCY
[SELECT]   engine.core          HIGH 95%      COVERAGE
[SELECT]   engine.integration   MEDIUM 82%    SUBSYSTEM
[SELECT]   engine.smoke         HIGH 100%     MANDATORY

RESULTS
--------------------------------------------------------------------------
[PASS] 184 tests
[FAIL] 0 tests
[SKIP] 3 tests

REPORT
--------------------------------------------------------------------------
HTML         .tsx-scope/logs/2026-12-01/20261201-100731-a8f42c-affected.html

RESULT
--------------------------------------------------------------------------
[PASS] 184 passed · 0 failed · 3 skipped · 12.42s
```

## 114. Architectural Principle

TSX-Scope is fundamentally four systems:

- **Impact Engine:** What should run?
- **Confidence Engine:** How strong is the evidence?
- **Test Runner:** What actually happened?
- **Reporter:** How should it be communicated?

The HTML viewer is the primary rich presentation layer for the Reporter. The system MUST maintain a strict separation between WHAT SHOULD RUN and WHAT DID RUN.

## 115. Final Product Identity

| Item | Identity |
| --- | --- |
| Product | TSX-Scope |
| Repository | tsx-scope |
| CLI | tsx-scope |
| Configuration | tsx-scope.config.ts |
| State | .tsx-scope/ |
| Logs | .tsx-scope/logs/ |
| Cache | .tsx-scope/cache/ |
| Run history | .tsx-scope/logs/index.json |

Suggested tagline: **Test Execution & Impact Analysis**. Alternative: **Know What Changed. Know What Runs. Know Why.**

## 116. Final UX Principle

TSX-Scope MUST feel like a professional developer infrastructure tool. Every command MUST use the same information hierarchy. Every report MUST use the same terminology. Every selection MUST be explainable. Every confidence value MUST have evidence. Every uncertainty MUST be visible. Every failure MUST be easy to locate. Every HTML report MUST be self-contained. Every generated log MUST be useful after the terminal session is gone.

The user should be able to answer five questions immediately:

1. WHAT HAPPENED?
2. WHAT CHANGED?
3. WHAT RAN?
4. WHY DID IT RUN?
5. CAN I TRUST THE SCOPE?

## 117. Final Architecture Summary

```text
                         TSX-SCOPE
                             |
             +---------------+---------------+
             |                               |
             v                               v
       TEST EXECUTION                  IMPACT ANALYSIS
             |                               |
             v                               v
       TEST RESULTS                    EVIDENCE
             |                               |
             |                               v
             |                         CONFIDENCE
             |                               |
             +---------------+---------------+
                             |
                             v
                    STRUCTURED EVENTS
                             |
            +----------------+----------------+
            |                |                |
            v                v                v
        TERMINAL           JSON             HTML
        REPORT             REPORT           REPORT
                                               |
                                               v
                                      INTERACTIVE VIEWER
                                               |
                         +---------------------+---------------------+
                         |                     |                     |
                         v                     v                     v
                      SEARCH               FILTERS              COLLAPSING
                                                                    |
                                                                    v
                                                             FAILURE NAVIGATION
```

**TSX-Scope — Deterministic Test Intelligence**
