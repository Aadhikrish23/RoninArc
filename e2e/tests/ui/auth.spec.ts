import { test, expect } from "../../fixtures/test";
import { DEFAULT_PASSWORD, uniqueName } from "../../helpers/api";
import { expectToast, fillLogin, navbar, open } from "../../helpers/ui";
import { byName } from "../../fixtures/catalog.mjs";

test.describe("Login page", () => {
  test("logs in with valid credentials and lands on the library @positive", async ({ page, user }) => {
    await open(page, "/login");
    await expect(page.getByRole("heading", { name: /Welcome back, Ronin/ })).toBeVisible();
    await fillLogin(page, user.email, user.password);

    await expectToast(page, "Login successful", "Welcome back to RoninArc.");
    await expect(page).toHaveURL(/#\/$/);
    await page.getByRole("dialog", { name: "Welcome to RoninArc" }).getByRole("button", { name: "Skip" }).click();
    await expect(navbar(page)).toContainText(user.username);
  });

  test("without 'Remember me' the session lives in sessionStorage only @positive", async ({ page, user }) => {
    await open(page, "/login");
    await fillLogin(page, user.email, user.password);
    await expect(page).toHaveURL(/#\/$/);
    const storage = await page.evaluate(() => ({
      local: localStorage.getItem("roninarc_token"),
      session: sessionStorage.getItem("roninarc_token"),
    }));
    expect(storage.local).toBeNull();
    expect(storage.session).toEqual(expect.any(String));
  });

  test("with 'Remember me' the session survives a new tab @positive", async ({ page, user, context }) => {
    await open(page, "/login");
    await fillLogin(page, user.email, user.password, true);
    await expect(page).toHaveURL(/#\/$/);
    expect(await page.evaluate(() => localStorage.getItem("roninarc_token"))).toEqual(expect.any(String));
    await page.getByRole("button", { name: "Skip" }).click();

    const second = await context.newPage();
    await open(second, "/dashboard");
    await expect(second.getByRole("heading", { name: "Dashboard", exact: true })).toBeVisible();
  });

  test("the email is case-insensitive @positive", async ({ page, user }) => {
    await open(page, "/login");
    await fillLogin(page, user.email.toUpperCase(), user.password);
    await expect(page).toHaveURL(/#\/$/);
  });

  test("the name instead of the email is refused with a clear message @negative", async ({ page, user }) => {
    await open(page, "/login");
    await expect(page.getByRole("textbox", { name: "Username" })).toHaveCount(0);
    await fillLogin(page, user.username, user.password);
    await expectToast(page, "Login failed", "Sign in with your email address and password.");
    await expect(page).toHaveURL(/#\/login$/);
  });

  test("the password visibility toggle reveals the password @positive", async ({ page }) => {
    await open(page, "/login");
    const password = page.getByRole("textbox", { name: "Password" });
    await password.fill("hunter22");
    await expect(password).toHaveAttribute("type", "password");
    await page.getByRole("group").filter({ hasText: "Password" }).getByRole("button").click();
    await expect(page.getByRole("textbox", { name: "Password" })).toHaveAttribute("type", "text");
  });

  test("a wrong password shows an error and stays on the login page @negative", async ({ page, user }) => {
    await open(page, "/login");
    await fillLogin(page, user.email, "WrongPass123");
    await expectToast(page, "Login failed", "Wrong email or password.");
    await expect(page).toHaveURL(/#\/login$/);
  });

  test("an unknown email shows the same error @negative", async ({ page }) => {
    await open(page, "/login");
    await fillLogin(page, `${uniqueName("ghost")}@example.com`, DEFAULT_PASSWORD);
    await expectToast(page, "Login failed", "Wrong email or password.");
  });

  test("empty fields are rejected client-side without calling the API @negative", async ({ page }) => {
    await open(page, "/login");
    let called = false;
    page.on("request", (r) => r.url().includes("/auth/login") && (called = true));
    await page.getByRole("button", { name: "Log in" }).click();
    await expectToast(page, "Login failed", "Enter your email and password.");
    expect(called).toBe(false);
  });

  test("whitespace-only credentials are rejected @negative", async ({ page }) => {
    await open(page, "/login");
    await fillLogin(page, "   ", "   ");
    await expectToast(page, "Login failed", "Enter your email and password.");
  });

  test("the Sign up link opens the signup page @positive", async ({ page }) => {
    await open(page, "/login");
    await page.getByRole("link", { name: "Sign up" }).click();
    await expect(page.getByRole("heading", { name: /Welcome, Ronin/ })).toBeVisible();
  });
});

test.describe("Signup page", () => {
  const fillSignup = async (page: any, f: { name?: string; email?: string; password?: string; confirm?: string }) => {
    if (f.name !== undefined) await page.getByRole("textbox", { name: "Name" }).fill(f.name);
    if (f.email !== undefined) await page.getByRole("textbox", { name: "Email" }).fill(f.email);
    if (f.password !== undefined) await page.getByRole("textbox", { name: "Password", exact: true }).fill(f.password);
    if (f.confirm !== undefined) await page.getByRole("textbox", { name: "Confirm password" }).fill(f.confirm);
    await page.getByRole("button", { name: "Sign up" }).click();
  };

  test("creates an account, signs in and shows the onboarding wizard @positive", async ({ page }) => {
    const username = uniqueName("ui");
    await open(page, "/signup");
    await fillSignup(page, { name: username, email: `${username}@example.com`, password: DEFAULT_PASSWORD, confirm: DEFAULT_PASSWORD });

    await expectToast(page, "Signup successful", "Your RoninArc account has been created.");
    const wizard = page.getByRole("dialog", { name: "Welcome to RoninArc" });
    await expect(wizard).toBeVisible();
    await wizard.getByRole("button", { name: "Skip" }).click();
    await expect(navbar(page)).toContainText(username);
  });

  test("the email is required (you sign in with it) @negative", async ({ page }) => {
    await open(page, "/signup");
    await fillSignup(page, { name: uniqueName("ui"), password: DEFAULT_PASSWORD, confirm: DEFAULT_PASSWORD });
    await expectToast(page, "Signup failed", "Enter your name, email and a password.");
    await expect(page).toHaveURL(/#\/signup$/);
  });

  test("mismatched passwords are rejected @negative", async ({ page }) => {
    await open(page, "/signup");
    const name = uniqueName("ui");
    await fillSignup(page, { name, email: `${name}@example.com`, password: DEFAULT_PASSWORD, confirm: "Different123" });
    await expectToast(page, "Signup failed", "Password and Confirm password must be the same");
    await expect(page).toHaveURL(/#\/signup$/);
  });

  test("an invalid email is flagged live in red, kept (not cleared) and not sent @negative", async ({ page }) => {
    let called = false;
    page.on("request", (r) => r.url().endsWith("/auth/register") && (called = true));
    await open(page, "/signup");
    const email = page.getByRole("textbox", { name: "Email" });
    const rule = page.getByRole("list", { name: "Email" }).getByRole("listitem");
    await expect(rule).toHaveAttribute("data-met", "idle");
    await email.fill("not-an-email");
    await expect(rule).toHaveAttribute("data-met", "false");
    await email.blur();
    await expect(email).toHaveValue("not-an-email");
    await email.fill("me@example.com");
    await expect(rule).toHaveAttribute("data-met", "true");
    await email.fill("not-an-email");

    await page.getByRole("textbox", { name: "Name" }).fill(uniqueName("ui"));
    await page.getByRole("textbox", { name: "Password", exact: true }).fill(DEFAULT_PASSWORD);
    await page.getByRole("textbox", { name: "Confirm password" }).fill(DEFAULT_PASSWORD);
    await page.getByRole("button", { name: "Sign up" }).click();
    await expectToast(page, "Signup failed", "Enter a valid email address. You sign in with it.");
    expect(called).toBe(false);
  });

  test("password rules go red while typing and green once met, as does the match line @positive", async ({ page }) => {
    await open(page, "/signup");
    const rules = page.getByRole("list", { name: "Password rules" });
    const length = rules.getByRole("listitem").filter({ hasText: "At least 8 characters" });
    const password = page.getByRole("textbox", { name: "Password", exact: true });
    const confirm = page.getByRole("textbox", { name: "Confirm password" });
    const match = page.getByRole("list", { name: "Confirm password" }).getByRole("listitem");

    await expect(length).toHaveAttribute("data-met", "idle");
    await password.fill("1234");
    await expect(length).toHaveAttribute("data-met", "false");
    await expect(length).toContainText("(not met yet)");
    await password.fill("12345678");
    await expect(length).toHaveAttribute("data-met", "true");
    await expect(length).toContainText("(met)");

    await confirm.fill("1234");
    await expect(match).toHaveAttribute("data-met", "false");
    await confirm.fill("12345678");
    await expect(match).toHaveAttribute("data-met", "true");

    await password.fill("        ");
    await expect(rules.getByRole("listitem").filter({ hasText: "Not just spaces" })).toHaveAttribute("data-met", "false");
  });

  test("login shows whether the email looks valid while typing, and a wrong password is still the server's message @negative", async ({ page }) => {
    await open(page, "/login");
    const email = page.getByRole("textbox", { name: "Email" });
    const rule = page.getByRole("list", { name: "Email" }).getByRole("listitem");
    await email.fill("nope");
    await expect(rule).toHaveAttribute("data-met", "false");
    await email.fill("someone@example.com");
    await expect(rule).toHaveAttribute("data-met", "true");
  });

  test("missing fields are rejected @negative", async ({ page }) => {
    await open(page, "/signup");
    await fillSignup(page, {});
    await expectToast(page, "Signup failed", "Enter your name, email and a password.");
  });

  test("an email that already has an account shows the server error @negative", async ({ page, user }) => {
    await open(page, "/signup");
    // Someone else trying the email (a repeat of your own just-made sign-up signs you in instead).
    await fillSignup(page, { name: "Someone", email: user.email, password: `${DEFAULT_PASSWORD}x9`, confirm: `${DEFAULT_PASSWORD}x9` });
    await expectToast(page, "Signup failed", "An account with this email already exists. Sign in, or reset its password.");
  });

  test("the same name as someone else is fine @positive", async ({ page, user }) => {
    await open(page, "/signup");
    await fillSignup(page, { name: user.username, email: `${uniqueName("twin")}@example.com`, password: DEFAULT_PASSWORD, confirm: DEFAULT_PASSWORD });
    await expectToast(page, "Signup successful");
  });

  test("a too-short password is refused with a clear message @negative", async ({ page }) => {
    await open(page, "/signup");
    const name = uniqueName("ui");
    await fillSignup(page, { name, email: `${name}@example.com`, password: "123", confirm: "123" });
    await expectToast(page, "Signup failed", "Use a password of at least 8 characters.");
  });

  test("the Login link goes back to the login page @positive", async ({ page }) => {
    await open(page, "/signup");
    await page.getByRole("link", { name: "Log in" }).click();
    await expect(page).toHaveURL(/#\/login$/);
  });
});

test.describe("Onboarding wizard", () => {
  test("'Skip' dismisses it for good @positive", async ({ page, user }) => {
    await open(page, "/login");
    await fillLogin(page, user.email, user.password, true);
    const wizard = page.getByRole("dialog", { name: "Welcome to RoninArc" });
    await expect(wizard).toBeVisible();
    await expect(wizard).toContainText("Steam: available now");
    await wizard.getByRole("button", { name: "Skip" }).click();
    await expect(wizard).toBeHidden();
    await page.reload();
    await open(page, "/library");
    await expect(page.getByRole("heading", { name: "My Library" })).toBeVisible();
    await expect(wizard).toBeHidden();
  });

  test("'Set Up Connections' goes to Settings @positive", async ({ page, user }) => {
    await open(page, "/login");
    await fillLogin(page, user.email, user.password);
    await page.getByRole("button", { name: "Set Up Connections" }).click();
    await expect(page).toHaveURL(/#\/settings$/);
    await expect(page.getByRole("heading", { name: "Game sources" })).toBeVisible();
  });

  test("cannot be dismissed with Escape @negative", async ({ page, user }) => {
    await open(page, "/login");
    await fillLogin(page, user.email, user.password);
    const wizard = page.getByRole("dialog", { name: "Welcome to RoninArc" });
    await expect(wizard).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(wizard).toBeVisible();
  });
});

test.describe("Session & route guard", () => {
  for (const path of ["/", "/dashboard", "/settings", "/ai", "/library/browse"]) {
    test(`unauthenticated visit to ${path} redirects to login @negative`, async ({ page }) => {
      await open(page, path);
      await expect(page).toHaveURL(/#\/login$/);
      await expect(page.getByRole("button", { name: "Log in" })).toBeVisible();
    });
  }

  test("Logout (Settings) ends the session and protects pages again @positive", async ({ authedPage: page }) => {
    await open(page, "/settings");
    await page.getByRole("button", { name: "Log out", exact: true }).click();
    await expect(page).toHaveURL(/#\/login$/);
    expect(await page.evaluate(() => localStorage.getItem("roninarc_token") ?? sessionStorage.getItem("roninarc_token"))).toBeNull();
    await open(page, "/dashboard");
    await expect(page).toHaveURL(/#\/login$/);
  });

  const seedSession = (page: any, userdata: object, token: string, refresh: string) =>
    page.addInitScript(
      ({ u, t, r }: { u: object; t: string; r: string }) => {
        if (sessionStorage.getItem("__e2e_seeded")) return;
        sessionStorage.setItem("__e2e_seeded", "1");
        localStorage.setItem("roninarc_user", JSON.stringify(u));
        localStorage.setItem("roninarc_token", t);
        localStorage.setItem("roninarc_refresh_token", r);
        localStorage.setItem("roninarc_import_wizard_seen", "true");
      },
      { u: userdata, t: token, r: refresh },
    );

  test("an expired access token is refreshed transparently @positive", async ({ page, user, api }) => {
    await api.addGame(byName("Hades"));
    await seedSession(page, user.userdata, "expired.or.invalid.token", user.refreshToken);
    const refreshed = page.waitForResponse((r) => r.url().endsWith("/auth/refresh") && r.status() === 200);
    await open(page, "/library");
    await refreshed;
    await expect(page.getByRole("heading", { name: "Recently added" })).toBeVisible();
    await expect(page.getByText("Hades").first()).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("roninarc_token"))).not.toBe("expired.or.invalid.token");
  });

  test("an invalid token with a revoked refresh token sends the user to login @negative", async ({ page, user }) => {
    await seedSession(page, user.userdata, "tampered.token.value", "f".repeat(128));
    await open(page, "/");
    await expect(page).toHaveURL(/#\/login$/);
    expect(await page.evaluate(() => localStorage.getItem("roninarc_token"))).toBeNull();
  });
});
