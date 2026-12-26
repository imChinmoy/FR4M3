import { and, eq, inArray, lt, or, schema, sql, type Database } from "@fr4m3/db";

export interface LeaseClaim {
  job: typeof schema.jobs.$inferSelect;
}

/**
 * Atomically claims a job if it is `queued`, `retrying`, or `running` with an expired lease.
 * Returns `null` if another worker holds a live lease or the job is already terminal.
 */
export async function claimJobLease(
  db: Database,
  params: {
    jobId: string;
    workerId: string;
    leaseSeconds: number;
    now?: Date;
  },
): Promise<LeaseClaim | null> {
  const now = params.now ?? new Date();
  const leaseUntil = new Date(now.getTime() + params.leaseSeconds * 1000);

  const [job] = await db
    .update(schema.jobs)
    .set({
      status: "running",
      lockedBy: params.workerId,
      leaseUntil,
      attempts: sql`${schema.jobs.attempts} + 1`,
      startedAt: sql`COALESCE(${schema.jobs.startedAt}, ${now.toISOString()}::timestamptz)`,
      updatedAt: now,
    })
    .where(
      and(
        eq(schema.jobs.id, params.jobId),
        or(
          inArray(schema.jobs.status, ["queued", "retrying"]),
          and(eq(schema.jobs.status, "running"), lt(schema.jobs.leaseUntil, now)),
        ),
      ),
    )
    .returning();

  return job ? { job } : null;
}

/**
 * Renews a job lease only if this worker still owns it.
 * Returns `false` if ownership was lost (e.g. after pause/expiry).
 */
export async function renewJobLease(
  db: Database,
  params: {
    jobId: string;
    workerId: string;
    leaseSeconds: number;
    now?: Date;
  },
): Promise<boolean> {
  const now = params.now ?? new Date();
  const leaseUntil = new Date(now.getTime() + params.leaseSeconds * 1000);

  const [updated] = await db
    .update(schema.jobs)
    .set({ leaseUntil, updatedAt: now })
    .where(
      and(
        eq(schema.jobs.id, params.jobId),
        eq(schema.jobs.status, "running"),
        eq(schema.jobs.lockedBy, params.workerId),
      ),
    )
    .returning({ id: schema.jobs.id });

  return Boolean(updated);
}

export function startLeaseHeartbeat(params: {
  db: Database;
  jobId: string;
  workerId: string;
  leaseSeconds: number;
  renewIntervalSeconds: number;
  abortController: AbortController;
  onLost: () => void;
}): { stop(): void } {
  const timer = setInterval(() => {
    void renewJobLease(params.db, {
      jobId: params.jobId,
      workerId: params.workerId,
      leaseSeconds: params.leaseSeconds,
    })
      .then((stillOwned) => {
        if (!stillOwned) {
          params.onLost();
          params.abortController.abort(new Error("Job lease ownership lost."));
        }
      })
      .catch(() => {
        // Keep trying until next tick; expiry handles hard DB outage.
      });
  }, params.renewIntervalSeconds * 1000);
  timer.unref();

  return {
    stop() {
      clearInterval(timer);
    },
  };
}
