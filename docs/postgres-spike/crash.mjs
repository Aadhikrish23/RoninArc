// Child mode writes rows forever and prints the count it has COMMITTED; parent kills it hard, reopens, compares.
import { PGlite } from "@electric-sql/pglite";
import { spawn } from "node:child_process";
const dir = process.argv[3];
if (process.argv[2] === "child") {
  const db = await PGlite.create(dir);
  await db.exec("create table if not exists c(n int primary key, pad text)");
  for (let n = 1; ; n++) {
    await db.query("insert into c values($1,$2)", [n, "x".repeat(2000)]);
    process.stdout.write(n + "\n"); // printed only after the insert resolved (committed)
  }
} else {
  const d = `./crash-${Date.now()}`;
  const child = spawn(process.execPath, [import.meta.filename, "child", d], { stdio: ["ignore", "pipe", "inherit"] });
  let last = 0;
  child.stdout.on("data", (b) => { last = Number(b.toString().trim().split("\n").pop()); });
  await new Promise((r) => setTimeout(r, 6000));
  child.kill("SIGKILL"); // hard kill: no shutdown hooks, like a power cut or Task Manager kill
  await new Promise((r) => child.on("exit", r));
  console.log("killed after the child reported", last, "committed rows");
  const s = performance.now();
  const db = await PGlite.create(d);
  const c = (await db.query("select count(*)::int c, max(n) m from c")).rows[0];
  console.log("reopened in", (performance.now() - s).toFixed(0), "ms; rows on disk:", c.c, "max n:", c.m);
  console.log(c.c >= last ? "OK: nothing committed was lost" : "LOST DATA: " + (last - c.c) + " rows");
  await db.close();
}
