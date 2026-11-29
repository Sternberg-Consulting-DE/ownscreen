import { test, expect } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  const response = await page.request.get("/api/contacts");
  for (const contact of (await response.json()).contacts || [])
    await page.request.delete(`/api/contacts/${contact.id}`);
  await page.goto("/");
  await expect(page.locator("#statusText")).toHaveText("Ready");
});

test("Settings saves, reopens, edits and removes reusable contact names", async ({ page }) => {
  await page.locator("#settingsButton").click();
  await expect(page.locator("#saveContactButton")).toBeEnabled();
  await page.locator("#contactName").fill("Dr. Walid Munief");
  await page.locator("#contactEmail").fill("WALID@STERNBERG-CONSULTING.COM");
  await page.locator("#saveContactButton").click();
  await expect(page.locator("#settingsView .feature-status")).toHaveText("Contact saved.");
  await expect(page.locator("#contactsList .contact-row")).toHaveCount(1);
  await expect(page.locator("#contactsList")).toContainText("Dr. Walid Munief");
  await expect(page.locator("#contactsList")).toContainText("walid@sternberg-consulting.com");
  for (const [width, height] of [[1366, 768], [390, 844]]) {
    await page.setViewportSize({ width, height });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: `test-results/contacts-${width}.png` });
  }
  await page.locator("#settingsBackButton").click();
  await page.reload();
  await page.locator("#settingsButton").click();
  await expect(page.locator("#contactsList")).toContainText("Dr. Walid Munief");
  await page.getByRole("button", { name: "Edit Dr. Walid Munief", exact: true }).click();
  await page.locator("#contactName").fill("Walid — STIVADA");
  await page.locator("#saveContactButton").click();
  await expect(page.locator("#contactsList")).toContainText("Walid — STIVADA");
  await page.locator("#contactSearch").fill("no match");
  await expect(page.locator("#contactsList")).toHaveText("No matching contacts.");
  await page.locator("#contactSearch").fill("STIVADA");
  await expect(page.locator("#contactsList .contact-row")).toHaveCount(1);
  await page.getByRole("button", { name: "Remove Walid — STIVADA", exact: true }).click();
  await expect(page.locator("#settingsView .feature-status")).toHaveText("Contact removed.");
  await expect(page.locator("#contactsCount")).toHaveText("0 saved contacts");
  expect((await page.request.get("/api/contacts").then((response) => response.json())).contacts).toEqual([]);
});

test("Share reuses saved names and keeps external contacts out of restricted access", async ({ page }) => {
  await page.request.post("/api/contacts", { data: { name: "Alex custom name", email: "alex@sternberg-consulting.com" } });
  await page.request.post("/api/contacts", { data: { name: "Walid external", email: "walid@example.com" } });
  const filename = "recording-contacts-ui.webm";
  await page.route(`**/api/recordings/${filename}/share`, (route) => route.fulfill({ json: { share: null, shares: [] } }));
  await page.evaluate((filename) => {
    state.lastBlob = new Blob(["synthetic saved fixture"]);
    state.lastRecording = { filename, displayName: "Contact selection", mediaType: "video" };
    state.lastDisplayName = "Contact selection";
    els.resultPanel.hidden = false;
    setControls();
  }, filename);
  await page.locator("#resultShareButton").click();
  await expect(page.locator("#createShareButton")).toBeEnabled();
  await page.getByRole("radio", { name: "Selected people" }).check();
  await page.locator("#sharePeopleSearch").fill("Alex custom");
  await expect(page.getByRole("option")).toHaveCount(1);
  await expect(page.getByRole("option")).toContainText("Alex custom name");
  await page.locator("#sharePeopleSearch").press("Enter");
  await expect(page.locator(".share-chip")).toContainText("Alex custom name");
  await page.locator("#sharePeopleSearch").fill("Walid");
  await expect(page.getByRole("option", { name: /Walid external/ })).toHaveAttribute("aria-disabled", "true");
  await page.locator("#sharePeopleSearch").press("Enter");
  await expect(page.locator(".share-chip")).toHaveCount(1);
  await expect(page.locator("dialog[open]")).toHaveCount(1);
});
