import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { analyzeImpact } from '../src/analysis/impact.js';
import { ExtractionCache, EXTRACTION_CACHE_VERSION } from '../src/analysis/extraction-cache.js';

const cli = path.resolve('dist/cli.js');
function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'scope-cache-'));
  mkdirSync(path.join(root, 'tests')); mkdirSync(path.join(root, 'src'));
  writeFileSync(path.join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@app/*': ['src/*'] } } }));
  writeFileSync(path.join(root, 'tests', 'a.test.ts'), `export const suite={name:'a',group:'core',desc:'A',covers:['src/**']}; import {x} from '@app/middle'; import {readFileSync} from 'node:fs'; readFileSync('data.json'); export {x};`);
  writeFileSync(path.join(root, 'src', 'middle.ts'), `export {x} from './leaf';`);
  writeFileSync(path.join(root, 'src', 'leaf.ts'), 'export const x=1;');
  execFileSync('git', ['init', '-q', root]);
  execFileSync('git', ['-C', root, 'config', 'user.email', 'test@example.com']);
  execFileSync('git', ['-C', root, 'config', 'user.name', 'Test']);
  execFileSync('git', ['-C', root, 'add', '.']);
  execFileSync('git', ['-C', root, 'commit', '-qm', 'base']);
  return root;
}
function comparable(result: Awaited<ReturnType<typeof analyzeImpact>>) {
  return {
    selection: result.selection.map(item => ({ suite: item.suite, reasons: item.reasons, evidence: item.evidence, impactConfidence: item.impactConfidence, confidenceLevel: item.confidenceLevel })),
    edges: result.analysis.edges,
    uncertainties: result.analysis.uncertainties,
    observations: result.analysis.graphObservations,
    completeness: result.analysis.completeness,
  };
}

test('cache hits preserve evidence, edges, observations and uncertainty exactly', async () => {
  const root = fixture();
  try {
    const first = await analyzeImpact(root, ['tests/a.test.ts'], [{ status: 'M', path: 'src/leaf.ts' }]);
    const second = await analyzeImpact(root, ['tests/a.test.ts'], [{ status: 'M', path: 'src/leaf.ts' }]);
    assert.deepEqual(comparable(second), comparable(first));
    assert.equal(second.analysis.cache?.enabled, true);
    assert.ok(second.analysis.cache!.hits > 0, 'expected content-addressed cache hits');
    assert.equal(second.analysis.cache!.misses, 0);
    assert.ok(first.analysis.cache!.writes > 0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('editing a file is a cache miss and removes stale specifiers and findings', async () => {
  const root = fixture();
  try {
    await analyzeImpact(root, ['tests/a.test.ts'], []);
    writeFileSync(path.join(root, 'src', 'middle.ts'), `export {x} from './leaf'; import 'node:child_process';`);
    const result = await analyzeImpact(root, ['tests/a.test.ts'], []);
    assert.ok(result.analysis.cache!.misses > 0);
    assert.ok(result.analysis.edges.some(edge => edge.specifier === 'node:child_process'));
    assert.ok(result.analysis.uncertainties.some(u => u.code === 'SUBPROCESS_DEPENDENCY' && u.path === 'src/middle.ts'));
    assert.ok(result.analysis.uncertainties.some(u => u.code === 'RUNTIME_RESOURCE' && u.path === 'tests/a.test.ts'));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('disabled and in-memory cache never read or write state', async () => {
  const root = fixture();
  try {
    const disabled = await analyzeImpact(root, ['tests/a.test.ts'], [], root, undefined, undefined, { enabled: false });
    assert.deepEqual(disabled.analysis.cache, { enabled: false, hits: 0, misses: 0, writes: 0, errors: 0 });
    assert.equal(existsSync(path.join(root, '.tsx-scope')), false);

    const memory = new ExtractionCache({ root, enabled: true, directory: '.tsx-scope/cache' });
    const first = await memory.read('src/leaf.ts', 'export const x=1;');
    assert.equal(first, undefined);
    await memory.write('src/leaf.ts', 'export const x=1;', { parseDiagnostics: [], findings: [], specifiers: [] });
    assert.deepEqual(await memory.read('src/leaf.ts', 'export const x=1;'), { parseDiagnostics: [], findings: [], specifiers: [] });
    assert.deepEqual(memory.statistics(), { enabled: true, directory: path.join(root, '.tsx-scope/cache'), hits: 1, misses: 1, writes: 1, errors: 0 });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('corrupt cache entries are ignored and replaced without changing results', async () => {
  const root = fixture();
  try {
    const first = await analyzeImpact(root, ['tests/a.test.ts'], [{ status: 'M', path: 'src/leaf.ts' }]);
    const cacheDir = path.join(root, '.tsx-scope', 'cache', 'ast-v' + EXTRACTION_CACHE_VERSION);
    const files: string[] = [];
    const walk = (dir: string) => { for (const entry of readdirSync(dir, { withFileTypes: true })) entry.isDirectory() ? walk(path.join(dir, entry.name)) : files.push(path.join(dir, entry.name)); };
    walk(cacheDir);
    assert.ok(files.length > 0);
    writeFileSync(files[0], '{corrupt');
    const second = await analyzeImpact(root, ['tests/a.test.ts'], [{ status: 'M', path: 'src/leaf.ts' }]);
    assert.deepEqual(comparable(second), comparable(first));
    assert.ok(second.analysis.cache!.errors > 0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('CLI cache controls populate stats and never narrow selection', () => {
  const root = fixture();
  try {
    const run = (...args: string[]) => spawnSync(process.execPath, [cli, 'affected', '--root', root, '--print', '--json', ...args], { encoding: 'utf8', timeout: 15000 });
    const cold = run('--no-cache');
    assert.equal(cold.status, 5, cold.stderr);
    const coldData = JSON.parse(cold.stdout);
    assert.deepEqual(coldData.configuration.cache, { enabled: false, directory: '.tsx-scope/cache' });
    assert.equal(coldData.analysis.cache.enabled, false);
    assert.equal(existsSync(path.join(root, '.tsx-scope', 'cache')), false);

    const first = run();
    assert.equal(first.status, 5, first.stderr);
    assert.ok(JSON.parse(first.stdout).analysis.cache.misses > 0);
    const second = run('--cache-dir', '.tsx-scope/cache');
    assert.equal(second.status, 5, second.stderr);
    const data = JSON.parse(second.stdout);
    assert.ok(data.analysis.cache.hits > 0);
    assert.ok(data.selection.every((s: { fallback: boolean; selected: boolean }) => s.fallback && s.selected));
    assert.equal(data.result.scopeVerification.verified, false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('TSX-Scope state is excluded from affected changes only inside the configured project', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'scope-cache-state-'));
  const project = path.join(root, 'packages', 'app');
  try {
    mkdirSync(path.join(project, 'tests'), { recursive: true });
    mkdirSync(path.join(project, 'src'));
    writeFileSync(path.join(project, 'tests', 'a.test.ts'), `export const suite={name:'a',group:'core',desc:'A',covers:['src/**']};`);
    writeFileSync(path.join(project, 'src', 'a.ts'), 'export const a=1;');
    writeFileSync(path.join(root, 'outside.txt'), 'base');
    execFileSync('git', ['init', '-q', root]);
    execFileSync('git', ['-C', root, 'config', 'user.email', 'test@example.com']);
    execFileSync('git', ['-C', root, 'config', 'user.name', 'Test']);
    execFileSync('git', ['-C', root, 'add', '.']);
    execFileSync('git', ['-C', root, 'commit', '-qm', 'base']);

    // Prime the cache, which creates nested .tsx-scope state.
    await analyzeImpact(project, ['tests/a.test.ts'], []);
    assert.ok(existsSync(path.join(project, '.tsx-scope', 'cache')));
    const stateRun = spawnSync(process.execPath, [cli, 'affected', '--root', project, '--print', '--json'], { encoding: 'utf8', timeout: 15000 });
    assert.equal(stateRun.status, 5, stateRun.stderr);
    const stateData = JSON.parse(stateRun.stdout);
    assert.ok(!stateData.changes.some((change: { path: string }) => change.path.includes('.tsx-scope')));
    assert.ok(stateData.warnings.some((warning: string) => warning.includes('state-directory changes were excluded')));

    // Moving a source into state is still a project deletion; raw extraction
    // caches must never contain source text.
    mkdirSync(path.join(project, '.tsx-scope', 'logs'), { recursive: true });
    execFileSync('git', ['-C', root, 'mv', 'packages/app/src/a.ts', 'packages/app/.tsx-scope/logs/a.ts']);
    const movedRun = spawnSync(process.execPath, [cli, 'affected', '--root', project, '--print', '--json'], { encoding: 'utf8', timeout: 15000 });
    assert.equal(movedRun.status, 5, movedRun.stderr);
    const movedData = JSON.parse(movedRun.stdout);
    assert.ok(movedData.changes.some((change: { path: string }) => change.path === 'packages/app/src/a.ts'));
    assert.ok(movedData.analysis.uncertainties.some((u: { code: string }) => u.code === 'DELETED_DEPENDENCY'));
    const cacheRoot = path.join(project, '.tsx-scope', 'cache');
    const assertNoSource = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const absolute = path.join(dir, entry.name);
        if (entry.isDirectory()) assertNoSource(absolute);
        else assert.ok(!readFileSync(absolute, 'utf8').includes('export const a=1'));
      }
    };
    assertNoSource(cacheRoot);
    execFileSync('git', ['-C', root, 'mv', 'packages/app/.tsx-scope/logs/a.ts', 'packages/app/src/a.ts']);

    // A path outside the project that merely resembles state remains visible.
    writeFileSync(path.join(root, 'outside.txt'), 'changed');
    const outsideRun = spawnSync(process.execPath, [cli, 'affected', '--root', project, '--print', '--json'], { encoding: 'utf8', timeout: 15000 });
    assert.equal(outsideRun.status, 5, outsideRun.stderr);
    const outsideData = JSON.parse(outsideRun.stdout);
    assert.ok(outsideData.changes.some((change: { path: string }) => change.path === 'outside.txt'));
    assert.ok(outsideData.analysis.uncertainties.some((u: { code: string }) => u.code === 'OUTSIDE_ROOT_CHANGE'));
  } finally { rmSync(root, { recursive: true, force: true }); }
});
