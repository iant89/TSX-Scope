import type { RunEvent } from '../events/event-bus.js';
import type { ImpactAnalysis, Evidence, Uncertainty, Change } from '../analysis/impact.js';
import type { CatalogResult } from '../catalog/validator.js';
import type { ScopeConfig } from '../config/config.js';

export interface RunReport {
  schemaVersion: number;
  tsxScopeVersion: string;
  run: { id: string; command: string; startedAt: string };
  repository: { root: string; gitRoot?: string };
  configuration: { configFile?: string; tests: ScopeConfig['tests']; timeout: number; maxWorkers: number; failFast: boolean; git: ScopeConfig['git']; logging: ScopeConfig['logging'] };
  summary: { suiteVerification?: { expected: number; completed: number; verified: boolean }; catalogErrors: number; suites: number; suitesStarted: number; suitesNotStarted: number; passed: number; failed: number; executionErrors: number; skipped: number; durationMs: number };
  confidence: { analysisCompleteness: number };
  changes: Change[];
  analysis?: ImpactAnalysis['analysis'];
  selection: { suite: string; selected: boolean; reasons: string[]; evidence: Evidence[]; uncertainties: Uncertainty[]; impactConfidence: number; analysisCompleteness: number; confidenceLevel: string; fallback: boolean }[];
  catalog?: CatalogResult;
  warnings: string[];
  events: RunEvent[];
  result: { success: boolean; incomplete: boolean; interrupted: boolean };
  report?: string;
}
