import type { RunEvent } from '../events/event-bus.js';
import type { RunHistoryEntry } from '../logging/run-history.js';
import type { ImpactAnalysis, Evidence, Uncertainty, Change, GraphObservations } from '../analysis/impact.js';
import type { CatalogResult } from '../catalog/validator.js';
import type { ScopeConfig } from '../config/config.js';
import type { ConfidenceCalculation } from '../selection/confidence.js';

export interface RunReport {
  schemaVersion: number;
  tsxScopeVersion: string;
  run: { id: string; command: string; startedAt: string };
  repository: { root: string; gitRoot?: string; submodules?: string[]; hiddenIndexPaths?: string[] };
  configuration: { configFile?: string; tests: ScopeConfig['tests']; resolver?: ScopeConfig['resolver']; execution?: ScopeConfig['execution']; timeout: number; suiteTimeout: number; maxWorkers: number; failFast: boolean; git: ScopeConfig['git']; logging: ScopeConfig['logging']; cache?: ScopeConfig['cache'] };
  summary: { suiteVerification?: { expected: number; completed: number; verified: boolean }; catalogErrors: number; suites: number; suitesStarted: number; suitesNotStarted: number; passed: number; failed: number; executionErrors: number; skipped: number; durationMs: number };
  confidence: { analysisCompleteness: number };
  changes: Change[];
  analysis?: ImpactAnalysis['analysis'];
  selection: { suite: string; selected: boolean; reasons: string[]; evidence: Evidence[]; uncertainties: Uncertainty[]; impactConfidence: number; analysisCompleteness: number; confidenceLevel: string; confidenceCalculation?: ConfidenceCalculation; graphObservations?: GraphObservations; fallback: boolean }[];
  catalog?: CatalogResult;
  warnings: string[];
  events: RunEvent[];
  result: { success: boolean; incomplete: boolean; interrupted: boolean; scopeVerification?: { verified: boolean; reasons: string[] } };
  history?: RunHistoryEntry[];
  historyTruncated?: number;
  report?: string;
}
