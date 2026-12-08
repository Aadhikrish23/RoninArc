import { test, expect } from "../../fixtures/test";
import { json } from "../../helpers/api";
import { byName } from "../../fixtures/catalog.mjs";
import { assistant, assistantButton, emulateDesktop, expectToast, navbar, open } from "../../helpers/ui";

const panel = (page: any, name: string) => page.getByRole("region", { name });

test.describe("Dashboard", () => {
  test("shows what you're playing, backlog progress @positive", async ({ authedPage: page, api }) => {
    const hades = await api.addGame(byName("Hades"));
    await api.patch(`/game/${hades._id}`, { progressStatus: "playing" });
    const celeste = await api.addGame(byName("Celeste"));
    await api.patch(`/game/${celeste._id}`, { progressStatus: "completed" });
    await api.addGame(byName("Hitman"), { progressStatus: "plan" });
    await open(page, "/dashboard");
    await expect(page.getByRole("heading", { name: "Dashboard", exact: true })).toBeVisible();

    const pickUp = panel(page, "Pick up where you left off");
    await expect(pickUp.getByRole("article", { name: "Hades" })).toContainText("In progress · no play sessions recorded yet");

    const backlog = panel(page, "Backlog progress");
    // Hitman (planned) is the backlog; Hades is being played right now, Celeste is finished.
    await expect(backlog).toContainText("1 game in your backlog");
    await expect(backlog).toContainText("1 of 3 finished");
    await expect(backlog).toContainText("1 finished this year");
    await expect(backlog).toContainText("Hitman");
    await expect(backlog).not.toContainText("No status");

    await expect(panel(page, "Recent activity")).toHaveCount(0);

    await pickUp.getByRole("article", { name: "Hades" }).click();
    await expect(page).toHaveURL(new RegExp(`#/library/game/${byName("Hades").id}$`));
  });

  test("a new user gets empty states, and the web build explains where playtime comes from @negative", async ({ authedPage: page }) => {
    await open(page, "/dashboard");
    await expect(panel(page, "Pick up where you left off")).toContainText("Nothing in progress.");
    await expect(panel(page, "Playtime")).toContainText("Playtime is tracked when you launch games from the RoninArc desktop app.");
    // An empty account gets one line, not "0 games ... 0 of 0 finished" over a grid of zeros.
    await expect(panel(page, "Backlog progress")).toContainText("Nothing in your backlog yet.");
    await expect(panel(page, "Backlog progress")).not.toContainText("0 of 0");
  });

  test("a failing overview shows an error with a retry @negative", async ({ authedPage: page }) => {
    let fail = true;
    await page.route("**/dashboard/overview", (route) =>
      fail ? route.fulfill({ status: 500, json: { Status: "Fail", error: "Internal Server Error" } }) : route.continue(),
    );
    await open(page, "/dashboard");
    await expect(page.getByRole("alert")).toContainText("Couldn't load your dashboard.");
    fail = false;
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(page.getByRole("region", { name: "Playtime" })).toBeVisible();
  });
});

