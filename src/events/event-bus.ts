import type { ExecutionEvent } from '../index.js';

export type EventLevel = 'INFO' | 'SUCCESS' | 'WARNING' | 'ERROR' | 'DEBUG';
export type RunEvent = ExecutionEvent & { id: number; timestamp: string; runId: string; suite?: string; level: EventLevel };
function level(type: string): EventLevel {
  // Diagnostic detail shown only on request (the terminal --debug section); it never affects results.
  if (type === 'debug') return 'DEBUG';
  if (['test-fail', 'hook-fail', 'timeout', 'process-crash', 'analysis-error', 'error', 'catalog-runtime-error'].includes(type)) return 'ERROR';
  if (['test-skip', 'suite-skipped', 'analysis-warning', 'warning', 'fallback-start'].includes(type)) return 'WARNING';
  return type === 'test-pass' ? 'SUCCESS' : 'INFO';
}
/** Events are recorded in the order emitted; consumers receive the same immutable snapshot. */
export class EventBus {
  readonly events: RunEvent[] = [];
  private listeners = new Set<(event: Readonly<RunEvent>) => void>();
  constructor(readonly runId: string, private readonly clock: () => Date = () => new Date()) {}
  emit(event: ExecutionEvent, suite?: string): RunEvent {
    const entry: RunEvent = { ...event, suite, id: this.events.length + 1, timestamp: this.clock().toISOString(), runId: this.runId, level: level(event.type) };
    this.events.push(entry);
    for (const listener of this.listeners) listener(Object.freeze({ ...entry }));
    return entry;
  }
  subscribe(listener: (event: Readonly<RunEvent>) => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
}
