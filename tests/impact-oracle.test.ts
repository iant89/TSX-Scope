import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, renameSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const cli = path.resolve('dist/cli.js');
const api = pathToFileURL(path.resolve('dist/index.js')).href;
function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'scope-oracle-'));
  mkdirSync(path.join(root, 'tests')); mkdirSync(path.join(root, 'src'));
  const put = (file: string, content: string) => writeFileSync(path.join(root, file), content);
  put('tsx-scope.config.json', JSON.stringify({tests:{fullSuite:'full-suite.json',patterns:['**/*.test.mjs']}}));
  put('full-suite.json', JSON.stringify({suites:['tests/a.test.mjs','tests/b.test.mjs']}));
  put('src/leaf.mjs', 'export const value = 1;');
  put('src/middle.mjs', "export { value } from './leaf.mjs';");
  put('src/dynamic.mjs', 'export const value = 1;');
  put('tests/a.test.mjs', `import {test} from ${JSON.stringify(api)}; import {value} from '../src/middle.mjs'; export const suite={name:'a',group:'unit',desc:'A',covers:['src/middle.mjs']}; test('a',()=>{if(value!==1) throw Error('a regression')});`);
  put('tests/b.test.mjs', `import {test} from ${JSON.stringify(api)}; export const suite={name:'b',group:'unit',desc:'B',covers:['src/middle.mjs']}; test('b',async()=>{const target='../src/dynamic.mjs'; const {value}=await import(target); if(value!==1) throw Error('b regression')});`);
  execFileSync('git',['init','-q',root]);
  execFileSync('git',['-C',root,'config','user.email','test@example.com']);
  execFileSync('git',['-C',root,'config','user.name','Test']);
  execFileSync('git',['-C',root,'add','.']); execFileSync('git',['-C',root,'commit','-qm','baseline']);
  return {root, put};
}
function run(root: string, command: string) {
  const child=spawnSync(process.execPath,[cli,command,...(command==='run'?['--all']:[]),'--root',root,'--json','--max-workers','1'],{encoding:'utf8',timeout:15000});
  assert.notEqual(child.status,null,child.error?.message); assert.ok(child.stdout,child.stderr);
  return {status:child.status, report:JSON.parse(child.stdout)};
}
function outcomes(report: any) {
  return report.events.filter((e: any)=>['test-pass','test-fail','test-skip','process-crash','timeout'].includes(e.type))
    .map((e: any)=>({suite:e.suite,type:e.type,test:e.test ?? null}));
}

