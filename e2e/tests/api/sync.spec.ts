import { test, expect } from "../../fixtures/test";
import { Api, DEFAULT_PASSWORD, json, registerUser, uniqueName, type RegisteredUser } from "../../helpers/api";
import { byName } from "../../fixtures/catalog.mjs";
import { API_URL, CLOUD_AI_LIMIT, CLOUD_URL, RESEND_URL } from "../../env";
import { keepGameDbIds, naturalFilters } from "../../../backend/src/modules/sync/syncKeys";

// A PC (the suite's backend, local mode) syncing with RoninArc Cloud (a second backend, cloud
// mode). "On the phone" = calling the cloud's API directly, as the mobile app does.

async function cloudSignIn(request: any, email: string, password = DEFAULT_PASSWORD): Promise<Api> {
  const res = await request.post(`${CLOUD_URL}/auth/login`, { data: { email, password } });
  expect(res.status(), await res.text()).toBe(200);
  return new Api(request, CLOUD_URL, (await res.json()).Data.accessToken);
}

/** Accounts made on the PC are linked to the cloud at sign-up; this runs one cycle so the cloud has what was done so far. */
async function link(api: Api, _user: RegisteredUser) {
  const status = await json(await api.post("/sync/now"));
  expect(status).toMatchObject({ linked: true, lastError: null });
  return status;
}

const syncNow = async (api: Api) => json(await api.post("/sync/now"));
const titles = async (api: Api) => ((await json(await api.get("/game"))).Data as any[]).map((g) => g.title).sort();
const gameByTitle = async (api: Api, title: string) => ((await json(await api.get("/game"))).Data as any[]).find((g) => g.title === title);

