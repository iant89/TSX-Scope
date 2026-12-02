import type { Evidence, Uncertainty } from '../analysis/impact.js';

export type ConfidenceLevel = 'HIGH' | 'MEDIUM' | 'LOW' | 'UNKNOWN';
export interface ConfidenceCalculation {
  impactConfidence: number;
  confidenceLevel: ConfidenceLevel;
  analysisCompleteness: number;
  completenessCeiling: number;
  strongestEvidence?: { kind: string; score: number; path: string };
  ceilings: { code: string; ceiling: number }[];
}

/** Ceilings constrain completeness, not independent direct evidence of impact. */
const ceilings: Record<string, number> = {
  DYNAMIC_IMPORT: 85,
  RUNTIME_RESOURCE: 50,
  ENVIRONMENT_DEPENDENCY: 50,
  RUNTIME_CONTEXT: 50,
  UNMODELED_LOADER: 50,
  DYNAMIC_CODE: 50,
  SUBPROCESS_DEPENDENCY: 50,
  UNRESOLVED_IMPORT: 70,
  DELETED_DEPENDENCY: 60,
  UNMERGED_CHANGE: 0,
  SUBMODULE_SCOPE: 0,
  HIDDEN_INDEX_CHANGE: 0,
  AMBIGUOUS_ALIAS: 60,
  MISSING_SOURCE: 60,
  INCOMPLETE_GRAPH: 50,
  UNLINKED_WORKSPACE: 50,
  WORKSPACE_SHADOWED: 50,
  CONFIGURATION_GAP: 50,
  CATALOG_GAP: 50,
  OUTSIDE_ROOT_CHANGE: 0,
  PARSE_FAILURE: 0,
  ANALYSIS_ERROR: 0,
};
export function confidenceLevel(score: number): ConfidenceLevel {
  return score >= 90 ? 'HIGH' : score >= 70 ? 'MEDIUM' : score > 0 ? 'LOW' : 'UNKNOWN';
}
function validScore(score: number): number {
  if (!Number.isFinite(score) || score < 0 || score > 100) throw new RangeError('Confidence scores must be between 0 and 100');
  return score;
}
/** Strongest evidence is retained; independent uncertainty constrains completeness. */
export function calculateConfidence(evidence: Evidence[], uncertainty: Uncertainty[], measuredCompleteness: number): ConfidenceCalculation {
  validScore(measuredCompleteness);
  let strongest: Evidence | undefined;
  for (const item of evidence) {
    validScore(item.score);
    if (!strongest || item.score > strongest.score) strongest = item;
  }
  const distinct = new Map<string, number>();
  for (const item of uncertainty) {
    // Unknown uncertainty codes are conservative rather than silently ignored.
    distinct.set(item.code, ceilings[item.code] ?? 50);
  }
  const applied = [...distinct].map(([code, ceiling]) => ({code,ceiling})).sort((a,b) => a.ceiling - b.ceiling || a.code.localeCompare(b.code));
  const ceiling = applied.reduce((value,item) => Math.min(value,item.ceiling),100);
  const impactConfidence = strongest?.score ?? 0;
  return { impactConfidence, confidenceLevel:confidenceLevel(impactConfidence), analysisCompleteness:Math.min(measuredCompleteness,ceiling), completenessCeiling:ceiling, strongestEvidence:strongest ? {kind:strongest.kind,score:strongest.score,path:strongest.path} : undefined, ceilings:applied };
}
/** A critical gap anywhere must not be diluted by averaging successful suites. */
export function repositoryCompleteness(scores: number[], globalCompleteness: number): number {
  validScore(globalCompleteness);
  for (const score of scores) validScore(score);
  return scores.length ? scores.reduce((result, score) => Math.min(result, score), globalCompleteness) : 0;
}