test('affected full fallback matches the full-run oracle across change and uncertainty fixtures', async t => {
  const cases: {name:string; change:(f:ReturnType<typeof fixture>)=>void; expectedSuite:string; expectedEvent:string; uncertainty?:string}[] = [
    {name:'transitive production change',change:f=>f.put('src/leaf.mjs','export const value = 2;'),expectedSuite:'tests/a.test.mjs',expectedEvent:'test-fail'},
    {name:'dynamic import change',change:f=>f.put('src/dynamic.mjs','export const value = 2;'),expectedSuite:'tests/b.test.mjs',expectedEvent:'test-fail',uncertainty:'DYNAMIC_IMPORT'},
    {name:'deleted dependency',change:f=>unlinkSync(path.join(f.root,'src/leaf.mjs')),expectedSuite:'tests/a.test.mjs',expectedEvent:'process-crash',uncertainty:'DELETED_DEPENDENCY'},
    {name:'renamed dependency',change:f=>{renameSync(path.join(f.root,'src/leaf.mjs'),path.join(f.root,'src/renamed.mjs')); execFileSync('git',['-C',f.root,'add','-A']);},expectedSuite:'tests/a.test.mjs',expectedEvent:'process-crash',uncertainty:'DELETED_DEPENDENCY'},
    {name:'changed suite',change:f=>f.put('tests/a.test.mjs',`import {test} from ${JSON.stringify(api)}; export const suite={name:'a',group:'unit',desc:'A',covers:['src/middle.mjs']}; test('a',()=>{throw Error('changed test')});`),expectedSuite:'tests/a.test.mjs',expectedEvent:'test-fail'},
  ];
  for (const scenario of cases) await t.test(scenario.name, () => {
    const f=fixture(); try {
      const baseline=run(f.root,'run'); assert.equal(baseline.status,0,`baseline: ${scenario.name}`);
      scenario.change(f);
      const full=run(f.root,'run'), affected=run(f.root,'affected');
      assert.equal(full.status,1); assert.equal(affected.status,full.status);
      assert.deepEqual(outcomes(affected.report),outcomes(full.report));
      assert.ok(outcomes(affected.report).some((event: any)=>event.suite===scenario.expectedSuite && event.type===scenario.expectedEvent));
      assert.equal(affected.report.selection.length,2); assert.ok(affected.report.selection.every((item:any)=>item.selected && item.fallback));
      assert.equal(affected.report.confidence.analysisCompleteness,0);
      const gate=affected.report.analysis.narrowingAudit;
      assert.equal(gate.mode,'audit-only'); assert.equal(gate.eligible,false);
      assert.equal(gate.comparison.policy,'full-fallback'); assert.deepEqual(gate.comparison.candidates,affected.report.selection.map((s:any)=>s.suite));
      if (scenario.expectedEvent==='process-crash') assert.equal(gate.comparison.observation,'partial');
      else assert.equal(gate.comparison.observation,'all-candidates-observed');
      assert.equal(gate.criteria.find((c:any)=>c.id==='static-catalog').status,'passed');
      assert.equal(gate.criteria.find((c:any)=>c.id==='runtime-catalog').status,'unverified');
      assert.equal(gate.runtimeObservations.status,scenario.expectedEvent==='process-crash' ? 'partial' : 'observed');
      assert.equal(gate.runtimeObservations.suitesExpected,2);
      if (scenario.uncertainty==='DYNAMIC_IMPORT') assert.equal(gate.criteria.find((c:any)=>c.id==='observed-imports').status,'blocked');
      if (scenario.uncertainty==='DELETED_DEPENDENCY') assert.equal(gate.criteria.find((c:any)=>c.id==='changed-history').status,'blocked');
      if (scenario.uncertainty) assert.ok(affected.report.analysis.uncertainties.some((u:any)=>u.code===scenario.uncertainty));
      if (scenario.name==='renamed dependency') assert.ok(affected.report.changes.some((change:any)=>change.status.startsWith('R')));
      const affectedSuite=affected.report.selection.find((item:any)=>item.suite===scenario.expectedSuite);
      if (scenario.name==='transitive production change') assert.ok(affectedSuite.evidence.some((e:any)=>e.kind==='PRODUCTION_DEPENDENCY' && e.path==='src/leaf.mjs'));
      // Evidence-only narrowing would miss this real failure, proving fallback is necessary.
      if (scenario.name==='dynamic import change') {
        assert.equal(affectedSuite.evidence.length,0);
        assert.deepEqual(gate.comparison.evidenceOnlyPotentialMisses,[{suite:'tests/b.test.mjs',failureTypes:['test-fail']}]);
      }
      if (scenario.name==='transitive production change') assert.deepEqual(gate.comparison.evidenceOnlyPotentialMisses,[]);
    } finally {rmSync(f.root,{recursive:true,force:true});}
  });
});

