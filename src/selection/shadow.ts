import type { RunEvent } from '../events/event-bus.js';
import type { NarrowingAudit, RuntimeCatalogObservations } from './readiness.js';

export interface ShadowComparison {
  policy: 'full-fallback';
  candidates: string[];
  observation: 'not-run' | 'partial' | 'all-candidates-observed';
  reasons: string[];
  evidenceOnlyPotentialMisses: { suite: string; failureTypes: string[] }[];
}

/**
 * Compare full-fallback outcomes with an intentionally unsafe evidence-only
 * counterfactual. A miss is a warning, not proof that the change caused failure.
 */
export function compareShadow(input: {
  suites: string[]; audit: NarrowingAudit; events: RunEvent[];
  executed: boolean; completedSuites: number; scopeVerified: boolean; catalogErrors: number;
}): ShadowComparison {
  const {suites,audit,events} = input;
  const reasons: string[] = [];
  if (!input.executed) reasons.push('EXECUTION_NOT_RUN');
  if (!input.scopeVerified) reasons.push('SCOPE_UNVERIFIED');
  if (input.catalogErrors) reasons.push('CATALOG_ERROR');
  if (input.executed && (input.completedSuites !== suites.length || suites.length === 0)) reasons.push('INCOMPLETE_SUITE_PROCESSES');
  const interruptedEvents = ['test-skip','suite-skipped','hook-fail','timeout','process-crash','catalog-runtime-error'];
  if (events.some(event => interruptedEvents.includes(event.type))) reasons.push('INCOMPLETE_TEST_OUTCOMES');
  if (input.executed && suites.some(suite => !events.some(event => event.suite === suite && ['test-pass','test-fail','test-skip'].includes(event.type)))) reasons.push('SUITE_WITHOUT_TEST_OUTCOMES');
  const failureTypes = new Set(['test-fail','hook-fail','timeout','process-crash','catalog-runtime-error']);
  const evidenceOnlyPotentialMisses = suites.filter(suite => audit.noEvidenceSuites.includes(suite)).flatMap(suite => {
    const types = [...new Set(events.filter(event => event.suite === suite && failureTypes.has(event.type)).map(event => event.type))];
    return types.length ? [{suite,failureTypes:types}] : [];
  });
  return {policy:'full-fallback',candidates:[...suites],
    observation:!input.executed ? 'not-run' : reasons.length ? 'partial' : 'all-candidates-observed',
    reasons,evidenceOnlyPotentialMisses};
}

/** Runtime results describe this execution only; they cannot validate prior selection. */
export function observeRuntimeCatalog(input: {
  suites: string[]; events: RunEvent[]; executed: boolean; completedSuites: number;
  catalogConfigured: boolean; scopeVerified: boolean;
}): RuntimeCatalogObservations {
  const reasons: string[] = [];
  if (!input.executed) reasons.push('EXECUTION_NOT_RUN');
  if (!input.catalogConfigured) reasons.push('MISSING_FULL_SUITE');
  if (!input.scopeVerified) reasons.push('SCOPE_UNVERIFIED');
  if (input.executed && (input.completedSuites !== input.suites.length || !input.suites.length)) reasons.push('INCOMPLETE_SUITE_PROCESSES');
  const verified = input.suites.filter(suite => input.events.some(event => event.suite === suite && event.type === 'registration-verification' && event.verified === true));
  if (input.executed && verified.length !== input.suites.length) reasons.push('UNVERIFIED_TEST_REGISTRATION');
  const runtimeManifestMismatches = input.suites.filter(suite => input.events.some(event => event.suite === suite && event.type === 'catalog-runtime-error'));
  if (runtimeManifestMismatches.length) reasons.push('RUNTIME_MANIFEST_MISMATCH');
  return {status:!input.executed ? 'not-run' : reasons.length ? 'partial' : 'observed',
    suitesExpected:input.suites.length,suitesCompleted:input.completedSuites,
    suitesWithVerifiedRegistrations:verified.length,runtimeManifestMismatches,reasons};
}
