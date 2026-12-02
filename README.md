# TSX-Scope

A standalone TypeScript/JavaScript test runner and the beginnings of a conservative test-impact tool. This repository is an **early foundation**, not a complete implementation of the proposed design.

The proposed architecture is documented in [docs/design-specification.md](docs/design-specification.md).

## Install and build

Requires Node.js 20 or newer.

```sh
npm install
npm run build
npm test
```

Use `node dist/cli.js` from this checkout, or install the package to obtain the `tsx-scope` executable. Test files can import the API from `tsx-scope` when installed in a consumer project.

Before publishing, `npm run verify:package` builds, packs, installs the tarball into a clean temporary consumer, and verifies the executable, public API, type declarations, and an isolated suite run. `prepublishOnly` runs the full test suite and this package gate.

## Writing tests

By default, files under `tests/` ending in `.test.ts`, `.spec.ts`, `.test.js`, etc. are discovered in sorted order. A test file registers its tests synchronously:

```ts
import { group, test, beforeEach, assertMatches } from 'tsx-scope';

group('arithmetic', () => {
  beforeEach(() => { /* reset state */ });
  test('adds numbers', () => assertMatches(1 + 1, 2));
});
```

Groups, async tests, skips, lifecycle hooks, basic matchers, spies and global stubs are available. `spyFunction()` and `spyOn()` return callable spies typed as `SpyFunction` and `SpiedFunction` (a spied function keeps its signature, exposes `calls: CallRecord[]` with arguments, return value, thrown error and timestamp, and `spyOn` adds `restore()`); `callRecorder()` provides a bare `CallRecorder`, and `assertCalled`, `assertNotCalled` and `assertCallCount` accept any of them. Each suite runs in a separate process. Suites run in parallel by default, with up to eight workers (bounded by available CPUs). Use `--max-workers <N>` to configure the limit or `serial` to force one worker. `--fail-fast` stops starting new suites after a failure; already-running suites finish, and reports identify suites that were not started. `--timeout` sets the per-test and per-hook timeout. The suite process also has a **hard timeout** that terminates a blocked worker; it defaults to the same `--timeout` value and can be set independently with `--suite-timeout <N>` or `execution.suiteTimeout`, so a suite containing many tests gets a larger process budget without weakening its per-test deadline. When a test or hook times out, later tests and hooks in that suite are not scheduled and the CLI terminates its worker. Synchronously blocked code is stopped by the suite-level hard timeout. Earlier events are retained and the report marks execution incomplete. Test code runs with the same privileges as the invoking user and must be trusted.

## Fake timers

```ts
import { useFakeTimers, advanceTimersByTime, useRealTimers } from 'tsx-scope';

useFakeTimers();
try {
  setTimeout(() => { /* runs when the clock advances */ }, 100);
  advanceTimersByTime(100);
} finally {
  useRealTimers();
}
```

`useFakeTimers()` replaces the four global timeout/interval functions. `advanceTimersByTime(ms)` runs callbacks synchronously in deadline and registration order, and `runAllTimers()`, `clearAllTimers()` and `getTimerCount()` manage pending timers. `runAllTimers()` aborts after 100,000 callbacks to guard against endless intervals. The runner restores timers after each test, even on failure; its own timeouts use native timers. Fake timers do not replace `Date`, microtasks, `setImmediate`, or timers imported from `node:timers`, and advancing does not flush promise callbacks. `refresh()` is supported for pending fake timers only. Restore any stubbed timer globals before calling `useFakeTimers()`.

## Configuration

TSX-Scope discovers `tsx-scope.config.ts`, `.js`, `.mjs`, or `.json` by walking up from the current directory. An explicit `--config <FILE>` is resolved from the current directory. The root is chosen from `--root`, the configuration file's directory, the Git root, the nearest package root, or the current directory, in that order. With `--root` and no `--config`, configuration is searched for in that root only. JavaScript and TypeScript configuration files are executable code and must be trusted.

The currently supported subset is:

```ts
export default {
  tests: { roots: ['tests'], patterns: ['**/*.test.ts', '**/*.spec.ts'], fullSuite: 'full-suite.json' },
  timeout: 20000,
  execution: { suiteTimeout: 120000 },
  resolver: { tsconfig: 'tsconfig.json' },
  git: { defaultBase: 'origin/main' },
  logging: { saveHtml: false, directory: '.tsx-scope/logs', openAfterRun: false },
  cache: { enabled: true, directory: '.tsx-scope/cache' }
};
```

