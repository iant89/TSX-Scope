import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const cli=path.resolve('dist/cli.js'), api=pathToFileURL(path.resolve('dist/index.js')).href;
function fixture() {
  const root=mkdtempSync(path.join(tmpdir(),'scope-full-')); mkdirSync(path.join(root,'tests')); mkdirSync(path.join(root,'src')); writeFileSync(path.join(root,'src','file.ts'),'');
  writeFileSync(path.join(root,'tsx-scope.config.json'),JSON.stringify({tests:{fullSuite:'full-suite.json'}}));
  const suite=(name:string, body='')=>`import {test} from ${JSON.stringify(api)}; export const suite={name:'${name}',group:'unit',desc:'Test',covers:['src/**']}; test('${name}',()=>{${body}});`;
  writeFileSync(path.join(root,'tests','a.test.mjs'),suite('a')); writeFileSync(path.join(root,'tests','b.test.mjs'),suite('b'));
  writeFileSync(path.join(root,'full-suite.json'),JSON.stringify({suites:['tests/b.test.mjs','tests/a.test.mjs']}));
  return {root,suite};
}
function run(root:string,...args:string[]) { return spawnSync(process.execPath,[cli,...args,'--root',root,'--json'],{encoding:'utf8',timeout:10000}); }

test('configured full suite uses registered order and verifies process count', () => {
  const {root}=fixture(); try {
    const r=run(root,'run','--all','--max-workers','1'); assert.equal(r.status,0,r.stderr); const data=JSON.parse(r.stdout);
    assert.deepEqual(data.selection.map((s:any)=>s.suite),['tests/b.test.mjs','tests/a.test.mjs']);
    assert.deepEqual(data.events.filter((e:any)=>e.type==='test-pass').map((e:any)=>e.test),['b','a']);
    assert.deepEqual(data.summary.suiteVerification,{expected:2,completed:2,verified:true});
  } finally { rmSync(root,{recursive:true,force:true}); }
});

test('orphaned suite blocks all execution, even in a subset run', () => {
  const {root,suite}=fixture(); try {
    const marker=path.join(root,'ran'); writeFileSync(path.join(root,'tests','a.test.mjs'),suite('a',`require('fs').writeFileSync(${JSON.stringify(marker)},'yes')`));
    writeFileSync(path.join(root,'full-suite.json'),JSON.stringify({suites:['tests/a.test.mjs']}));
    for (const args of [['run','--all'],['serial','--files','tests/a.test.mjs']]) {
      const r=run(root,...args); assert.equal(r.status,3,r.stderr); const data=JSON.parse(r.stdout);
      assert.ok(data.catalog.diagnostics.some((d:any)=>d.code==='ORPHANED_SUITE')); assert.equal(data.summary.suitesStarted,0); assert.equal(data.result.incomplete,true); assert.equal(existsSync(marker),false);
    }
  } finally { rmSync(root,{recursive:true,force:true}); }
});

test('explicit files outside the manifest are rejected and reported', () => {
  const {root}=fixture(); try {
    writeFileSync(path.join(root,'other.mjs'),''); const r=run(root,'serial','--files','other.mjs'); assert.equal(r.status,3,r.stderr);
    const data=JSON.parse(r.stdout); assert.ok(data.catalog.diagnostics.some((d:any)=>d.code==='OUTSIDE_FULL_SUITE')); assert.equal(data.summary.suitesStarted,0);
  } finally { rmSync(root,{recursive:true,force:true}); }
});

test('fail-fast and crashes leave full-suite process count unverified', () => {
  const {root,suite}=fixture(); try {
    writeFileSync(path.join(root,'tests','b.test.mjs'),suite('b',"throw new Error('failure')"));
    let r=run(root,'serial','--fail-fast'); assert.equal(r.status,1,r.stderr); let data=JSON.parse(r.stdout);
    assert.deepEqual(data.summary.suiteVerification,{expected:2,completed:1,verified:false}); assert.equal(data.result.incomplete,true);
    writeFileSync(path.join(root,'tests','b.test.mjs'),`${suite('b')}\nprocess.exit(2);`);
    r=run(root,'serial'); assert.equal(r.status,1,r.stderr); data=JSON.parse(r.stdout); assert.deepEqual(data.summary.suiteVerification,{expected:2,completed:1,verified:false});
  } finally { rmSync(root,{recursive:true,force:true}); }
});

