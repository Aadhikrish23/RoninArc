import { test, expect } from "../../fixtures/test";
import { Api, DEFAULT_PASSWORD, json } from "../../helpers/api";
import { byName } from "../../fixtures/catalog.mjs";
import { LOCAL_CLOUD_URL } from "../../env";
import { emulateDesktop, open } from "../../helpers/ui";

// The open PC window follows what the PC's background sync brings in: a change made "on the phone" (the suite's own cloud, called
// directly as the mobile app does) shows up in the lists and pages that are already open, with no reload. Only the suite's own local
// cloud is used here, never E2E_CLOUD_URL.

async function phoneOf(request: any, email: string): Promise<Api> {
  const res = await request.post(`${LOCAL_CLOUD_URL}/auth/login`, { data: { email, password: DEFAULT_PASSWORD } });
  expect(res.status(), await res.text()).toBe(200);
  return new Api(request, LOCAL_CLOUD_URL, (await res.json()).Data.accessToken);
}

const section = (page: any, title: string) =>
  page.locator("div").filter({ has: page.getByRole("heading", { name: title, exact: true }) }).last();
const panel = (page: any, name: string) => page.getByRole("region", { name });
const syncNow = async (api: Api) => json(await api.post("/sync/now"));

/** Opens a page and waits for the window's first look at the change counter (what it compares later answers with). */
async function openAndWatch(page: any, path: string) {
  const first = page.waitForResponse((r: any) => r.url().includes("/sync/changes") && r.ok());
  await open(page, path);
  await first;
}

/** A page that runs on after the test body must not have thrown. */
function pageErrors(page: any): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e: Error) => errors.push(e.message));
  return errors;
}

