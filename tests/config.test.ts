import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const cli = path.resolve('dist/cli.js');
function run(cwd: string, ...args: string[]) { return spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8' }); }
function fixture() { const root = mkdtempSync(path.join(tmpdir(), 'tsx-scope-config-')); mkdirSync(path.join(root, 'specs', 'nested'), { recursive: true }); writeFileSync(path.join(root, 'specs', 'nested', 'a.case.ts'), ''); writeFileSync(path.join(root, 'specs', 'nested', 'ignored.test.ts'), ''); return root; }

test('config formats configure roots, patterns, timeout and CLI overrides', () => {
  for (const [extension, body] of [
    ['json', JSON.stringify({ tests: { roots: ['specs'], patterns: ['**/*.case.ts'] }, timeout: 1000, logging: { saveHtml: true, directory: 'reports' } })],
    ['mjs', "export default { tests: { roots: ['specs'], patterns: ['**/*.case.ts'] }, timeout: 1000, logging: { saveHtml: true, directory: 'reports' } };"],
    ['js', "module.exports = { tests: { roots: ['specs'], patterns: ['**/*.case.ts'] }, timeout: 1000, logging: { saveHtml: true, directory: 'reports' } };"],
    ['ts', "const timeout: number = 1000; export default { tests: { roots: ['specs'], patterns: ['**/*.case.ts'] }, timeout, logging: { saveHtml: true, directory: 'reports' } };"],
  ]) {
    const root = fixture(); try {
      writeFileSync(path.join(root, `tsx-scope.config.${extension}`), body);
      const result = run(root, 'run', '--all', '--dry-run', '--json', '--timeout', '2000', '--no-save-log');
      assert.equal(result.status, 0, `${extension}: ${result.stderr}`); const data = JSON.parse(result.stdout);
      assert.equal(data.repository.root, root); assert.equal(data.configuration.timeout, 2000);
      assert.deepEqual(data.selection.map((x: any) => x.suite), ['specs/nested/a.case.ts']); assert.equal(data.report, undefined);
      const saved = run(root, 'run', '--all', '--dry-run', '--json'); assert.equal(saved.status, 0, saved.stderr);
      assert.match(JSON.parse(saved.stdout).report, /reports/);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
});

test('execution.suiteTimeout configures the hard suite timeout independently of timeout', () => {
  const root = fixture(); try {
    writeFileSync(path.join(root, 'tsx-scope.config.json'), JSON.stringify({ tests: { roots: ['specs'], patterns: ['**/*.case.ts'] }, timeout: 1000, execution: { suiteTimeout: 45000 } }));
    const data = JSON.parse(run(root, 'run', '--all', '--dry-run', '--json').stdout);
    assert.equal(data.configuration.timeout, 1000); assert.equal(data.configuration.suiteTimeout, 45000);
    assert.equal(JSON.parse(run(root, 'run', '--all', '--dry-run', '--json', '--suite-timeout', '9000').stdout).configuration.suiteTimeout, 9000);
    assert.equal(run(root, 'run', '--all', '--dry-run', '--suite-timeout', 'nope').status, 64);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('discovery walks up and explicit root and config precedence work', () => {
  const root = fixture(); try {
    writeFileSync(path.join(root, 'tsx-scope.config.json'), JSON.stringify({ tests: { roots: ['specs'], patterns: ['**/*.case.ts'] } }));
    const child = path.join(root, 'specs', 'nested');
    let r = run(child, 'serial', '--dry-run', '--json'); assert.equal(r.status, 0, r.stderr); assert.equal(JSON.parse(r.stdout).repository.root, root);
    const alternate = path.join(root, 'alternate'); mkdirSync(path.join(alternate, 'tests'), { recursive: true }); writeFileSync(path.join(alternate, 'tests', 'z.test.js'), '');
    r = run(root, 'serial', '--dry-run', '--json', '--root', alternate); assert.equal(r.status, 0, r.stderr); assert.equal(JSON.parse(r.stdout).selection[0].suite, 'tests/z.test.js');
    r = run(root, 'serial', '--dry-run', '--json', '--config', 'tsx-scope.config.json'); assert.equal(r.status, 0, r.stderr); assert.equal(JSON.parse(r.stdout).repository.root, root);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('invalid and unsupported configuration fails explicitly', () => {
  const root = fixture(); try {
    const file = path.join(root, 'tsx-scope.config.json');
    for (const config of [{ tests: { roots: ['../outside'] } }, { tests: { patterns: [] } }, { selection: { fallback: 'full-suite' } }, { logging: { saveHtml: 'yes' } }, { cache: { enabled: 'yes' } }, { cache: { directory: '../outside' } }, { timeout: -1 }, { execution: { suiteTimeout: 0 } }, { execution: { suiteTimeout: 1.5 } }, { execution: { suiteTimeout: '5000' } }]) {
      writeFileSync(file, JSON.stringify(config)); const r = run(root, 'run', '--all', '--json'); assert.equal(r.status, 2); assert.equal(r.stdout, ''); assert.match(r.stderr, /TSX-Scope:/);
    }
    writeFileSync(file, '{'); assert.equal(run(root, 'check').status, 2);
    assert.equal(run(root, 'check', '--config', 'missing.json').status, 2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('git root and package root discovery work without config', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'tsx-scope-root-')); try {
    mkdirSync(path.join(root, 'tests')); writeFileSync(path.join(root, 'tests', 'a.test.js'), ''); mkdirSync(path.join(root, 'child'));
    writeFileSync(path.join(root, 'package.json'), '{}');
    let r = run(path.join(root, 'child'), 'serial', '--dry-run', '--json'); assert.equal(r.status, 0, r.stderr); assert.equal(JSON.parse(r.stdout).repository.root, root);
    execFileSync('git', ['init', '-q', root]); r = run(path.join(root, 'child'), 'serial', '--dry-run', '--json'); assert.equal(r.status, 0, r.stderr); assert.equal(JSON.parse(r.stdout).repository.root, root);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('config output does not corrupt JSON stdout and log flags use last override', () => {
  const root = fixture(); try {
    writeFileSync(path.join(root, 'tsx-scope.config.mjs'), "console.log('config message'); export default {tests:{roots:['specs'],patterns:['**/*.case.ts']},logging:{saveHtml:true}};");
    const r = run(root, 'serial', '--dry-run', '--json', '--save-log', '--no-save-log');
    assert.equal(r.status, 0, r.stderr); assert.match(r.stderr, /config message/);
    const data = JSON.parse(r.stdout); assert.equal(data.report, undefined); assert.equal(data.configuration.logging.saveHtml, false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('configured base is used and --base overrides it', () => {
  const root = fixture(); try {
    execFileSync('git', ['init', '-q', root]);
    execFileSync('git', ['-C', root, 'config', 'user.email', 'test@example.com']);
    execFileSync('git', ['-C', root, 'config', 'user.name', 'Test']);
    execFileSync('git', ['-C', root, 'add', '.']);
    execFileSync('git', ['-C', root, 'commit', '-qm', 'base']);
    writeFileSync(path.join(root, 'tsx-scope.config.json'), JSON.stringify({ tests: { roots: ['specs'], patterns: ['**/*.case.ts'] }, git: { defaultBase: 'missing-ref' } }));
    assert.notEqual(run(root, 'affected', '--print', '--json').status, 0);
    const r = run(root, 'affected', '--print', '--json', '--base', 'HEAD'); assert.equal(r.status, 5, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout).changes, [{status:'??',path:'tsx-scope.config.json'}]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('symlinked configured test roots and symlinked root ancestors are rejected', async () => {
  const {symlinkSync} = await import('node:fs');
  const root=mkdtempSync(path.join(tmpdir(),'tsx-scope-link-root-')), outside=mkdtempSync(path.join(tmpdir(),'tsx-scope-link-outside-')); try {
    mkdirSync(path.join(outside,'nested')); writeFileSync(path.join(outside,'nested','a.test.js'),'');
    symlinkSync(outside,path.join(root,'linked'),'dir');
    for (const dir of ['linked','linked/nested']) {
      writeFileSync(path.join(root,'tsx-scope.config.json'),JSON.stringify({tests:{roots:[dir]}}));
      const result=run(root,'affected','--full','--json'); assert.equal(result.status,2,result.stderr); assert.match(result.stderr,/Symlinked catalog paths/);
    }
  } finally {rmSync(root,{recursive:true,force:true});rmSync(outside,{recursive:true,force:true});}
});

test('documented cache configuration is accepted and applied', () => {
  const root = fixture(); try {
    writeFileSync(path.join(root, 'tsx-scope.config.json'), JSON.stringify({ tests: { roots: ['specs'], patterns: ['**/*.case.ts'] }, cache: { enabled: false, directory: 'cache-here' } }));
    const result = run(root, 'run', '--all', '--dry-run', '--json', '--no-save-log');
    assert.equal(result.status, 0, result.stderr); const data = JSON.parse(result.stdout);
    assert.deepEqual(data.configuration.cache, { enabled: false, directory: 'cache-here' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
