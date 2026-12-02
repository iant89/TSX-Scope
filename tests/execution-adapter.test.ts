import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const api = pathToFileURL(path.resolve('dist/index.js')).href;
const cli = path.resolve('dist/cli.js');
function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'scope-adapter-'));
  mkdirSync(path.join(root, 'tests'));
  writeFileSync(path.join(root, 'tsx-scope.config.json'), JSON.stringify({execution:{aliases:{'foreign-runner':'bridge.mjs'}}}));
  writeFileSync(path.join(root, 'bridge.mjs'), `import * as scope from ${JSON.stringify(api)};
    export const test=scope.test, group=scope.group, beforeEach=scope.beforeEach;
    export function finish() { return Promise.resolve(); }`);
  return root;
}
function run(root:string) { const result=spawnSync(process.execPath,[cli,'serial','--root',root,'--json'],{encoding:'utf8',timeout:10000}); return {status:result.status,data:JSON.parse(result.stdout),stderr:result.stderr}; }
test('trusted alias defers module-scope finish and keeps registration verification', () => {
  const root=fixture(); try {
    writeFileSync(path.join(root,'tests','a.test.mjs'),`import {test,finish} from 'foreign-runner'; test('one',()=>{}); finish();`);
    const result=run(root); assert.equal(result.status,0,result.stderr);
    assert.equal(result.data.summary.passed,1);
    assert.equal(result.data.events.find((e:any)=>e.type==='registration-verification').verified,true);
  } finally {rmSync(root,{recursive:true,force:true});}
});
test('adapter cannot hide direct premature finish or registration mutation', () => {
  const root=fixture(); try {
    writeFileSync(path.join(root,'tests','a.test.mjs'),`import {test,finish} from ${JSON.stringify(api)}; test('one',()=>{}); try { finish(); } catch {}`);
    let result=run(root); assert.equal(result.status,1); assert.equal(result.data.summary.passed,0);
    writeFileSync(path.join(root,'tests','a.test.mjs'),`import {test,finish} from 'foreign-runner'; test('one',()=>test('late',()=>{})); finish();`);
    result=run(root); assert.equal(result.status,1); assert.equal(result.data.events.find((e:any)=>e.type==='registration-verification').verified,false);
  } finally {rmSync(root,{recursive:true,force:true});}
});
test('runtime metadata validation precedes adapted execution', () => {
  const root=fixture(); try {
    writeFileSync(path.join(root,'tests','a.test.mjs'),`import {test,finish} from 'foreign-runner'; export const suite={name:'a',group:'unit',desc:'A',covers:['src/**']}; test('one',()=>{}); finish(); suite.name='changed';`);
    mkdirSync(path.join(root,'src')); writeFileSync(path.join(root,'src','a.ts'),'');
    writeFileSync(path.join(root,'full-suite.json'),JSON.stringify({suites:['tests/a.test.mjs']}));
    writeFileSync(path.join(root,'tsx-scope.config.json'),JSON.stringify({tests:{fullSuite:'full-suite.json'},execution:{aliases:{'foreign-runner':'bridge.mjs'}}}));
    const result=run(root); assert.equal(result.status,3,result.stderr); assert.equal(result.data.summary.passed,0);
    assert.ok(result.data.events.some((e:any)=>e.type==='catalog-runtime-error'));
  } finally {rmSync(root,{recursive:true,force:true});}
});
test('adapter timeout is incomplete and cannot start a later test', () => {
  const root=fixture(); try {
    writeFileSync(path.join(root,'tests','a.test.mjs'),`import {test,finish} from 'foreign-runner'; test('hang',()=>new Promise(()=>{})); test('later',()=>{}); finish();`);
    const result=spawnSync(process.execPath,[cli,'serial','--root',root,'--timeout','700','--json'],{encoding:'utf8',timeout:10000});
    assert.equal(result.status,1,result.stderr); const data=JSON.parse(result.stdout);
    assert.ok(data.events.some((e:any)=>e.type==='timeout'));
    assert.ok(!data.events.some((e:any)=>e.type==='test-start' && e.test==='later'));
    assert.equal(data.result.incomplete,true);
  } finally {rmSync(root,{recursive:true,force:true});}
});
test('adapted suites execute in separate processes', () => {
  const root=fixture(); try {
    writeFileSync(path.join(root,'tests','a.test.mjs'),`import {test,finish} from 'foreign-runner'; test('sets global',()=>{globalThis.marker=true}); finish();`);
    writeFileSync(path.join(root,'tests','b.test.mjs'),`import {test,finish} from 'foreign-runner'; test('fresh global',()=>{if(globalThis.marker) throw Error('leaked')}); finish();`);
    const result=run(root); assert.equal(result.status,0,result.stderr); assert.equal(result.data.summary.passed,2);
    assert.equal(result.data.events.filter((e:any)=>e.type==='registration-verification' && e.verified).length,2);
  } finally {rmSync(root,{recursive:true,force:true});}
});
test('execution alias targets must be files inside root without symlinks', async () => {
  const {symlinkSync}=await import('node:fs');
  for (const target of ['missing.mjs','../outside.mjs','linked.mjs']) {
    const root=fixture(); try {
      if (target==='linked.mjs') symlinkSync(path.join(root,'bridge.mjs'),path.join(root,target));
      writeFileSync(path.join(root,'tsx-scope.config.json'),JSON.stringify({execution:{aliases:{'foreign-runner':target}}}));
      const result=spawnSync(process.execPath,[cli,'serial','--root',root,'--json'],{encoding:'utf8'});
      assert.equal(result.status,2,result.stderr);
      assert.match(result.stderr,/execution alias/);
    } finally {rmSync(root,{recursive:true,force:true});}
  }
});
function exec(root:string, extra:string[]) { const result=spawnSync(process.execPath,[cli,'serial','--root',root,'--json',...extra],{encoding:'utf8',timeout:20000}); return {status:result.status,data:JSON.parse(result.stdout),stderr:result.stderr}; }
test('suite timeout is independent of the per-test timeout', () => {
  const root=fixture(); try {
    // Five 150 ms tests: each is inside the 300 ms per-test budget, but the
    // suite needs longer than 300 ms in total.
    const body = Array.from({length:5}, (_,i)=>`test('t${i}', async()=>{await new Promise(r=>setTimeout(r,150));});`).join('');
    writeFileSync(path.join(root,'tests','a.test.mjs'),`import {test,finish} from 'foreign-runner'; ${body} finish();`);
    const tight=exec(root,['--timeout','300']);
    assert.equal(tight.status,1); assert.equal(tight.data.summary.passed<5,true);
    assert.ok(tight.data.events.some((e:any)=>e.type==='timeout' && /hard timeout of 300ms/.test(e.message ?? '')));
    const decoupled=exec(root,['--timeout','300','--suite-timeout','5000']);
    assert.equal(decoupled.status,0,decoupled.stderr);
    assert.equal(decoupled.data.summary.passed,5);
    assert.equal(decoupled.data.configuration.suiteTimeout,5000);
  } finally { rmSync(root,{recursive:true,force:true}); }
});
test('per-test timeout still aborts a slow test while the suite budget is generous', () => {
  const root=fixture(); try {
    writeFileSync(path.join(root,'tests','a.test.mjs'),`import {test,finish} from 'foreign-runner'; test('slow',async()=>{await new Promise(r=>setTimeout(r,1500));}); test('later',()=>{}); finish();`);
    const result=exec(root,['--timeout','200','--suite-timeout','10000']);
    assert.equal(result.status,1,result.stderr);
    assert.ok(result.data.events.some((e:any)=>e.type==='timeout' && /after 200ms/.test(e.message ?? '')));
    assert.ok(!result.data.events.some((e:any)=>e.type==='test-start' && e.test==='later'));
    assert.equal(result.data.result.incomplete,true);
  } finally { rmSync(root,{recursive:true,force:true}); }
});
test('execution.suiteTimeout is validated and applies without a CLI flag', () => {
  const root=fixture(); try {
    writeFileSync(path.join(root,'tests','a.test.mjs'),`import {test,finish} from 'foreign-runner'; test('hang',()=>{while(true){}}); finish();`);
    const configured=exec(root,['--timeout','400']);
    // Without an explicit suite budget, the default follows --timeout, so the
    // blocked loop is still terminated by the hard process timeout.
    assert.equal(configured.status,1); assert.match(configured.data.events.find((e:any)=>e.type==='timeout').message, /hard timeout of 400ms/);
  } finally { rmSync(root,{recursive:true,force:true}); }
  const withValue=fixture(); try {
    writeFileSync(path.join(withValue,'tsx-scope.config.json'),JSON.stringify({execution:{aliases:{'foreign-runner':'bridge.mjs'},suiteTimeout:400}}));
    writeFileSync(path.join(withValue,'tests','a.test.mjs'),`import {test,finish} from 'foreign-runner'; test('hang',()=>{while(true){}}); finish();`);
    const result=exec(withValue,['--timeout','20000']);
    // execution.suiteTimeout replaces the hard budget while --timeout keeps the per-test budget.
    assert.equal(result.status,1); assert.match(result.data.events.find((e:any)=>e.type==='timeout').message, /hard timeout of 400ms/);
    assert.equal(result.data.configuration.suiteTimeout,400);
  } finally { rmSync(withValue,{recursive:true,force:true}); }
  const invalid=fixture(); try {
    writeFileSync(path.join(invalid,'tsx-scope.config.json'),JSON.stringify({execution:{aliases:{'foreign-runner':'bridge.mjs'},suiteTimeout:0}}));
    const result=spawnSync(process.execPath,[cli,'serial','--root',invalid,'--json'],{encoding:'utf8'});
    assert.equal(result.status,2); assert.match(result.stderr,/execution\.suiteTimeout/);
  } finally { rmSync(invalid,{recursive:true,force:true}); }
});
