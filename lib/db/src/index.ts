import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema";

const { Pool } = pg;

if (!process.env.DATABASE_URL) {
  throw new Error(
    "DATABASE_URL must be set. Did you forget to provision a database?",
  );
}

// Bound both checkout/handshake and SQL time. The server-side statement timeout
// must fire before the client deadline, so timed-out writes cannot keep running.
export const databasePoolLimits = {
  connectionTimeoutMillis: 5_000,
  statement_timeout: 8_000,
  query_timeout: 10_000,
  idle_in_transaction_session_timeout: 15_000,
  idleTimeoutMillis: 30_000,
  keepAlive: true,
};
export const pool = new Pool({ connectionString: process.env.DATABASE_URL, ...databasePoolLimits });
// pg removes broken idle clients itself, but an unhandled error event crashes Node.
pool.on("error", (error: Error & { code?: string }) => {
  process.stderr.write(JSON.stringify({
    level: 50, time: Date.now(), msg: "Idle database connection failed; the pool will replace it",
    code: error.code ?? "unknown",
  }) + "\n");
});
export const db = drizzle(pool, { schema });

export * from "./schema";
