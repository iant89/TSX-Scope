import path from 'node:path';
import type { RunReport } from './report.js';

/** Strip terminal control characters from repository-controlled data. */
export function safeTerminal(value: string): string { return value.replace(/[\x00-\x1f\x7f-\x9f]/g, '?'); }
function truncatePath(value: string, max: number): string {
  const safe = safeTerminal(value);
  if (safe.length <= max || max < 8) return safe;
  const filename = path.posix.basename(safe);
  return filename.length >= max - 1 ? '…' + filename.slice(-(max - 1)) : '…' + safe.slice(-(max - 1));
}
export function renderTerminal(data: RunReport, options: { audit?: boolean; debug?: boolean; width?: number } = {}): string {
  const width = Math.max(40, Math.min(options.width ?? 80, 120));
  const lines: string[] = ['TSX-SCOPE', 'Test Execution & Impact Analysis'];
  const section = (name: string) => { lines.push('', name, '-'.repeat(width - 2), ''); };
  const safe = safeTerminal;
  section('SUMMARY');
  lines.push(`Run ID        ${safe(data.run.id)}`, `Command       ${safe(data.run.command)}`, `Suites        ${data.summary.suitesStarted} started / ${data.summary.suites} selected`, `Tests         ${data.summary.passed + data.summary.failed + data.summary.skipped}`);
  if (data.summary.suiteVerification) lines.push(`Suite reports ${data.summary.suiteVerification.completed} / ${data.summary.suiteVerification.expected} (${data.summary.suiteVerification.verified ? 'verified' : 'incomplete'})`);
  if (data.changes.length) {
    section('CHANGES');
    for (const change of data.changes) lines.push(`${safe(change.status).padEnd(5)} ${truncatePath(change.oldPath ? `${change.oldPath} -> ${change.path}` : change.path, width - 6)}`);
  }
  if (data.analysis) {
    section('ANALYSIS');
    lines.push(`Files         ${data.analysis.filesAnalyzed} analyzed`, `Imports       ${data.analysis.edges.length} encountered`, `Uncertainties ${data.analysis.uncertainties.length}`);
    if (data.analysis.cache) {
      const cache = data.analysis.cache;
      lines.push(`AST cache     ${cache.enabled ? `${cache.hits} hits / ${cache.misses} misses / ${cache.writes} writes` : 'disabled'}${cache.errors ? ` (${cache.errors} errors)` : ''}`);
    }
    if (options.audit && data.analysis.narrowingAudit) {
      lines.push('Narrowing gate: AUDIT ONLY — disabled');
      for (const criterion of data.analysis.narrowingAudit.criteria) lines.push(`  ${safe(criterion.status.toUpperCase())} ${safe(criterion.id)}: ${safe(criterion.description)}${criterion.details?.length ? ' (' + safe(criterion.details.join(', ')) + ')' : ''}`);
      lines.push(`  Evidence matches: ${data.analysis.narrowingAudit.evidenceMatchedSuites.length}; no evidence: ${data.analysis.narrowingAudit.noEvidenceSuites.length} (not a selection)`);
      const runtime = data.analysis.narrowingAudit.runtimeObservations;
      if (runtime) lines.push(`  Runtime catalog observations: ${safe(runtime.status)} · ${runtime.suitesWithVerifiedRegistrations}/${runtime.suitesExpected} registrations verified${runtime.reasons.length ? ' (' + safe(runtime.reasons.join(', ')) + ')' : ''} (post-run only)`);
      const comparison = data.analysis.narrowingAudit.comparison;
      if (comparison) {
        lines.push(`  Shadow policy: full fallback · observation: ${safe(comparison.observation)}${comparison.reasons.length ? ' (' + safe(comparison.reasons.join(', ')) + ')' : ''}`);
        for (const miss of comparison.evidenceOnlyPotentialMisses) lines.push(`  Evidence-only potential miss (not causal proof): ${safe(miss.suite)} — ${safe(miss.failureTypes.join(', '))}`);
      }
    }
    if (options.audit) for (const edge of data.analysis.edges) lines.push(`${safe(edge.from)} → ${safe(edge.specifier)}: ${safe(edge.decision)}${edge.to ? ' → ' + safe(edge.to) : ''}`);
  }
  if (data.run.command === 'affected') { section('CONFIDENCE'); lines.push(`Analysis      ${data.confidence.analysisCompleteness}%`); }
  section('SELECTION');
  for (const entry of data.selection) {
    lines.push(`[${entry.selected ? 'SELECT' : 'SKIP'}] ${truncatePath(entry.suite, Math.max(8, width - 30))}  ${safe(entry.reasons.join(', '))}`);
    if (options.audit) {
      for (const e of entry.evidence) lines.push(`  ${safe(e.kind)} ${safe(e.path)}${e.pattern ? ' pattern=' + safe(e.pattern) : ''}${e.dependencyPath ? ' via ' + safe(e.dependencyPath.join(' → ')) : ''}`);
      if (entry.graphObservations) lines.push(`  Graph observed: ${entry.graphObservations.filesRead}/${entry.graphObservations.filesVisited} files read · ${entry.graphObservations.fileIssues.length} file issues (not completeness)`);
      if (entry.confidenceCalculation) lines.push(`  Impact ${entry.impactConfidence}% · analysis ${entry.analysisCompleteness}% · completeness ceiling ${entry.confidenceCalculation.completenessCeiling}%`);
    }
  }
  if (data.selection.some(s => s.fallback)) { section('FALLBACK'); lines.push('[WARN] All candidate suites selected because analysis is incomplete.'); }
  section('RESULTS');
  // A timeout that names a test is reported by that test's failure row, which carries the reason; showing both repeats the test.
  const failedTests = new Set(data.events.filter(e => e.type === 'test-fail' && e.test !== undefined).map(e => `${e.suite ?? ''}\u0000${e.test}`));
  const isDuplicateTimeout = (e: RunReport['events'][number]) => e.type === 'timeout' && e.test !== undefined && failedTests.has(`${e.suite ?? ''}\u0000${e.test}`);
  for (const event of data.events.filter(e => ['test-pass','test-fail','test-skip','hook-fail','timeout','process-crash','suite-skipped'].includes(e.type) && !isDuplicateTimeout(e))) {
    const status = event.type === 'test-pass' ? 'PASS' : (event.type === 'test-skip' || event.type === 'suite-skipped') ? 'SKIP' : 'FAIL';
    lines.push(`[${status}] ${safe(event.suite ?? '')} ${safe(event.test ?? event.message ?? '')}${event.error ? ' — ' + safe(event.error.message) : ''}`);
  }
  const auditUncertainties = options.audit ? data.analysis?.uncertainties ?? [] : [];
  if (data.warnings.length || auditUncertainties.length) {
    section('WARNINGS');
    for (const warning of data.warnings) lines.push(`[WARN] ${safe(warning)}`);
    for (const u of auditUncertainties) lines.push(`[WARN] ${safe(u.code)} ${safe(u.path ?? '')} ${safe(u.message)}`);
  }
  const catalogErrors = data.catalog?.diagnostics.filter(d => d.code !== 'MISSING_FULL_SUITE') ?? [];
  if (catalogErrors.length) { section('ERRORS'); for (const d of catalogErrors) lines.push(`[FAIL] ${safe(d.code)} ${safe(d.path ?? '')} ${safe(d.message)}`); }
  if (options.debug) {
    // Shown only when requested; ordinary output stays free of diagnostic detail.
    section('DEBUG');
    const debugEvents = data.events.filter(e => e.level === 'DEBUG');
    if (!debugEvents.length) lines.push('No debug events recorded.');
    for (const event of debugEvents) lines.push(`[INFO] ${safe(event.message ?? event.type)}`);
  }
  if (data.report) { section('REPORT'); lines.push(`HTML          ${safe(data.report)}`); }
  section('RESULT');
  const status = data.result.success ? 'PASS' : data.summary.failed || data.summary.executionErrors || data.summary.catalogErrors ? 'FAIL' : 'WARN';
  lines.push(`[${status}] ${data.summary.passed} passed · ${data.summary.failed} failed · ${data.summary.skipped} skipped${data.summary.executionErrors ? ` · ${data.summary.executionErrors} execution errors` : ''}${data.summary.catalogErrors ? ` · ${data.summary.catalogErrors} catalog errors` : ''}`);
  return lines.join('\n');
}

/** Formats a fatal error occurring before a run report can be assembled. */
export function renderFatal(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return `TSX-Scope: ${safeTerminal(message)}`;
}
