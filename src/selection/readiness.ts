import path from 'node:path';
import type { Change, Uncertainty } from '../analysis/impact.js';
import type { ShadowComparison } from './shadow.js';

export type CriterionStatus = 'passed' | 'blocked' | 'unverified';
export interface ReadinessCriterion { id: string; status: CriterionStatus; description: string; details?: string[] }
export interface ChangeObservation { path: string; role: 'current' | 'rename-source'; category: 'source' | 'configuration' | 'other'; }
/** Classifications are warning signals, not proof that a source change is local. */
export function observeChanges(changes: Change[]): ChangeObservation[] {
  const observations: ChangeObservation[] = [];
  for (const change of changes) {
    const paths: {path: string; role: ChangeObservation['role']}[] = [{path:change.path,role:'current'}];
    if (change.oldPath && change.status.includes('R')) paths.push({path:change.oldPath,role:'rename-source'});
    for (const item of paths) {
      const name = path.posix.basename(item.path).toLowerCase();
      const configuration = /^(?:package(?:-lock)?\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|yarn\.lock|bun\.lockb?|tsconfig(?:\.[^.]+)*\.json|jsconfig(?:\.[^.]+)*\.json)$/.test(name) || /(?:^|\.)config\.[cm]?[jt]sx?$/.test(name);
      const category = configuration ? 'configuration' : /\.[cm]?[jt]sx?$/i.test(name) ? 'source' : 'other';
      observations.push({...item,category});
    }
  }
  return observations;
}
export interface RuntimeCatalogObservations {
  status: 'not-run' | 'partial' | 'observed';
  suitesExpected: number; suitesCompleted: number; suitesWithVerifiedRegistrations: number;
  runtimeManifestMismatches: string[]; reasons: string[];
}
export interface NarrowingAudit {
  mode: 'audit-only'; eligible: false; criteria: ReadinessCriterion[]; changeObservations: ChangeObservation[];
  evidenceMatchedSuites: string[]; noEvidenceSuites: string[]; runtimeObservations?: RuntimeCatalogObservations; comparison?: ShadowComparison;
}

/**
 * Diagnostic gate, not a selection algorithm. Passing an observed check is not
 * proof that unobserved dependencies, runtime registration, or history are safe.
 */
export function auditNarrowing(input: {
  catalogValidated?: boolean; scopeVerified?: boolean; uncertainties: Uncertainty[];
  suites: { suite: string; evidence: unknown[] }[]; changes?: Change[];
}): NarrowingAudit {
  const codes = [...new Set(input.uncertainties.map(u => u.code))].sort();
  const select = (...items: string[]) => codes.filter(code => items.includes(code));
  function observed(id: string, description: string, blockers: string[]): ReadinessCriterion {
    return {id, description, status:blockers.length ? 'blocked' : 'passed', ...(blockers.length ? {details:blockers} : {})};
  }
  const changeObservations = observeChanges(input.changes ?? []);
  const riskyChanges = changeObservations.filter(item => item.category !== 'source').map(item => `${item.category}: ${item.path}`);
  const known = new Set(['INCOMPLETE_GRAPH','CATALOG_GAP','OUTSIDE_ROOT_CHANGE','DYNAMIC_IMPORT','UNRESOLVED_IMPORT','MISSING_SOURCE','PARSE_FAILURE','CONFIGURATION_GAP','AMBIGUOUS_ALIAS','UNLINKED_WORKSPACE','WORKSPACE_SHADOWED','DELETED_DEPENDENCY','RUNTIME_RESOURCE','ENVIRONMENT_DEPENDENCY','UNMODELED_LOADER','DYNAMIC_CODE','SUBPROCESS_DEPENDENCY','RUNTIME_CONTEXT','UNMERGED_CHANGE','SUBMODULE_SCOPE','HIDDEN_INDEX_CHANGE']);
  const criteria: ReadinessCriterion[] = [
    {id:'static-catalog',description:'Static full-suite catalog is validated for the configured discovery scope',status:input.catalogValidated === true ? 'passed' : input.catalogValidated === false ? 'blocked' : 'unverified'},
    {id:'change-scope',description:'Configured candidate scope is verified for reported changes (not a completeness proof)',status:input.scopeVerified === true ? 'passed' : input.scopeVerified === false ? 'blocked' : 'unverified'},
    observed('observed-imports', 'No observed unresolved, dynamic, missing or malformed dependencies', select('DYNAMIC_IMPORT','UNRESOLVED_IMPORT','MISSING_SOURCE','PARSE_FAILURE')),
    observed('observed-execution-model', 'No observed unmodeled loaders, dynamic code or subprocess dependencies', select('UNMODELED_LOADER','DYNAMIC_CODE','SUBPROCESS_DEPENDENCY')),
    observed('observed-runtime-inputs', 'No observed filesystem, environment or process-context inputs outside the module graph', select('RUNTIME_RESOURCE','ENVIRONMENT_DEPENDENCY','RUNTIME_CONTEXT')),
    observed('observed-configuration', 'No observed resolver, workspace or catalog gaps', select('CONFIGURATION_GAP','AMBIGUOUS_ALIAS','UNLINKED_WORKSPACE','WORKSPACE_SHADOWED','CATALOG_GAP','OUTSIDE_ROOT_CHANGE','SUBMODULE_SCOPE')),
    observed('changed-history', 'No observed deletion, rename or unmerged change requiring additional history', select('DELETED_DEPENDENCY','UNMERGED_CHANGE','HIDDEN_INDEX_CHANGE')),
    input.changes === undefined ? {id:'observed-change-types',description:'No observed configuration or non-source changes',status:'unverified'} : observed('observed-change-types','No observed configuration or non-source changes',riskyChanges),
    observed('unknown-uncertainties', 'No unclassified uncertainty codes', codes.filter(code => !known.has(code))),
    {id:'runtime-catalog',status:'unverified',description:'Runtime suite registration is not independently verified before selection'},
    {id:'dependency-closure',status:'unverified',description:'Unobserved runtime, resource and generated dependencies are not proven absent'},
    {id:'change-classification',status:'unverified',description:'Effects of every change type and repository-wide configuration are not fully classified'},
    {id:'selection-validation',status:'unverified',description:'A narrowing algorithm has not been validated against full runs across supported repositories'},
  ];
  return {mode:'audit-only',eligible:false,criteria,changeObservations,
    evidenceMatchedSuites:input.suites.filter(s => s.evidence.length > 0).map(s => s.suite),
    noEvidenceSuites:input.suites.filter(s => s.evidence.length === 0).map(s => s.suite)};
}
