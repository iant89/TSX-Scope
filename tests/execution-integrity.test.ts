import { test as nodeTest } from 'node:test';
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { reset, test, beforeEach, afterEach, afterAll, finish } from '../src/index.js';

const cli=path.resolve('dist/cli.js'), api=pathToFileURL(path.resolve('dist/index.js')).href;
function fixture() { const root=mkdtempSync(path.join(tmpdir(),'scope-integrity-')); mkdirSync(path.join(root,'tests')); return root; }
function run(root:string,timeout='1000') { return spawnSync(process.execPath,[cli,'serial','--root',root,'--timeout',timeout,'--json'],{encoding:'utf8',timeout:6000}); }

nodeTest('falsy thrown values are reported as failures in tests and hooks', async () => {
  reset(); for (const [name,value] of [['undefined',undefined],['null',null],['false',false],['zero',0],['empty','']] as const) test(name,()=>{throw value;});
  let events=await finish(); assert.equal(events.filter(e=>e.type==='test-fail').length,5); assert.equal(events.filter(e=>e.type==='test-pass').length,0);
  assert.deepEqual(events.filter(e=>e.type==='test-fail').map(e=>e.error?.message),['undefined','null','false','0','']);
  reset(); beforeEach(()=>{throw undefined;}); test('hook failed',()=>{throw new Error('must not run');}); events=await finish(); assert.equal(events.find(e=>e.type==='test-fail')?.error?.message,'undefined');
  reset(); afterEach(()=>{throw null;}); test('teardown failed',()=>{}); events=await finish(); assert.equal(events.find(e=>e.type==='test-fail')?.error?.message,'null'); assert.equal(events.filter(e=>e.type==='hook-fail').length,1);
});

nodeTest('direct finish stops scheduling later hooks and tests after timeout', async () => {
  reset(); const order:string[]=[]; test('first',()=>{order.push('first');}); afterEach(async()=>{await new Promise(()=>{});},20); afterAll(()=>{order.push('afterAll');}); test('second',()=>{order.push('second');});
  const events=await finish(1000); assert.ok(events.some(e=>e.type==='timeout')); assert.deepEqual(order,['first']); assert.ok(!events.some(e=>e.test==='second'));
});

nodeTest('hook timeout terminates suite and prevents late work, tests, and hooks', async () => {
  const root=fixture(); try {
    const late=path.join(root,'late'), next=path.join(root,'next'), after=path.join(root,'after');
    writeFileSync(path.join(root,'tests','a.test.mjs'),`
      import {test,afterEach,afterAll} from ${JSON.stringify(api)}; import {writeFileSync} from 'node:fs';
      test('first',()=>{}); afterEach(async()=>{setTimeout(()=>writeFileSync(${JSON.stringify(late)},'bad'),100); await new Promise(()=>{});},30);
      afterAll(()=>writeFileSync(${JSON.stringify(after)},'bad')); test('second',()=>writeFileSync(${JSON.stringify(next)},'bad'));
    `);
    const r=run(root); assert.equal(r.status,1,r.stderr); const data=JSON.parse(r.stdout);
    assert.ok(data.events.some((e:any)=>e.type==='hook-fail')); assert.ok(data.events.some((e:any)=>e.type==='timeout')); assert.equal(data.result.incomplete,true);
    assert.ok(!data.events.some((e:any)=>e.test==='second')); await new Promise(resolve=>setTimeout(resolve,200));
    for (const file of [late,next,after]) assert.equal(existsSync(file),false,file);
  } finally {rmSync(root,{recursive:true,force:true});}
});

nodeTest('events received before synchronous hard timeout survive termination', () => {
  const root=fixture(); try {
    writeFileSync(path.join(root,'tests','a.test.mjs'),`import {test} from ${JSON.stringify(api)}; test('passed first',()=>{}); test('blocks',()=>{while(true){}});`);
    const r=run(root,'1000'); assert.equal(r.status,1,r.stderr); const data=JSON.parse(r.stdout);
    assert.ok(data.events.some((e:any)=>e.type==='test-pass' && e.test==='passed first')); assert.ok(data.events.some((e:any)=>e.type==='test-start' && e.test==='blocks')); assert.ok(data.events.some((e:any)=>e.type==='timeout' && e.test==='blocks')); assert.ok(data.events.some((e:any)=>e.type==='test-fail' && e.test==='blocks')); assert.equal(data.result.incomplete,true);
  } finally {rmSync(root,{recursive:true,force:true});}
});

nodeTest('events received before premature zero-exit crash remain visible', () => {
  const root=fixture(); try {
    writeFileSync(path.join(root,'tests','a.test.mjs'),`import {test} from ${JSON.stringify(api)}; test('passed first',()=>{}); test('exits',()=>process.exit(0));`);
    const r=run(root); assert.equal(r.status,1,r.stderr); const data=JSON.parse(r.stdout);
    assert.ok(data.events.some((e:any)=>e.type==='test-pass' && e.test==='passed first')); assert.ok(data.events.some((e:any)=>e.type==='process-crash')); assert.equal(data.result.incomplete,true);
  } finally {rmSync(root,{recursive:true,force:true});}
});

