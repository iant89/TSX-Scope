import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { auditNarrowing } from '../src/selection/readiness.js';

const suites = [{suite:'a',evidence:[{}]},{suite:'b',evidence:[]}];
test('unverified requirements block audit-only narrowing even when observed checks pass', () => {
  const result=auditNarrowing({catalogValidated:true,scopeVerified:true,uncertainties:[{code:'INCOMPLETE_GRAPH',message:'incomplete'}],suites});
  assert.equal(result.eligible,false); assert.equal(result.mode,'audit-only');
  assert.deepEqual(result.evidenceMatchedSuites,['a']); assert.deepEqual(result.noEvidenceSuites,['b']);
  assert.equal(result.criteria.find(c=>c.id==='observed-imports')?.status,'passed');
  for (const id of ['runtime-catalog','dependency-closure','change-classification','selection-validation']) assert.equal(result.criteria.find(c=>c.id===id)?.status,'unverified');
});
test('unknown context and uncertainty codes fail closed', () => {
  const result=auditNarrowing({uncertainties:[{code:'FUTURE_GAP',message:'unknown'},{code:'DYNAMIC_IMPORT',message:'dynamic'},{code:'DELETED_DEPENDENCY',message:'deleted'}],suites});
  assert.equal(result.criteria.find(c=>c.id==='static-catalog')?.status,'unverified'); assert.equal(result.criteria.find(c=>c.id==='change-scope')?.status,'unverified');
  assert.deepEqual(result.criteria.find(c=>c.id==='unknown-uncertainties')?.details,['FUTURE_GAP']);
  assert.equal(result.criteria.find(c=>c.id==='observed-imports')?.status,'blocked'); assert.equal(result.criteria.find(c=>c.id==='changed-history')?.status,'blocked'); assert.equal(result.eligible,false);
});
test('empty evidence is not represented as a safe skip', () => {
  const result=auditNarrowing({catalogValidated:false,scopeVerified:false,uncertainties:[],suites:[{suite:'only',evidence:[]}]});
  assert.equal(result.criteria.find(c=>c.id==='static-catalog')?.status,'blocked');
  assert.equal(result.criteria.find(c=>c.id==='change-scope')?.status,'blocked');
  assert.deepEqual(result.noEvidenceSuites,['only']); assert.equal(result.eligible,false);
});

test('change observations identify configuration and resources but never certify source-only changes', () => {
  const result=auditNarrowing({uncertainties:[],suites,changes:[
    {status:'M',path:'src/a.ts'}, {status:'M',path:'packages/a/package.json'},
    {status:'M',path:'vite.config.ts'}, {status:'??',path:'data/image.png'},
    {status:'R100',oldPath:'src/old.json',path:'src/new.ts'},
    {status:'C100',oldPath:'src/copy-origin.json',path:'src/copy.ts'},
  ]});
  assert.deepEqual(result.changeObservations.map(x=>[x.path,x.role,x.category]),[
    ['src/a.ts','current','source'],['packages/a/package.json','current','configuration'],['vite.config.ts','current','configuration'],['data/image.png','current','other'],['src/new.ts','current','source'],['src/old.json','rename-source','other'],['src/copy.ts','current','source']
  ]);
  const criterion=result.criteria.find(c=>c.id==='observed-change-types')!;
  assert.equal(criterion.status,'blocked'); assert.ok(criterion.details?.includes('configuration: packages/a/package.json'));
  assert.equal(result.criteria.find(c=>c.id==='change-classification')?.status,'unverified'); assert.equal(result.eligible,false);
  const sourcesOnly=auditNarrowing({uncertainties:[],suites,changes:[{status:'M',path:'src/a.ts'}]});
  assert.equal(sourcesOnly.criteria.find(c=>c.id==='observed-change-types')?.status,'passed');
  assert.equal(sourcesOnly.criteria.find(c=>c.id==='change-classification')?.status,'unverified'); assert.equal(sourcesOnly.eligible,false);
  assert.equal(auditNarrowing({uncertainties:[],suites}).criteria.find(c=>c.id==='observed-change-types')?.status,'unverified');
});
