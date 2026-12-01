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

## Writing tests

By default, files under `tests/` ending in `.test.ts`, `.spec.ts`, `.test.js`, etc. are discovered in sorted order. A test file registers its tests synchronously:

```ts
import { group, test, beforeEach, assertMatches } from 'tsx-scope';

group('arithmetic', () => {
  beforeEach(() => { /* reset state */ });
  test('adds numbers', () => assertMatches(1 + 1, 2));
});
```

Groups, async tests, skips, lifecycle hooks, basic matchers, spies and global stubs are available. Each suite runs in a separate process. Suites run in parallel by default, with up to eight workers (bounded by available CPUs). Use `--max-workers <N>` to configure the limit or `serial` to force one worker. `--fail-fast` stops starting new suites after a failure; already-running suites finish, and reports identify suites that were not started. `--timeout` sets both the per-test/hook timeout and the **hard timeout for the entire suite process**; increase it for suites containing many tests. Test code runs with the same privileges as the invoking user and must be trusted.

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

## Commands

```sh
node dist/cli.js run --all
node dist/cli.js serial --root /path/to/project
node dist/cli.js affected --base origin/main --print --json
node dist/cli.js run --all --save-log --log-dir ./reports
```

`--files` accepts comma-separated paths relative to the root and explicitly restricts discovery. `--dry-run` and `--print` skip execution. JSON output is a single versioned document; `--save-log` writes a self-contained HTML report. Working-tree Git changes include untracked files; `--base` compares `REF...HEAD` instead. `affected` currently **always falls back to all discovered suites**, not a calculated subset. Discovery is limited to `tests/`; this is not an authoritative manifest and cannot guarantee that every test in a repository is included. Do not rely on it for CI safety without independently verifying the suite list.

## Current limitations

This is a first slice of the specification. Configuration loading, manifest/catalog validation, dependency and coverage analysis, confidence scoring, audit details, advanced HTML viewer features and many CLI options are not implemented. `check` exits 5 to signal incomplete verification, as does discovering no suites. `--audit` currently adds no analysis beyond the fallback warning. The HTML viewer provides basic search and section expansion only. Execution events are collected after each suite completes, not streamed in real time. Suite output is captured for crash diagnostics but not otherwise reported. `finish()` is available for direct programmatic use; normal CLI suites should only register tests and let the worker execute them.

Exit codes currently used: 0 success, 1 execution failure, 5 incomplete verification, 64 invalid usage or setup error.
