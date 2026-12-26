import { describe, expect, it } from "vitest";
import { createTokenBucketRateLimiter } from "./rate-limiter.js";

describe("createTokenBucketRateLimiter", () => {
  it("allows bursts up to capacity and then rejects with exact retryAfterSeconds", async () => {
    let now = 1_000_000;
    const limiter = createTokenBucketRateLimiter(() => now);

    // Capacity 2 per 10 seconds => 1 token refills every 5 seconds.
    expect(await limiter.consume("ip:1", 2, 10)).toEqual({
      allowed: true,
      remaining: 1,
      retryAfterSeconds: 0,
    });
    expect(await limiter.consume("ip:1", 2, 10)).toEqual({
      allowed: true,
      remaining: 0,
      retryAfterSeconds: 0,
    });

    const denied = await limiter.consume("ip:1", 2, 10);
    expect(denied.allowed).toBe(false);
    expect(denied.remaining).toBe(0);
    expect(denied.retryAfterSeconds).toBe(5);
  });

  it("refills smoothly over time without allowing fixed-window boundary bursts", async () => {
    let now = 1_000_000;
    const limiter = createTokenBucketRateLimiter(() => now);

    // Exhaust 4 tokens in a 40s window (1 token / 10s).
    for (let i = 0; i < 4; i++) {
      expect((await limiter.consume("u:1", 4, 40)).allowed).toBe(true);
    }

    // 10 seconds later, ONLY 1 token is available (not a full 4-token reset).
    now += 10_000;
    expect((await limiter.consume("u:1", 4, 40)).allowed).toBe(true);
    expect((await limiter.consume("u:1", 4, 40)).allowed).toBe(false);

    // After a long idle period, tokens cap at capacity.
    now += 600_000;
    const afterIdle = await limiter.consume("u:1", 4, 40);
    expect(afterIdle).toEqual({
      allowed: true,
      remaining: 3,
      retryAfterSeconds: 0,
    });
  });

  it("supports weighted costs and never drains partial tokens on denial", async () => {
    let now = 1_000_000;
    const limiter = createTokenBucketRateLimiter(() => now);

    // Consume 3 of 5 tokens.
    expect(await limiter.consume("u:upload", 5, 50, 3)).toEqual({
      allowed: true,
      remaining: 2,
      retryAfterSeconds: 0,
    });

    // Requesting cost 4 must fail and leave the 2 tokens intact.
    const tooExpensive = await limiter.consume("u:upload", 5, 50, 4);
    expect(tooExpensive.allowed).toBe(false);
    expect(tooExpensive.remaining).toBe(2);
    expect(tooExpensive.retryAfterSeconds).toBe(20);

    // A cheaper request of cost 2 still succeeds immediately.
    expect(await limiter.consume("u:upload", 5, 50, 2)).toEqual({
      allowed: true,
      remaining: 0,
      retryAfterSeconds: 0,
    });

    // Impossible cost > capacity fails immediately.
    expect((await limiter.consume("u:upload", 5, 50, 6)).allowed).toBe(false);
  });

  it("handles backward clock skew safely", async () => {
    let now = 1_000_000;
    const limiter = createTokenBucketRateLimiter(() => now);

    expect((await limiter.consume("k", 1, 10)).allowed).toBe(true);
    now -= 5_000; // clock moved backwards
    const res = await limiter.consume("k", 1, 10);
    expect(res.allowed).toBe(false);
    expect(res.retryAfterSeconds).toBe(10);
  });
});
