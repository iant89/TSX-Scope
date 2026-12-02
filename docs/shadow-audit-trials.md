# External repository audit trials

These are **static, print-only trials**, not test executions or validation of a
narrowing algorithm. TSX-Scope did not execute repository test code or install
repository dependencies. The selected repositories do not supply TSX-Scope
suite metadata or a TSX-Scope full-suite manifest. Their native test frameworks
are not interchangeable with the TSX-Scope worker API. The configured patterns
below are trial inputs, not authoritative definitions of their test suites.
Consequently these trials cannot establish false-negative rates or demonstrate
that TSX-Scope can run either project's own test suite.

| Repository | Commit | Trial discovery | Candidates | Traversed files | Result |
| --- | --- | --- | ---: | ---: | --- |
| [Fastify](https://github.com/fastify/fastify) | `a319fa2dfcfa03452a555c621afb867634946b23` | `test` / `**/*.test.js` | 197 | 249 | exit 5; all candidates retained; comparison not run |
| [Express](https://github.com/expressjs/express) | `43fca52d28a422c8be48fd489cbd4f2d6152bab6` | `test` / `*.js` | 71 | 80 | exit 5; all candidates retained; comparison not run |

Each trial added a temporary untracked `tsx-scope.config.json` and appended a
newline to an existing source file (`lib/reply.js` or `lib/response.js`). Both
changes were present in Git status, so the audit also flagged the temporary
configuration as a non-source change. Neither clone had its npm dependencies
installed: unresolved import counts therefore cannot be interpreted as project
failures. In both trials, missing TSX-Scope full-suite configuration made scope
verification incomplete; catalog metadata gaps and unresolved imports were
reported, completeness stayed at 0, and runtime catalog, dependency closure,
change classification and selection validation remained unverified.

## Reproduction

From a built TSX-Scope checkout, using disposable clones outside the checkout:

```sh
npm ci
npm run build
ROOT=$(pwd)
TMP=$(mktemp -d)
git clone https://github.com/fastify/fastify.git "$TMP/fastify"
git -C "$TMP/fastify" checkout --detach a319fa2dfcfa03452a555c621afb867634946b23
printf '%s\n' '{"tests":{"roots":["test"],"patterns":["**/*.test.js"]}}' > "$TMP/fastify/tsx-scope.config.json"
printf '\n' >> "$TMP/fastify/lib/reply.js"
node "$ROOT/dist/cli.js" affected --root "$TMP/fastify" --print --audit --json > "$TMP/fastify-result.json"
# Exit 5 is expected because scope is unverified.

git clone https://github.com/expressjs/express.git "$TMP/express"
git -C "$TMP/express" checkout --detach 43fca52d28a422c8be48fd489cbd4f2d6152bab6
printf '%s\n' '{"tests":{"roots":["test"],"patterns":["*.js"]}}' > "$TMP/express/tsx-scope.config.json"
printf '\n' >> "$TMP/express/lib/response.js"
node "$ROOT/dist/cli.js" affected --root "$TMP/express" --print --audit --json > "$TMP/express-result.json"
# Exit 5 is expected because scope is unverified.
```

Full-run comparison on external repositories requires projects with compatible
TSX-Scope suites and authoritative manifests, or an explicitly designed adapter.
Until then, executable comparisons remain limited to controlled fixtures.

## Forge-Engine consumer compatibility trial (static, disposable clone)

A disposable clone of [Forge-Engine](https://github.com/iant89/Forge-Engine) at
`6e46d57886b61c462b7b236cf60b7cf3f2564f7c` was used to check TSX-Scope's
catalog and static analysis against a real consumer. The clone was not
modified except for a temporary `tsx-scope.config.json` and a one-line
`engine/src/core/time.ts` change; no Forge tests were executed and no
dependencies were installed.

Findings that drove compatibility fixes in TSX-Scope:

- Forge names 170 suites with a single namespace separator (`core:time`,
  `animation:animation`, and similar). TSX-Scope's suite identifier initially
  rejected `:`; it now accepts one `namespace:name` segment while still
  rejecting empty segments, whitespace, and multiple separators.
- Forge writes glob coverage with an escaped separator in JSDoc (`**\/*.ts`) but
  ordinary separators in the exported manifest. Header/manifest comparison now
  normalizes `\/` to `/` for coverage, matching Forge's own catalog behavior.
- After those fixes, `check` accepts all 170 real suites. The only remaining
  catalog errors are the intentional non-suite `tests/full.test.ts` link module
  (`MISSING_MANIFEST`) and the absence of a TSX-Scope full-suite manifest.
- A static affected trial (`tests/**/*.test.ts`, `resolver.tsconfig =
  tests/tsconfig.json`) traversed 565 files and 2,649 resolution decisions.
  It collected 151 production-dependency, 18 exact-coverage, and one
  glob-coverage evidence records across 152 suites. This is audit evidence
  only: TSX-Scope still selected all 171 candidates and exited 5.
- Workspace declarations (`engine`, `editor`, `packages/selrun`) are unlinked in
  the disposable clone because `npm install` was not run; the 171 resulting
  `UNLINKED_WORKSPACE` records are expected in that state, not proof of broken
  runtime linkage. Runtime-input, subprocess, and environment observations
  remain conservative warnings, not a complete dependency model.

Limitations: this trial did not execute Forge suites. Direct execution would
require a trusted adapter because Forge suites import `selrun`, call
`finish()`, and resolve `selrun`, `@forge/engine`, and `@forge/editor` through
the workspace and `tests/tsconfig.json`; TSX-Scope intentionally rejects
`finish()` during CLI worker loading and only loads one suite module per
worker. A future adapter must not weaken those integrity checks.

### Trusted adapter execution follow-up

At the pinned consumer revision above, a disposable bridge mapped the consumer's
runner import exactly through `execution.aliases`, resolved the consumer's
`tests/tsconfig.json`, re-exported the consumer's own assertion, spy, recorder,
global-stub and fake-timer implementations, forwarded registration (`test`,
`group`, `skip` and the four hooks) to TSX-Scope, and deferred the module-scope
`finish()`/`report()` calls. TSX-Scope's worker still loaded one suite per
process, compared runtime metadata against the consumer's authoritative
full-suite manifest, executed the cases and verified registration counts.

Full-catalog result, `run --all --timeout 20000 --suite-timeout 300000`, two
workers, versus the consumer's native `run --all` on the same checkout:

| Metric | Native runner | TSX-Scope via adapter |
| --- | --- | --- |
| Suites | 170 | 170 started, 170 completed, verified |
| Checks | 2398 | 2398 |
| Passed / failed / skipped | 2391 / 7 / 0 | 2391 / 7 / 0 |
| Divergent suites | — | 0 |
| Timeouts, crashes, metadata mismatches | n/a | 0 |
| Registration verification | n/a | 170 events, all verified |

The 7 failures are pre-existing in that checkout (`tools/apiAudit` 5,
`docs/capabilities` 1, `core/runtimeApi` 1) and appear with the same test names
in both runs, so this is per-test parity, not a difference in which cases ran.

Finding that changed TSX-Scope: one audit suite spends about 123 s inside a
`synchronous` `beforeAll`, which a raced per-test timeout cannot preempt. With
`--timeout` doubling as the whole-process budget, the only way to run that suite
was to weaken every per-test deadline. TSX-Scope therefore made the hard suite
timeout independently configurable (`--suite-timeout`, `execution.suiteTimeout`)
while keeping the default coupled to `timeout`.

Limitations: the bridge lives in the consumer repository, is not committed to
TSX-Scope, and is validated only against this pinned revision; consumer API
semantics (timers, spies, assertion messages) must keep being compared with
native execution after any consumer or TSX-Scope change. Discovery matched the
consumer manifest exactly (170 entries, zero catalog diagnostics) only because
`tests.roots` lists the category directories, which excludes the manifest
module itself — TSX-Scope has no negative discovery patterns. This trial proves
execution parity only: affected-suite narrowing stays disabled, and the consumer
still exits 1 because of its own failures.