test.describe("The open window follows what a sync brings in", () => {
  test("the library shows a status changed and a game added on the phone, without a reload @positive", async ({ authedPage: page, api, user, request }) => {
    const celeste = await api.addGame(byName("Celeste"));
    await api.addGame(byName("Hades"));
    await syncNow(api);
    const phone = await phoneOf(request, user.email);

    await openAndWatch(page, "/library");
    await expect(section(page, "Recently added").getByText("Celeste")).toBeVisible();
    await page.evaluate(() => ((window as any).__sameDocument = true));

    await phone.patch(`/game/${celeste._id}`, { progressStatus: "completed" });
    await phone.addGame(byName("Hollow Knight"));
    await syncNow(api); // the PC's background round, now
    await expect(section(page, "Completed games").getByText("Celeste")).toBeVisible({ timeout: 10_000 });
    await expect(section(page, "Recently added").getByText("Hollow Knight")).toBeVisible({ timeout: 10_000 });
    expect(await page.evaluate(() => (window as any).__sameDocument)).toBe(true);
  });

  test("a game deleted on the phone leaves the open library @positive", async ({ authedPage: page, api, user, request }) => {
    const celeste = await api.addGame(byName("Celeste"));
    await api.addGame(byName("Hades"));
    await syncNow(api);
    const phone = await phoneOf(request, user.email);
    await openAndWatch(page, "/library");
    await expect(section(page, "Recently added").getByText("Celeste")).toBeVisible();

    await phone.delete(`/game/${celeste._id}`);
    await syncNow(api);
    await expect(section(page, "Recently added").getByText("Celeste")).toHaveCount(0, { timeout: 10_000 });
    await expect(section(page, "Recently added").getByText("Hades")).toBeVisible();
  });

  test("an open game page follows the phone: status, a note, a review, and then the game being deleted @positive", async ({ authedPage: page, api, user, request }) => {
    const errors = pageErrors(page);
    const hades = await api.addGame(byName("Hades"));
    await syncNow(api);
    const phone = await phoneOf(request, user.email);
    await openAndWatch(page, `/library/game/${hades._id}`);
    await expect(page.getByRole("heading", { name: "Hades", level: 1 })).toBeVisible();
    await expect(page.getByText("No notes yet.")).toBeVisible();

    // Half-typed text in the note box is not lost when the page reloads its data.
    const draft = page.getByRole("textbox", { name: "New note" });
    await draft.fill("typing on the PC");

    await phone.patch(`/game/${hades._id}`, { progressStatus: "playing" });
    await phone.post(`/notes/${hades._id}`, { content: "beat Meg first" });
    await phone.put(`/review/${hades._id}`, { rating: 9, reviewText: "so good" });
    await syncNow(api);
    await expect(page.getByRole("button", { name: "Playing" })).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText("beat Meg first")).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText("9/10", { exact: true })).toBeVisible({ timeout: 10_000 });
    await expect(draft).toHaveValue("typing on the PC");

    await phone.delete(`/game/${hades._id}`);
    await syncNow(api);
    await expect(page.getByText("Game not found")).toBeVisible({ timeout: 10_000 });
    expect(errors).toEqual([]);
  });

  test("an open collection, the collections on the library page and the dashboard follow the phone @positive", async ({ authedPage: page, api, user, request }) => {
    const hades = await api.addGame(byName("Hades"));
    const celeste = await api.addGame(byName("Celeste"));
    const mine = await api.createCollection("Roguelikes");
    await api.post(`/collection/${mine._id}/games`, { gameId: hades._id });
    await syncNow(api);
    const phone = await phoneOf(request, user.email);

    // The collection's page: a game added on the phone appears, then the collection is deleted there.
    await openAndWatch(page, `/collections/${mine._id}`);
    await expect(page.getByRole("heading", { name: "Roguelikes" }).first()).toBeVisible();
    await expect(page.getByText("Celeste")).toHaveCount(0);
    await phone.post(`/collection/${mine._id}/games`, { gameId: celeste._id });
    await syncNow(api);
    await expect(page.getByText("Celeste").first()).toBeVisible({ timeout: 10_000 });

    // The library page: a collection made on the phone.
    await open(page, "/library");
    await expect(section(page, "Recently added").getByText("Celeste")).toBeVisible();
    await phone.createCollection("Cozy");
    await syncNow(api);
    await expect(page.getByRole("heading", { name: "Cozy" })).toBeVisible({ timeout: 10_000 });

    // The dashboard: a game moved to Playing on the phone.
    await open(page, "/dashboard");
    await expect(panel(page, "Pick up where you left off")).toContainText("Nothing in progress.");
    await phone.patch(`/game/${hades._id}`, { progressStatus: "playing" });
    await syncNow(api);
    await expect(panel(page, "Pick up where you left off").getByRole("article", { name: "Hades" })).toBeVisible({ timeout: 10_000 });

    // Back on the collection, then it is deleted on the phone.
    await open(page, `/collections/${mine._id}`);
    await expect(page.getByRole("heading", { name: "Roguelikes" }).first()).toBeVisible();
    await phone.delete(`/collection/${mine._id}`);
    await syncNow(api);
    await expect(page.getByText("Collection not found.")).toBeVisible({ timeout: 10_000 });
  });

  test("in the desktop app, coming back to the window starts a sync by itself and shows the phone's change @positive", async ({ authedPage: page, api, user, request }) => {
    test.setTimeout(90_000);
    const celeste = await api.addGame(byName("Celeste"));
    await syncNow(api);
    const phone = await phoneOf(request, user.email);
    await emulateDesktop(page);
    await openAndWatch(page, "/library");
    await expect(section(page, "Recently added").getByText("Celeste")).toBeVisible();

    // The PC's own round after the add above (4 s later) has run, and 15 s have passed since: it may ask for another.
    await page.waitForTimeout(21_000);
    await phone.patch(`/game/${celeste._id}`, { progressStatus: "completed" });
    let started = false;
    for (let attempt = 0; attempt < 2 && !started; attempt++) {
      if (attempt > 0) await page.waitForTimeout(16_000); // the minute's own round came just before: wait out its 15 s
      const soon = page.waitForResponse((r: any) => r.url().endsWith("/sync/soon"));
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      started = (await (await soon).json()).started;
    }
    expect(started, "the window's focus started a round").toBe(true);
    // No /sync/now here: the focus round brought it.
    await expect(section(page, "Completed games").getByText("Celeste")).toBeVisible({ timeout: 10_000 });
  });

  test("an account that links while the window is open: what its first sync brought in is announced, not taken as the baseline @positive", async ({ authedPage: page, api }) => {
    await api.addGame(byName("Celeste"));
    let answer: Record<string, unknown> = { available: true, linked: false, seq: 0, at: null };
    await page.route("**/sync/changes", (route) => route.fulfill({ json: answer }));
    await open(page, "/library");
    await expect(section(page, "Recently added").getByText("Celeste")).toBeVisible();
    // The account links, and its first round pulls a library down (the counter is already 3 by the next look).
    answer = { available: true, linked: true, seq: 3, at: new Date().toISOString() };
    const reloaded = page.waitForRequest((r: any) => r.method() === "GET" && /\/game\/?$/.test(new URL(r.url()).pathname));
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await reloaded;
  });

  test("nothing is polled for an account that does not sync with a cloud @negative", async ({ authedPage: page, api }) => {
    await api.addGame(byName("Celeste"));
    // This PC's answer says it is not linked (as for an account that has not been linked yet).
    await page.route("**/sync/changes", (route) => route.fulfill({ json: { available: true, linked: false, seq: 0, at: null } }));
    let asked = 0;
    page.on("request", (r: any) => r.url().includes("/sync/changes") && asked++);
    await open(page, "/library");
    await expect(section(page, "Recently added").getByText("Celeste")).toBeVisible();
    await page.waitForTimeout(1_500);
    const atStart = asked;
    expect(atStart).toBeGreaterThanOrEqual(1);
    await page.waitForTimeout(8_000);
    expect(asked, "no five-second polling: only the slow re-check").toBe(atStart);

    // A build with no cloud: asked at the start (the window opening and gaining focus), never again.
    const noCloud = await page.context().newPage();
    await noCloud.route("**/sync/changes", (route) => route.fulfill({ json: { available: false, linked: false, seq: 0, at: null } }));
    let askedNoCloud = 0;
    noCloud.on("request", (r: any) => r.url().includes("/sync/changes") && askedNoCloud++);
    await noCloud.goto("/#/library");
    await noCloud.waitForTimeout(1_500);
    const atStartNoCloud = askedNoCloud;
    expect(atStartNoCloud).toBeGreaterThanOrEqual(1);
    await noCloud.waitForTimeout(8_000);
    expect(askedNoCloud, "asked at the start, never again").toBe(atStartNoCloud);
    await noCloud.close();
  });
});
