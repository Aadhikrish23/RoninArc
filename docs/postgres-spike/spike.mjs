import { PGlite } from "@electric-sql/pglite";
import fs from "node:fs";
const run = Date.now();
const dir = `./data-${run}`, d2 = `./restored-${run}`;
const t = async (label, fn) => { const s = performance.now(); const r = await fn(); console.log(label.padEnd(44), (performance.now() - s).toFixed(0) + " ms"); return r; };
const mb = () => (process.memoryUsage().rss / 1048576).toFixed(0) + " MB";

let db = await t("cold start (new data dir)", () => PGlite.create(dir));
console.log("version:", (await db.query("select version()")).rows[0].version.slice(0, 40), "| rss", mb());
await t("schema", () => db.exec(`
  create table games(id uuid primary key default gen_random_uuid(), workspace_id uuid not null, user_id uuid not null, title text not null, tags text[] not null default '{}', providers jsonb not null default '{}', prior_minutes int not null default 0, created_at timestamptz not null default now());
  create table play_sessions(id uuid primary key default gen_random_uuid(), workspace_id uuid not null, user_id uuid not null, game_id uuid not null references games(id), started_at timestamptz not null, duration_minutes int not null, precision text not null default 'day', manual boolean not null default false);
  create index on play_sessions(user_id, started_at desc);
  create index on games(workspace_id, user_id);
  create table tombstones(coll text not null, doc_id uuid not null default gen_random_uuid(), deleted_at timestamptz not null default now(), primary key(coll, doc_id));
`).catch(e => console.log("schema error:", e.message)));
const ws = "00000000-0000-0000-0000-000000000001", u = "00000000-0000-0000-0000-000000000002";
await t("insert 3,000 games (one transaction)", () => db.transaction(async (tx) => {
  for (let i = 0; i < 3000; i++) await tx.query("insert into games(workspace_id,user_id,title,tags,providers) values($1,$2,$3,$4,$5)", [ws, u, "Game " + i, ["a", "b"], JSON.stringify({ steam: { appId: i, playtimeMinutes: i % 500 } })]);
}));
const ids = (await db.query("select id from games")).rows.map((r) => r.id);
await t("insert 100,000 sessions (batched)", async () => {
  for (let b = 0; b < 100; b++) {
    const vals = [], params = [];
    for (let i = 0; i < 1000; i++) { const n = params.length; vals.push(`($${n + 1},$${n + 2},$${n + 3},$${n + 4},$${n + 5})`); params.push(ws, u, ids[(b * 1000 + i) % ids.length], new Date(Date.now() - ((b * 1000 + i) % 900) * 86400000).toISOString(), 10 + (i % 90)); }
    await db.query(`insert into play_sessions(workspace_id,user_id,game_id,started_at,duration_minutes) values ${vals.join(",")}`, params);
  }
});
const size = (p) => fs.readdirSync(p, { recursive: true }).reduce((s, f) => { try { const st = fs.statSync(p + "/" + f); return s + (st.isFile() ? st.size : 0); } catch { return s; } }, 0) / 1048576;
console.log("db size on disk:", size(dir).toFixed(0), "MB | rss", mb());
await t("dashboard aggregate: per-day totals (all)", () => db.query("select date_trunc('day',started_at) d, sum(duration_minutes) m from play_sessions where user_id=$1 group by 1 order by 1 desc", [u]));
await t("per-game playtime + join + jsonb", () => db.query("select g.title, coalesce(sum(s.duration_minutes),0)+g.prior_minutes tot, g.providers->'steam'->>'playtimeMinutes' st from games g left join play_sessions s on s.game_id=g.id where g.user_id=$1 group by g.id order by tot desc limit 20", [u]));
await t("50 concurrent small queries", () => Promise.all(Array.from({ length: 50 }, (_, i) => db.query("select * from games where title=$1", ["Game " + i]))));
await t("100 sequential single inserts", async () => { for (let i = 0; i < 100; i++) await db.query("insert into tombstones(coll) values($1)", ["games"]); });
await t("backup: dumpDataDir()", async () => { const f = await db.dumpDataDir("gzip"); fs.writeFileSync(`backup-${run}.tgz`, Buffer.from(await f.arrayBuffer())); });
console.log("backup size:", (fs.statSync(`backup-${run}.tgz`).size / 1048576).toFixed(1), "MB");
await t("close", () => db.close());
db = await t("warm start (existing 100k-row db)", () => PGlite.create(dir));
console.log("rows after reopen:", (await db.query("select count(*)::int c from play_sessions")).rows[0].c);
await db.close();
const r = await t("restore from backup into new dir", async () => { const x = await PGlite.create(d2, { loadDataDir: new Blob([fs.readFileSync(`backup-${run}.tgz`)]) }); const c = (await x.query("select count(*)::int c from games")).rows[0].c; await x.close(); return c; });
console.log("games in restored copy:", r);
