import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { renderTerminal } from '../src/reporting/terminal-reporter.js';
import type { RunReport } from '../src/reporting/report.js';
import type { RunEvent } from '../src/events/event-bus.js';

const update = process.env.TSX_SCOPE_UPDATE_SNAPSHOTS === '1';
const snapshotRoot = path.resolve('tests/snapshots');

function snapshot(name: string, actual: string): void {
  const file = path.join(snapshotRoot, name + '.snap');
  if (update) {
    mkdirSync(snapshotRoot, { recursive: true });
    writeFileSync(file, actual.endsWith('\n') ? actual : actual + '\n', 'utf8');
    return;
  }
  assert.ok(existsSync(file), `Missing snapshot ${path.relative(process.cwd(), file)}; run npm run update-snapshots to create it`);
  const expected = readFileSync(file, 'utf8');
  assert.equal(actual.endsWith('\n') ? actual : actual + '\n', expected, `Snapshot mismatch: ${path.relative(process.cwd(), file)} (run TSX_SCOPE_UPDATE_SNAPSHOTS=1 npm test to update)`);
}

function event(partial: Partial<RunEvent> & { id: number; type: string }): RunEvent {
  return { runId: 'snapshot-run', timestamp: '2026-01-02T03:04:05.000Z', level: 'INFO', ...partial } as RunEvent;
}

function baseReport(): RunReport {
  return {
    schemaVersion: 1,
    tsxScopeVersion: '0.1.0',
    run: { id: '20260102-030405-abc123', command: 'run', startedAt: '2026-01-02T03:04:05.000Z' },
    repository: { root: '/repo' },
    configuration: { tests: { roots: ['tests'], patterns: ['**/*.test.ts'] }, timeout: 20000, maxWorkers: 2, failFast: false, git: {}, logging: { saveHtml: false, directory: '.tsx-scope/logs' } },
    summary: { catalogErrors: 0, suites: 1, suitesStarted: 1, suitesNotStarted: 0, passed: 1, failed: 0, executionErrors: 0, skipped: 0, durationMs: 12 },
    confidence: { analysisCompleteness: 0 },
    changes: [],
    selection: [{ suite: 'tests/a.test.ts', selected: true, reasons: ['FULL_SUITE'], evidence: [], uncertainties: [], impactConfidence: 0, analysisCompleteness: 0, confidenceLevel: 'UNKNOWN', fallback: false }],
    warnings: [],
    events: [event({ id: 1, type: 'test-pass', suite: 'tests/a.test.ts', test: 'adds numbers', durationMs: 2 }), event({ id: 2, type: 'summary', message: '1 passed, 0 failed, 0 skipped' })],
    result: { success: true, incomplete: false, interrupted: false },
  };
}

test('terminal snapshot: successful full run', () => {
  snapshot('terminal-success', renderTerminal(baseReport(), { width: 80 }));
});

test('terminal snapshot: failures, warnings and errors', () => {
  const data = baseReport();
  data.summary = { ...data.summary, passed: 1, failed: 1, executionErrors: 1, skipped: 1, suites: 2 };
  data.selection = [
    { suite: 'tests/a.test.ts', selected: true, reasons: ['FULL_SUITE'], evidence: [], uncertainties: [], impactConfidence: 0, analysisCompleteness: 0, confidenceLevel: 'UNKNOWN', fallback: false },
    { suite: 'tests/b.test.ts', selected: true, reasons: ['FULL_SUITE'], evidence: [], uncertainties: [], impactConfidence: 0, analysisCompleteness: 0, confidenceLevel: 'UNKNOWN', fallback: false },
  ];
  data.warnings = ['No full-suite manifest configured; discovered scope is not authoritative.'];
  data.events = [
    event({ id: 1, type: 'test-pass', suite: 'tests/a.test.ts', test: 'passes', durationMs: 1, level: 'SUCCESS' }),
    event({ id: 2, type: 'test-fail', suite: 'tests/b.test.ts', test: 'fails <script>alert(1)</script>', durationMs: 3, level: 'ERROR', error: { name: 'AssertionError', message: 'expected true' } }),
    event({ id: 3, type: 'test-skip', suite: 'tests/b.test.ts', test: 'skipped', message: 'not today', level: 'WARNING' }),
    event({ id: 4, type: 'hook-fail', suite: 'tests/b.test.ts', test: 'fails', message: 'afterEach', level: 'ERROR', error: { name: 'Error', message: 'teardown failed' } }),
  ];
  data.result = { success: false, incomplete: false, interrupted: false };
  snapshot('terminal-failure', renderTerminal(data, { width: 80 }));
});

