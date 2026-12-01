/** A deliberately small virtual clock for the four standard timer globals. */
type Callback = (...args: any[]) => void;
type Timer = { id: number; due: number; interval: number | null; delay: number; callback: Callback; args: unknown[]; handle: FakeTimerHandle };
type TimerName = 'setTimeout' | 'clearTimeout' | 'setInterval' | 'clearInterval';
const names: TimerName[] = ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'];
const MAX_DELAY = 2_147_483_647;
const MAX_CALLBACKS = 100_000;
const key = Symbol.for('tsx-scope.fake-timers');
const store = globalThis as typeof globalThis & { [key]?: FakeTimers };

/** A Node-like timer handle. ref/unref are no-ops because fake timers never keep a process alive. */
export class FakeTimerHandle {
  constructor(readonly id: number, private readonly clock: FakeTimers) {}
  ref(): this { return this; }
  unref(): this { return this; }
  hasRef(): boolean { return false; }
  refresh(): this { this.clock.refresh(this.id); return this; }
  [Symbol.toPrimitive](): number { return this.id; }
}

class FakeTimers {
  private now = 0;
  private nextId = 1;
  private timers = new Map<number, Timer>();
  private descriptors = new Map<TimerName, PropertyDescriptor | undefined>();
  private installed = false;
  private advancing = false;

  install(): void {
    if (this.installed) throw new Error('Fake timers are already active');
    const stubs = (globalThis as Record<symbol, unknown>)[Symbol.for('tsx-scope.runner.globals')] as Map<PropertyKey, unknown> | undefined;
    if (names.some(name => stubs?.has(name))) throw new Error('Restore stubbed timer globals before enabling fake timers');
    this.now = 0;
    this.timers.clear();
    const schedule = (interval: boolean, callback: Callback, delay?: number, ...args: unknown[]) => {
      if (typeof callback !== 'function') throw new TypeError('Timer callback must be a function');
      const duration = normalizeDelay(delay);
      const id = this.nextId++;
      const handle = new FakeTimerHandle(id, this);
      this.timers.set(id, { id, due: this.now + duration, interval: interval ? duration : null, delay: duration, callback, args, handle });
      return handle;
    };
    const clear = (handle: unknown) => {
      const id = handle instanceof FakeTimerHandle ? handle.id : typeof handle === 'number' ? handle : Number(handle);
      this.timers.delete(id);
    };
    const replacements = {
      setTimeout: (callback: Callback, delay?: number, ...args: unknown[]) => schedule(false, callback, delay, ...args),
      setInterval: (callback: Callback, delay?: number, ...args: unknown[]) => schedule(true, callback, delay, ...args),
      clearTimeout: clear,
      clearInterval: clear,
    };
    try {
      for (const name of names) {
        this.descriptors.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
        Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: replacements[name] });
      }
      this.installed = true;
    } catch (error) {
      this.restoreDescriptors();
      throw error;
    }
  }

  private restoreDescriptors(): void {
    for (const [name, descriptor] of this.descriptors) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
    this.descriptors.clear();
  }

  restore(): void {
    if (!this.installed) return;
    this.restoreDescriptors();
    this.timers.clear();
    this.installed = false;
  }

  private requireActive(): void {
    if (!this.installed) throw new Error('Fake timers are not active');
  }
  count(): number { this.requireActive(); return this.timers.size; }
  clear(): void { this.requireActive(); this.timers.clear(); }
  refresh(id: number): void {
    const timer = this.timers.get(id);
    if (timer) timer.due = this.now + timer.delay;
  }
  advance(ms: number): void {
    this.requireActive();
    if (!Number.isFinite(ms) || ms < 0) throw new RangeError('Time must be a finite non-negative number');
    this.runUntil(this.now + ms, false);
  }
  runAll(): void { this.requireActive(); this.runUntil(Infinity, true); }

  private runUntil(target: number, all: boolean): void {
    if (this.advancing) throw new Error('Cannot advance fake timers from a timer callback');
    this.advancing = true;
    let invoked = 0;
    try {
      while (true) {
        let next: Timer | undefined;
        for (const timer of this.timers.values()) {
          if (timer.due <= target && (!next || timer.due < next.due || (timer.due === next.due && timer.id < next.id))) next = timer;
        }
        if (!next) break;
        if (++invoked > MAX_CALLBACKS) throw new Error(`Aborting after ${MAX_CALLBACKS} timer callbacks; possible infinite loop`);
        this.now = next.due;
        if (next.interval === null) this.timers.delete(next.id);
        else next.due += next.interval;
        next.callback.apply(next.handle, next.args);
      }
      if (!all) this.now = target;
    } finally { this.advancing = false; }
  }
}

function normalizeDelay(value: number | undefined): number {
  const delay = Number(value);
  return !Number.isFinite(delay) || delay < 1 || delay > MAX_DELAY ? 1 : Math.trunc(delay);
}

function clock(): FakeTimers { return store[key] ??= new FakeTimers(); }
/** Replace global setTimeout, clearTimeout, setInterval and clearInterval. */
export function useFakeTimers(): void { clock().install(); }
/** Restore original global timer descriptors and discard pending fake timers. */
export function useRealTimers(): void { clock().restore(); }
/** Synchronously run timers due within the given virtual duration. */
export function advanceTimersByTime(ms: number): void { clock().advance(ms); }
/** Run pending timers, including newly scheduled timers, subject to a loop limit. */
export function runAllTimers(): void { clock().runAll(); }
export function clearAllTimers(): void { clock().clear(); }
export function getTimerCount(): number { return clock().count(); }