test.describe("Sync with RoninArc Cloud", () => {
  test("a new account is linked to the cloud from the moment it is made, with the same id @positive", async ({ api, user, request }) => {
    const status = await json(await api.get("/sync/status"));
    expect(status).toMatchObject({ available: true, linked: true, cloudEmail: user.email });
    const cloud = await cloudSignIn(request, user.email, user.password);
    const mine = (await json(await api.get("/auth/me"))).Data;
    const theirs = (await json(await cloud.get("/auth/me"))).Data;
    expect(theirs.id).toBe(mine.id);
  });

  test("the library goes up to the cloud, keeping the same account @positive", async ({ api, user, request }) => {
    const hades = await api.addGame(byName("Hades"));
    await api.post(`/notes/${hades._id}`, { content: "beat Meg first" });
    await api.put(`/review/${hades._id}`, { rating: 9, reviewText: "so good" });
    const col = await api.createCollection("Roguelikes");
    await api.post(`/collection/${col._id}/games`, { gameId: hades._id });

    const status = await link(api, user);
    expect(status).toMatchObject({ linked: true, cloudEmail: user.email, lastError: null, pending: { changes: 0, deletes: 0 } });

    const phone = await cloudSignIn(request, user.email);
    const cloudHades = await gameByTitle(phone, "Hades");
    expect(cloudHades._id).toBe(hades._id);
    expect((await json(await phone.get(`/notes/${hades._id}`))).Data.map((n: any) => n.content)).toEqual(["beat Meg first"]);
    expect((await json(await phone.get(`/review/${hades._id}`))).Data).toMatchObject({ rating: 9 });
    const cols = (await json(await phone.get("/collection"))).Data;
    expect(cols.find((c: any) => c.name === "Roguelikes").gameIds.map((g: any) => String(g._id ?? g))).toContain(hades._id);
  });

  test("changes made on the phone reach the PC, and the PC's reach the phone @positive", async ({ api, user, request }) => {
    const celeste = await api.addGame(byName("Celeste"));
    await link(api, user);
    const phone = await cloudSignIn(request, user.email);

    await phone.patch(`/game/${celeste._id}`, { progressStatus: "completed" });
    await phone.addGame(byName("Hollow Knight"));
    await syncNow(api);
    expect(await titles(api)).toEqual(["Celeste", "Hollow Knight"]);
    expect((await gameByTitle(api, "Celeste")).progressStatus).toBe("completed");

    await api.patch(`/game/${celeste._id}`, { progressStatus: "playing" });
    await syncNow(api);
    expect((await gameByTitle(phone, "Celeste")).progressStatus).toBe("playing");
  });

  test("GET /sync/changes counts what a sync brought in from the phone, not what the PC pushed @positive", async ({ api, anon, user, request }) => {
    expect((await anon.get("/sync/changes")).status()).toBe(401);
    expect((await anon.post("/sync/soon")).status()).toBe(401);
    const celeste = await api.addGame(byName("Celeste"));
    await link(api, user);
    const before = await json(await api.get("/sync/changes"));
    expect(before).toMatchObject({ available: true, linked: true });

    await api.patch(`/game/${celeste._id}`, { progressStatus: "playing" });
    await syncNow(api); // only a push
    expect((await json(await api.get("/sync/changes"))).seq).toBe(before.seq);

    const phone = await cloudSignIn(request, user.email);
    await phone.patch(`/game/${celeste._id}`, { progressStatus: "completed" });
    await syncNow(api);
    const after = await json(await api.get("/sync/changes"));
    expect(after.seq).toBeGreaterThan(before.seq);
    expect(after.at).toEqual(expect.any(String));

    await syncNow(api); // nothing new
    expect((await json(await api.get("/sync/changes"))).seq).toBe(after.seq);
    // A round was just made: another is not started for a window that comes back to focus.
    expect(await json(await api.post("/sync/soon"))).toEqual({ started: false });
  });

  test("deleting on either side deletes on the other, with the game's notes @positive", async ({ api, user, request }) => {
    const hades = await api.addGame(byName("Hades"));
    const celeste = await api.addGame(byName("Celeste"));
    await api.post(`/notes/${celeste._id}`, { content: "strawberries" });
    await link(api, user);
    const phone = await cloudSignIn(request, user.email);

    await api.delete(`/game/${hades._id}`);
    await syncNow(api);
    expect(await titles(phone)).toEqual(["Celeste"]);

    await phone.delete(`/game/${celeste._id}`);
    await syncNow(api);
    expect(await titles(api)).toEqual([]);
    const notes = await api.get(`/notes/${celeste._id}`);
    expect(notes.status() === 404 || (await json(notes)).Data?.length === 0).toBe(true);
  });

  test("a game's .exe path stays on its PC @negative", async ({ api, user, request }) => {
    const hades = await api.addGame(byName("Hades"), { exePath: "C:\\Games\\Hades\\Hades.exe" });
    await link(api, user);
    const phone = await cloudSignIn(request, user.email);
    expect((await gameByTitle(phone, "Hades")).exePath ?? "").toBe("");

    await phone.patch(`/game/${hades._id}`, { progressStatus: "playing" });
    await syncNow(api);
    const local = await gameByTitle(api, "Hades");
    expect(local.progressStatus).toBe("playing");
    expect(local.exePath).toBe("C:\\Games\\Hades\\Hades.exe");
  });

  test("the same game changed on both: the later change wins @positive", async ({ api, user, request }) => {
    const hades = await api.addGame(byName("Hades"));
    await link(api, user);
    const phone = await cloudSignIn(request, user.email);

    await api.patch(`/game/${hades._id}`, { progressStatus: "paused" }); // earlier
    await new Promise((r) => setTimeout(r, 50));
    await phone.patch(`/game/${hades._id}`, { progressStatus: "completed" }); // later
    await syncNow(api);
    expect((await gameByTitle(api, "Hades")).progressStatus).toBe("completed");
    expect((await gameByTitle(phone, "Hades")).progressStatus).toBe("completed");
  });

  test("the same game added on PC and phone becomes one game @positive", async ({ api, user, request }) => {
    await link(api, user);
    const phone = await cloudSignIn(request, user.email);
    const onPhone = await phone.addGame(byName("Hades"));
    const onPc = await api.addGame(byName("Hades"));
    await api.post(`/notes/${onPc._id}`, { content: "from the pc" });
    await syncNow(api);

    const games = ((await json(await phone.get("/game"))).Data as any[]).filter((g) => g.title === "Hades");
    expect(games).toHaveLength(1);
    expect(games[0]._id).toBe(onPhone._id);
    expect((await json(await phone.get(`/notes/${onPhone._id}`))).Data.map((n: any) => n.content)).toEqual(["from the pc"]);
  });

  test("a collection renamed here onto a name the phone made meanwhile merges into it: one collection on every device @negative", async ({ api, user, request }) => {
    const hades = await api.addGame(byName("Hades"));
    const celeste = await api.addGame(byName("Celeste"));
    const mine = await api.createCollection("Old name");
    await api.post(`/collection/${mine._id}/games`, { gameId: hades._id });
    await link(api, user);
    const phone = await cloudSignIn(request, user.email);
    const theirs = await phone.createCollection("Favorites");
    await phone.post(`/collection/${theirs._id}/games`, { gameId: celeste._id });

    // Offline here the name is free: the rename is a normal edit. The cloud already has another "Favorites".
    expect((await api.patch(`/collection/${mine._id}`, { name: "Favorites" })).status()).toBe(200);
    await syncNow(api);
    await syncNow(api);

    for (const [label, who] of [["PC", api], ["phone", phone]] as const) {
      const cols = ((await json(await who.get("/collection"))).Data as any[]).filter((c) => c.name === "Favorites");
      expect(cols, label).toHaveLength(1);
      expect(cols[0]._id, label).toBe(theirs._id);
      expect(cols[0].gameIds.map((g: any) => String(g._id ?? g)).sort(), label).toEqual([hades._id, celeste._id].sort());
      expect(((await json(await who.get("/collection"))).Data as any[]).map((c) => c._id), label).not.toContain(mine._id);
    }
    expect(await json(await api.get("/sync/status"))).toMatchObject({ lastError: null, pending: { changes: 0, deletes: 0 } });
  });

  test("a game added on both keeps this PC's .exe path after the merge @negative", async ({ api, user, request }) => {
    await link(api, user);
    const phone = await cloudSignIn(request, user.email);
    await phone.addGame(byName("Hades"));
    const onPc = await api.addGame(byName("Hades"));
    expect((await api.patch(`/game/${onPc._id}`, { exePath: "C:\\Games\\Hades\\Hades.exe" })).status()).toBe(200);
    await syncNow(api);
    await syncNow(api);
    const local = await gameByTitle(api, "Hades");
    expect(local.exePath).toBe("C:\\Games\\Hades\\Hades.exe");
    expect(((await json(await api.get("/game"))).Data as any[]).filter((g) => g.title === "Hades")).toHaveLength(1);
    expect((await gameByTitle(phone, "Hades")).exePath ?? "").toBe("");
  });

  test("the same game is recognised by either id, and the merged copy keeps both @positive", () => {
    const games = { naturalKeys: ["igdbId", "rawgId"] };
    expect(naturalFilters(games, { igdbId: 5, rawgId: 6 })).toEqual([{ igdbId: 5 }, { rawgId: 6 }]);
    expect(naturalFilters(games, { igdbId: null, rawgId: 6 })).toEqual([{ rawgId: 6 }]);
    expect(keepGameDbIds({ igdbId: 5, title: "new" }, { rawgId: 6, title: "old" })).toEqual({ igdbId: 5, rawgId: 6, title: "new" });
  });

  test("a RAWG id and an IGDB id with the same number aren't the same game @negative", () => {
    const filters = naturalFilters({ naturalKeys: ["igdbId", "rawgId"] }, { igdbId: 4242 });
    expect(filters).toEqual([{ igdbId: 4242 }]);
    expect(filters).not.toContainEqual({ rawgId: 4242 });
  });

  test("dismissed games sync without clashing @positive", async ({ api, user, request }) => {
    await link(api, user);
    const phone = await cloudSignIn(request, user.email);
    for (const igdbId of [11, 12]) expect((await api.post("/recommendations/dismiss", { igdbId })).status()).toBe(200);
    expect((await phone.post("/recommendations/dismiss", { igdbId: 12 })).status()).toBe(200);
    expect((await phone.post("/recommendations/dismiss", { igdbId: 13 })).status()).toBe(200);
    const result = await syncNow(api);
    expect(result.lastError ?? null).toBeNull();
    expect((await api.delete("/recommendations/dismiss/13")).status()).toBe(200);
    expect((await phone.delete("/recommendations/dismiss/11")).status()).toBe(200);
  });

  test("a new PC signs in with the cloud account and gets the library @positive", async ({ request }) => {
    const cloudUser = await registerUser(request, CLOUD_URL, { username: uniqueName("newpc") });
    const phone = new Api(request, CLOUD_URL, cloudUser.accessToken);
    await phone.addGame(byName("Celeste"));

    const res = await request.post(`${API_URL}/auth/login`, { data: { email: cloudUser.email, password: cloudUser.password } });
    expect(res.status(), await res.text()).toBe(200);
    const pc = new Api(request, API_URL, (await res.json()).Data.accessToken);
    expect(await titles(pc)).toEqual(["Celeste"]);
    expect(await json(await pc.get("/sync/status"))).toMatchObject({ linked: true, cloudEmail: cloudUser.email });
  });

  test("a wrong password still fails on the PC, cloud or not @negative", async ({ api, user, request }) => {
    await link(api, user);
    const res = await request.post(`${API_URL}/auth/login`, { data: { email: user.email, password: "not-the-password" } });
    expect(res.status()).toBe(401);
  });

  test("changing the password on the phone: the PC signs in with the new one and keeps syncing @positive", async ({ api, user, request }) => {
    await link(api, user);
    // The cloud cuts tokens off to the second: this PC's must be from an earlier one.
    await new Promise((r) => setTimeout(r, 1100));
    const phone = await cloudSignIn(request, user.email);
    expect((await phone.patch("/auth/change-password", { currentPassword: user.password, newPassword: "N3wPassw0rd!" })).status()).toBe(200);

    // The cloud signed this PC out; the next sign-in on the PC (online) takes the new password.
    await syncNow(api);
    expect(await json(await api.get("/sync/status"))).toMatchObject({ needsSignIn: true });
    const again = await request.post(`${API_URL}/auth/login`, { data: { email: user.email, password: "N3wPassw0rd!" } });
    expect(again.status(), await again.text()).toBe(200);
    const pc = new Api(request, API_URL, (await again.json()).Data.accessToken);
    expect(await json(await pc.post("/sync/now"))).toMatchObject({ needsSignIn: false, lastError: null });
  });

  test("signing up on a PC makes the cloud account too: its password works there, and a wrong one doesn't @positive", async ({ api, user, request }) => {
    expect(await titles(await cloudSignIn(request, user.email, user.password))).toEqual([]);
    const wrong = await request.post(`${CLOUD_URL}/auth/login`, { data: { email: user.email, password: "not-the-password" } });
    expect(wrong.status()).toBe(401);
  });

  test("an email the cloud already has can't sign up on a PC, and no local account is left behind @negative", async ({ request }) => {
    const phoneUser = await registerUser(request, CLOUD_URL, { username: uniqueName("phone") });
    const res = await request.post(`${API_URL}/auth/register`, { data: { displayName: "Someone", email: phoneUser.email, password: DEFAULT_PASSWORD } });
    expect(res.status()).toBe(409);
    expect((await res.json()).error).toMatch(/already exists/);
    // Nothing was made on the PC: signing in there asks the cloud, and the password differs.
    const login = await request.post(`${API_URL}/auth/login`, { data: { email: phoneUser.email, password: DEFAULT_PASSWORD + "-other" } });
    expect(login.status()).toBe(401);
  });

  test("the email is unique across the PC and the cloud, whichever side signed up first @negative", async ({ user, request }) => {
    const onCloud = await request.post(`${CLOUD_URL}/auth/register`, { data: { displayName: "Dup", email: user.email.toUpperCase(), password: DEFAULT_PASSWORD + "-other" } });
    expect(onCloud.status()).toBe(409);
    const onPc = await request.post(`${API_URL}/auth/register`, { data: { displayName: "Dup", email: user.email, password: DEFAULT_PASSWORD + "-other" } });
    expect(onPc.status()).toBe(409);
  });

  test("signing up with no internet makes no account and says why @negative", async () => {
    const saved = process.env.CLOUD_API_URL;
    process.env.CLOUD_API_URL = "http://127.0.0.1:9"; // nothing listens there
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { createCloudAccount } = require("../../../backend/src/modules/sync/localSync");
      const hash = ["$2b$11$", "a".repeat(53)].join("");
      await expect(createCloudAccount({ id: "6a8f00c2b1d3e4f5a6b7c8d9", email: "x@example.com", displayName: "X", handle: "x", passwordHash: hash })).rejects.toMatchObject({
        statusCode: 503,
        message: "Creating an account needs an internet connection. Connect to the internet and try again.",
      });
    } finally {
      if (saved === undefined) delete process.env.CLOUD_API_URL;
      else process.env.CLOUD_API_URL = saved;
    }
  });

  test("the cloud only takes a PC's password as a well-formed hash of a sensible cost @negative", async ({ request }) => {
    const body = (passwordHash: unknown, userId: unknown = "6a8f00c2b1d3e4f5a6b7c8d9") => ({
      data: { username: uniqueName(), email: `${uniqueName()}@example.com`, passwordHash, userId },
    });
    const salt = "abcdefghijklmnopqrstuvabcdefghijklmnopqrstuvwxyz1234567".slice(0, 53);
    for (const bad of ["plain-text-password", "", `$2b$31$${salt}`, `$2b$04$${salt}`, `$2b$11$${salt}x`, 12345]) {
      expect((await request.post(`${CLOUD_URL}/sync/register`, body(bad))).status(), String(bad)).toBe(400);
    }
    expect((await request.post(`${CLOUD_URL}/sync/register`, body(`$2b$11$${salt}`, null))).status()).toBe(400);
  });

  test("deleting the account on a linked PC deletes the cloud account too @positive", async ({ api, user, request }) => {
    await link(api, user);
    expect((await api.delete("/auth/account", { password: user.password })).status()).toBe(200);
    const res = await request.post(`${CLOUD_URL}/auth/login`, { data: { email: user.email, password: user.password } });
    expect(res.status()).toBe(401);
  });
});

