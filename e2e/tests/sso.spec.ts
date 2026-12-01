import type { Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { accountMenu, apiAsUser, deleteViaApi, expect, signOut, specAdmins, test, uniqueText } from "./helpers";

const admins = specAdmins("e2e-sso-admin");
const cleanup: string[] = [];

test.afterEach(async () => {
  await deleteViaApi(cleanup.splice(0));
});

async function openProvider(page: Page) {
  await page.getByRole("button", { name: "Sign in with Okta" }).click();
  await expect(page.getByRole("heading", { name: "Stub identity provider" })).toBeVisible();
}

async function signInAs(page: Page, email: string, subject: string) {
  await openProvider(page);
  await page.getByRole("textbox", { name: "Email" }).fill(email);
  await page.getByRole("textbox", { name: "Subject" }).fill(subject);
  await page.getByRole("button", { name: "Continue" }).click();
}

test("an assigned provider identity signs in to the existing account until removed", async ({ page }) => {
  const name = uniqueText("e2e-sso");
  const email = `${name.toLowerCase().replace(/[^a-z0-9-]/g, "-")}@adder.local`;
  const subject = randomUUID();
  const password = `E2e-${randomUUID()}`;
  const admin = admins.first;
  const { api } = await apiAsUser(admin.email, admin.password);
  let userPath: string;
  try {
    const response = await api.post("/api/v1/users", { data: { name, email, password } });
    expect(response.status(), await response.text()).toBe(201);
    const { id } = (await response.json()) as { id: number };
    userPath = `/users/${id}`;
    cleanup.push(`/api/v1${userPath}`);
  } finally {
    await api.dispose();
  }

  await admins.login(page, `${userPath}/edit`);
  await page.getByRole("textbox", { name: "OIDC subject" }).fill(subject);
  await page.getByRole("button", { name: "Assign identity" }).click();
  await expect(page.getByText(subject, { exact: true })).toBeVisible();
  await signOut(page);

  await page.goto("/rooms?q=e2e-sso");
  const [response] = await Promise.all([
    page.waitForResponse((response) =>
      response.request().method() === "POST" && new URL(response.url()).pathname === "/api/v1/login/sso/exchange",
    ),
    signInAs(page, email, subject),
  ]);
  expect(response.status()).toBe(200);
  await expect(page).toHaveURL(/\/rooms\?q=e2e-sso$/);
  await expect(page.getByRole("heading", { name: "Rooms", level: 2, exact: true })).toBeVisible();
  await expect(accountMenu(page)).toContainText(name);
  await signOut(page);

  await admins.login(page, `${userPath}/edit`);
  await page.getByRole("button", { name: "Remove identity" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Remove identity" }).click();
  await expect(page.getByRole("textbox", { name: "OIDC subject" })).toBeVisible();
  await signOut(page);
  await signInAs(page, email, subject);
  await expect(page.getByRole("alert")).toContainText(/password/i);

  await page.getByRole("textbox", { name: "Email" }).fill(email);
  await page.getByRole("textbox", { name: "Password" }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Home" })).toBeVisible();
});

test("cancelling provider sign-in returns to the password form", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/login");
  await openProvider(page);
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("alert")).toContainText(/cancelled/i);
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/login$/);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});
