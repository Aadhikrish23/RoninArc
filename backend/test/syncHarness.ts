// Shared by the local-sync tests: a fake RoninArc Cloud on 127.0.0.1 (the live cloud is never contacted), a database per test,
// and a linked account with games the cloud has not seen. Not a test file itself.
import http from "node:http";
import { initDb, db, closeDb } from "../src/db/client";
import { workspaceIdFor } from "../src/db/workspace";
import { saveLink } from "../src/modules/sync/syncStore";
import { testEnv, ID } from "./helpers";

const EMPTY_PUSH_ANSWER = { accepted: {}, rejected: {}, remapped: [], deletesAccepted: [] };

export interface FakeCloud {
  url: string;
  /** How many documents (changes + deletes) each /sync/push request carried, in order. */
  pushes: number[];
  pulls: number;
  /** The JSON body of every /sync/push request, in order. */
  bodies: any[];
  /** What /sync/pull answers (default: nothing changed). */
  pullAnswer?: () => unknown;
  /** What /sync/push answers (default: it took nothing and has nothing to say), and the headers it answers with. */
  pushAnswer?: () => unknown;
  pushHeaders?: () => Record<string, string>;
  /** Return a status to refuse the n-th push (1-based) with, and optionally do something first. */
  onPush?: (n: number) => Promise<number | undefined> | number | undefined;
}

export async function withCloud(run: (cloud: FakeCloud) => Promise<void>) {
  const cloud: FakeCloud = { url: "", pushes: [], pulls: 0, bodies: [] };
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", async () => {
      const send = (status: number, data: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(data));
      };
      if (req.method === "POST" && req.url === "/sync/push") {
        const parsed = JSON.parse(body);
        const docs = Object.values(parsed.changes ?? {}).reduce((n: number, list: any) => n + list.length, 0) + (parsed.deletes?.length ?? 0);
        cloud.pushes.push(docs);
        cloud.bodies.push(parsed);
        const refused = await cloud.onPush?.(cloud.pushes.length);
        if (refused) return send(refused, { error: "the cloud refused this push" });
        for (const [name, value] of Object.entries(cloud.pushHeaders?.() ?? {})) res.setHeader(name, value);
        return send(200, cloud.pushAnswer ? cloud.pushAnswer() : EMPTY_PUSH_ANSWER);
      }
      if (req.method === "GET" && req.url?.startsWith("/sync/pull")) {
        cloud.pulls++;
        if (cloud.pullAnswer) return send(200, cloud.pullAnswer());
        return send(200, { serverTime: new Date().toISOString(), cursor: new Date().toISOString(), hasMore: false, changes: {}, deletes: [] });
      }
      send(404, { error: "not found" });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const previous = process.env.CLOUD_API_URL;
  cloud.url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  process.env.CLOUD_API_URL = cloud.url;
  try {
    await run(cloud);
  } finally {
    if (previous === undefined) delete process.env.CLOUD_API_URL;
    else process.env.CLOUD_API_URL = previous;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

export async function withDb(run: () => Promise<void>) {
  const { env, cleanup } = await testEnv();
  try {
    await initDb(env);
    await run();
  } finally {
    await closeDb();
    await cleanup();
  }
}

/** A linked account with `games` games that the cloud has never seen. */
export async function linkedUserWithGames(cloudUrl: string, games: number) {
  const user = ID(1);
  await db().user.create({ data: { id: user, username: "u-1", passwordHash: "x" } });
  const workspaceId = await workspaceIdFor(user);
  const at = new Date("2026-12-01T10:00:00.000Z");
  await db().game.createMany({
    data: Array.from({ length: games }, (_, i) => ({ id: ID(1000 + i), userId: user, workspaceId, title: `Game ${i}`, createdAt: at, updatedAt: new Date(+at + i * 1000), syncedUpdatedAt: null })) as never,
  });
  await saveLink(user, { cloudUrl, username: "u", email: "u@example.com" }, { accessToken: "a", refreshToken: "r" });
  return user;
}

export const dirtyGames = (user: string) => db().$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM roninarc.games WHERE user_id = $1 AND synced_updated_at IS DISTINCT FROM updated_at`, user).then((rows) => Number(rows[0].n));

