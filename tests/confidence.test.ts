import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { calculateConfidence, confidenceLevel, repositoryCompleteness } from '../src/selection/confidence.js';

const evidence = [{kind:'SUITE_CHANGED',score:100,path:'tests/a.test.ts'},{kind:'PRODUCTION_DEPENDENCY',score:90,path:'src/a.ts'}];
test('strongest evidence stays strong while independent completeness is limited', () => {
  const result=calculateConfidence(evidence,[{code:'DYNAMIC_IMPORT',message:'dynamic'},{code:'INCOMPLETE_GRAPH',message:'incomplete'}],100);
  assert.equal(result.impactConfidence,100); assert.equal(result.confidenceLevel,'HIGH'); assert.equal(result.analysisCompleteness,50); assert.equal(result.completenessCeiling,50);
  assert.deepEqual(result.strongestEvidence,{kind:'SUITE_CHANGED',score:100,path:'tests/a.test.ts'}); assert.deepEqual(result.ceilings.map(c=>c.code),['INCOMPLETE_GRAPH','DYNAMIC_IMPORT']);
});
test('ceilings apply conservatively and unknown uncertainties are visible', () => {
  assert.equal(calculateConfidence([], [{code:'UNRESOLVED_IMPORT',message:''}],100).analysisCompleteness,70);
  assert.equal(calculateConfidence([], [{code:'DELETED_DEPENDENCY',message:''}],100).analysisCompleteness,60);
  assert.equal(calculateConfidence([], [{code:'PARSE_FAILURE',message:''}],100).analysisCompleteness,0);
  assert.equal(calculateConfidence([], [{code:'NEW_UNKNOWN',message:''}],100).analysisCompleteness,50);
  assert.equal(calculateConfidence(evidence, [],0).analysisCompleteness,0);
  assert.equal(calculateConfidence([], [],100).impactConfidence,0);
});
test('repository completeness is conservative and level boundaries are stable', () => {
  assert.equal(repositoryCompleteness([...Array(10).fill(100),50],100),50); assert.equal(repositoryCompleteness([],100),0); assert.equal(repositoryCompleteness([100,99],70),70);
  assert.deepEqual([100,90,89,70,69,1,0].map(confidenceLevel),['HIGH','HIGH','MEDIUM','MEDIUM','LOW','LOW','UNKNOWN']);
  assert.throws(()=>calculateConfidence([{kind:'x',score:101,path:'x'}],[],100),RangeError); assert.throws(()=>repositoryCompleteness([NaN],100),RangeError);
});