test('runtime metadata mismatches prevent suite execution and invalidate full verification', () => {
  const {root,suite}=fixture(); try {
    const marker=path.join(root,'ran');
    writeFileSync(path.join(root,'tests','b.test.mjs'),suite('b',`throw new Error('must not run')`)+"\nsuite.covers.push('src/other');");
    writeFileSync(path.join(root,'tests','a.test.mjs'),suite('a',`globalThis.example = true;`));
    const r=run(root,'serial','--fail-fast'); assert.equal(r.status,3,r.stderr); const data=JSON.parse(r.stdout);
    assert.ok(data.catalog.diagnostics.some((d:any)=>d.code==='RUNTIME_MANIFEST_MISMATCH' && d.path==='tests/b.test.mjs'));
    assert.ok(data.events.some((e:any)=>e.type==='catalog-runtime-error' && e.level==='ERROR'));
    assert.equal(data.summary.failed,0); assert.deepEqual(data.summary.suiteVerification,{expected:2,completed:0,verified:false});
    assert.equal(data.summary.suitesNotStarted,1); assert.equal(data.result.incomplete,true); assert.equal(existsSync(marker),false);
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('runtime metadata mismatch invalidates affected scope and all report formats', () => {
  const {root,suite}=fixture(); try {
    writeFileSync(path.join(root,'tests','b.test.mjs'),suite('b')+"\nsuite.name='changed';");
    execFileSync('git',['init','-q',root]);
    const r=run(root,'affected','--full'); assert.equal(r.status,3,r.stderr); const data=JSON.parse(r.stdout);
    assert.equal(data.result.scopeVerification.verified,false); assert.ok(data.result.scopeVerification.reasons.includes('CATALOG_ERROR'));
    assert.equal(data.summary.catalogErrors,1); assert.equal(data.summary.suiteVerification.verified,false);
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('runtime verification also applies to explicitly selected normalized suite paths', () => {
  const {root,suite}=fixture(); try {
    writeFileSync(path.join(root,'tests','a.test.mjs'),suite('a')+"\nsuite.group='changed';");
    const r=run(root,'serial','--files','./tests/a.test.mjs'); assert.equal(r.status,3,r.stderr);
    assert.ok(JSON.parse(r.stdout).catalog.diagnostics.some((d:any)=>d.code==='RUNTIME_MANIFEST_MISMATCH'));
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('premature finish cannot run tests before metadata validation', () => {
  const {root}=fixture(); try {
    const marker=path.join(root,'ran');
    writeFileSync(path.join(root,'tests','b.test.mjs'),`import {test,finish} from ${JSON.stringify(api)}; import {writeFileSync} from 'node:fs'; export const suite={name:'b',group:'unit',desc:'Test',covers:['src/**']}; test('b',()=>writeFileSync(${JSON.stringify(marker)},'ran')); try { finish(); } catch {} suite.name='changed';`);
    const r=run(root,'serial','--fail-fast'); assert.equal(r.status,3,r.stderr); const data=JSON.parse(r.stdout);
    assert.ok(data.catalog.diagnostics.some((d:any)=>d.code==='RUNTIME_MANIFEST_MISMATCH')); assert.equal(existsSync(marker),false); assert.equal(data.summary.suiteVerification.verified,false);
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('full suite count is unverified when runtime test registration changes', () => {
  const {root}=fixture(); try {
    writeFileSync(path.join(root,'tests','b.test.mjs'),`import {test} from ${JSON.stringify(api)}; export const suite={name:'b',group:'unit',desc:'Test',covers:['src/**']}; test('b',()=>{test('late',()=>{});});`);
    const r=run(root,'serial','--fail-fast'); assert.equal(r.status,1,r.stderr); const data=JSON.parse(r.stdout);
    assert.deepEqual(data.summary.suiteVerification,{expected:2,completed:0,verified:false});
    assert.ok(data.events.some((e:any)=>e.type==='registration-verification' && !e.verified));
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('symlinked full-suite manifest blocks execution', async () => {
  const {symlinkSync,unlinkSync}=await import('node:fs');
  const {root}=fixture(); const outside=mkdtempSync(path.join(tmpdir(),'scope-manifest-outside-')); try {
    writeFileSync(path.join(outside,'full-suite.json'),JSON.stringify({suites:['tests/a.test.mjs','tests/b.test.mjs']}));
    unlinkSync(path.join(root,'full-suite.json')); symlinkSync(path.join(outside,'full-suite.json'),path.join(root,'full-suite.json'));
    const r=run(root,'run','--all'); assert.equal(r.status,3,r.stderr); const data=JSON.parse(r.stdout);
    assert.ok(data.catalog.diagnostics.some((d:any)=>d.code==='INVALID_FULL_SUITE')); assert.equal(data.summary.suitesStarted,0);
  } finally {rmSync(root,{recursive:true,force:true});rmSync(outside,{recursive:true,force:true});}
});

test('declared full-suite count is validated before execution and reconciled with process completion', () => {
  const {root}=fixture(); try {
    const manifest=path.join(root,'full-suite.json');
    writeFileSync(manifest,JSON.stringify({suites:['tests/b.test.mjs','tests/a.test.mjs'],suiteCount:3}));
    let r=run(root,'run','--all'); assert.equal(r.status,3,r.stderr); let data=JSON.parse(r.stdout);
    assert.ok(data.catalog.diagnostics.some((d:any)=>d.code==='FULL_SUITE_COUNT_MISMATCH')); assert.equal(data.summary.suitesStarted,0);
    writeFileSync(manifest,JSON.stringify({suites:['tests/b.test.mjs','tests/a.test.mjs'],suiteCount:2}));
    r=run(root,'run','--all'); assert.equal(r.status,0,r.stderr); data=JSON.parse(r.stdout);
    assert.equal(data.catalog.expectedSuiteCount,2); assert.deepEqual(data.summary.suiteVerification,{expected:2,completed:2,verified:true});
  } finally {rmSync(root,{recursive:true,force:true});}
});
