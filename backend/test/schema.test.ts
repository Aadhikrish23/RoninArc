import test from "node:test";
import assert from "node:assert/strict";
import { rawDatabase, type RawDb } from "./helpers";
import { MIGRATIONS } from "../src/db/migrations.generated";

async function freshDb() {
  const pg = await rawDatabase();
  for (const m of MIGRATIONS) await pg.exec(m.sql);
  return pg;
}

const ID = (n: number) => n.toString(16).padStart(24, "0");
const WS = ID(900);

function user(pg: RawDb, id: number, username: string, email: string | null) {
  return pg.query(
    `insert into roninarc.users (id, username, email, password_hash, created_at, updated_at) values ($1,$2,$3,'x',now(),now())`,
    [ID(id), username, email],
  );
}

function feedback(pg: RawDb, id: number, userId: number, igdbId: number | null, rawgId: number | null) {
  return pg.query(
    `insert into roninarc.recommendation_feedbacks (id, user_id, workspace_id, igdb_id, rawg_id, created_at, updated_at) values ($1,$2,$3,$4,$5,now(),now())`,
    [ID(id), ID(userId), WS, igdbId, rawgId],
  );
}

function game(pg: RawDb, id: number, userId: number, igdbId: number | null) {
  return pg.query(
    `insert into roninarc.games (id, user_id, workspace_id, igdb_id, title, created_at, updated_at) values ($1,$2,$3,$4,'Elden Ring',now(),now())`,
    [ID(id), ID(userId), WS, igdbId],
  );
}

test("0001_init creates every table in schema roninarc", async () => {
  const pg = await freshDb();
  const { rows } = await pg.query(`select table_name from information_schema.tables where table_schema='roninarc' order by 1`);
  assert.deepEqual(
    rows.map((r: any) => r.table_name),
    [
      "activities", "collections", "daily_usages", "epic_ownerships", "games", "link_codes", "meta", "notes",
      "password_resets", "play_sessions", "recommendation_feedbacks", "refresh_tokens", "reviews",
      "sync_intents", "sync_links", "tombstones", "users", "workspaces",
    ],
  );
  await pg.close();
});

test("email is unique ignoring case, empty and missing emails are not", async () => {
  const pg = await freshDb();
  await user(pg, 1, "first", "A@x.com");
  await assert.rejects(user(pg, 2, "second", "a@x.com"));
  await user(pg, 3, "third", "");
  await user(pg, 4, "fourth", "");
  await user(pg, 5, "fifth", null);
  await user(pg, 6, "sixth", null);
  await user(pg, 7, "seventh", "real@x.com");
  await pg.close();
});

test("feedback is unique per igdbId only when igdbId is set", async () => {
  const pg = await freshDb();
  await feedback(pg, 1, 1, null, null);
  await feedback(pg, 2, 1, null, null);
  await feedback(pg, 3, 1, 5, null);
  await assert.rejects(feedback(pg, 4, 1, 5, null));
  await feedback(pg, 5, 2, 5, null); // another user may mark the same game
  await feedback(pg, 6, 1, null, 7);
  await assert.rejects(feedback(pg, 7, 1, null, 7));
  await pg.close();
});

test("games allow two rows with the same user and igdbId", async () => {
  const pg = await freshDb();
  await game(pg, 1, 1, 119133);
  await game(pg, 2, 1, 119133);
  const { rows } = await pg.query(`select count(*)::int as n from roninarc.games where user_id = $1 and igdb_id = 119133`, [ID(1)]);
  assert.equal((rows[0] as any).n, 2);
  await pg.close();
});

test("0002_array_defaults: a game inserted without tags stores an empty array, not NULL", async () => {
  const pg = await freshDb();
  await game(pg, 1, 1, null);
  const { rows } = await pg.query(`select tags, style_tags, screenshots, trailers, developers, series, publishers from roninarc.games`);
  const row = rows[0] as any;
  for (const col of ["tags", "style_tags", "screenshots", "trailers", "developers", "series", "publishers"]) {
    assert.deepEqual(row[col], [], col);
  }
  await pg.query(
    `insert into roninarc.collections (id, user_id, workspace_id, name, created_at, updated_at) values ($1,$2,$3,'c',now(),now())`,
    [ID(2), ID(1), WS],
  );
  const c = await pg.query(`select game_ids from roninarc.collections`);
  assert.deepEqual((c.rows[0] as any).game_ids, []);
  await pg.close();
});
