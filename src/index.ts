import { inspect, isDeepStrictEqual } from 'node:util';
import { strict as assert } from 'node:assert';
import { setTimeout as nativeSetTimeout, clearTimeout as nativeClearTimeout } from 'node:timers';
import { useRealTimers } from './timers/fake-timers.js';
export { useFakeTimers, useRealTimers, advanceTimersByTime, runAllTimers, clearAllTimers, getTimerCount, FakeTimerHandle } from './timers/fake-timers.js';

type Body = () => unknown | Promise<unknown>;
type Hook = { body: Body; timeout?: number };
type Test = { name: string; body?: Body; skip?: string };
type Group = { name: string; entries: (Group | Test)[]; beforeAll: Hook[]; afterAll: Hook[]; beforeEach: Hook[]; afterEach: Hook[] };
const makeGroup = (name: string): Group => ({ name, entries: [], beforeAll: [], afterAll: [], beforeEach: [], afterEach: [] });
const stateKey = Symbol.for('tsx-scope.runner.state');
type EventSink = (event: ExecutionEvent) => void | Promise<void>;
type RunnerState = { root: Group; current: Group; running?: Promise<ExecutionEvent[]>; eventSink?: EventSink; workerRegistering?: boolean; prematureFinish?: boolean; workerExecuting?: boolean; registrationMutationAttempted?: boolean };
const shared = globalThis as typeof globalThis & { [stateKey]?: RunnerState };
const state: RunnerState = shared[stateKey] ??= (() => { const root = makeGroup(''); return { root, current: root }; })();
function assertRegistrationOpen(): void {
  if (state.workerExecuting) {
    state.registrationMutationAttempted = true;
    throw new Error('Cannot modify test registration while a CLI worker is executing');
  }
}
export function group(name: string, body: () => void): void { assertRegistrationOpen(); const parent = state.current, child = makeGroup(name); parent.entries.push(child); state.current = child; try { body(); } finally { state.current = parent; } }
export function test(name: string, body: Body): void { assertRegistrationOpen(); state.current.entries.push({ name, body }); }
export function skip(name: string, why = 'Skipped'): void { assertRegistrationOpen(); state.current.entries.push({ name, skip: why }); }
export function beforeAll(body: Body, timeout?: number): void { assertRegistrationOpen(); state.current.beforeAll.push({ body, timeout }); }
export function afterAll(body: Body, timeout?: number): void { assertRegistrationOpen(); state.current.afterAll.push({ body, timeout }); }
export function beforeEach(body: Body, timeout?: number): void { assertRegistrationOpen(); state.current.beforeEach.push({ body, timeout }); }
export function afterEach(body: Body, timeout?: number): void { assertRegistrationOpen(); state.current.afterEach.push({ body, timeout }); }
export type ExecutionEvent = { type: string; test?: string; message?: string; durationMs?: number; registeredTests?: number; completedTests?: number; finalRegisteredTests?: number; registrationMutationAttempted?: boolean; verified?: boolean; error?: { name: string; message: string; stack?: string; expected?: string; received?: string } };
function detailText(value: unknown): string {
  let text: string;
  try { text = inspect(value, { depth: 3, maxArrayLength: 20, maxStringLength: 300, breakLength: Infinity }); }
  catch { text = '[uninspectable value]'; }
  return text.length > 1000 ? `${text.slice(0, 1000)}…` : text;
}
function serialize(error: unknown) { const e = error instanceof Error ? error : new Error(String(error)); const details = (e as unknown as Record<symbol, { expected: unknown; received: unknown } | undefined>)[assertionDetails]; return { name: e.name, message: e.message, stack: e.stack, ...(details ? { expected: detailText(details.expected), received: detailText(details.received) } : {}) }; }
class ExecutionTimeout extends Error {
  constructor(ms: number) { super(`Timed out after ${ms}ms`); this.name = 'TimeoutError'; }
}
async function timed(body: Body, ms: number): Promise<void> {
  let timer: ReturnType<typeof nativeSetTimeout> | undefined;
  try {
    await Promise.race([Promise.resolve().then(body), new Promise<never>((_, reject) => { timer = nativeSetTimeout(() => reject(new ExecutionTimeout(ms)), ms); })]);
  } finally { if (timer) nativeClearTimeout(timer); }
}
/** Count registered test and skip entries, including nested groups. */
export function countRegisteredTests(): number {
  function count(group: Group): number {
    return group.entries.reduce((total, entry) => total + ('entries' in entry ? count(entry) : 1), 0);
  }
  return count(state.root);
}
/** Internal worker guard; module evaluation may register tests but cannot start them. */
export function beginWorkerRegistration(): void { state.workerRegistering = true; state.prematureFinish = false; }
export function endWorkerRegistration(): boolean { state.workerRegistering = false; return Boolean(state.prematureFinish); }
/** Internal worker guard: freeze registration through completion of test execution. */
export function beginWorkerExecution(): void { state.registrationMutationAttempted = false; state.workerExecuting = true; }
export function workerRegistrationMutationAttempted(): boolean { return Boolean(state.registrationMutationAttempted); }
/** Internal worker hook: receives each event before execution proceeds. */
export function setEventSink(sink?: EventSink): void { state.eventSink = sink; }
export function finish(timeout = 20000): Promise<ExecutionEvent[]> {
  if (state.workerRegistering) { state.prematureFinish = true; throw new Error('Cannot call finish() or report() while a CLI worker is loading a suite'); }
  if (state.running) return state.running;
  state.running = (async () => {
    const events: ExecutionEvent[] = [];
    async function emit(event: ExecutionEvent): Promise<void> { events.push(event); await state.eventSink?.(event); }
    async function stopOnTimeout(error: unknown, phase: string, testName?: string): Promise<void> {
      if (error instanceof ExecutionTimeout) {
        await emit({ type:'timeout', test:testName, message:`${phase}: ${error.message}`, error:serialize(error) });
        throw error;
      }
    }
    async function walk(g: Group, parents: Group[], blocked = false): Promise<void> {
      const scopes = [...parents, g];
      for (const h of g.beforeAll) {
        if (blocked) break;
        try { await timed(h.body, h.timeout ?? timeout); }
        catch (e) { await emit({ type:'hook-fail', message:`beforeAll: ${g.name}`, error:serialize(e) }); await stopOnTimeout(e, 'beforeAll'); blocked = true; }
      }
      for (const entry of g.entries) {
        if ('entries' in entry) { await walk(entry, scopes, blocked); continue; }
        const name = [...scopes.map(s => s.name).filter(Boolean), entry.name].join(' > ');
        if (entry.skip || blocked) { await emit({ type:'test-skip', test:name, message:entry.skip ?? 'Blocked by beforeAll failure' }); continue; }
        const start = Date.now(); await emit({ type:'test-start', test:name }); let failed = false; let failure: unknown; let phase = 'beforeEach';
        try { for (const s of scopes) for (const h of s.beforeEach) await timed(h.body, h.timeout ?? timeout); phase = 'test'; await timed(entry.body!, timeout); }
        catch (e) {
          failed = true; failure = e;
          if (phase === 'beforeEach') await emit({type:'hook-fail', test:name, message:'beforeEach', error:serialize(e)});
          if (e instanceof ExecutionTimeout) {
            await emit({type:'test-fail', test:name, durationMs:Date.now() - start, error:serialize(e)});
            await stopOnTimeout(e, phase, name);
          }
        }
        for (const s of [...scopes].reverse()) for (const h of [...s.afterEach].reverse()) {
          try { await timed(h.body, h.timeout ?? timeout); }
          catch (e) {
            await emit({type:'hook-fail', test:name, message:'afterEach', error:serialize(e)});
            if (e instanceof ExecutionTimeout) {
              await emit({type:'test-fail', test:name, durationMs:Date.now() - start, error:serialize(failed ? failure : e)});
              await stopOnTimeout(e, 'afterEach', name);
            }
            if (!failed) { failed = true; failure = e; }
          }
        }
        unstubAllGlobals(); useRealTimers();
        await emit(failed ? {type:'test-fail', test:name, durationMs:Date.now() - start, error:serialize(failure)} : {type:'test-pass', test:name, durationMs:Date.now() - start});
      }
      for (const h of [...g.afterAll].reverse()) {
        try { await timed(h.body, h.timeout ?? timeout); }
        catch (e) { await emit({type:'hook-fail', message:`afterAll: ${g.name}`, error:serialize(e)}); await stopOnTimeout(e, 'afterAll'); }
      }
    }
    try { await walk(state.root, []); }
    catch (error) { if (!(error instanceof ExecutionTimeout)) throw error; }
    finally { unstubAllGlobals(); useRealTimers(); }
    return events;
  })(); return state.running;
}
export function report(_suiteCount?: number): Promise<ExecutionEvent[]> { return finish(); }
export function reset(): void { assertRegistrationOpen(); state.root = makeGroup(''); state.current = state.root; state.running = undefined; }
/** Failure details travel with the error so execution events can show expected and received values. */
const assertionDetails = Symbol.for('tsx-scope.assertion-details');
function expectation(passed: boolean, message: string, expected: unknown, received: unknown): void {
  if (passed) return;
  const error = new assert.AssertionError({ message, actual: received, expected, operator: 'tsx-scope' });
  Object.defineProperty(error, assertionDetails, { value: { expected, received } });
  throw error;
}
export function assertMatches(actual: unknown, expected: unknown): void { expectation(matches(actual, expected), 'Values do not match', expected, actual); }
export function assertNotMatches(actual: unknown, expected: unknown): void { expectation(!matches(actual, expected), 'Values unexpectedly match', { not: expected }, actual); }
type Matcher = { __matcher: 'object' | 'array' | 'string'; value: unknown };
export function objectContaining(value: object): Matcher { return { __matcher: 'object', value }; }
export function arrayContaining(value: unknown[]): Matcher { return { __matcher: 'array', value }; }
export function stringContaining(value: string): Matcher { return { __matcher: 'string', value }; }
function matches(a: unknown, b: unknown): boolean {
  if (b && typeof b === 'object' && '__matcher' in b) { const m = b as Matcher; if (m.__matcher === 'string') return typeof a === 'string' && a.includes(String(m.value)); if (m.__matcher === 'array') return Array.isArray(a) && (m.value as unknown[]).every(x => a.some(y => matches(y, x))); if (m.__matcher === 'object') return partial(a, m.value); }
  if (b instanceof RegExp) { b.lastIndex = 0; return typeof a === 'string' && b.test(a); }
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => matches(x, b[i]));
  if (a && b && typeof a === 'object' && typeof b === 'object' && Object.getPrototypeOf(a) === Object.prototype && Object.getPrototypeOf(b) === Object.prototype) return Object.keys(a).length === Object.keys(b).length && partial(a, b);
  return isDeepStrictEqual(a, b);
}
function partial(a: unknown, b: unknown): boolean { return !!a && !!b && typeof a === 'object' && typeof b === 'object' && Object.keys(b).every(k => Object.hasOwn(a, k) && matches((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])); }
export function assertMatchObject(a: unknown, b: unknown): void { expectation(partial(a, b), 'Object does not match', b, a); }
export function assertNotMatchObject(a: unknown, b: unknown): void { expectation(!partial(a, b), 'Object unexpectedly matches', { not: b }, a); }
export function assertContains(a: string | unknown[], b: unknown): void { expectation(typeof a === 'string' ? a.includes(String(b)) : a.some(x => matches(x, b)), 'Value is not contained', b, a); }
export function assertNotContains(a: string | unknown[], b: unknown): void { expectation(!(typeof a === 'string' ? a.includes(String(b)) : a.some(x => matches(x, b))), 'Value unexpectedly contained', { not: b }, a); }
export function assertCloseTo(a: number, b: number, precision = 2): void { const tolerance = 10 ** -precision / 2; expectation(Math.abs(a - b) < tolerance, `Values are not close (tolerance ${tolerance})`, b, a); }
export function assertNotCloseTo(a: number, b: number, precision = 2): void { const tolerance = 10 ** -precision / 2; expectation(!(Math.abs(a - b) < tolerance), `Values unexpectedly close (tolerance ${tolerance})`, { not: b }, a); }
export function assertHasProperty(a: object, key: PropertyKey): void { expectation(key in a, 'Property is missing', `property ${String(key)}`, Object.keys(a)); }
export function assertNotHasProperty(a: object, key: PropertyKey): void { expectation(!(key in a), 'Property is unexpectedly present', `no property ${String(key)}`, Object.keys(a)); }
export type CallRecord = { args: unknown[]; timestamp: number; returnValue?: unknown; thrown?: unknown };
export class CallRecorder { calls: CallRecord[] = []; }
export function callRecorder(): CallRecorder { return new CallRecorder(); }
/** A recorded spy: the wrapped function plus the call records it accumulated. */
export type SpyFunction<F extends (...args: any[]) => any = (...args: any[]) => any> = F & { calls: CallRecord[] };
/** A spy installed on an object property, which can be restored. */
export type SpiedFunction<F extends (...args: any[]) => any = (...args: any[]) => any> = SpyFunction<F> & { restore: () => void };
type CallCounted = { readonly calls: readonly unknown[] };
export function spyFunction<T extends (...args: any[]) => any>(fn?: T): SpyFunction<T> { const calls: CallRecord[] = []; const spy = function(this: unknown, ...args: unknown[]) { const record: CallRecord = { args, timestamp: Date.now() }; calls.push(record); try { return record.returnValue = fn?.apply(this, args); } catch (e) { record.thrown = e; throw e; } }; return Object.assign(spy, { calls }) as SpyFunction<T>; }
export function spyOn<T extends object, K extends keyof T>(obj: T, key: K): SpiedFunction<Extract<T[K], (...args: any[]) => any>> { const descriptor = Object.getOwnPropertyDescriptor(obj, key); const original = obj[key]; if (typeof original !== 'function') throw new TypeError('Property is not a function'); const spy = spyFunction(original as (...args: any[]) => any); Object.defineProperty(obj, key, { configurable: true, writable: true, value: spy }); return Object.assign(spy, { restore: () => { if (descriptor) Object.defineProperty(obj, key, descriptor); else delete obj[key]; } }) as SpiedFunction<Extract<T[K], (...args: any[]) => any>>; }
export function assertCalled(spy: CallCounted): void { expectation(spy.calls.length > 0, 'Function was not called', 'at least one call', spy.calls.length); }
export function assertNotCalled(spy: CallCounted): void { expectation(spy.calls.length === 0, 'Function was unexpectedly called', 0, spy.calls.length); }
export function assertCallCount(spy: CallCounted, count: number): void { expectation(spy.calls.length === count, 'Call count does not match', count, spy.calls.length); }
const globalsKey = Symbol.for('tsx-scope.runner.globals');
const globalsStore = globalThis as typeof globalThis & { [globalsKey]?: Map<PropertyKey, PropertyDescriptor | undefined> };
const globals = globalsStore[globalsKey] ??= new Map();
export function stubGlobal(name: PropertyKey, value: unknown): void { if (!globals.has(name)) globals.set(name, Object.getOwnPropertyDescriptor(globalThis, name)); Object.defineProperty(globalThis, name, { value, configurable: true, writable: true }); }
export function unstubAllGlobals(): void { for (const [name, descriptor] of globals) { if (descriptor) Object.defineProperty(globalThis, name, descriptor); else Reflect.deleteProperty(globalThis, name); } globals.clear(); }