`resolver.tsconfig` optionally selects a root-relative TypeScript configuration; if omitted, TSX-Scope discovers a `tsconfig.json` from the project root. Extended tsconfigs and workspace packages are analyzed using TypeScript module resolution. Npm/Yarn workspace declarations in `package.json` and pnpm declarations in `pnpm-workspace.yaml` are discovered, including unlinked packages; unlinked resolution is recorded as uncertainty and does not prove runtime linkage. Package exports are interpreted according to the TypeScript module-resolution mode. Ambiguous names, shadowed workspaces, missing tsconfigs, and dependencies outside the root are recorded as uncertainty. When multiple declarations are present, their patterns are combined and manager-dependent membership is recorded as uncertainty. Other workspace declaration formats are not yet supported. Patterns are globbed relative to each test root; roots are relative to the project root. Overlapping roots are deduplicated. Discovery rejects symlinks encountered within a test root, including broken links, because skipping them could hide suites. Configured test roots and full-suite manifest paths cannot contain symlink components below the project root; invalid or missing test roots are configuration errors and invalid manifests are catalog errors. Catalog checks reject symlinked suite paths as well. These checks are not a security sandbox or protection against concurrent filesystem changes. CLI arguments take precedence over configuration, then built-in defaults. `--base` overrides `git.defaultBase`; without either, affected mode examines the working tree; with a base it also includes working-tree changes. `--save-log` and `--no-save-log` override `logging.saveHtml`; `--open-log` and `--no-open-log` override `logging.openAfterRun`; when flags are combined, the last logging flag wins. Opening a report requires one, so `--open-log` implies `--save-log`, while a later `--no-save-log` disables saving and opening. `--log-dir` overrides the configured log directory. Saved reports update `<log directory>/index.json` with run ID, command, result, timestamp, report-relative path, suite/test counts and duration; malformed indexes are preserved as `index.json.invalid-<timestamp>` before a new index is written, and concurrent writers are serialized. Each saved HTML report also embeds a **Run history** section listing the 50 most recent *other* entries of that index (newest first) with command, result, suite/test counts and duration, and JSON output carries the same list; an entry links to its report only when the recorded path is a relative `.html` file that still exists inside the log directory, so a deleted or moved report is listed without a link. When older entries had to be left out the report adds a truncation record and a warning. History is a snapshot taken while saving, not a live index, and it never affects execution, selection or verification. Cache state under `.tsx-scope/cache` stores only content-addressed syntax extraction (import specifiers, parse diagnostics, and conservative runtime-input observations) keyed by file path, content hash, cache version, and TypeScript version. Resolution, workspace discovery, Git state, coverage and selection are always recomputed. `--no-cache` disables it, `--cache-dir <DIR>` overrides `cache.directory`, and analysis/audit output reports hits, misses, writes and errors. Cache reads or writes are best-effort; corrupt entries are ignored and replaced. TSX-Scope's own `.tsx-scope` directory is excluded from affected-change discovery, but custom log/cache directories outside it remain visible as project changes. Unknown configuration options are rejected rather than silently ignored; the rest of the proposed configuration is not implemented yet.

## Catalog validation

`tsx-scope check` statically parses each discovered suite without executing it. It validates a literal exported `suite` object with `name`, `group`, `desc`, and a non-empty `covers` array, detects duplicate names, checks static coverage paths, and compares optional header JSDoc directives with the manifest. For example:

```ts
export const suite = {
  name: 'core.example', group: 'core', desc: 'Example tests', covers: ['src/**']
};
```

Configure `tests.fullSuite` to point to a JSON file with root-relative paths:

```json
{ "suites": ["tests/example.test.ts"], "suiteCount": 1 }
```

The optional `suiteCount` declares the expected number of manifest entries; when present, it must be a positive integer equal to the entry count or catalog validation fails before execution. Full-run process verification checks the same validated manifest count. This is distinct from legacy `report(suiteCount)`, which is not validated.

