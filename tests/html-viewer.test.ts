import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { JSDOM, VirtualConsole } from 'jsdom';
import { renderHtml } from '../src/reporting/html-reporter.js';
import type { RunReport } from '../src/reporting/report.js';
import type { RunEvent } from '../src/events/event-bus.js';

function report(count = 3): RunReport {
  const events: RunEvent[] = Array.from({length:count},(_,i)=>({id:i+1,runId:'viewer-run',timestamp:'2026-01-01',level:i===1?'ERROR':'SUCCESS',type:i===1?'test-fail':'test-pass',suite:'suite.alpha',test:i===1?'broken <script>alert(1)</script>':'test '+i,...(i===1?{error:{name:'Error',message:'bad & worse',stack:'trace'}}:{})}));
  return {schemaVersion:1,tsxScopeVersion:'test',run:{id:'viewer-run',command:'run',startedAt:'2026-01-01'},repository:{root:'/repo'},configuration:{tests:{roots:['tests'],patterns:['**/*.test.ts']},timeout:20000,maxWorkers:1,failFast:false,git:{},logging:{saveHtml:false,directory:'logs'}},summary:{catalogErrors:0,suites:1,suitesStarted:1,suitesNotStarted:0,passed:count-1,failed:1,executionErrors:0,skipped:0,durationMs:2},confidence:{analysisCompleteness:0},changes:[{status:'M',path:'src/a.ts'}],selection:[{suite:'suite.alpha',selected:true,reasons:['FULL_SUITE'],evidence:[],uncertainties:[],impactConfidence:0,analysisCompleteness:0,confidenceLevel:'UNKNOWN',fallback:false}],warnings:['Careful'],events,result:{success:false,incomplete:false,interrupted:false}};
}
function viewer(data: RunReport, saved?: string) {
  const errors: Error[]=[]; const console = new VirtualConsole(); console.on('jsdomError', e => errors.push(e));
  const dom=new JSDOM(renderHtml(data),{url:'https://report.test/',runScripts:'dangerously',virtualConsole:console,beforeParse(window){ if(saved) window.localStorage.setItem('tsx-scope-report-state:viewer-run',saved); }});
  assert.deepEqual(errors,[]); return dom;
}
const tick=()=>new Promise(resolve=>setTimeout(resolve,10));

test('viewer renders accessible sections, nested failures, and escaped content', async () => {
  const dom=viewer(report()); try {
    const doc=dom.window.document;
    assert.equal((doc.querySelector('#summary') as HTMLDetailsElement).open,true);
    assert.equal((doc.querySelector('#changes') as HTMLDetailsElement).open,false);
    assert.ok(doc.querySelector('#suites details[id^="suite-"]'));
    assert.ok(doc.querySelector('#errors details[id^="failure-"]'));
    assert.ok(!doc.querySelector('#report script')); assert.ok(doc.body.textContent?.includes('broken <script>alert(1)</script>'));
    assert.ok(doc.querySelector('label[for="search"]')); assert.ok(doc.querySelector('details > summary'));
    await tick();
  } finally {dom.window.close();}
});

test('run history renders relative report links and never an authored scheme', async () => {
  const base=report(); const withHistory={...base,history:[
    {runId:'older-run',command:'run --all',result:'PASS',timestamp:'2026-01-01T00:00:00.000Z',path:'2026-01-01/older-run-run.html',suites:2,tests:5,passed:5,failed:0,skipped:0,durationMs:1234,href:'../2026-01-01/older-run-run.html'},
    {runId:'scripted-run',command:'serial',result:'FAIL',timestamp:'2026-01-02T00:00:00.000Z',path:'2026-01-02/scripted-run-serial.html',suites:1,tests:2,passed:1,failed:1,skipped:0,durationMs:20,href:'javascript:alert(1)'},
    {runId:'orphan-run',command:'affected',result:'WARN',timestamp:'2026-01-03T00:00:00.000Z',path:'2026-01-03/orphan-run-affected.html',suites:1,tests:0,passed:0,failed:0,skipped:0,durationMs:5},
  ],historyTruncated:3};
  const dom=viewer(withHistory); try {
    const doc=dom.window.document; const section=doc.querySelector('#history') as HTMLDetailsElement;
    assert.ok(section,'history section exists'); assert.equal(section.open,false);
    section.open=true; section.dispatchEvent(new dom.window.Event('toggle')); await tick();
    const linked=doc.querySelector('#history-0 p.record-link a') as HTMLAnchorElement;
    assert.ok(linked,'safe relative link rendered'); assert.equal(linked.getAttribute('href'),'../2026-01-01/older-run-run.html'); assert.equal(linked.getAttribute('rel'),'noopener');
    assert.ok(!doc.querySelector('#history-1 a'),'scripted href is not linked');
    assert.ok(doc.querySelector('#history-1')!.textContent?.includes('scripted-run'));
    assert.ok(!doc.querySelector('#history-2 a'),'entry without a link target is still listed');
    assert.match(doc.querySelector('#history-truncated')!.textContent!,/3 older saved runs not listed/);
    const search=doc.querySelector('#search') as HTMLInputElement; search.value='older-run'; search.dispatchEvent(new dom.window.Event('input',{bubbles:true})); await tick();
    assert.ok(doc.querySelector('#history-0'),'matching history row stays visible');
    assert.ok(!doc.querySelector('#history-1'),'non-matching history rows are filtered');
  } finally {dom.window.close();}
});

