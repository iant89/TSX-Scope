import type { RunReport } from './report.js';
export function renderJson(report: RunReport): string { return JSON.stringify(report, null, 2); }
