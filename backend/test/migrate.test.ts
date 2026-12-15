import test from "node:test";
import assert from "node:assert/strict";
import { runMigrations, splitStatements } from "../src/db/migrate";
import { MIGRATIONS } from "../src/db/migrations.generated";
import { memoryClient } from "./helpers";

test("first run applies every migration in order, second run applies none", async () => {
  const { client, close } = await memoryClient();
  assert.deepEqual(await runMigrations(client), ["0001_init", "0002_array_defaults"]);
  assert.deepEqual(await runMigrations(client), []);
  const rows = await client.$queryRawUnsafe<{ name: string }[]>(`select name from roninarc._migrations order by name`);
  assert.deepEqual(rows.map((r) => r.name), ["0001_init", "0002_array_defaults"]);
  const tables = await client.$queryRawUnsafe<{ n: number }[]>(
    `select count(*)::int as n from information_schema.tables where table_schema = 'roninarc' and table_name <> '_migrations'`,
  );
  assert.equal(tables[0].n, 18);
  await close();
});

test("a broken later migration rolls back and leaves only the earlier ones recorded", async () => {
  const { client, close } = await memoryClient();
  const broken = {
    name: "0003_broken",
    sql: `create table roninarc.half_done (x int); insert into roninarc.half_done values (1); select * from roninarc.does_not_exist;`,
  };
  await assert.rejects(runMigrations(client, [...MIGRATIONS, broken]));
  const rows = await client.$queryRawUnsafe<{ name: string }[]>(`select name from roninarc._migrations order by name`);
  assert.deepEqual(rows.map((r) => r.name), ["0001_init", "0002_array_defaults"]);
  const t = await client.$queryRawUnsafe<{ n: number }[]>(
    `select count(*)::int as n from information_schema.tables where table_schema = 'roninarc' and table_name = 'half_done'`,
  );
  assert.equal(t[0].n, 0, "the failed migration left no table behind");
  // A fixed version of the same migration then applies cleanly.
  const fixed = { name: "0003_broken", sql: `create table roninarc.half_done (x int);` };
  assert.deepEqual(await runMigrations(client, [...MIGRATIONS, fixed]), ["0003_broken"]);
  await close();
});

test("migrations apply in name order whatever order they are passed", async () => {
  const { client, close } = await memoryClient();
  const reversed = [...MIGRATIONS].reverse();
  assert.deepEqual(await runMigrations(client, reversed), ["0001_init", "0002_array_defaults"]);
  await close();
});

test("splitStatements splits on semicolons but not inside strings, identifiers, comments or dollar quotes", () => {
  const sql = `
-- a comment; with a semicolon
CREATE TABLE a (x text DEFAULT 'one;two', "we;ird" int);
/* block; comment */ INSERT INTO a VALUES ('it''s; fine');
CREATE FUNCTION f() RETURNS int AS $body$ BEGIN RETURN 1; END; $body$ LANGUAGE plpgsql;
-- trailing comment only;
`;
  assert.deepEqual(splitStatements(sql), [
    `-- a comment; with a semicolon\nCREATE TABLE a (x text DEFAULT 'one;two', "we;ird" int)`,
    `/* block; comment */ INSERT INTO a VALUES ('it''s; fine')`,
    `CREATE FUNCTION f() RETURNS int AS $body$ BEGIN RETURN 1; END; $body$ LANGUAGE plpgsql`,
  ]);
  assert.deepEqual(splitStatements(""), []);
  assert.deepEqual(splitStatements("select 1"), ["select 1"]);
  assert.deepEqual(splitStatements("select $1; select 2"), ["select $1", "select 2"]);
});
