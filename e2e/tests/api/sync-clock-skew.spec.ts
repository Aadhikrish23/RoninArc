import { test, expect } from "@playwright/test";
import { Api, DEFAULT_PASSWORD, json, registerUser, type RegisteredUser } from "../../helpers/api";
import { byName } from "../../fixtures/catalog.mjs";
import { CLOUD_URL, PC_AHEAD_URL, PC_BEHIND_URL, SKEW_MS } from "../../env";

// A PC whose clock is wrong. The suite starts two more PC backends for this (see playwright.config.ts): one whose clock runs 10 s
// behind the real time, one 10 s ahead (RONINARC_TEST_CLOCK_OFFSET_MS, a test-only setting the packaged app and the cloud ignore). The
// cloud is the suite's own, with the right time. "On the phone" = calling the cloud's API directly, as the mobile app does.
//
// The rehearsal found it with a PC 10 s behind: the phone completed Celeste, the PC (which had pulled that) set it to playing a few
// seconds later by the real clock, and the cloud judged the PC's edit older because the PC's clock said so. The PC's edit was reverted.

async function cloudSignIn(request: any, email: string, password = DEFAULT_PASSWORD): Promise<Api> {
  const res = await request.post(`${CLOUD_URL}/auth/login`, { data: { email, password } });
  expect(res.status(), await res.text()).toBe(200);
  return new Api(request, CLOUD_URL, (await res.json()).Data.accessToken);
}

const syncNow = async (api: Api) => json(await api.post("/sync/now"));
const gameByTitle = async (api: Api, title: string) => ((await json(await api.get("/game"))).Data as any[]).find((g) => g.title === title);
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

for (const pc of [
  { label: "10 s behind", url: PC_BEHIND_URL, offset: -SKEW_MS },
  { label: "10 s ahead", url: PC_AHEAD_URL, offset: SKEW_MS },
]) {
  test.describe(`A PC whose clock is ${pc.label}`, () => {
    let user: RegisteredUser;
    let api: Api;

    test.beforeEach(async ({ request }) => {
      user = await registerUser(request, pc.url);
      api = new Api(request, pc.url, user.accessToken);
    });

    test("its clock really is off (the test setup works) @positive", async () => {
      // A game added here is stamped by this PC's clock; the cloud, which has the right time, stamps what it receives.
      const before = Date.now();
      const celeste = await api.addGame(byName("Celeste"));
      const stamped = Date.parse((await gameByTitle(api, "Celeste")).updatedAt);
      const after = Date.now();
      expect(celeste.title).toBe("Celeste");
      expect(stamped).toBeGreaterThan(before + pc.offset - 5000);
      expect(stamped).toBeLessThan(after + pc.offset + 5000);
    });

    test("changes made on the phone reach the PC, and the PC's later change reaches the phone (it is not reverted) @positive", async ({ request }) => {
      const celeste = await api.addGame(byName("Celeste"));
      expect(await syncNow(api)).toMatchObject({ linked: true, lastError: null });
      const phone = await cloudSignIn(request, user.email);

      await phone.patch(`/game/${celeste._id}`, { progressStatus: "completed" });
      await syncNow(api);
      expect((await gameByTitle(api, "Celeste")).progressStatus).toBe("completed");

      await pause(500);
      await api.patch(`/game/${celeste._id}`, { progressStatus: "playing" });
      await syncNow(api);
      expect((await gameByTitle(phone, "Celeste")).progressStatus).toBe("playing");
      expect((await gameByTitle(api, "Celeste")).progressStatus).toBe("playing");
    });

    test("an edit made on the PC and then, a moment later, on the phone: the phone's later edit wins @positive", async ({ request }) => {
      const celeste = await api.addGame(byName("Celeste"));
      await syncNow(api);
      const phone = await cloudSignIn(request, user.email);

      await api.patch(`/game/${celeste._id}`, { progressStatus: "paused" }); // earlier, not synced yet
      await pause(500);
      await phone.patch(`/game/${celeste._id}`, { progressStatus: "completed" }); // later
      await syncNow(api);
      expect((await gameByTitle(api, "Celeste")).progressStatus).toBe("completed");
      expect((await gameByTitle(phone, "Celeste")).progressStatus).toBe("completed");
    });

    test("a delete on the PC after the phone's edit removes the game, and one before it does not @positive", async ({ request }) => {
      const hades = await api.addGame(byName("Hades"));
      const celeste = await api.addGame(byName("Celeste"));
      await syncNow(api);
      const phone = await cloudSignIn(request, user.email);

      // The phone edits Hades, then the PC deletes it (later): gone everywhere.
      await phone.patch(`/game/${hades._id}`, { progressStatus: "completed" });
      await syncNow(api);
      await pause(500);
      await api.delete(`/game/${hades._id}`);
      // The PC deletes Celeste, then the phone edits it (later): the edit keeps it.
      await api.delete(`/game/${celeste._id}`);
      await pause(500);
      await phone.patch(`/game/${celeste._id}`, { progressStatus: "playing" });
      await syncNow(api);

      expect(await gameByTitle(phone, "Hades")).toBeUndefined();
      expect(await gameByTitle(api, "Hades")).toBeUndefined();
      expect((await gameByTitle(phone, "Celeste"))?.progressStatus).toBe("playing");
      expect((await gameByTitle(api, "Celeste"))?.progressStatus).toBe("playing");
    });
  });
}