`check` validates full-suite entries against all discovered suites and reports invalid, duplicate, missing and orphaned entries. It does not accept `--files`. Catalog errors exit 3; a missing full-suite configuration or a statically valid catalog still exits 5 for `check`, which does not execute suites. When a full-suite manifest is configured, run and affected commands validate the entire discovered catalog before executing, use manifest order for full runs, and reject explicit files outside the manifest. A full run reports how many suite processes returned structured results; crashes, timeouts and fail-fast leave that count unverified. Each worker also records a `registration-verification` event comparing the initial registered test/skip count, final count, and completed test/skip outcomes; a mismatch makes the suite incomplete. CLI workers reject test, group, hook, skip, or reset calls during execution, and an attempt invalidates verification even if its error is caught. This is a count check, not proof of test identity or a check of the legacy `report(suiteCount)` call. Workers that crash or time out before verification cannot report these counts. Without a full-suite manifest, standalone runs still work but warn that discovery is not authoritative. Affected runs still execute discovered suites, but exit 5 when their fallback scope cannot be verified.

## Commands

```sh
node dist/cli.js run --all
node dist/cli.js serial --root /path/to/project
node dist/cli.js affected --base origin/main --print --json
node dist/cli.js run --all --save-log --log-dir ./reports
```

`run` and `serial` accept `--files` as comma-separated suite paths relative to the root. `affected` rejects `--files` (including with `--full`) because restricting the candidates would make fallback unsafe. `affected --full` still discovers Git changes to verify project scope; Git errors prevent execution. It skips dependency analysis and runs all candidates. `--dry-run` and `--print` skip execution. Terminal, JSON and HTML reporters use the same structured run data. JSON output is a single versioned document; `--save-log` writes a self-contained HTML report. Working-tree Git changes include untracked files, staged renames and staged copies; `--base` compares `REF...HEAD` and also includes staged, unstaged, and untracked working-tree changes; it detects committed renames and copies. A path may have separate committed and working-tree change records. Copy detection does not identify untracked files as copies until they are staged. Git paths are repository-relative; when the project root is nested, changes outside it are reported as uncertainty and suite discovery remains limited to that project. `affected` collects evidence from changed suite paths, declared coverage, and a partial static dependency graph (including TypeScript path mappings). Changed `.test` and `.spec` files are also traversed for direct or transitive imports of registered suites. It **always falls back to all configured candidate suites**, not a calculated subset. It exits 5 when there is no validated full-suite manifest, when changes lie outside a nested project root, when Git has unmerged entries, when index entries use assume-unchanged or skip-worktree flags, or when the index, HEAD, or configured base contains a submodule gitlink; flagged paths can hide working-tree changes and are listed in JSON; submodule contents are not recursively analyzed, so even a clean or out-of-project submodule conservatively leaves affected scope unverified; test failures and catalog errors retain their respective exit codes. JSON includes `result.scopeVerification`, which describes the configured selection scope, not graph completeness or whether tests actually ran. `--audit` exposes resolver decisions, evidence and uncertainties; JSON and HTML include structured analysis data. Impact confidence reflects the strongest evidence for a suite rather than an average. A separate calculation records uncertainty-based completeness ceilings, but measured analysis completeness remains 0 because the graph is not yet sufficient for safe narrowing. JSON selection entries expose the strongest evidence, applied ceilings, and graph observations for files reachable from each suite. Repository-level observations cover all traversed files (including changed-test traversal); counts describe only observed files and import decisions, not graph completeness. File-associated issues are shown alongside these counts while global uncertainties remain in the analysis report. Audit terminal output summarizes per-suite observations. Discovery defaults to `tests/` and can be configured as above; without a configured full-suite manifest this cannot guarantee that every test in a repository is included. Even with a manifest, ensure roots and patterns cover the intended suite files.

The affected analysis includes an audit-only narrowing gate with explicit observed checks and unverified prerequisites. The gate highlights observed configuration and non-source changes, including rename sources, plus common filesystem reads, environment and process-context accesses, unmodeled loaders, dynamic code, and subprocess or worker usage in traversed files. Subprocess and Node module-loader imports are flagged even when unused. This detection is partial and may report shadowed names; absence of observations or a source-only classification is not proof of safety. Environment values are not collected. Evidence-matched and no-evidence lists are diagnostics, **not** recommendations to run or skip suites; the gate is always disabled until those prerequisites and the selection algorithm are validated. Affected reports include post-run runtime catalog observations (completed workers, verified test registration counts, and metadata mismatches). These observations do not retroactively establish pre-selection readiness. Affected reports also compare a fail-closed shadow policy (all candidates) with an explicitly unsafe evidence-only counterfactual. Failures in no-evidence suites are potential misses, not proof that the change caused them; missing, skipped, aborted, empty-suite, or unverified execution is marked partial, and print/dry-run is marked not-run. The comparison uses the current full-fallback run, not an independent passing baseline, and a clean result does not prove safe narrowing. The integration suite compares affected fallback with full execution for representative path-mapped, transitive, dynamic-import, resource, configuration, subprocess, deleted, renamed, changed-suite, and pre-existing-failure cases. These fixtures exercise safety but do not prove narrowing safe for arbitrary repositories.

