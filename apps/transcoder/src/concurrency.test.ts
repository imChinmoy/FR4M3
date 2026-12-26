import { describe, expect, it } from "vitest";
import { createConcurrencyLimiter } from "./concurrency.js";

describe("createConcurrencyLimiter", () => {
  it("never exceeds maxConcurrent and drains queued tasks FIFO", async () => {
    const limiter = createConcurrencyLimiter(2);
    let peak = 0;
    const order: number[] = [];

    const gates: Array<() => void> = [];
    const tasks = [1, 2, 3, 4].map((id) =>
      limiter.run(async () => {
        order.push(id);
        peak = Math.max(peak, limiter.activeCount);
        await new Promise<void>((resolve) => {
          gates.push(resolve);
        });
        return id;
      }),
    );

    // Wait one microtask tick for initial acquires.
    await Promise.resolve();
    expect(limiter.activeCount).toBe(2);
    expect(limiter.queuedCount).toBe(2);

    // Release first two sequentially.
    gates.shift()?.();
    await new Promise((r) => setTimeout(r, 10));
    gates.shift()?.();
    await new Promise((r) => setTimeout(r, 10));
    gates.shift()?.();
    await new Promise((r) => setTimeout(r, 10));
    gates.shift()?.();

    const results = await Promise.all(tasks);
    expect(results).toEqual([1, 2, 3, 4]);
    expect(order).toEqual([1, 2, 3, 4]);
    expect(peak).toBe(2);
    expect(limiter.activeCount).toBe(0);
    expect(limiter.queuedCount).toBe(0);
  });

  it("releases the slot even when a task throws", async () => {
    const limiter = createConcurrencyLimiter(1);
    await expect(
      limiter.run(async () => {
        throw new Error("ffmpeg crashed");
      }),
    ).rejects.toThrow("ffmpeg crashed");

    expect(limiter.activeCount).toBe(0);
    expect(await limiter.run(async () => "recovered")).toBe("recovered");
  });

  it("rejects non-positive limits", () => {
    expect(() => createConcurrencyLimiter(0)).toThrow();
    expect(() => createConcurrencyLimiter(-1)).toThrow();
  });
});
