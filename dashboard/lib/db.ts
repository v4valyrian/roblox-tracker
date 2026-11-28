import "server-only";
import fs from "node:fs";
import path from "node:path";
import { Pool, types } from "pg";

// numeric and bigint columns arrive as strings by default; our values all fit in a JS number
types.setTypeParser(1700, (v) => (v === null ? null : parseFloat(v))); // numeric
types.setTypeParser(20, (v) => (v === null ? null : parseInt(v, 10))); // int8
const INT8_ARRAY = 1016 as Parameters<typeof types.getTypeParser>[0]; // int8[] would otherwise be strings
const parseTextArray = types.getTypeParser(INT8_ARRAY);
types.setTypeParser(INT8_ARRAY, (v: string) => (parseTextArray(v) as (string | null)[]).map((x) => (x === null ? null : parseInt(x, 10))));

function databaseUrl(): string {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  // local development: reuse the collector's ../.env instead of copying the secret around
  if (process.env.NODE_ENV !== "production") {
    for (const dir of [path.join(process.cwd(), ".."), process.cwd()]) {
      try {
        const env = fs.readFileSync(path.join(dir, ".env"), "utf8");
        const line = env.split(/\r?\n/).find((l) => l.trim().startsWith("DATABASE_URL="));
        if (line) return line.slice(line.indexOf("=") + 1).trim().replace(/^["']|["']$/g, "");
      } catch {
        /* try the next place */
      }
    }
  }
  throw new Error("DATABASE_URL is not set");
}

const g = globalThis as unknown as { __rtPool?: Pool };

function pool(): Pool {
  if (!g.__rtPool) {
    g.__rtPool = new Pool({
      connectionString: databaseUrl(),
      ssl: { rejectUnauthorized: false }, // Supabase pooler uses TLS
      max: 3,
      idleTimeoutMillis: 20_000,
    });
  }
  return g.__rtPool;
}

export async function q<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  const res = await pool().query(sql, params);
  return res.rows as T[];
}

export async function q1<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T | null> {
  const rows = await q<T>(sql, params);
  return rows[0] ?? null;
}