test('terminal snapshot: affected audit details and narrowing gate', () => {
  const data = baseReport();
  data.run.command = 'affected';
  data.changes = [{ status: 'M', path: 'src/leaf.ts' }, { status: 'R', path: 'src/new.ts', oldPath: 'src/old.ts' }];
  data.analysis = {
    filesAnalyzed: 2,
    edges: [{ from: 'tests/a.test.ts', specifier: './a', to: 'tests/a.test.ts', decision: 'resolved' }],
    uncertainties: [{ code: 'INCOMPLETE_GRAPH', message: 'Static analysis is not yet complete enough for safe selection; all candidate suites are selected.' }],
    completeness: 0,
    fallback: 'full-candidate-set',
    graphObservations: { filesVisited: 2, filesRead: 2, edgeDecisions: { resolved: 1 }, fileIssues: [] },
    cache: { enabled: true, directory: '/repo/.tsx-scope/cache', hits: 1, misses: 1, writes: 1, errors: 0 },
    narrowingAudit: {
      mode: 'audit-only', eligible: false,
      changeObservations: [{ path: 'src/leaf.ts', role: 'current', category: 'source' }],
      criteria: [
        { id: 'static-catalog', status: 'blocked', description: 'Static full-suite catalog is validated for the configured discovery scope', details: ['MISSING_FULL_SUITE'] },
        { id: 'runtime-catalog', status: 'unverified', description: 'Runtime suite registration is not independently verified before selection' },
      ],
      evidenceMatchedSuites: [], noEvidenceSuites: ['tests/a.test.ts'],
      runtimeObservations: { status: 'not-run', suitesExpected: 1, suitesCompleted: 0, suitesWithVerifiedRegistrations: 0, runtimeManifestMismatches: [], reasons: ['EXECUTION_NOT_RUN'] },
      comparison: { policy: 'full-fallback', candidates: ['tests/a.test.ts'], observation: 'not-run', reasons: ['EXECUTION_NOT_RUN'], evidenceOnlyPotentialMisses: [] },
    },
  };
  data.selection = [{
    suite: 'tests/a.test.ts', selected: true, reasons: ['FALLBACK'], evidence: [{ kind: 'PRODUCTION_DEPENDENCY', score: 90, path: 'src/leaf.ts', dependencyPath: ['tests/a.test.ts', 'src/leaf.ts'] }],
    uncertainties: [{ code: 'INCOMPLETE_GRAPH', message: 'Static analysis is not yet complete enough for safe selection; all candidate suites are selected.' }],
    impactConfidence: 90, analysisCompleteness: 0, confidenceLevel: 'HIGH',
    confidenceCalculation: { impactConfidence: 90, analysisCompleteness: 0, confidenceLevel: 'HIGH', completenessCeiling: 100, scores: [{ kind: 'PRODUCTION_DEPENDENCY', path: 'src/leaf.ts', score: 90 }], uncertainties: [] },
    graphObservations: { filesVisited: 2, filesRead: 2, edgeDecisions: { resolved: 1 }, fileIssues: [] },
    fallback: true,
  }];
  data.confidence = { analysisCompleteness: 0 };
  data.warnings = ['Analysis is incomplete; falling back to all candidate suites.'];
  data.result = { success: true, incomplete: false, interrupted: false, scopeVerification: { verified: false, reasons: ['MISSING_FULL_SUITE'] } };
  snapshot('terminal-affected-audit', renderTerminal(data, { audit: true, width: 100 }));
});

test('terminal CLI output matches normalized end-to-end snapshot', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'scope-terminal-snapshot-'));
  try {
    mkdirSync(path.join(root, 'tests'));
    const api = pathToFileURL(path.resolve('dist/index.js')).href;
    writeFileSync(path.join(root, 'tests', 'a.test.mjs'), `import {test} from ${JSON.stringify(api)}; test('passes', () => {});`);
    const run = spawnSync(process.execPath, [path.resolve('dist/cli.js'), 'run', '--all', '--root', root], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    const normalized = run.stdout.replace(/Run ID        \S+/, 'Run ID        <run-id>');
    snapshot('terminal-cli-run', normalized);
  } finally { rmSync(root, { recursive: true, force: true }); }
});