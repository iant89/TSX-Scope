/** Results remain in input order even when suites complete out of order. */
export interface ScheduledResult<T> {
  results: Array<T | undefined>;
  interrupted: boolean;
}

/**
 * Runs independent tasks with bounded concurrency. After the first failure,
 * fail-fast prevents new tasks from starting; active tasks are allowed to finish.
 */
export async function schedule<T>(
  count: number,
  maxWorkers: number,
  failFast: boolean,
  execute: (index: number) => Promise<T>,
  failed: (result: T) => boolean,
): Promise<ScheduledResult<T>> {
  if (!Number.isInteger(count) || count < 0 || !Number.isInteger(maxWorkers) || maxWorkers < 1) {
    throw new RangeError('Invalid scheduler limits');
  }
  const results: Array<T | undefined> = Array.from({ length: count });
  let next = 0;
  let stopped = false;
  async function worker(): Promise<void> {
    while (!stopped && next < count) {
      const index = next++;
      const result = await execute(index);
      results[index] = result;
      if (failFast && failed(result)) stopped = true;
    }
  }
  await Promise.all(Array.from({ length: Math.min(count, maxWorkers) }, () => worker()));
  return { results, interrupted: next < count };
}