nodeTest('beforeEach timeout emits hook failure and stops subsequent tests', () => {
  const root=fixture(); try {
    writeFileSync(path.join(root,'tests','a.test.mjs'),`import {test,beforeEach} from ${JSON.stringify(api)}; beforeEach(async()=>{await new Promise(()=>{});},30); test('blocked',()=>{}); test('never',()=>{});`);
    const r=run(root); assert.equal(r.status,1,r.stderr); const data=JSON.parse(r.stdout);
    assert.ok(data.events.some((e:any)=>e.type==='hook-fail' && e.message==='beforeEach')); assert.ok(data.events.some((e:any)=>e.type==='test-fail' && e.test==='blocked')); assert.ok(data.events.some((e:any)=>e.type==='timeout' && e.test==='blocked')); assert.ok(!data.events.some((e:any)=>e.test==='never'));
  } finally {rmSync(root,{recursive:true,force:true});}
});

nodeTest('falsy test failure is retained in isolated CLI execution', () => {
  const root=fixture(); try {
    writeFileSync(path.join(root,'tests','a.test.mjs'),`import {test} from ${JSON.stringify(api)}; test('falsy',()=>{throw undefined;});`);
    const r=run(root); assert.equal(r.status,1,r.stderr); const data=JSON.parse(r.stdout); assert.equal(data.events.find((e:any)=>e.type==='test-fail').error.message,'undefined'); assert.equal(data.summary.failed,1);
  } finally {rmSync(root,{recursive:true,force:true});}
});

nodeTest('worker rejects finish and report during suite loading even when the error is caught', () => {
  for (const method of ['finish','report']) for (const caught of [false,true]) {
    const root=fixture(); try {
      const marker=path.join(root,'ran');
      writeFileSync(path.join(root,'tests','a.test.mjs'),`import {test,${method},reset} from ${JSON.stringify(api)}; import {writeFileSync} from 'node:fs'; test('unsafe',()=>writeFileSync(${JSON.stringify(marker)},'ran')); ${caught ? `try { ${method}(); } catch {} reset(); test('later',()=>writeFileSync(${JSON.stringify(marker)},'ran'));` : `${method}();`}`);
      const r=run(root); assert.equal(r.status,1,r.stderr); const data=JSON.parse(r.stdout);
      assert.ok(data.events.some((e:any)=>e.type==='process-crash')); assert.equal(data.result.incomplete,true);
      assert.equal(existsSync(marker),false); assert.ok(!data.events.some((e:any)=>e.type==='test-start'));
    } finally {rmSync(root,{recursive:true,force:true});}
  }
});

nodeTest('worker verifies nested test and skip registration counts against outcomes', () => {
  const root=fixture(); try {
    writeFileSync(path.join(root,'tests','a.test.mjs'),`import {test,group,skip,beforeAll} from ${JSON.stringify(api)}; test('first',()=>{}); group('nested',()=>{skip('skipped'); group('blocked',()=>{beforeAll(()=>{throw Error('blocked')}); test('blocked test',()=>{});});});`);
    const r=run(root); assert.equal(r.status,1,r.stderr); const data=JSON.parse(r.stdout);
    const event=data.events.find((e:any)=>e.type==='registration-verification');
    assert.deepEqual([event.registeredTests,event.completedTests,event.finalRegisteredTests,event.verified],[3,3,3,true]);
    assert.equal(data.events.filter((e:any)=>e.type==='test-skip').length,2);
  } finally {rmSync(root,{recursive:true,force:true});}
});

nodeTest('late test registration invalidates suite verification', () => {
  const root=fixture(); try {
    writeFileSync(path.join(root,'tests','a.test.mjs'),`import {test} from ${JSON.stringify(api)}; test('first',()=>{test('late',()=>{});});`);
    const r=run(root); assert.equal(r.status,1,r.stderr); const data=JSON.parse(r.stdout);
    const event=data.events.find((e:any)=>e.type==='registration-verification');
    assert.deepEqual([event.registeredTests,event.completedTests,event.finalRegisteredTests,event.registrationMutationAttempted,event.verified],[1,1,1,true,false]);
    assert.ok(!data.events.some((e:any)=>e.test==='late'));
    assert.ok(data.events.some((e:any)=>e.type==='process-crash')); assert.equal(data.result.incomplete,true);
  } finally {rmSync(root,{recursive:true,force:true});}
});

nodeTest('caught registration mutations during execution still invalidate verification', () => {
  const operations = ["test('late',()=>{})", "skip('late')", "group('late',()=>{})", "beforeAll(()=>{})", "afterAll(()=>{})", "beforeEach(()=>{})", "afterEach(()=>{})", "reset()"];
  for (const operation of operations) {
    const root=fixture(); try {
      writeFileSync(path.join(root,'tests','a.test.mjs'),`import {test,skip,group,beforeAll,afterAll,beforeEach,afterEach,reset} from ${JSON.stringify(api)}; test('first',()=>{try { ${operation}; } catch {}});`);
      const r=run(root); assert.equal(r.status,1,`${operation}: ${r.stderr}`); const data=JSON.parse(r.stdout);
      const event=data.events.find((e:any)=>e.type==='registration-verification');
      assert.equal(event.registrationMutationAttempted,true,operation); assert.equal(event.verified,false,operation);
      assert.equal(event.registeredTests,1); assert.equal(event.completedTests,1); assert.equal(event.finalRegisteredTests,1);
      assert.ok(data.events.some((e:any)=>e.type==='process-crash')); assert.equal(data.result.incomplete,true);
    } finally {rmSync(root,{recursive:true,force:true});}
  }
});