test.describe("RoninArc Cloud accounts", () => {
  test("cloud accounts need an email, and one account per email @negative", async ({ request }) => {
    const noEmail = await request.post(`${CLOUD_URL}/auth/register`, { data: { displayName: uniqueName(), password: DEFAULT_PASSWORD } });
    expect(noEmail.status()).toBe(400);
    const first = await registerUser(request, CLOUD_URL);
    const again = await request.post(`${CLOUD_URL}/auth/register`, { data: { displayName: uniqueName(), password: `${DEFAULT_PASSWORD}-other`, email: first.email.toUpperCase() } });
    expect(again.status()).toBe(409);
  });

  test("forgot password emails a single-use link; the new password works on the phone and the PC @positive", async ({ api, user, request }) => {
    await link(api, user);
    // Asked from the PC: it goes through the cloud.
    const ask = await api.post("/auth/forgot-password", { identifier: user.email });
    expect(ask.status()).toBe(200);

    const emails = await (await request.get(`${RESEND_URL}/__emails?to=${encodeURIComponent(user.email)}`)).json();
    expect(emails).toHaveLength(1);
    expect(emails[0].subject).toBe("Reset your RoninArc password");
    const linkUrl = new URL(String(emails[0].text).match(/https?:\/\/\S+reset-password\?token=\S+/)![0]);
    expect(linkUrl.origin).toBe(new URL(CLOUD_URL).origin);

    const page = await request.get(linkUrl.toString());
    expect(page.status()).toBe(200);
    expect(await page.text()).toContain("Set a new password");

    const token = linkUrl.searchParams.get("token");
    expect((await request.post(`${CLOUD_URL}/auth/reset-password`, { data: { token, password: "Res3tPass!" } })).status()).toBe(200);
    expect((await request.post(`${CLOUD_URL}/auth/reset-password`, { data: { token, password: "Another1!" } })).status()).toBe(400);

    expect((await request.post(`${CLOUD_URL}/auth/login`, { data: { email: user.email, password: "Res3tPass!" } })).status()).toBe(200);
    // The PC: the new password signs in (the cloud vouches for it, then its hash comes down).
    expect((await request.post(`${API_URL}/auth/login`, { data: { email: user.email, password: "Res3tPass!" } })).status()).toBe(200);
  });

  test("a signed-in user gets a change-password link without knowing the current password @positive", async ({ api, user, request }) => {
    await link(api, user);
    const ask = await api.post("/auth/password-link");
    expect(ask.status()).toBe(200);
    expect(String((await ask.json()).Message)).toContain("We emailed a link");

    const emails = await (await request.get(`${RESEND_URL}/__emails?to=${encodeURIComponent(user.email)}`)).json();
    expect(emails).toHaveLength(1);
    const token = new URL(String(emails[0].text).match(/https?:\/\/\S+reset-password\?token=\S+/)![0]).searchParams.get("token");
    expect((await request.post(`${CLOUD_URL}/auth/reset-password`, { data: { token, password: "Link3dPass!" } })).status()).toBe(200);
    expect((await request.post(`${API_URL}/auth/login`, { data: { email: user.email, password: "Link3dPass!" } })).status()).toBe(200);
  });

  test("the change-password link needs a signed-in user @negative", async ({ request }) => {
    expect((await request.post(`${API_URL}/auth/password-link`)).status()).toBe(401);
  });

  test("forgot password never reveals whether an account exists @negative", async ({ request }) => {
    const res = await request.post(`${CLOUD_URL}/auth/forgot-password`, { data: { identifier: `${uniqueName()}@nowhere.example` } });
    expect(res.status()).toBe(200);
    expect((await res.json()).Message).toMatch(/If an account matches/);
  });

  test("each cloud user has a daily AI allowance @negative", async ({ request }) => {
    const u = await registerUser(request, CLOUD_URL);
    const phone = new Api(request, CLOUD_URL, u.accessToken);
    for (let i = 0; i < CLOUD_AI_LIMIT; i++) {
      const r = await json(await phone.post("/ai/chat", { message: "hi" }));
      expect(r.status).not.toBe("LIMITED");
    }
    const over = await json(await phone.post("/ai/chat", { message: "hi" }));
    expect(over).toMatchObject({ success: false, status: "LIMITED" });
  });

  test("a PC can't push into someone else's account @negative", async ({ request }) => {
    const alice = await registerUser(request, CLOUD_URL);
    const bob = await registerUser(request, CLOUD_URL);
    const aliceGame = await new Api(request, CLOUD_URL, alice.accessToken).addGame(byName("Hades"));
    const res = await request.post(`${CLOUD_URL}/sync/push`, {
      headers: { Authorization: `Bearer ${bob.accessToken}` },
      data: { changes: { games: [{ _id: { $oid: aliceGame._id }, title: "pwned", updatedAt: { $date: new Date(Date.now() + 1e9).toISOString() } }] }, deletes: [{ coll: "games", id: aliceGame._id, deletedAt: new Date().toISOString() }] },
    });
    expect(res.status()).toBe(200);
    expect((await gameByTitle(new Api(request, CLOUD_URL, alice.accessToken), "Hades"))._id).toBe(aliceGame._id);
  });
});
