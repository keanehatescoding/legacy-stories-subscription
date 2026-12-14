import { drizzle } from "drizzle-orm/node-postgres";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

export type Db = NodePgDatabase<typeof schema>;

const globalForDb = globalThis as unknown as { pool?: Pool };

function getPool(): Pool {
  if (!globalForDb.pool) {
    globalForDb.pool = new Pool({
        connectionString: process.env.DATABASE_URL,
        max: 10,
        // A database that accepts TCP but stalls in startup/auth would otherwise
        // hold a pool slot forever; repeated health probes can then exhaust it.
        connectionTimeoutMillis: 5_000,
      });
    // pg-pool emits 'error' on the pool when an idle pooled client dies
    // (a Postgres restart, failover or network drop). It removes the dead
    // client before emitting, so the next checkout simply creates a fresh
    // connection. Without a listener, though, EventEmitter throws on
    // 'error' and the whole server process crashes on a transient DB blip.
    globalForDb.pool.on("error", (err) => {
      console.error("Idle database connection error (connection discarded):", err);
    });
  }
  return globalForDb.pool;
}

export const pool = getPool();
export const pgDb = drizzle({ client: pool, schema });
export const db: Db = pgDb;
export { schema };