test('resource changes can cause untraced failures and block observed change checks', () => {
  const root=mkdtempSync(path.join(tmpdir(),'scope-resource-oracle-')); try {
    mkdirSync(path.join(root,'tests')); mkdirSync(path.join(root,'src'));
    writeFileSync(path.join(root,'tsx-scope.config.json'),JSON.stringify({tests:{fullSuite:'full-suite.json',patterns:['**/*.test.mjs']}}));
    writeFileSync(path.join(root,'full-suite.json'),JSON.stringify({suites:['tests/data.test.mjs']}));
    writeFileSync(path.join(root,'src','covered.mjs'),'export const x = 1;');
    writeFileSync(path.join(root,'src','data.json'),JSON.stringify({value:1}));
    writeFileSync(path.join(root,'tests','data.test.mjs'),`import {test} from ${JSON.stringify(api)}; import {readFileSync} from 'node:fs'; export const suite={name:'data',group:'unit',desc:'Data',covers:['src/covered.mjs']}; test('data',()=>{if(JSON.parse(readFileSync('src/data.json','utf8')).value!==1) throw Error('resource regression')});`);
    execFileSync('git',['init','-q',root]); execFileSync('git',['-C',root,'config','user.email','test@example.com']); execFileSync('git',['-C',root,'config','user.name','Test']); execFileSync('git',['-C',root,'add','.']); execFileSync('git',['-C',root,'commit','-qm','baseline']);
    assert.equal(run(root,'run').status,0,'resource baseline');
    writeFileSync(path.join(root,'src','data.json'),JSON.stringify({value:2}));
    const full=run(root,'run'), affected=run(root,'affected'); assert.equal(full.status,1); assert.equal(affected.status,1);
    assert.deepEqual(outcomes(affected.report),outcomes(full.report));
    assert.ok(outcomes(affected.report).some((e:any)=>e.type==='test-fail'));
    const gate=affected.report.analysis.narrowingAudit;
    assert.deepEqual(gate.noEvidenceSuites,['tests/data.test.mjs']); assert.deepEqual(gate.comparison.evidenceOnlyPotentialMisses,[{suite:'tests/data.test.mjs',failureTypes:['test-fail']}]);
    assert.equal(gate.criteria.find((c:any)=>c.id==='observed-change-types').status,'blocked');
    assert.equal(gate.criteria.find((c:any)=>c.id==='observed-runtime-inputs').status,'blocked');
    assert.ok(affected.report.analysis.uncertainties.some((u:any)=>u.code==='RUNTIME_RESOURCE'));
    assert.equal(gate.eligible,false); assert.equal(affected.report.selection[0].fallback,true);
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('child-process dependency can fail without module-graph evidence', () => {
  const root=mkdtempSync(path.join(tmpdir(),'scope-child-oracle-')); try {
    mkdirSync(path.join(root,'tests')); mkdirSync(path.join(root,'src'));
    writeFileSync(path.join(root,'tsx-scope.config.json'),JSON.stringify({tests:{fullSuite:'full-suite.json',patterns:['**/*.test.mjs']}}));
    writeFileSync(path.join(root,'full-suite.json'),JSON.stringify({suites:['tests/child.test.mjs']}));
    writeFileSync(path.join(root,'src','covered.mjs'),'export const x=1;'); writeFileSync(path.join(root,'src','child.mjs'),'process.exit(0);');
    writeFileSync(path.join(root,'tests','child.test.mjs'),`import {test} from ${JSON.stringify(api)}; import {spawnSync} from 'node:child_process'; export const suite={name:'child',group:'unit',desc:'Child',covers:['src/covered.mjs']}; test('child',()=>{if(spawnSync(process.execPath,['src/child.mjs']).status!==0) throw Error('child failed')});`);
    execFileSync('git',['init','-q',root]); execFileSync('git',['-C',root,'config','user.email','test@example.com']); execFileSync('git',['-C',root,'config','user.name','Test']); execFileSync('git',['-C',root,'add','.']); execFileSync('git',['-C',root,'commit','-qm','baseline']);
    assert.equal(run(root,'run').status,0,'child-process baseline');
    writeFileSync(path.join(root,'src','child.mjs'),'process.exit(1);');
    const full=run(root,'run'), affected=run(root,'affected'); assert.equal(full.status,1); assert.equal(affected.status,1); assert.deepEqual(outcomes(affected.report),outcomes(full.report));
    const gate=affected.report.analysis.narrowingAudit;
    assert.deepEqual(gate.noEvidenceSuites,['tests/child.test.mjs']); assert.deepEqual(gate.comparison.evidenceOnlyPotentialMisses,[{suite:'tests/child.test.mjs',failureTypes:['test-fail']}]); assert.equal(gate.criteria.find((c:any)=>c.id==='observed-execution-model').status,'blocked');
    assert.ok(affected.report.analysis.uncertainties.some((u:any)=>u.code==='SUBPROCESS_DEPENDENCY')); assert.ok(affected.report.selection[0].fallback);
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('shadow comparison marks fail-fast and dry-run observations incomplete', () => {
  const f=fixture(); try {
    f.put('src/leaf.mjs','export const value = 2;');
    const child=spawnSync(process.execPath,[cli,'affected','--root',f.root,'--json','--max-workers','1','--fail-fast'],{encoding:'utf8',timeout:15000});
    assert.equal(child.status,1,child.stderr); const data=JSON.parse(child.stdout), comparison=data.analysis.narrowingAudit.comparison;
    assert.equal(comparison.observation,'partial'); assert.ok(comparison.reasons.includes('INCOMPLETE_SUITE_PROCESSES')); assert.ok(comparison.reasons.includes('INCOMPLETE_TEST_OUTCOMES'));
    assert.deepEqual(comparison.candidates,['tests/a.test.mjs','tests/b.test.mjs']);
    const preview=spawnSync(process.execPath,[cli,'affected','--root',f.root,'--json','--dry-run'],{encoding:'utf8',timeout:15000});
    assert.equal(preview.status,0,preview.stderr); const dry=JSON.parse(preview.stdout).analysis.narrowingAudit.comparison;
    assert.equal(JSON.parse(preview.stdout).analysis.narrowingAudit.runtimeObservations.status,'not-run');
    assert.equal(dry.observation,'not-run'); assert.deepEqual(dry.evidenceOnlyPotentialMisses,[]);
  } finally {rmSync(f.root,{recursive:true,force:true});}
});

test('a pre-existing failure outside evidence is reported as a potential miss, not a causal finding', () => {
  const f=fixture(); try {
    f.put('tests/b.test.mjs',`import {test} from ${JSON.stringify(api)}; export const suite={name:'b',group:'unit',desc:'B',covers:['src/middle.mjs']}; test('b',()=>{throw Error('already failing')});`);
    execFileSync('git',['-C',f.root,'add','.']); execFileSync('git',['-C',f.root,'commit','-qm','pre-existing failure']);
    const baseline=run(f.root,'run'); assert.equal(baseline.status,1); assert.ok(outcomes(baseline.report).some((e:any)=>e.suite==='tests/b.test.mjs' && e.type==='test-fail'));
    f.put('src/leaf.mjs','export const value=2;');
    const affected=run(f.root,'affected'); assert.equal(affected.status,1);
    assert.deepEqual(affected.report.analysis.narrowingAudit.comparison.evidenceOnlyPotentialMisses,[{suite:'tests/b.test.mjs',failureTypes:['test-fail']}]);
    assert.equal(affected.report.analysis.narrowingAudit.eligible,false);
  } finally {rmSync(f.root,{recursive:true,force:true});}
});

test('TypeScript path-mapped dependency matches a full-run oracle after a passing baseline', () => {
  const root=mkdtempSync(path.join(tmpdir(),'scope-alias-oracle-')); try {
    mkdirSync(path.join(root,'tests')); mkdirSync(path.join(root,'src'));
    writeFileSync(path.join(root,'tsx-scope.config.json'),JSON.stringify({tests:{fullSuite:'full-suite.json'}}));
    writeFileSync(path.join(root,'tsconfig.json'),JSON.stringify({compilerOptions:{baseUrl:'.',paths:{'@app/*':['src/*']}}}));
    writeFileSync(path.join(root,'full-suite.json'),JSON.stringify({suites:['tests/a.test.ts','tests/b.test.ts']}));
    writeFileSync(path.join(root,'src','leaf.ts'),'export const value=1;'); writeFileSync(path.join(root,'src','other.ts'),'export const other=1;');
    writeFileSync(path.join(root,'tests','a.test.ts'),`import {test} from ${JSON.stringify(api)}; import {value} from '@app/leaf'; export const suite={name:'a',group:'unit',desc:'A',covers:['src/other.ts']}; test('a',()=>{if(value!==1)throw Error('alias regression')});`);
    writeFileSync(path.join(root,'tests','b.test.ts'),`import {test} from ${JSON.stringify(api)}; export const suite={name:'b',group:'unit',desc:'B',covers:['src/other.ts']}; test('b',()=>{});`);
    execFileSync('git',['init','-q',root]); execFileSync('git',['-C',root,'config','user.email','test@example.com']); execFileSync('git',['-C',root,'config','user.name','Test']); execFileSync('git',['-C',root,'add','.']); execFileSync('git',['-C',root,'commit','-qm','baseline']);
    assert.equal(run(root,'run').status,0,'alias baseline');
    writeFileSync(path.join(root,'src','leaf.ts'),'export const value=2;');
    const full=run(root,'run'), affected=run(root,'affected'); assert.equal(full.status,1); assert.equal(affected.status,1); assert.deepEqual(outcomes(affected.report),outcomes(full.report));
    const analysis=affected.report.analysis, gate=analysis.narrowingAudit;
    assert.ok(analysis.edges.some((e:any)=>e.specifier==='@app/leaf' && e.to==='src/leaf.ts')); assert.ok(affected.report.selection[0].evidence.some((e:any)=>e.kind==='PRODUCTION_DEPENDENCY'));
    assert.deepEqual(gate.evidenceMatchedSuites,['tests/a.test.ts']); assert.deepEqual(gate.noEvidenceSuites,['tests/b.test.ts']); assert.deepEqual(gate.comparison.evidenceOnlyPotentialMisses,[]); assert.equal(gate.eligible,false);
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('configuration-dependent failure is not lost when evidence-only coverage is absent', () => {
  const root=mkdtempSync(path.join(tmpdir(),'scope-config-oracle-')); try {
    mkdirSync(path.join(root,'tests')); mkdirSync(path.join(root,'src'));
    writeFileSync(path.join(root,'tsx-scope.config.json'),JSON.stringify({tests:{fullSuite:'full-suite.json',patterns:['**/*.test.mjs']}}));
    writeFileSync(path.join(root,'full-suite.json'),JSON.stringify({suites:['tests/config.test.mjs']}));
    writeFileSync(path.join(root,'src','covered.mjs'),'export const x = 1;');
    const pkg={type:'module',enabled:true}; writeFileSync(path.join(root,'package.json'),JSON.stringify(pkg));
    writeFileSync(path.join(root,'tests','config.test.mjs'),`import {test} from ${JSON.stringify(api)}; import {readFileSync} from 'node:fs'; export const suite={name:'config',group:'unit',desc:'Config',covers:['src/covered.mjs']}; test('config',()=>{if(!JSON.parse(readFileSync('package.json','utf8')).enabled) throw Error('config regression')});`);
    execFileSync('git',['init','-q',root]); execFileSync('git',['-C',root,'config','user.email','test@example.com']); execFileSync('git',['-C',root,'config','user.name','Test']); execFileSync('git',['-C',root,'add','.']); execFileSync('git',['-C',root,'commit','-qm','baseline']);
    assert.equal(run(root,'run').status,0); writeFileSync(path.join(root,'package.json'),JSON.stringify({...pkg,enabled:false}));
    const full=run(root,'run'), affected=run(root,'affected'); assert.equal(full.status,1); assert.equal(affected.status,1); assert.deepEqual(outcomes(affected.report),outcomes(full.report));
    const gate=affected.report.analysis.narrowingAudit;
    assert.equal(gate.criteria.find((c:any)=>c.id==='observed-change-types').status,'blocked');
    assert.deepEqual(gate.comparison.evidenceOnlyPotentialMisses,[{suite:'tests/config.test.mjs',failureTypes:['test-fail']}]);
    assert.ok(affected.report.selection[0].fallback); assert.equal(gate.eligible,false);
  } finally {rmSync(root,{recursive:true,force:true});}
});