test('reports without run history omit the section', () => {
  const dom=viewer(report()); try { assert.equal(dom.window.document.querySelector('#history'),null); } finally {dom.window.close();}
});

test('search highlights, navigates and restores expansion state', async () => {
  const dom=viewer(report()); try {
    const doc=dom.window.document; const changes=doc.querySelector('#changes') as HTMLDetailsElement; assert.equal(changes.open,false);
    const search=doc.querySelector('#search') as HTMLInputElement; search.value='src/a.ts'; search.dispatchEvent(new dom.window.Event('input',{bubbles:true}));
    assert.equal(changes.open,true); assert.ok(doc.querySelector('mark')); assert.match(doc.querySelector('#match-count')!.textContent!,/matching record/);
    (doc.querySelector('#next-match') as HTMLButtonElement).click(); assert.ok(doc.querySelector('#change-0'));
    search.value=''; search.dispatchEvent(new dom.window.Event('input',{bubbles:true})); assert.equal(changes.open,false);
    doc.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'/',bubbles:true})); assert.equal(doc.activeElement,search);
  } finally {dom.window.close();}
});

test('filters, failure-only mode and event fragment open matching details', async () => {
  const dom=viewer(report()); try {
    const doc=dom.window.document; (doc.querySelector('#failures') as HTMLButtonElement).click();
    assert.equal((doc.querySelector('#status-filter') as HTMLSelectElement).value,'FAIL'); assert.equal((doc.querySelector('#errors') as HTMLDetailsElement).open,true);
    assert.ok(doc.querySelector('#failure-2')); assert.equal(doc.querySelector('#summary')!.hasAttribute('hidden'),true);
    dom.window.location.hash='#event-3'; dom.window.dispatchEvent(new dom.window.Event('hashchange'));
    assert.equal((doc.querySelector('#status-filter') as HTMLSelectElement).value,''); assert.equal((doc.querySelector('#events') as HTMLDetailsElement).open,true); assert.equal((doc.querySelector('#event-3') as HTMLDetailsElement).open,true);
  } finally {dom.window.close();}
});

test('event pages bound DOM size, including when navigating to a late fragment', () => {
  const dom=viewer(report(5000)); try {
    const doc=dom.window.document; const events=doc.querySelector('#events') as HTMLDetailsElement; events.open=true; events.dispatchEvent(new dom.window.Event('toggle'));
    assert.ok(doc.querySelectorAll('#events .record').length <= 50);
    dom.window.location.hash='#event-4500'; dom.window.dispatchEvent(new dom.window.Event('hashchange'));
    assert.ok(doc.querySelector('#event-4500')); assert.ok(doc.querySelectorAll('#events .record').length <= 50);
  } finally {dom.window.close();}
});

test('viewer state persists per run and can be restored', async () => {
  const dom=viewer(report()); let saved: string; try {
    const doc=dom.window.document; (doc.querySelector('#changes') as HTMLDetailsElement).open=true; await tick();
    const value=dom.window.localStorage.getItem('tsx-scope-report-state:viewer-run'); assert.ok(value); saved=value;
  } finally {dom.window.close();}
  const next=viewer(report(),saved!); try { assert.equal((next.window.document.querySelector('#changes') as HTMLDetailsElement).open,true); } finally {next.window.close();}
});

test('searches and highlights error details, and expands matching suite ancestry', () => {
  const dom=viewer(report()); try {
    const doc=dom.window.document, search=doc.querySelector('#search') as HTMLInputElement;
    search.value='bad & worse'; search.dispatchEvent(new dom.window.Event('input',{bubbles:true}));
    const group=doc.querySelector('#suites details[id^="suite-"]') as HTMLDetailsElement; assert.equal(group.open,true);
    assert.ok([...doc.querySelectorAll('pre mark')].some(e=>e.textContent==='bad & worse'));
    assert.ok((doc.querySelector('#errors') as HTMLDetailsElement).open);
  } finally {dom.window.close();}
});

