export interface ConcurrencyLimiter {
  /** Acquires a slot (waiting FIFO if full), runs `fn`, and always releases the slot. */
  run<T>(fn: () => Promise<T>): Promise<T>;
  readonly activeCount: number;
  readonly queuedCount: number;
  readonly maxConcurrent: number;
}

/**
 * Work-conserving bounded concurrency semaphore for FFmpeg workers.
 * Unlike a fixed-rate leaky bucket, workers pull the next job immediately when
 * a CPU/memory slot frees up—preventing both idle waste on short clips and OOM
 * thrashing when several heavy 1080p jobs arrive back-to-back.
 */
export function createConcurrencyLimiter(maxConcurrent: number): ConcurrencyLimiter {
  if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1) {
    throw new Error(`maxConcurrent must be a positive integer, got ${maxConcurrent}`);
  }

  let active = 0;
  const waiters: Array<() => void> = [];

  async function acquire(): Promise<void> {
    if (active < maxConcurrent) {
      active += 1;
      return;
    }
    await new Promise<void>((resolve) => {
      waiters.push(() => {
        active += 1;
        resolve();
      });
    });
  }

  function release(): void {
    active -= 1;
    const next = waiters.shift();
    if (next) next();
  }

  return {
    async run<T>(fn: () => Promise<T>): Promise<T> {
      await acquire();
      try {
        return await fn();
      } finally {
        release();
      }
    },
    get activeCount() {
      return active;
    },
    get queuedCount() {
      return waiters.length;
    },
    get maxConcurrent() {
      return maxConcurrent;
    },
  };
}
