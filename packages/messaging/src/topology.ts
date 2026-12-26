export const EXCHANGES = {
  jobs: "fr4m3.jobs",
  dlx: "fr4m3.dlx",
} as const;

export const QUEUES = {
  transcode: "video.transcode",
  transcodeRetry30s: "video.transcode.retry.30s",
  transcodeRetry2m: "video.transcode.retry.2m",
  transcodeRetry10m: "video.transcode.retry.10m",
  notify: "video.notify",
  notifyRetry30s: "video.notify.retry.30s",
  notifyRetry2m: "video.notify.retry.2m",
  deadLetter: "jobs.dead-letter",
} as const;

export const RETRY_QUEUES: Record<string, readonly { queue: string; delayMs: number }[]> = {
  [QUEUES.transcode]: [
    { queue: QUEUES.transcodeRetry30s, delayMs: 30_000 },
    { queue: QUEUES.transcodeRetry2m, delayMs: 120_000 },
    { queue: QUEUES.transcodeRetry10m, delayMs: 600_000 },
  ],
  [QUEUES.notify]: [
    { queue: QUEUES.notifyRetry30s, delayMs: 30_000 },
    { queue: QUEUES.notifyRetry2m, delayMs: 120_000 },
  ],
};

export function routeEventToQueue(eventType: string): string | null {
  switch (eventType) {
    case "video.transcode.requested":
      return QUEUES.transcode;
    case "video.processing.completed":
    case "video.processing.failed":
      return QUEUES.notify;
    default:
      return null;
  }
}

export function selectRetryQueue(workQueue: string, attempt: number): string {
  const ladder = RETRY_QUEUES[workQueue];
  if (!ladder || ladder.length === 0) {
    return QUEUES.deadLetter;
  }
  const idx = attempt - 1;
  if (idx < 0) return ladder[0]!.queue;
  if (idx >= ladder.length) return QUEUES.deadLetter;
  return ladder[idx]!.queue;
}