test('global expansion controls open and close loaded nested records', async () => {
  const dom=viewer(report()); try {
    const doc=dom.window.document;
    (doc.querySelector('#collapse') as HTMLButtonElement).click(); await tick();
    assert.equal((doc.querySelector('#suites') as HTMLDetailsElement).open,false);
    (doc.querySelector('#expand') as HTMLButtonElement).click(); await tick();
    assert.equal((doc.querySelector('#suites') as HTMLDetailsElement).open,true);
    const group=doc.querySelector('#suites details[id^="suite-"]') as HTMLDetailsElement; assert.equal(group.open,true);
    assert.ok([...group.querySelectorAll('details.record')].every(item=>(item as HTMLDetailsElement).open));
  } finally {dom.window.close();}
});

test('analysis displays audit-only gate and its criteria', () => {
  const data=report();
  data.analysis={filesAnalyzed:1,edges:[],uncertainties:[],completeness:0,fallback:'full-candidate-set',graphObservations:{filesVisited:1,filesRead:1,edgeDecisions:{},fileIssues:[]},narrowingAudit:{mode:'audit-only',eligible:false,changeObservations:[],criteria:[{id:'dependency-closure',status:'unverified',description:'Unobserved dependencies not proven absent'}],evidenceMatchedSuites:[],noEvidenceSuites:['suite.alpha'],runtimeObservations:{status:'not-run',suitesExpected:1,suitesCompleted:0,suitesWithVerifiedRegistrations:0,runtimeManifestMismatches:[],reasons:['EXECUTION_NOT_RUN']},comparison:{policy:'full-fallback',candidates:['suite.alpha'],observation:'not-run',reasons:['EXECUTION_NOT_RUN'],evidenceOnlyPotentialMisses:[]}}};
  const dom=viewer(data); try {
    const section=dom.window.document.querySelector('#analysis') as HTMLDetailsElement; section.open=true;
    section.dispatchEvent(new dom.window.Event('toggle'));
    assert.ok(section.textContent?.includes('Narrowing gate: audit only')); assert.ok(section.textContent?.includes('UNVERIFIED dependency-closure')); assert.ok(section.textContent?.includes('Shadow comparison: not-run')); assert.ok(section.textContent?.includes('Runtime catalog observations: not-run'));
  } finally {dom.window.close();}
});

test('viewer exposes ARIA expansion state and supports keyboard navigation', async () => {
  const dom=viewer(report()); try {
    const doc=dom.window.document;
    const summary=doc.querySelector('#suites')!.querySelector('summary')!;
    assert.equal(summary.getAttribute('aria-expanded'),'true');
    const controlled=summary.getAttribute('aria-controls')!.split(' ');
    assert.ok(controlled.length && controlled.every(id=>doc.getElementById(id)));
    (doc.querySelector('#suites') as HTMLDetailsElement).open=false;
    doc.querySelector('#suites')!.dispatchEvent(new dom.window.Event('toggle'));
    assert.equal(summary.getAttribute('aria-expanded'),'false');

    // Arrow navigation focuses visible records and moves between them.
    doc.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}));
    assert.ok(doc.activeElement?.closest('details.record'));
    const first=doc.activeElement?.closest('details.record')?.id;
    doc.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}));
    assert.notEqual(doc.activeElement?.closest('details.record')?.id,first);
    doc.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'ArrowUp',bubbles:true}));
    assert.equal(doc.activeElement?.closest('details.record')?.id,first);

    // Enter toggles the focused record; left/right explicitly collapse/expand.
    const record=doc.activeElement!.closest('details.record') as HTMLDetailsElement;
    const initial=record.open;
    doc.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
    assert.equal(record.open,!initial);
    doc.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));
    assert.equal(record.open,true);
    doc.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'ArrowLeft',bubbles:true}));
    assert.equal(record.open,false);

    doc.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'?',bubbles:true}));
    const shortcuts=doc.querySelector('#keyboard-shortcuts') as HTMLElement;
    assert.ok(shortcuts && !shortcuts.hidden);
    assert.match(shortcuts.textContent!,/Arrow Down/);
    assert.match(shortcuts.textContent!,/Next record/);
    doc.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'?',bubbles:true}));
    assert.equal(shortcuts.hidden,true);
    await tick();
  } finally {dom.window.close();}
});