Terminal snapshots live in `tests/snapshots/` and run as part of `npm test`. Update them deliberately with `npm run update-snapshots` (or `TSX_SCOPE_UPDATE_SNAPSHOTS=1`), then review the diff; the CLI snapshot normalizes variable run IDs only.

Print-only external repository trials (including a Forge-Engine consumer compatibility trial) and their limits are documented in [docs/shadow-audit-trials.md](docs/shadow-audit-trials.md). They did not run those projects’ native tests.

## Current limitations

This is a first slice of the specification. Full configuration support, complete runtime catalog verification, safe affected-suite narrowing, complete dependency and coverage analysis, full confidence scoring, comprehensive audit details, advanced HTML viewer features, cross-run comparison (the embedded run history lists and links saved runs but does not diff them) and many CLI options are not implemented. When a full-suite manifest is configured, each execution worker compares the loaded suite metadata against its statically validated manifest before the worker calls `finish()`. A mismatch is a catalog error and leaves full-suite process verification incomplete. CLI workers reject `finish()` or `report()` calls during suite module loading, including attempts caught by the suite. This is not a sandbox: module import can have other side effects, and other workers may already be running. `check` remains static and does not perform this runtime comparison. `check` exits 3 on catalog errors and otherwise exits 5 to signal incomplete verification, as does discovering no suites in an existing test root. Missing test roots are configuration errors. The HTML viewer includes nested sections, search, filters, failure navigation, fragment links, per-run state and paginated event rendering. The viewer supports `/`, Escape, `E`, `C`, `F`, `?`, arrow-key record navigation, Enter/left/right expansion, ARIA expansion state, visible focus, paginated events and reduced-motion styling. Complete virtualization and theme switching are not implemented. Workers stream events to the parent as they happen; final reporting is ordered by suite and appears after execution rather than live. Test failures and hook/process execution errors are counted separately in reports. Suite output is captured for crash diagnostics but not otherwise reported. `finish()` is available for direct programmatic use; normal CLI suites should only register tests and let the worker execute them. Direct in-process use stops scheduling on a timeout but cannot terminate the underlying asynchronous operation or interrupt a synchronous loop; use the isolated CLI for hard termination.

Exit codes currently used: 0 success, 1 execution failure, 2 configuration error, 3 catalog error, 4 Git analysis error, 5 incomplete verification, 64 invalid usage or other setup error.

### Trusted execution aliases

For suites written against another test API, configure an **explicit, trusted** bridge module in `tsx-scope.config.json`:

```json
{
  "resolver": { "tsconfig": "tests/tsconfig.json" },
  "execution": { "aliases": { "foreign-runner": "tests/scope-bridge.ts" } }
}
```

The alias is an exact import specifier; its target is a root-relative module. The worker resolves TypeScript/workspace imports using the configured tsconfig and redirects only explicitly listed imports. Write the bridge in the consumer repository: forward registration (`test`, `group`, hooks and skips) to `tsx-scope`, implement the foreign API's assertions/spies/timers faithfully, and defer its module-scope `finish()`/`report()` calls without starting tests. TSX-Scope itself validates runtime metadata (when a full-suite manifest is configured), then executes registered tests and verifies registration and completion counts. Direct premature calls to TSX-Scope's `finish()` remain prohibited. Each suite runs in its own process under the per-test `timeout` and the `execution.suiteTimeout` process budget; a consumer suite whose module load or blocking hook legitimately needs longer should raise `suiteTimeout`, not the per-test deadline. Adapter code is trusted executable code, not a sandbox. Do not substitute an incompatible assertion/spy implementation: mismatched semantics can silently invalidate test results.
