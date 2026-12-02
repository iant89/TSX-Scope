import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { auditNarrowing } from '../src/selection/readiness.js';
import { compareShadow } from '../src/selection/shadow.js';
import { EventBus } from '../src/events/event-bus.js';
const suites=['a','b'];
function fixture() { const audit=auditNarrowing({catalogValidated:true,scopeVerified:true,uncertainties:[],suites:[{suite:'a',evidence:[{}]},{suite:'b',evidence:[]}]}); return {audit,bus:new EventBus('run')}; }
test('shadow uses full fallback while flagging failures outside the unsafe evidence-only comparison', () => {
  const {audit,bus}=fixture(); bus.emit({type:'test-fail'},'a'); bus.emit({type:'test-fail'},'b'); bus.emit({type:'test-fail'},'b');
  const result=compareShadow({suites,audit,events:bus.events,executed:true,completedSuites:2,scopeVerified:true,catalogErrors:0});
  assert.deepEqual(result.candidates,suites); assert.equal(result.policy,'full-fallback'); assert.equal(result.observation,'all-candidates-observed');
  assert.deepEqual(result.evidenceOnlyPotentialMisses,[{suite:'b',failureTypes:['test-fail']}]);
});
test('incomplete, skipped and not-run comparisons are explicit', () => {
  const {audit,bus}=fixture(); bus.emit({type:'suite-skipped'},'b');
  let result=compareShadow({suites,audit,events:bus.events,executed:true,completedSuites:1,scopeVerified:false,catalogErrors:0});
  assert.equal(result.observation,'partial'); assert.deepEqual(result.reasons,['SCOPE_UNVERIFIED','INCOMPLETE_SUITE_PROCESSES','INCOMPLETE_TEST_OUTCOMES','SUITE_WITHOUT_TEST_OUTCOMES']);
  result=compareShadow({suites,audit,events:[],executed:false,completedSuites:0,scopeVerified:true,catalogErrors:0});
  assert.equal(result.observation,'not-run'); assert.deepEqual(result.reasons,['EXECUTION_NOT_RUN']); assert.deepEqual(result.evidenceOnlyPotentialMisses,[]);
});
test('crashes and hooks are potential misses but incomplete observations', () => {
  const {audit,bus}=fixture(); bus.emit({type:'hook-fail'},'b'); bus.emit({type:'timeout'},'b');
  const result=compareShadow({suites,audit,events:bus.events,executed:true,completedSuites:1,scopeVerified:true,catalogErrors:0});
  assert.equal(result.observation,'partial'); assert.deepEqual(result.evidenceOnlyPotentialMisses,[{suite:'b',failureTypes:['hook-fail','timeout']}]);
});

test('empty suite processes cannot produce a fully observed comparison', () => {
  const {audit,bus}=fixture(); bus.emit({type:'test-pass'},'a'); bus.emit({type:'suite-complete'},'b');
  const result=compareShadow({suites,audit,events:bus.events,executed:true,completedSuites:2,scopeVerified:true,catalogErrors:0});
  assert.equal(result.observation,'partial'); assert.ok(result.reasons.includes('SUITE_WITHOUT_TEST_OUTCOMES'));
});

test('runtime catalog observations remain separate from pre-selection readiness', async () => {
  const {observeRuntimeCatalog}=await import('../src/selection/shadow.js');
  const {audit,bus}=fixture();
  for (const suite of suites) bus.emit({type:'registration-verification',verified:true},suite);
  let result=observeRuntimeCatalog({suites,events:bus.events,executed:true,completedSuites:2,catalogConfigured:true,scopeVerified:true});
  assert.equal(result.status,'observed'); assert.equal(result.suitesWithVerifiedRegistrations,2);
  assert.equal(audit.criteria.find(c=>c.id==='runtime-catalog')?.status,'unverified'); assert.equal(audit.eligible,false);
  bus.emit({type:'catalog-runtime-error'},'b');
  result=observeRuntimeCatalog({suites,events:bus.events,executed:true,completedSuites:1,catalogConfigured:true,scopeVerified:false});
  assert.equal(result.status,'partial'); assert.deepEqual(result.runtimeManifestMismatches,['b']); assert.ok(result.reasons.includes('RUNTIME_MANIFEST_MISMATCH'));
  result=observeRuntimeCatalog({suites,events:[],executed:false,completedSuites:0,catalogConfigured:false,scopeVerified:false});
  assert.equal(result.status,'not-run'); assert.ok(result.reasons.includes('MISSING_FULL_SUITE'));
});
