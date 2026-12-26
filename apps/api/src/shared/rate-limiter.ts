export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

/**
 * Port seam for rate limiting (Token Bucket semantics):
 * - Allows short natural bursts up to `capacity` while enforcing a sustained
 *   refill rate of `capacity / windowSeconds` tokens per second.
 * - Eliminates fixed-window boundary bursts.
 * - Milestone 1 uses an in-memory adapter; Milestone 3 swaps in an atomic
 *   Redis Lua script behind this exact interface.
 */
export interface RateLimiter {
  consume(
    key: string,
    capacity: number,
    windowSeconds: number,
    cost?: number,
  ): Promise<RateLimitResult>;
}

interface TokenBucketState {
  tokens: number;
  lastRefillMs: number;
  fullAtMs: number;
}

export function createTokenBucketRateLimiter(
  nowMs: () => number = () => Date.now(),
): RateLimiter {
  const buckets = new Map<string, TokenBucketState>();
  let ops = 0;

  function pruneFullBuckets(now: number): void {
    // A fully refilled bucket is equivalent to an absent bucket, so evicting it is lossless.
    for (const [key, bucket] of buckets) {
      if (bucket.fullAtMs <= now) {
        buckets.delete(key);
      }
    }
  }

  return {
    async consume(
      key: string,
      capacity: number,
      windowSeconds: number,
      cost: number = 1,
    ): Promise<RateLimitResult> {
      const now = nowMs();
      ops += 1;
      if (ops % 256 === 0) {
        pruneFullBuckets(now);
      }

      const windowMs = windowSeconds * 1000;
      const refillRatePerMs = capacity / windowMs;
      const existing = buckets.get(key);

      let tokens: number;
      if (!existing) {
        tokens = capacity;
      } else {
        const elapsedMs = Math.max(0, now - existing.lastRefillMs);
        tokens = Math.min(capacity, existing.tokens + elapsedMs * refillRatePerMs);
      }

      // Guard against impossible cost > capacity requests so callers never wait forever.
      if (cost > capacity) {
        return {
          allowed: false,
          remaining: Math.floor(tokens),
          retryAfterSeconds: windowSeconds,
        };
      }

      if (tokens < cost) {
        const missing = cost - tokens;
        const retryAfterSeconds = Math.max(1, Math.ceil(missing / (refillRatePerMs * 1000)));
        const fullAtMs = now + (capacity - tokens) / refillRatePerMs;
        buckets.set(key, { tokens, lastRefillMs: now, fullAtMs });
        return {
          allowed: false,
          remaining: Math.floor(tokens),
          retryAfterSeconds,
        };
      }

      const nextTokens = tokens - cost;
      const fullAtMs = now + (capacity - nextTokens) / refillRatePerMs;
      buckets.set(key, { tokens: nextTokens, lastRefillMs: now, fullAtMs });

      return {
        allowed: true,
        remaining: Math.floor(nextTokens),
        retryAfterSeconds: 0,
      };
    },
  };
}
