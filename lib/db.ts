// Database access. Two modes, same SQL:
//  - DATABASE_URL set  -> real Postgres (e.g. Neon free tier, with pgvector)
//  - DATABASE_URL empty -> embedded Postgres (PGlite) stored in ./.pglite, for local dev
import { SCHEMA_SQL, seed } from "./schema";

type Row = Record<string, any>;
type Db = {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: Row[] }>;
  exec: (sql: string) => Promise<unknown>;
};

const g = globalThis as unknown as { __tomatoDb?: Promise<Db> };

async function connect(): Promise<Db> {
  if (process.env.DATABASE_URL) {
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 10 });
    return {
      query: (sql, params) => pool.query(sql, params as any[]),
      exec: (sql) => pool.query(sql),
    };
  }
  const { PGlite } = await import("@electric-sql/pglite");
  const { vector } = await import("@electric-sql/pglite-pgvector");
  const pg = await PGlite.create(process.env.PGLITE_DIR || "./.pglite", { extensions: { vector } } as any);
  return {
    query: (sql, params) => pg.query(sql, params as any[]) as Promise<{ rows: Row[] }>,
    exec: (sql) => pg.exec(sql),
  };
}

async function init(): Promise<Db> {
  const db = await connect();
  await db.exec(SCHEMA_SQL);
  await seed(db);
  return db;
}

export function getDb(): Promise<Db> {
  if (!g.__tomatoDb) {
    g.__tomatoDb = init().catch((e) => {
      g.__tomatoDb = undefined; // allow retry on next request
      throw e;
    });
  }
  return g.__tomatoDb;
}

export async function q<T = Row>(sql: string, params: unknown[] = []): Promise<T[]> {
  const db = await getDb();
  const res = await db.query(sql, params);
  return res.rows as T[];
}

export async function q1<T = Row>(sql: string, params: unknown[] = []): Promise<T | undefined> {
  return (await q<T>(sql, params))[0];
}
