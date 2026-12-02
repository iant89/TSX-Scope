#!/usr/bin/env node
/**
 * Publish gate: pack the package, install it into a clean temporary consumer,
 * and verify the bin, public API, types and an isolated suite run.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packed = execFileSync('npm', ['pack', '--silent'], { cwd: root, encoding: 'utf8' }).trim().split('\n').pop();
if (!packed) throw new Error('npm pack did not produce a tarball');
const tarball = path.join(root, packed);
const consumer = mkdtempSync(path.join(tmpdir(), 'tsx-scope-package-'));
try {
  writeFileSync(path.join(consumer, 'package.json'), JSON.stringify({ name: 'consumer', private: true, type: 'module' }));
  execFileSync('npm', ['install', '--silent', '--no-audit', '--no-fund', tarball], { cwd: consumer, stdio: 'inherit' });
  const cli = path.join(consumer, 'node_modules', '.bin', 'tsx-scope');
  if (!existsSync(cli)) throw new Error('Installed package is missing the tsx-scope executable');
  mkdirSync(path.join(consumer, 'tests'));
  mkdirSync(path.join(consumer, 'src'));
  writeFileSync(path.join(consumer, 'src', 'value.ts'), 'export const value = 1;\n');
  writeFileSync(path.join(consumer, 'tests', 'smoke.test.ts'), `import { group, test, assertMatches, objectContaining } from 'tsx-scope';
export const suite = { name: 'consumer:smoke', group: 'smoke', desc: 'Installed consumer smoke test', covers: ['src/**'] };
group('consumer', () => { test('runs from the packed artifact', () => assertMatches({ value: 1, extra: true }, objectContaining({ value: 1 }))); });
`);
  writeFileSync(path.join(consumer, 'full-suite.json'), JSON.stringify({ suites: ['tests/smoke.test.ts'], suiteCount: 1 }));
  writeFileSync(path.join(consumer, 'tsx-scope.config.json'), JSON.stringify({ tests: { roots: ['tests'], patterns: ['**/*.test.ts'], fullSuite: 'full-suite.json' } }));
  writeFileSync(path.join(consumer, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true } }));
  const output = execFileSync(process.execPath, [cli, 'run', '--all', '--json'], { cwd: consumer, encoding: 'utf8' });
  const report = JSON.parse(output);
  if (!report.result.success || report.summary.passed !== 1 || report.summary.suiteVerification?.verified !== true) {
    throw new Error('Packed artifact did not produce a verified successful run');
  }
  if (!existsSync(path.join(consumer, 'node_modules', 'tsx-scope', 'dist', 'index.d.ts'))) throw new Error('Packed artifact is missing public type declarations');
  // The packed declarations must be usable on their own: type-check a consumer
  // file that names the public API, so a missing export fails the publish gate.
  writeFileSync(path.join(consumer, 'public-api.ts'), `import { assertCallCount, callRecorder, spyFunction, spyOn, useFakeTimers, advanceTimersByTime, objectContaining, assertMatches } from 'tsx-scope';
import type { CallRecord, SpiedFunction, SpyFunction } from 'tsx-scope';
const target = { add(a: number, b: number): number { return a + b; } };
const spied: SpiedFunction<(a: number, b: number) => number> = spyOn(target, 'add');
const total: number = spied(1, 2);
const spy: SpyFunction<(x: number) => number> = spyFunction((x: number) => x);
const records: CallRecord[] = spy.calls;
assertCallCount(spied, 1);
assertMatches(records, objectContaining([]));
useFakeTimers(); advanceTimersByTime(10);
export { total, records };
`);
  writeFileSync(path.join(consumer, 'tsconfig.typecheck.json'), JSON.stringify({ compilerOptions: { strict: true, target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', noEmit: true, skipLibCheck: true, types: [] }, files: ['public-api.ts'] }));
  const tsc = path.join(consumer, 'node_modules', '.bin', 'tsc');
  if (!existsSync(tsc)) throw new Error('Packed artifact did not install the TypeScript dependency needed to check public types');
  try {
    execFileSync(tsc, ['-p', 'tsconfig.typecheck.json'], { cwd: consumer, stdio: 'pipe', encoding: 'utf8' });
  } catch (error) {
    throw new Error(`Packed public type declarations do not compile in a consumer: ${error.stdout || error.message}`);
  }
  if (!existsSync(path.join(consumer, 'node_modules', 'tsx-scope', 'dist', 'adapter-loader.mjs'))) throw new Error('Packed artifact is missing the execution alias loader');
  // Exercise the loader from the installed artifact, not the checkout. The
  // foreign API calls finish during module evaluation; only the trusted bridge
  // may defer it. Runtime catalog and registration checks still have to pass.
  writeFileSync(path.join(consumer, 'bridge.ts'), `export { test, group } from 'tsx-scope';
export function finish() { return Promise.resolve(); }
`);
  writeFileSync(path.join(consumer, 'tests', 'smoke.test.ts'), `import { test, finish } from 'foreign-runner';
export const suite = { name: 'consumer:smoke', group: 'smoke', desc: 'Installed consumer smoke test', covers: ['src/**'] };
test('adapted suite from packed artifact', () => {});
finish();
`);
  writeFileSync(path.join(consumer, 'tsx-scope.config.json'), JSON.stringify({ tests: { roots: ['tests'], patterns: ['**/*.test.ts'], fullSuite: 'full-suite.json' }, execution: { aliases: { 'foreign-runner': 'bridge.ts' } } }));
  const adapted = JSON.parse(execFileSync(process.execPath, [cli, 'run', '--all', '--json'], { cwd: consumer, encoding: 'utf8' }));
  if (!adapted.result.success || adapted.summary.passed !== 1 || adapted.summary.suiteVerification?.verified !== true ||
      adapted.events.find(event => event.type === 'registration-verification')?.verified !== true) {
    throw new Error('Packed artifact did not verify the adapted suite');
  }
  console.log(`Packed artifact verified: ${packed} (direct and adapted consumer runs passed)`);
} finally {
  rmSync(consumer, { recursive: true, force: true });
  rmSync(tarball, { force: true });
}
