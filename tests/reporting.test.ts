import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { EventBus } from '../src/events/event-bus.js';
import { renderJson } from '../src/reporting/json-reporter.js';
import { renderHtml } from '../src/reporting/html-reporter.js';
import { renderTerminal } from '../src/reporting/terminal-reporter.js';
import type { RunReport } from '../src/reporting/report.js';

const example = (): RunReport => ({
  schemaVersion: 1, tsxScopeVersion:'test', run:{id:'run-123',command:'affected',startedAt:'2026-01-01'}, repository:{root:'/repo'},
  configuration:{tests:{roots:['tests'],patterns:['**/*.test.ts']},timeout:20000,maxWorkers:1,failFast:false,git:{},logging:{saveHtml:false,directory:'.tsx-scope/logs'}},
  summary:{catalogErrors:0,suites:1,suitesStarted:1,suitesNotStarted:0,passed:0,failed:1,executionErrors:0,skipped:0,durationMs:2},
  confidence:{analysisCompleteness:0}, changes:[{status:'M',path:'src/a.ts'}],
  analysis:{filesAnalyzed:1,edges:[],uncertainties:[],completeness:0,fallback:'full-candidate-set'},
  selection:[{suite:'tests/a.test.ts',selected:true,reasons:['FALLBACK'],evidence:[],uncertainties:[],impactConfidence:0,analysisCompleteness:0,confidenceLevel:'UNKNOWN',fallback:true}],
  warnings:['incomplete'], events:[{id:1,timestamp:'2026-01-01',runId:'run-123',level:'ERROR',type:'test-fail',suite:'tests/a.test.ts',test:'<script>\u001b[31m',error:{name:'Error',message:'failure'}}],
  result:{success:false,incomplete:false,interrupted:false}
});

test('event bus assigns metadata and notifies subscribers in order', () => {
  const bus = new EventBus('abc', () => new Date('2026-01-01T00:00:00Z')); const seen: number[] = [];
  const unsubscribe=bus.subscribe(e=>seen.push(e.id)); bus.emit({type:'test-pass'},'suite'); bus.emit({type:'test-fail'}); unsubscribe(); bus.emit({type:'warning'});
  assert.deepEqual(seen,[1,2]); assert.deepEqual(bus.events.map(e=>e.level),['SUCCESS','ERROR','WARNING']); assert.deepEqual(bus.events.map(e=>e.id),[1,2,3]); assert.equal(bus.events[0].runId,'abc');
});
test('reporters use the same structured data and sanitize output', () => {
  const data=example(), terminal=renderTerminal(data,{audit:true,width:80}), json=renderJson(data), html=renderHtml(data);
  const sections=['SUMMARY','CHANGES','ANALYSIS','CONFIDENCE','SELECTION','FALLBACK','RESULTS','WARNINGS','RESULT'];
  let previous=-1; for (const section of sections) { const index=terminal.indexOf(`\n${section}\n`); assert.ok(index>previous,section); previous=index; }
  assert.ok(!terminal.includes('\u001b')); assert.match(terminal,/\[FAIL\].*failure/); assert.match(terminal,/RESULT\n[-]+\n\n\[FAIL\]/);
  assert.deepEqual(JSON.parse(json),data);
  assert.ok(!html.includes('<script>\u001b')); const embedded=html.match(/<script type="application\/json" id="tsx-scope-log-data">([\s\S]*?)<\/script>/); assert.ok(embedded); assert.deepEqual(JSON.parse(embedded[1]),data);
});
test('saved HTML and JSON share complete report data including report path', () => {
  const root=mkdtempSync(path.join(tmpdir(),'scope-report-')); try {
    mkdirSync(path.join(root,'tests')); const api=pathToFileURL(path.resolve('dist/index.js')).href;
    writeFileSync(path.join(root,'tests','a.test.mjs'),`import {test} from ${JSON.stringify(api)}; test('ok', () => {});`);
    const output=execFileSync(process.execPath,[path.resolve('dist/cli.js'),'run','--all','--root',root,'--json','--save-log'],{encoding:'utf8'}); const json=JSON.parse(output),html=readFileSync(json.report,'utf8');
    const embedded=html.match(/<script type="application\/json" id="tsx-scope-log-data">([\s\S]*?)<\/script>/); assert.ok(embedded); assert.deepEqual(JSON.parse(embedded[1]),json);
    assert.ok(json.events.some((e:any)=>e.type==='summary')); assert.ok(json.events.some((e:any)=>e.type==='result'));
  } finally { rmSync(root,{recursive:true,force:true}); }
});
test('test failures and hook failures are counted separately', () => {
  const root=mkdtempSync(path.join(tmpdir(),'scope-count-')); try {
    mkdirSync(path.join(root,'tests')); const api=pathToFileURL(path.resolve('dist/index.js')).href;
    writeFileSync(path.join(root,'tests','a.test.mjs'),`import {test,afterEach} from ${JSON.stringify(api)}; afterEach(() => { throw Error('hook'); }); test('one', () => {});`);
    const r=spawnSync(process.execPath,[path.resolve('dist/cli.js'),'run','--all','--root',root,'--json'],{encoding:'utf8'}); assert.equal(r.status,1); const data=JSON.parse(r.stdout); assert.equal(data.summary.failed,1); assert.equal(data.summary.executionErrors,1);
  } finally { rmSync(root,{recursive:true,force:true}); }
});
test('a timed-out test appears once in results, with its reason, and suite timeouts still appear', () => {
  const data = example();
  data.events = [
    {id:1,timestamp:'2026-01-01',runId:'run-123',level:'ERROR',type:'test-fail',suite:'tests/a.test.ts',test:'hangs',durationMs:1000,error:{name:'TimeoutError',message:'Suite exceeded hard timeout of 1000ms'}},
    {id:2,timestamp:'2026-01-01',runId:'run-123',level:'ERROR',type:'timeout',suite:'tests/a.test.ts',test:'hangs',message:'Suite exceeded hard timeout of 1000ms'},
    {id:3,timestamp:'2026-01-01',runId:'run-123',level:'ERROR',type:'timeout',suite:'tests/a.test.ts',message:'beforeAll: suite'},
  ] as RunReport['events'];
  const terminal = renderTerminal(data, {width:80});
  const rows = terminal.split('\n').filter(line => line.startsWith('[FAIL] tests/a.test.ts'));
  assert.deepEqual(rows, ['[FAIL] tests/a.test.ts hangs — Suite exceeded hard timeout of 1000ms', '[FAIL] tests/a.test.ts beforeAll: suite']);
});