test.describe("Navigation", () => {
  test("navbar buttons route to each page @positive", async ({ authedPage: page }) => {
    await open(page, "/library");
    for (const [name, url] of [["Dashboard", /#\/dashboard$/], ["Home", /#\/$/], ["Library", /#\/library$/]] as const) {
      await navbar(page).getByRole("button", { name, exact: true }).click();
      await expect(page).toHaveURL(url);
    }
    // Settings and Log out live under the profile menu.
    await navbar(page).getByRole("button", { name: "Account menu" }).click();
    await page.getByRole("menuitem", { name: "Settings" }).click();
    await expect(page).toHaveURL(/#\/settings$/);
  });

  test("the profile menu switches the theme and edits the name @positive", async ({ authedPage: page }) => {
    await open(page, "/library");
    await navbar(page).getByRole("button", { name: "Account menu" }).click();
    await page.getByRole("button", { name: "Light" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await page.getByRole("menuitem", { name: "Edit name" }).click();
    await page.getByRole("textbox", { name: "Name" }).fill("Ronin Tester");
    await page.getByRole("button", { name: "Save" }).click();
    await expectToast(page, "Name updated");
    await expect(navbar(page).getByRole("button", { name: "Account menu" })).toContainText("Ronin Tester");
  });

  test("an unknown route shows the 404 page @negative", async ({ authedPage: page }) => {
    await open(page, "/no/such/page");
    await expect(page.getByRole("heading", { name: "404" })).toBeVisible();
  });
});

test.describe("Settings", () => {
  test("switches the theme and keeps it after reload @positive", async ({ authedPage: page }) => {
    await open(page, "/settings");
    const theme = page.getByRole("group", { name: "Theme" });
    const pick = (await theme.getByRole("button", { name: "Dark" }).getAttribute("aria-pressed")) === "true" ? "Light" : "Dark";
    await theme.getByRole("button", { name: pick }).click();
    await expect(theme.getByRole("button", { name: pick })).toHaveAttribute("aria-pressed", "true");
    await page.reload();
    await expect(page.getByRole("group", { name: "Theme" }).getByRole("button", { name: pick })).toHaveAttribute("aria-pressed", "true");
  });

  test("About has no update or problem-report controls, in the browser or the desktop app @negative", async ({ authedPage: page }) => {
    await open(page, "/settings");
    await expect(page.getByText("Game data from")).toBeVisible();
    await expect(page.getByRole("button", { name: "Check for updates" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Create problem report" })).toHaveCount(0);
  });

  test("in the desktop app, About shows the version and still no update button @positive", async ({ authedPage: page }) => {
    await page.addInitScript(() => {
      (window as any).electronAPI = {
        getAppInfo: async () => ({ version: "1.0.0", packaged: true }),
        getUpdateStatus: async () => ({ state: "up-to-date", current: "1.0.0", required: false }),
      };
    });
    await open(page, "/settings");
    await expect(page.getByText("RoninArc 1.0.0", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Check for updates" })).toHaveCount(0);
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
  });

  test("a newer version blocks the app with a pop-up that can't be closed, then restarts into it @positive", async ({ authedPage: page }) => {
    await page.addInitScript(() => {
      const w = window as any;
      w.__calls = [];
      w.__status = { state: "downloading", current: "1.0.0", version: "1.0.1", percent: 40, required: true };
      w.electronAPI = {
        getAppInfo: async () => ({ version: "1.0.0", packaged: true }),
        getUpdateStatus: async () => w.__status,
        checkForUpdates: async () => w.__status,
        installUpdate: async () => (w.__calls.push("install"), true),
      };
    });
    await open(page, "/settings");
    const gate = page.getByRole("alertdialog", { name: "Update required" });
    await expect(gate).toContainText("RoninArc 1.0.1 is available");
    await expect(gate).toContainText("40%");
    await expect(gate.getByRole("button")).toHaveCount(0);
    // It can't be dismissed: Escape and clicking outside do nothing, and the page behind is covered.
    await page.keyboard.press("Escape");
    await page.mouse.click(5, 5);
    await expect(gate).toBeVisible();
    await page.evaluate(() => ((window as any).__status = { state: "ready", current: "1.0.0", version: "1.0.1", required: true }));
    await expect(gate).toContainText("is ready");
    await gate.getByRole("button", { name: "Restart and update" }).click();
    await expect.poll(() => page.evaluate(() => (window as any).__calls)).toEqual(["install"]);
  });

  test("a failed update download keeps the pop-up and offers Try again; offline with no update shows nothing @negative", async ({ authedPage: page }) => {
    await page.addInitScript(() => {
      const w = window as any;
      w.__calls = [];
      w.electronAPI = {
        getAppInfo: async () => ({ version: "1.0.0", packaged: true }),
        getUpdateStatus: async () => ({ state: "error", current: "1.0.0", version: "1.0.1", required: true, message: "net::ERR_INTERNET_DISCONNECTED" }),
        checkForUpdates: async () => (w.__calls.push("retry"), { state: "downloading", current: "1.0.0", version: "1.0.1", required: true }),
      };
    });
    await open(page, "/settings");
    const gate = page.getByRole("alertdialog", { name: "Update required" });
    await expect(gate).toContainText("couldn't be downloaded");
    await gate.getByRole("button", { name: "Try again" }).click();
    await expect.poll(() => page.evaluate(() => (window as any).__calls)).toEqual(["retry"]);
  });

  test("a failed update check with no known newer version never blocks the app @negative", async ({ authedPage: page }) => {
    await page.addInitScript(() => {
      (window as any).electronAPI = {
        getAppInfo: async () => ({ version: "1.0.0", packaged: true }),
        getUpdateStatus: async () => ({ state: "error", current: "1.0.0", required: false, message: "offline" }),
      };
    });
    await open(page, "/settings");
    await expect(page.getByText("RoninArc 1.0.0", { exact: true })).toBeVisible();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
  });

  test("both providers show as disconnected for a new user @positive", async ({ authedPage: page }) => {
    await open(page, "/settings");
    await expect(page.getByText("Not connected", { exact: true })).toHaveCount(2);
  });

  test("changes the password and signs out @positive", async ({ authedPage: page, anon, user }) => {
    await open(page, "/settings");
    await page.getByRole("button", { name: "Change password" }).click();
    const d = page.getByRole("dialog", { name: "Change password" });
    await d.getByRole("textbox", { name: "Current Password" }).fill(user.password);
    await d.getByRole("textbox", { name: "New Password" }).fill("Another-Pass-77");
    await d.getByRole("textbox", { name: "Confirm password" }).fill("Another-Pass-77");
    await d.getByRole("button", { name: "Change password" }).click();
    await expect(page).toHaveURL(/#\/login$/);
    expect((await anon.post("/auth/login", { email: user.email, password: "Another-Pass-77" })).status()).toBe(200);
  });

  test("mismatched new passwords are refused @negative", async ({ authedPage: page }) => {
    await open(page, "/settings");
    await page.getByRole("button", { name: "Change password" }).click();
    const d = page.getByRole("dialog", { name: "Change password" });
    await d.getByRole("textbox", { name: "Current Password" }).fill("whatever1");
    await d.getByRole("textbox", { name: "New Password" }).fill("Another-Pass-77");
    await d.getByRole("textbox", { name: "Confirm password" }).fill("Different-77");
    await d.getByRole("button", { name: "Change password" }).click();
    await expectToast(page, "Failed", "Passwords do not match");
  });

  test("a wrong current password shows the server error @negative", async ({ authedPage: page }) => {
    await open(page, "/settings");
    await page.getByRole("button", { name: "Change password" }).click();
    const d = page.getByRole("dialog", { name: "Change password" });
    await d.getByRole("textbox", { name: "Current Password" }).fill("wrong-pass-1");
    await d.getByRole("textbox", { name: "New Password" }).fill("Another-Pass-77");
    await d.getByRole("textbox", { name: "Confirm password" }).fill("Another-Pass-77");
    await d.getByRole("button", { name: "Change password" }).click();
    await expectToast(page, "Failed", "Current password incorrect");
  });

  test("logout everywhere returns to login @positive", async ({ authedPage: page }) => {
    await open(page, "/settings");
    await page.getByRole("button", { name: "Log out of all devices" }).click();
    await page.getByRole("dialog", { name: "Log out of all devices" }).getByRole("button", { name: "Log out everywhere" }).click();
    await expect(page).toHaveURL(/#\/login$/);
  });

  test("deleting the account with the wrong password is refused @negative", async ({ authedPage: page, anon, user }) => {
    await open(page, "/settings");
    await page.getByRole("button", { name: "Delete account" }).click();
    const d = page.getByRole("dialog", { name: "Delete account" });
    await d.getByRole("textbox", { name: "Confirm password" }).fill("WrongPass123");
    await d.getByRole("button", { name: "Delete account" }).click();
    await expectToast(page, "Delete failed");
    expect((await anon.post("/auth/login", { email: user.email, password: user.password })).status()).toBe(200);
  });

  test("deletes the account with the right password @positive", async ({ authedPage: page, anon, user }) => {
    await open(page, "/settings");
    await page.getByRole("button", { name: "Delete account" }).click();
    const d = page.getByRole("dialog", { name: "Delete account" });
    await d.getByRole("textbox", { name: "Confirm password" }).fill(user.password);
    await d.getByRole("button", { name: "Delete account" }).click();
    await expect(page).toHaveURL(/#\/login$/);
    expect((await anon.post("/auth/login", { email: user.email, password: user.password })).status()).toBe(401);
  });
});

test.describe("AI assistant (quick-access modal)", () => {
  test("a floating button opens it on every page, and closing keeps the conversation @positive", async ({ authedPage: page }) => {
    for (const path of ["/", "/dashboard", "/settings", "/library/browse"]) {
      await open(page, path);
      await expect(assistantButton(page)).toBeVisible();
    }
    await assistantButton(page).click();
    await assistant(page).getByPlaceholder("Type a message...").fill("hi");
    await page.keyboard.press("Enter");
    await expect(assistant(page).getByText("Hello! I am your RoninArc AI assistant.", { exact: false })).toBeVisible();
    await assistant(page).getByRole("button", { name: "Close assistant" }).click();
    await expect(assistant(page)).toBeHidden();
    await assistantButton(page).click();
    await expect(assistant(page).getByText("Hello! I am your RoninArc AI assistant.", { exact: false })).toBeVisible();
  });

  test("desktop: 'launch <game>' starts it through the app and shows it Running @positive", async ({ authedPage: page, api }) => {
    const g = await api.addGame(byName("Fallout Shelter"), { exePath: "C:\\Games\\FalloutShelter\\FalloutShelter.exe" });
    await emulateDesktop(page);
    await open(page, "/library");
    await assistantButton(page).click();
    await assistant(page).getByPlaceholder("Type a message...").fill("launch fallout shelter");
    await page.keyboard.press("Enter");
    await expect(assistant(page).getByText("Launching Fallout Shelter on your PC.")).toBeVisible();
    await expect.poll(() => page.evaluate(() => (window as any).__launched)).toEqual([{ gameId: g._id, path: "C:\\Games\\FalloutShelter\\FalloutShelter.exe" }]);
    await assistant(page).getByRole("button", { name: "Close assistant" }).click();
    await expect(page.getByRole("button", { name: "Running" }).first()).toBeDisabled();
    // The app (not the server) started the play session, and the exit event ends it.
    expect((await json(await api.get("/play-session/recent"))).Data[0]).toMatchObject({ gameId: { _id: g._id }, endedAt: null });
    await page.evaluate((id) => (window as any).__exitGame(id), g._id);
    await expect(page.getByRole("button", { name: "Launch" }).first()).toBeEnabled();
    await expect.poll(async () => (await json(await api.get("/play-session/recent"))).Data[0].endedAt).not.toBeNull();
  });

  test("desktop: 'launch <game>' without a known executable opens the launch dialog @negative", async ({ authedPage: page, api }) => {
    await api.addGame(byName("Fallout Shelter"));
    await emulateDesktop(page);
    await open(page, "/library");
    await assistantButton(page).click();
    await assistant(page).getByPlaceholder("Type a message...").fill("launch fallout shelter");
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Launch Fallout Shelter" });
    await expect(dialog).toContainText("Choose the executable file for this game.");
    expect(await page.evaluate(() => (window as any).__launched)).toEqual([]);
  });

  test("web: 'launch <game>' explains it needs the desktop app and starts nothing @negative", async ({ authedPage: page, api }) => {
    await api.addGame(byName("Fallout Shelter"), { exePath: "C:\\Games\\FalloutShelter\\FalloutShelter.exe" });
    await open(page, "/library");
    await assistantButton(page).click();
    await assistant(page).getByPlaceholder("Type a message...").fill("launch fallout shelter");
    await page.keyboard.press("Enter");
    await expect(
      assistant(page).getByText("You're using RoninArc in the browser, and launching games needs the RoninArc desktop app, so I can't start Fallout Shelter from here."),
    ).toBeVisible();
    expect((await json(await api.get("/play-session/recent"))).Data).toEqual([]);
  });

  test("the navbar has no AI tab, and old #/ai links open the modal @negative", async ({ authedPage: page }) => {
    await open(page, "/library");
    await expect(navbar(page).getByRole("button", { name: "AI Assistant" })).toHaveCount(0);
    await open(page, "/ai");
    await expect(page).toHaveURL(/#\/$/);
    await expect(assistant(page)).toBeVisible();
  });

  test("greets back even when the model is offline @positive", async ({ authedPage: page }) => {
    await open(page, "/ai");
    await page.getByPlaceholder("Type a message...").fill("hi");
    await page.keyboard.press("Enter");
    await expect(page.getByText("Hello! I am your RoninArc AI assistant.", { exact: false })).toBeVisible();
  });

  test("sends a message and shows the assistant's reply @positive", async ({ authedPage: page, api }) => {
    const g = await api.addGame(byName("Fallout Shelter"));
    await open(page, "/ai");
    await page.getByPlaceholder("Type a message...").fill("rate fallout shelter 9");
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(page.getByText("I've rated Fallout Shelter 9/10.")).toBeVisible();
    expect((await json(await api.get(`/review/${g._id}`))).Data.rating).toBe(9);
  });

  test("Send is disabled for an empty message @negative", async ({ authedPage: page }) => {
    await open(page, "/ai");
    await expect(page.getByRole("button", { name: "Send message" })).toBeDisabled();
    await page.getByPlaceholder("Type a message...").fill("   ");
    await expect(page.getByRole("button", { name: "Send message" })).toBeDisabled();
  });

  test("an offline AI explains itself and offers a retry @negative", async ({ authedPage: page }) => {
    await open(page, "/ai");
    await page.getByPlaceholder("Type a message...").fill("zxqv blorp");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: "Couldn't do that" })).toBeVisible();
    await expect(page.getByText(/The AI assistant is offline right now/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  });

  test("Clear empties the conversation @positive", async ({ authedPage: page, api }) => {
    await api.addGame(byName("Fallout Shelter"));
    await open(page, "/ai");
    await page.getByPlaceholder("Type a message...").fill("rate fallout shelter 9");
    await page.keyboard.press("Enter");
    await expect(page.getByText("rate fallout shelter 9", { exact: true })).toBeVisible();
    // Clearing asks for a second click.
    await page.getByRole("button", { name: "Clear" }).click();
    await expect(page.getByText("rate fallout shelter 9", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Clear chat?" }).click();
    await expect(page.getByRole("heading", { name: "What's the move?" })).toBeVisible();
  });
});
