import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { validateCatalog } from '../src/catalog/validator.js';

function fixture() { const root = mkdtempSync(path.join(tmpdir(), 'scope-catalog-')); mkdirSync(path.join(root, 'tests')); mkdirSync(path.join(root, 'src')); writeFileSync(path.join(root, 'src', 'foo.ts'), ''); return root; }
function suite(name: string, cover = 'src/**') { return `export const suite = { name: ${JSON.stringify(name)}, group: 'core', desc: 'Core tests', covers: [${JSON.stringify(cover)}] } as const;`; }

test('checks static metadata and full suite without executing test files', async () => {
  const root = fixture(); try {
    writeFileSync(path.join(root, 'tests', 'a.test.ts'), `/**\n * @suite core.a\n * @group core\n * @desc Core tests\n * @covers src/**\n */\n${suite('core.a')}\nthrow new Error('must not execute');`);
    writeFileSync(path.join(root, 'tests', 'b.test.ts'), suite('core.b', 'src/foo.ts'));
    writeFileSync(path.join(root, 'full-suite.json'), JSON.stringify({ suites: ['tests/a.test.ts', 'tests/b.test.ts'] }));
    const catalog = await validateCatalog(root, ['tests/a.test.ts', 'tests/b.test.ts'], 'full-suite.json');
    assert.deepEqual(catalog.diagnostics, []); assert.equal(catalog.suites.length, 2); assert.equal(catalog.complete, false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('detects parse errors, invalid metadata, duplicate names and registration errors', async () => {
  const root = fixture(); try {
    writeFileSync(path.join(root, 'tests', 'a.test.ts'), `/**\n * @suite wrong\n */\n${suite('same', 'missing/**')}`);
    writeFileSync(path.join(root, 'tests', 'b.test.ts'), suite('same', '../escape/**'));
    writeFileSync(path.join(root, 'tests', 'c.test.ts'), 'export const suite = getSuite();');
    writeFileSync(path.join(root, 'tests', 'd.test.ts'), 'export const suite = {');
    writeFileSync(path.join(root, 'full-suite.json'), JSON.stringify({ suites: ['tests/a.test.ts', 'tests/a.test.ts', 'tests/missing.test.ts', '../bad'] }));
    const catalog = await validateCatalog(root, ['tests/a.test.ts','tests/b.test.ts','tests/c.test.ts','tests/d.test.ts'], 'full-suite.json');
    const codes = new Set(catalog.diagnostics.map(d => d.code));
    for (const code of ['HEADER_MANIFEST_MISMATCH','INVALID_COVERAGE','DUPLICATE_SUITE','MISSING_MANIFEST','PARSE_ERROR','DUPLICATE_FULL_SUITE_PATH','UNKNOWN_FULL_SUITE_PATH','INVALID_FULL_SUITE_PATH','ORPHANED_SUITE']) assert.ok(codes.has(code), code);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('check returns catalog errors or incomplete verification, with structured diagnostics', () => {
  const root = fixture(); try {
    const marker = path.join(root, 'executed');
    writeFileSync(path.join(root, 'tests', 'a.test.ts'), `${suite('core.a')}\nrequire('fs').writeFileSync(${JSON.stringify(marker)}, 'bad');`);
    writeFileSync(path.join(root, 'tsx-scope.config.json'), JSON.stringify({ tests: { fullSuite: 'full-suite.json' } }));
    writeFileSync(path.join(root, 'full-suite.json'), JSON.stringify({ suites: [] }));
    const cli = path.resolve('dist/cli.js');
    let r = spawnSync(process.execPath, [cli, 'check', '--root', root, '--json'], { encoding: 'utf8' });
    assert.equal(r.status, 3, r.stderr); let report = JSON.parse(r.stdout); assert.ok(report.catalog.diagnostics.some((d: any) => d.code === 'ORPHANED_SUITE')); assert.equal(report.result.success, false); assert.equal(existsSync(marker), false);
    writeFileSync(path.join(root, 'full-suite.json'), JSON.stringify({ suites: ['tests/a.test.ts'] }));
    r = spawnSync(process.execPath, [cli, 'check', '--root', root, '--json'], { encoding: 'utf8' });
    assert.equal(r.status, 5, r.stderr); report = JSON.parse(r.stdout); assert.deepEqual(report.catalog.diagnostics, []); assert.equal(report.result.incomplete, true);
    r = spawnSync(process.execPath, [cli, 'check', '--root', root, '--files', 'tests/a.test.ts'], { encoding: 'utf8' }); assert.equal(r.status, 64);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
