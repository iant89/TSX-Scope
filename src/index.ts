import { isDeepStrictEqual } from 'node:util';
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
const shared = globalThis as typeof globalThis & { [stateKey]?: { root: Group; current: Group; running?: Promise<ExecutionEvent[]> } };
const state = shared[stateKey] ??= (() => { const root = makeGroup(''); return { root, current: root, running: undefined as Promise<ExecutionEvent[]> | undefined }; })();
export function group(name: string, body: () => void): void { const parent = state.current, child = makeGroup(name); parent.entries.push(child); state.current = child; try { body(); } finally { state.current = parent; } }
export function test(name: string, body: Body): void { state.current.entries.push({ name, body }); }
export function skip(name: string, why = 'Skipped'): void { state.current.entries.push({ name, skip: why }); }
export function beforeAll(body: Body, timeout?: number): void { state.current.beforeAll.push({ body, timeout }); }
export function afterAll(body: Body, timeout?: number): void { state.current.afterAll.push({ body, timeout }); }
export function beforeEach(body: Body, timeout?: number): void { state.current.beforeEach.push({ body, timeout }); }
export function afterEach(body: Body, timeout?: number): void { state.current.afterEach.push({ body, timeout }); }
export type ExecutionEvent = { type: string; test?: string; message?: string; durationMs?: number; error?: { name: string; message: string; stack?: string } };
function serialize(error: unknown) { const e = error instanceof Error ? error : new Error(String(error)); return { name: e.name, message: e.message, stack: e.stack }; }
async function timed(body: Body, ms: number): Promise<void> { let timer: ReturnType<typeof setTimeout> | undefined; try { await Promise.race([Promise.resolve().then(body), new Promise<never>((_, reject) => { timer = nativeSetTimeout(() => reject(new Error(`Timed out after ${ms}ms`)), ms); })]); } finally { if (timer) nativeClearTimeout(timer); } }
export function finish(timeout = 20000): Promise<ExecutionEvent[]> {
  if (state.running) return state.running;
  state.running = (async () => {
    const events: ExecutionEvent[] = [];
    async function walk(g: Group, parents: Group[], blocked = false): Promise<void> {
      const scopes = [...parents, g];
      for (const h of g.beforeAll) { if (blocked) break; try { await timed(h.body, h.timeout ?? timeout); } catch (e) { events.push({ type: 'hook-fail', message: `beforeAll: ${g.name}`, error: serialize(e) }); blocked = true; } }
      for (const entry of g.entries) {
        if ('entries' in entry) { await walk(entry, scopes, blocked); continue; }
        const name = [...scopes.map(s => s.name).filter(Boolean), entry.name].join(' > ');
        if (entry.skip || blocked) { events.push({ type: 'test-skip', test: name, message: entry.skip ?? 'Blocked by beforeAll failure' }); continue; }
        const start = Date.now(); events.push({ type: 'test-start', test: name }); let failure: unknown;
        try { for (const s of scopes) for (const h of s.beforeEach) await timed(h.body, h.timeout ?? timeout); await timed(entry.body!, timeout); } catch (e) { failure = e; }
        for (const s of [...scopes].reverse()) for (const h of [...s.afterEach].reverse()) { try { await timed(h.body, h.timeout ?? timeout); } catch (e) { events.push({ type: 'hook-fail', test: name, message: 'afterEach', error: serialize(e) }); failure ??= e; } }
        unstubAllGlobals();
        useRealTimers();
        events.push(failure ? { type: 'test-fail', test: name, durationMs: Date.now() - start, error: serialize(failure) } : { type: 'test-pass', test: name, durationMs: Date.now() - start });
      }
      for (const h of [...g.afterAll].reverse()) { try { await timed(h.body, h.timeout ?? timeout); } catch (e) { events.push({ type: 'hook-fail', message: `afterAll: ${g.name}`, error: serialize(e) }); } }
    }
    try { await walk(state.root, []); } finally { unstubAllGlobals(); useRealTimers(); } return events;
  })(); return state.running;
}
export function report(_suiteCount?: number): Promise<ExecutionEvent[]> { return finish(); }
export function reset(): void { state.root = makeGroup(''); state.current = state.root; state.running = undefined; }
export function assertMatches(actual: unknown, expected: unknown): void { assert.ok(matches(actual, expected), 'Values do not match'); }
export function assertNotMatches(actual: unknown, expected: unknown): void { assert.ok(!matches(actual, expected), 'Values unexpectedly match'); }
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
export function assertMatchObject(a: unknown, b: unknown): void { assert.ok(partial(a, b), 'Object does not match'); }
export function assertNotMatchObject(a: unknown, b: unknown): void { assert.ok(!partial(a, b), 'Object unexpectedly matches'); }
export function assertContains(a: string | unknown[], b: unknown): void { assert.ok(typeof a === 'string' ? a.includes(String(b)) : a.some(x => matches(x, b))); }
export function assertNotContains(a: string | unknown[], b: unknown): void { assert.ok(!(typeof a === 'string' ? a.includes(String(b)) : a.some(x => matches(x, b)))); }
export function assertCloseTo(a: number, b: number, precision = 2): void { assert.ok(Math.abs(a - b) < 10 ** -precision / 2); }
export function assertNotCloseTo(a: number, b: number, precision = 2): void { assert.ok(!(Math.abs(a - b) < 10 ** -precision / 2)); }
export function assertHasProperty(a: object, key: PropertyKey): void { assert.ok(key in a); }
export function assertNotHasProperty(a: object, key: PropertyKey): void { assert.ok(!(key in a)); }
export type CallRecord = { args: unknown[]; timestamp: number; returnValue?: unknown; thrown?: unknown };
export class CallRecorder { calls: CallRecord[] = []; }
export function callRecorder(): CallRecorder { return new CallRecorder(); }
export function spyFunction<T extends (...args: any[]) => any>(fn?: T): T & { calls: CallRecord[] } { const calls: CallRecord[] = []; const spy = function(this: unknown, ...args: unknown[]) { const record: CallRecord = { args, timestamp: Date.now() }; calls.push(record); try { return record.returnValue = fn?.apply(this, args); } catch (e) { record.thrown = e; throw e; } }; return Object.assign(spy, { calls }) as T & { calls: CallRecord[] }; }
export function spyOn<T extends object, K extends keyof T>(obj: T, key: K): { calls: CallRecord[]; restore: () => void } { const descriptor = Object.getOwnPropertyDescriptor(obj, key); const original = obj[key]; if (typeof original !== 'function') throw new TypeError('Property is not a function'); const spy = spyFunction(original as (...args: any[]) => any); Object.defineProperty(obj, key, { configurable: true, writable: true, value: spy }); return Object.assign(spy, { restore: () => { if (descriptor) Object.defineProperty(obj, key, descriptor); else delete obj[key]; } }); }
export function assertCalled(spy: { calls: unknown[] }): void { assert.ok(spy.calls.length > 0); }
export function assertNotCalled(spy: { calls: unknown[] }): void { assert.equal(spy.calls.length, 0); }
export function assertCallCount(spy: { calls: unknown[] }, count: number): void { assert.equal(spy.calls.length, count); }
const globalsKey = Symbol.for('tsx-scope.runner.globals');
const globalsStore = globalThis as typeof globalThis & { [globalsKey]?: Map<PropertyKey, PropertyDescriptor | undefined> };
const globals = globalsStore[globalsKey] ??= new Map();
export function stubGlobal(name: PropertyKey, value: unknown): void { if (!globals.has(name)) globals.set(name, Object.getOwnPropertyDescriptor(globalThis, name)); Object.defineProperty(globalThis, name, { value, configurable: true, writable: true }); }
export function unstubAllGlobals(): void { for (const [name, descriptor] of globals) { if (descriptor) Object.defineProperty(globalThis, name, descriptor); else Reflect.deleteProperty(globalThis, name); } globals.clear(); }
