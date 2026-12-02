import { neon } from "@neondatabase/serverless";
import { drizzle as drizzleNeon } from "drizzle-orm/neon-http";
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

// One database client, two drivers:
//
// - Neon's HTTP driver for Neon URLs (offprint.io): nothing to hold open,
//   which suits serverless functions.
// - node-postgres for any other Postgres (self-hosting, Docker, local dev).
//
// DATABASE_DRIVER=neon|pg overrides the choice (for example, Neon behind a
// custom hostname).
//
// The app is typed against the Neon client. The only Neon-specific call it
// makes is db.batch([...]) (several writes, all or nothing); the pg client
// gets the same method, running the statements in one transaction.

type Db = ReturnType<typeof createNeon>;

export type DbDriver = "neon" | "pg";

export function driverFor(url: string): DbDriver {
  const forced = process.env.DATABASE_DRIVER;
  if (forced === "neon" || forced === "pg") return forced;
  try {
    return new URL(url).hostname.endsWith(".neon.tech") ? "neon" : "pg";
  } catch {
    return "pg";
  }
}

function createNeon(url: string) {
  return drizzleNeon(neon(url), { schema });
}

type Batchable = { toSQL(): { sql: string; params: unknown[] } };

function createPg(url: string): Db {
  const pool = new Pool({
    connectionString: url,
    max: Number(process.env.DATABASE_POOL_MAX ?? 10),
  });
  const db = drizzlePg(pool, { schema });
  const batch = async (queries: readonly Batchable[]) => {
    const client = await pool.connect();
    try {
      await client.query("begin");
      const results: unknown[] = [];
      for (const q of queries) {
        const { sql, params } = q.toSQL();
        results.push((await client.query(sql, params)).rows);
      }
      await client.query("commit");
      return results;
    } catch (err) {
      await client.query("rollback").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  };
  return Object.assign(db, { batch }) as unknown as Db;
}

function createDb(): Db {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error("DATABASE_URL is not set");
  }
  return driverFor(url) === "neon" ? createNeon(url) : createPg(url);
}

let cached: Db | undefined;

// Lazy so importing this module never requires a database — `next build`
// collects page data without DATABASE_URL in the environment.
export const db: Db = new Proxy({} as Db, {
  get(_target, prop) {
    cached ??= createDb();
    const value = Reflect.get(cached, prop);
    return typeof value === "function" ? value.bind(cached) : value;
  },
});
