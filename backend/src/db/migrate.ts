import type { PrismaClient } from "../generated/prisma/client";
import { MIGRATIONS } from "./migrations.generated";

export type Migration = { name: string; sql: string };

/** Same number on every instance: whoever holds it is the only one migrating. */
const MIGRATION_LOCK = 727274;
/** Interactive transactions default to 5 s; a migration on a big table can take longer. */
const TX_OPTIONS = { maxWait: 60_000, timeout: 300_000 };

/**
 * Splits a migration file into single statements. Prisma's PGlite adapter refuses several statements in one query
 * ("cannot insert multiple commands into a prepared statement"), so every engine gets one statement at a time.
 * Understands line and block comments, 'strings', "identifiers" and $tag$dollar quotes$tag$, so a semicolon inside
 * any of them does not split. Fragments with nothing but comments are dropped.
 */
export function splitStatements(sql: string): string[] {
  const out: string[] = [];
  let current = "";
  let meaningful = false; // current holds something besides whitespace and comments
  let i = 0;
  const n = sql.length;
  const flush = () => {
    if (meaningful) out.push(current.trim());
    current = "";
    meaningful = false;
  };
  while (i < n) {
    const c = sql[i];
    const next = sql[i + 1];
    if (c === "-" && next === "-") {
      const end = sql.indexOf("\n", i);
      const stop = end === -1 ? n : end;
      current += sql.slice(i, stop);
      i = stop;
    } else if (c === "/" && next === "*") {
      let depth = 1;
      let j = i + 2;
      while (j < n && depth > 0) {
        if (sql[j] === "/" && sql[j + 1] === "*") {
          depth++;
          j += 2;
        } else if (sql[j] === "*" && sql[j + 1] === "/") {
          depth--;
          j += 2;
        } else j++;
      }
      current += sql.slice(i, j);
      i = j;
    } else if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < n) {
        if (sql[j] === c) {
          if (sql[j + 1] === c) {
            j += 2; // a doubled quote is an escaped quote
            continue;
          }
          break;
        }
        j++;
      }
      current += sql.slice(i, j + 1);
      meaningful = true;
      i = j + 1;
    } else if (c === "$") {
      const tag = /^\$[A-Za-z_][A-Za-z0-9_]*\$|^\$\$/.exec(sql.slice(i, i + 64))?.[0];
      if (tag) {
        const end = sql.indexOf(tag, i + tag.length);
        const stop = end === -1 ? n : end + tag.length;
        current += sql.slice(i, stop);
        i = stop;
      } else {
        current += c; // a parameter such as $1
        i++;
      }
      meaningful = true;
    } else if (c === ";") {
      flush();
      i++;
    } else {
      current += c;
      if (!/\s/.test(c)) meaningful = true;
      i++;
    }
  }
  flush();
  return out;
}

/**
 * Applies every migration that `roninarc._migrations` does not list yet, in name order, each in its own transaction.
 * Safe to run from several cloud instances at once: each transaction first takes an advisory lock and re-checks.
 * Each file is split into statements (see splitStatements) and run one by one inside that transaction.
 * Returns the names applied this time.
 */
export async function runMigrations(client: PrismaClient, migrations: Migration[] = MIGRATIONS): Promise<string[]> {
  // pg_advisory_xact_lock returns void, which Prisma's PGlite adapter cannot read back: run it as a command.
  await client.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(${MIGRATION_LOCK})`);
    await tx.$executeRawUnsafe(`CREATE SCHEMA IF NOT EXISTS roninarc`);
    await tx.$executeRawUnsafe(
      `CREATE TABLE IF NOT EXISTS roninarc._migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`,
    );
  }, TX_OPTIONS);

  const applied: string[] = [];
  const ordered = [...migrations].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const migration of ordered) {
    await client.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(${MIGRATION_LOCK})`);
      const done = await tx.$queryRawUnsafe<unknown[]>(`SELECT 1 FROM roninarc._migrations WHERE name = $1`, migration.name);
      if (done.length > 0) return;
      for (const statement of splitStatements(migration.sql)) await tx.$executeRawUnsafe(statement);
      await tx.$executeRawUnsafe(`INSERT INTO roninarc._migrations (name) VALUES ($1)`, migration.name);
      applied.push(migration.name);
    }, TX_OPTIONS);
  }
  return applied;
}
