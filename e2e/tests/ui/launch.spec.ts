import { test, expect } from "../../fixtures/test";
import { json } from "../../helpers/api";
import { byName } from "../../fixtures/catalog.mjs";
import { assistant, assistantButton, emulateDesktop, expectToast, open } from "../../helpers/ui";

const GAME = "Fallout Shelter";
const EXE = "C:\Games\FalloutShelter\FalloutShelter.exe";

const dialog = (page: any) => page.getByRole("dialog", { name: `Launch ${GAME}` });
const launched = (page: any) => page.evaluate(() => (window as any).__launched);
const sessions = async (api: any) => (await json(await api.get("/play-session/recent"))).Data;

test.describe("Launch button", () => {
  test("a game with a working saved path launches at once, with no dialog @positive", async ({ authedPage: page, api }) => {
    const g = await api.addGame(byName(GAME), { exePath: EXE });
    await emulateDesktop(page);
    await open(page, `/library/game/${byName(GAME).id}`);
    await page.getByRole("button", { name: "Launch", exact: true }).click();
    await expect(page.getByRole("button", { name: "Running" })).toBeDisabled();
    await expect(dialog(page)).toHaveCount(0);
    expect(await launched(page)).toEqual([{ gameId: g._id, path: EXE }]);
  });

  test("the first time, with no path yet, it asks once and remembers the answer @positive", async ({ authedPage: page, api }) => {
    const g = await api.addGame(byName(GAME));
    await emulateDesktop(page, { exePath: EXE });
    await open(page, `/library/game/${byName(GAME).id}`);
    await page.getByRole("button", { name: "Set location", exact: true }).click();
    await expect(dialog(page)).toContainText("Choose the executable file for this game.");
    await expect(dialog(page).getByRole("alert")).toHaveCount(0);
    await dialog(page).getByRole("button", { name: "Edit" }).click();
    await expect(dialog(page).getByPlaceholder("No path selected")).toHaveValue(EXE);
    await dialog(page).getByRole("button", { name: "Launch", exact: true }).click();
    await expect.poll(() => launched(page)).toEqual([{ gameId: g._id, path: EXE }]);

    // Later launches don't ask again.
    await page.evaluate((id) => (window as any).__exitGame(id), g._id);
    await expect(page.getByRole("button", { name: "Launch", exact: true })).toBeEnabled();
    await page.getByRole("button", { name: "Launch", exact: true }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect.poll(async () => (await launched(page)).length).toBe(2);
  });

  test("a saved path whose file is gone opens the dialog with a clear message and starts nothing @negative", async ({ authedPage: page, api }) => {
    await api.addGame(byName(GAME), { exePath: EXE });
    await emulateDesktop(page, { missingPaths: [EXE] });
    await open(page, `/library/game/${byName(GAME).id}`);
    await page.getByRole("button", { name: "Locate game", exact: true }).click();
    await expect(dialog(page).getByRole("alert")).toContainText("The path may have changed. Check it and update it.");
    await expect(dialog(page).getByPlaceholder("No path selected")).toHaveValue(EXE);
    expect(await launched(page)).toEqual([]);
    expect(await sessions(api)).toEqual([]);
    await expect(page.getByRole("button", { name: "Running" })).toHaveCount(0);
  });

  test("when the app can't start the game, there is no Launching toast or play session @negative", async ({ authedPage: page, api }) => {
    await api.addGame(byName(GAME), { exePath: EXE });
    await emulateDesktop(page, { launchFails: true });
    await open(page, `/library/game/${byName(GAME).id}`);
    await page.getByRole("button", { name: "Launch", exact: true }).click();
    await expect(dialog(page).getByRole("alert")).toContainText("The path may have changed");
    await expect(page.getByText(`Launching ${GAME}`)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Running" })).toHaveCount(0);
    await expect.poll(async () => (await sessions(api)).filter((s: any) => s.endedAt === null)).toEqual([]);
  });

  test("Change launch path opens the dialog for a game that works, without a warning @positive", async ({ authedPage: page, api }) => {
    await api.addGame(byName(GAME), { exePath: EXE });
    await emulateDesktop(page, { exePath: "D:\Moved\FalloutShelter.exe" });
    await open(page, `/library/game/${byName(GAME).id}`);
    await page.getByRole("button", { name: "Change launch path" }).click();
    await expect(dialog(page)).toBeVisible();
    await expect(dialog(page).getByRole("alert")).toHaveCount(0);
    await expect(dialog(page).getByPlaceholder("No path selected")).toHaveValue(EXE);
    await dialog(page).getByRole("button", { name: "Edit" }).click();
    await expectToast(page, "Launch path updated");
    await expect(dialog(page).getByPlaceholder("No path selected")).toHaveValue("D:\Moved\FalloutShelter.exe");
  });

  test("in the browser there is no Launch button and no Change launch path @negative", async ({ authedPage: page, api }) => {
    await api.addGame(byName(GAME), { exePath: EXE });
    await open(page, `/library/game/${byName(GAME).id}`);
    await expect(page.getByRole("button", { name: "Launch", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Change launch path" })).toHaveCount(0);
  });
});

test.describe("Sessions the app was still watching", () => {
  const savedEnds = (page: any) => page.evaluate(() => (window as any).__savedEnds);
  const openSessions = async (api: any) => (await sessions(api)).filter((s: any) => !s.endedAt);
  async function started(api: any) {
    const g = await api.addGame(byName(GAME), { exePath: EXE });
    await json(await api.post(`/play-session/start/${g._id}`));
    return g;
  }

  test("a game that closed while RoninArc was shut is saved on the next start @positive", async ({ authedPage: page, api }) => {
    const g = await started(api);
    await emulateDesktop(page, { watched: { running: [], ended: [{ gameId: g._id, endedAt: new Date().toISOString() }] } });
    await open(page, `/library/game/${byName(GAME).id}`);
    await expect.poll(() => savedEnds(page)).toEqual([g._id]);
    expect(await openSessions(api)).toEqual([]);
  });

  test("a game still running after a restart shows Running, and End session saves it @positive", async ({ authedPage: page, api }) => {
    const g = await started(api);
    await emulateDesktop(page, { watched: { running: [g._id], ended: [] } });
    await open(page, `/library/game/${byName(GAME).id}`);
    await expect(page.getByRole("button", { name: "Running" })).toBeDisabled();
    await page.getByRole("button", { name: "End session" }).click();
    await expect.poll(() => savedEnds(page)).toEqual([g._id]);
    await expect(page.getByRole("button", { name: "Launch", exact: true })).toBeEnabled();
    await expect(page.getByRole("button", { name: "End session" })).toHaveCount(0);
    expect(await openSessions(api)).toEqual([]);
  });

  test("an end that fails to save is not acknowledged, and the next try saves it @negative", async ({ authedPage: page, api }) => {
    const g = await started(api);
    await emulateDesktop(page);
    let fail = true;
    await page.route("**/play-session/end/**", (route) => (fail ? route.fulfill({ status: 500, body: "{}" }) : route.fallback()));
    await open(page, `/library/game/${byName(GAME).id}`);
    const exit = () => page.evaluate((id) => (window as any).__exitGame(id, new Date().toISOString()), g._id);
    const failed = page.waitForResponse((r) => r.url().includes("/play-session/end/") && r.status() === 500);
    await exit();
    await failed;
    expect(await savedEnds(page)).toEqual([]);
    fail = false;
    await exit();
    await expect.poll(() => savedEnds(page)).toEqual([g._id]);
    expect(await openSessions(api)).toEqual([]);
  });

  test("an end with no open session is dropped @negative", async ({ authedPage: page, api }) => {
    const g = await api.addGame(byName(GAME), { exePath: EXE });
    await emulateDesktop(page, { watched: { running: [], ended: [{ gameId: g._id, endedAt: new Date().toISOString() }] } });
    await open(page, `/library/game/${byName(GAME).id}`);
    await expect.poll(() => savedEnds(page)).toEqual([g._id]);
  });
});

test.describe("Game links in the assistant", () => {
  const reply = { success: true, status: "SUCCESS", message: "For something cozy:\n- **Fez**: cozy\n- Fallout Shelter (PC)\n\n**Status** is not a game.", clientActions: [{ type: "game_link", title: "Fez", id: "22" }] };
  async function ask(page: any) {
    await page.route("**/ai/chat", (route: any) => route.fulfill({ json: reply }));
    await open(page, "/library");
    await assistantButton(page).click();
    await assistant(page).getByPlaceholder("Type a message...").fill("something cozy");
    await assistant(page).getByPlaceholder("Type a message...").press("Enter");
  }

  test("names of games link to their page, owned or not, and the chat closes @positive", async ({ authedPage: page, api }) => {
    await api.addGame(byName(GAME));
    await ask(page);
    await expect(assistant(page).getByRole("link", { name: "Fez" })).toHaveAttribute("href", /\/library\/game\/22$/);
    await expect(assistant(page).getByRole("link")).toHaveCount(2);
    await assistant(page).getByRole("link", { name: GAME }).click();
    await expect(page).toHaveURL(new RegExp(`/library/game/${byName(GAME).id}$`));
    await expect(assistant(page)).toBeHidden();
  });
});

test.describe("Picking a game's folder", () => {
  test("offers the programs found and saves the one you choose @positive", async ({ authedPage: page, api }) => {
    const celeste = byName("Celeste");
    const g = await api.addGame(celeste);
    await emulateDesktop(page);
    await page.addInitScript(() => {
      (window as any).electronAPI.selectGameFolder = async () => ({ best: null, others: ["D:\\Games\\Celeste\\a.exe", "D:\\Games\\Celeste\\b.exe"] });
    });
    await open(page, `/library/game/${celeste.id}`);
    await page.getByRole("button", { name: "Set location" }).click();
    await page.getByRole("button", { name: "Pick the game's folder" }).click();
    await page.getByRole("button", { name: /b\.exe$/ }).click();
    await expect.poll(async () => (await (await api.get(`/game/${g._id}`)).json()).Data.exePath).toBe("D:\\Games\\Celeste\\b.exe");
  });
});
