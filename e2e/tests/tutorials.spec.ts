import { accountMenu, axeViolations, expect, login, test } from "./helpers";

async function openLibrary(page: Parameters<typeof accountMenu>[0]) {
  await accountMenu(page).click();
  await page.getByRole("menuitem", { name: "Tutorials", exact: true }).click();
  const library = page.getByRole("dialog", { name: "Tutorials", exact: true });
  await expect(library).toBeVisible();
  return library;
}

async function expectStep(page: Parameters<typeof accountMenu>[0], current: number, total: number) {
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText(`Step ${current} of ${total}`, { exact: true })).toBeVisible();
  return dialog;
}

test("tutorials cover the shell and visible navigation without changing workspace data", async ({ page }) => {
  await login(page);
  const writes: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/v1/") && request.method() !== "GET" &&
      !url.pathname.endsWith("/refresh") && !url.pathname.endsWith("/live/tickets")) {
      writes.push(`${request.method()} ${url.pathname}`);
    }
  });

  await page.setViewportSize({ width: 320, height: 480 });
  const header = page.getByRole("banner");
  await expect(header.getByRole("button", { name: "How this page works" })).toBeVisible();
  await expect(header.getByRole("button", { name: /search/i })).toBeVisible();

  let library = await openLibrary(page);
  await expect(library.getByRole("button", { name: "Quick app tour", exact: true })).toBeVisible();
  for (const name of [
    "Home", "Search", "All rooms", "Organize rooms", "Teams", "Users", "Workflow templates", "Tags", "Feature flags", "Changelog",
  ]) {
    await expect(library.getByRole("button", { name, exact: true })).toBeVisible();
  }
  await library.getByRole("button", { name: "Quick app tour", exact: true }).click();
  let step = await expectStep(page, 1, 4);
  await step.getByRole("button", { name: "Next", exact: true }).click();
  step = await expectStep(page, 2, 4);
  await step.getByRole("button", { name: "Back", exact: true }).click();
  await expectStep(page, 1, 4);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  library = await openLibrary(page);
  await library.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page).toHaveURL(/\/search$/);
  step = await expectStep(page, 1, 2);
  await step.getByRole("button", { name: "Next", exact: true }).click();
  step = await expectStep(page, 2, 2);
  await expect(step).toBeInViewport({ ratio: 0.98 });
  await expect(step.getByText("hashtag:incident", { exact: true })).toBeVisible();
  await step.getByRole("button", { name: "Done", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Search", exact: true })).toBeVisible();

  const launcher = header.getByRole("button", { name: "How this page works" });
  await launcher.click();
  await expectStep(page, 1, 2);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(launcher).toBeFocused();

  expect(writes).toEqual([]);
});

test("the walkthrough and library keep keyboard focus and are accessible in dark mode", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await login(page);
  const launcher = page.getByRole("button", { name: "How this page works" });
  const header = page.getByRole("banner");
  const search = header.getByRole("button", { name: /Search or jump to a page/ });
  const notifications = header.getByRole("button", { name: /^Notifications/ });
  await expect(async () => {
    const [helpBox, searchBox, bellBox, accountBox] = await Promise.all([
      launcher.boundingBox(), search.boundingBox(), notifications.boundingBox(), accountMenu(page).boundingBox(),
    ]);
    if (!helpBox || !searchBox || !bellBox || !accountBox) throw new Error("The header controls are not all visible");
    const gaps = [
      searchBox.x - (helpBox.x + helpBox.width),
      bellBox.x - (searchBox.x + searchBox.width),
      accountBox.x - (bellBox.x + bellBox.width),
    ];
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...gaps)).toBeLessThan(16);
  }).toPass();
  await launcher.focus();
  await page.keyboard.press("Enter");
  const step = await expectStep(page, 1, 2);
  await expect(step.getByRole("button", { name: "Next" })).toBeFocused();
  expect(await axeViolations(page)).toEqual([]);

  await page.keyboard.press("Tab");
  await expect(step).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(step.getByRole("button", { name: "Close tutorial" })).toBeFocused();
  await page.keyboard.press("Tab");
  const browse = step.getByRole("button", { name: "Tutorial library" });
  await expect(browse).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "Tutorials", exact: true })).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);

  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(launcher).toBeFocused();

  await page.getByTitle("Build version").click();
  await expect(page.getByRole("heading", { name: "Changelog", exact: true })).toBeVisible();
  await launcher.click();
  await expectStep(page, 1, 2);
});
