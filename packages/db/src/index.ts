import { sql } from "drizzle-orm";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema.js";

export type Database = PostgresJsDatabase<typeof schema>;

export interface DatabaseHandle {
  db: Database;
  ping(): Promise<void>;
  close(): Promise<void>;
}

export function createDatabase(
  databaseUrl: string,
  options?: { maxConnections?: number },
): DatabaseHandle {
  const client = postgres(databaseUrl, {
    max: options?.maxConnections ?? 10,
  });
  const db = drizzle(client, { schema });

  return {
    db,
    async ping() {
      await db.execute(sql`SELECT 1`);
    },
    async close() {
      await client.end({ timeout: 5 });
    },
  };
}

export { and, asc, desc, eq, gt, inArray, isNull, like, lt, or, sql } from "drizzle-orm";
export * as schema from "./schema.js";
