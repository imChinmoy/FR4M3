import { describe, expect, it } from "vitest";
import { QUEUES, routeEventToQueue, selectRetryQueue } from "./topology.js";

describe("@fr4m3/messaging topology", () => {
  it("maps outbox event types to durable work queues", () => {
    expect(routeEventToQueue("video.transcode.requested")).toBe(QUEUES.transcode);
    expect(routeEventToQueue("video.processing.completed")).toBe(QUEUES.notify);
    expect(routeEventToQueue("video.processing.failed")).toBe(QUEUES.notify);
    expect(routeEventToQueue("unknown.event")).toBeNull();
  });

  it("escalates retry delays and routes to DLQ after max attempts", () => {
    expect(selectRetryQueue(QUEUES.transcode, 1)).toBe(QUEUES.transcodeRetry30s);
    expect(selectRetryQueue(QUEUES.transcode, 2)).toBe(QUEUES.transcodeRetry2m);
    expect(selectRetryQueue(QUEUES.transcode, 3)).toBe(QUEUES.transcodeRetry10m);
    expect(selectRetryQueue(QUEUES.transcode, 4)).toBe(QUEUES.deadLetter);

    expect(selectRetryQueue(QUEUES.notify, 1)).toBe(QUEUES.notifyRetry30s);
    expect(selectRetryQueue(QUEUES.notify, 2)).toBe(QUEUES.notifyRetry2m);
    expect(selectRetryQueue(QUEUES.notify, 3)).toBe(QUEUES.deadLetter);
  });
});
