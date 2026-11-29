import { test, expect } from "@playwright/test";

const filename = "recording-share-ui.webm";
const owner = "owner@sternberg-consulting.com";
const people = [
  { email: "alex@sternberg-consulting.com", name: "Alex Example" },
  { email: "pat@sternberg-consulting.com", name: "Pat Example" },
];

async function sharingPage(page, existing = null, { mailConfigured = false, users = people } = {}) {
  let current = existing;
  const requests = [];
  const recording = {
    filename,
    displayName: "Client walkthrough",
    ownerEmail: owner,
    bytes: 16000000,
    createdAt: new Date().toISOString(),
    mediaType: "video",
    version: 2,
    visibility: current ? "shared" : "private",
  };
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (value) => (window.__copiedShare = value) },
    });
  });
  await page.route(/\/api\/recordings(?:\?|$)/, (route) =>
    route.fulfill({ json: { recordings: [{ ...recording, shareUrl: current?.shareUrl || null }], nextCursor: null } }),
  );
  await page.route("**/api/users", (route) =>
    route.fulfill({ json: { users, allowedDomain: "sternberg-consulting.com" } }),
  );
  await page.route(`**/api/recordings/${filename}/share`, async (route) => {
    const method = route.request().method();
    if (method === "GET") return route.fulfill({ json: { shares: current ? [current] : [], share: current, mailConfigured } });
    if (method === "DELETE") {
      current = null;
      return route.fulfill({ json: { ok: true } });
    }
    const payload = route.request().postDataJSON();
    requests.push(payload);
    current = {
      shareUrl: new URL(`/s/share-ui-${requests.length}`, route.request().url()).href,
      expiresAt: payload.expiresAt,
      passwordProtected: Boolean(payload.password),
      includeTranscript: payload.includeTranscript,
      access: payload.access,
      recipients: payload.recipients,
      blockDownload: payload.blockDownload === true,
      ...(payload.notify ? { notified: payload.recipients.length } : {}),
    };
    return route.fulfill({ status: 201, json: current });
  });
  await page.goto("/");
  await expect(page.locator("#statusText")).toHaveText("Ready");
  await page.evaluate((recording) => {
    state.lastBlob = new Blob(["saved fixture"]);
    state.lastRecording = recording;
    state.recordings = [recording];
    state.lastDisplayName = recording.displayName;
    els.resultPanel.hidden = false;
    setControls();
  }, recording);
  return { requests };
}

test("a saved video has a visible Share action and creates a usable link", async ({ page }) => {
  const { requests } = await sharingPage(page);
  await expect(page.locator("#resultShareButton")).toBeVisible();
  await expect(page.locator("#resultShareButton")).toBeEnabled();
  await page.locator("#resultShareButton").click();
  await expect(page.locator("#createShareButton")).toBeEnabled();
  await expect(page.getByRole("radio", { name: "Anyone with the link" })).toBeChecked();
  await expect(page.locator("#shareDialogTitle")).toHaveText("Share “Client walkthrough”");
  await page.locator("#createShareButton").click();
  await expect(page.locator("#shareLinkResult")).toBeVisible();
  await expect(page.locator("#createdShareLink")).toHaveValue(/\/s\/share-ui-1$/);
  await page.locator("#copyCreatedShare").click();
  await expect(page.locator("#shareDialog .feature-status")).toContainText("Link copied");
  expect(await page.evaluate(() => window.__copiedShare)).toMatch(/\/s\/share-ui-1$/);
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({ access: "anyone", recipients: [], replace: true });
});

test("selecting users and adding an account saves the actual recipient list", async ({ page }) => {
  const { requests } = await sharingPage(page);
  await page.locator("#resultShareButton").click();
  await expect(page.locator("#createShareButton")).toBeEnabled();
  await page.getByRole("radio", { name: "Selected people" }).check();
  await expect(page.locator("#shareAccessHint")).toContainText("Microsoft account");
  await page.locator("#sharePeopleSearch").fill("Alex");
  await expect(page.getByRole("option")).toHaveCount(1);
  await page.getByRole("option", { name: /Alex Example/ }).click();
  await expect(page.locator(".share-chip")).toContainText("Alex Example");
  await page.locator("#sharePeopleSearch").fill("New.Person@sternberg-consulting.com");
  await page.getByRole("option", { name: "Invite new.person@sternberg-consulting.com" }).click();
  await expect(page.locator("#shareSelectedCount")).toHaveText("2 people selected");
  await page.getByRole("button", { name: "Remove Alex Example" }).click();
  await expect(page.locator("#shareSelectedCount")).toHaveText("1 person selected");
  await page.locator("#sharePeopleSearch").fill("ale");
  await page.locator("#sharePeopleSearch").press("Enter");
  await page.locator("#createShareButton").click();
  await expect(page.locator("#createdShareLink")).toHaveValue(/\/s\/share-ui-1$/);
  expect(requests[0]).toMatchObject({
    access: "selected",
    recipients: ["new.person@sternberg-consulting.com", "alex@sternberg-consulting.com"],
    replace: true,
    password: "",
  });
});

test("editing existing access hides the old link until the new permissions are saved", async ({ page }) => {
  const { requests } = await sharingPage(page, {
    shareUrl: "https://example.test/s/old-anyone-link",
    expiresAt: new Date(Date.now() + 86400000).toISOString(),
    access: "anyone",
    recipients: [],
    passwordProtected: false,
  });
  await page.locator("#resultShareButton").click();
  await expect(page.locator("#createdShareLink")).toHaveValue("https://example.test/s/old-anyone-link");
  await page.getByRole("radio", { name: "Selected people" }).check();
  await expect(page.locator("#shareLinkResult")).toBeHidden();
  await page.locator("#createShareButton").click();
  await expect(page.locator("#shareDialog .feature-status")).toContainText("Add at least one person");
  expect(requests).toHaveLength(0);
  await page.locator("#sharePeopleSearch").fill("alex");
  await page.locator("#sharePeopleSearch").press("Enter");
  await page.locator("#createShareButton").click();
  await expect(page.locator("#createdShareLink")).toHaveValue(/\/s\/share-ui-1$/);
  expect(requests[0].replace).toBe(true);
});

test("History hands off to one Share dialog and a protected link stays protected when settings change", async ({ page }) => {
  const { requests } = await sharingPage(page, {
    shareUrl: "https://example.test/s/protected-link",
    expiresAt: new Date(Date.now() + 86400000).toISOString(),
    access: "anyone", recipients: [], passwordProtected: true,
  });
  await page.locator("#recordingsButton").click();
  await expect(page.locator("#recordingsDialog")).toBeVisible();
  await page.locator('#recordingsList button[data-action="share"]').click();
  await expect(page.locator("#shareDialog")).toBeVisible();
  // My recordings is a page now; the modal Share dialog opens above it.
  await expect(page.locator("dialog[open]")).toHaveCount(1);
  await expect(page.locator("#sharePasswordToggle")).toBeChecked();
  await page.getByRole("radio", { name: "30 days" }).check();
  await page.locator("#createShareButton").click();
  expect(requests).toHaveLength(0);
  await page.locator("#newSharePassword").fill("keep-this-protected");
  await page.locator("#createShareButton").click();
  await expect(page.locator("#createdShareLink")).toHaveValue(/\/s\/share-ui-1$/);
  expect(requests[0].password).toBe("keep-this-protected");
});

const klaus = { email: "klaus@gmail.com", name: "Klaus Berater", savedContact: true, canSelect: true, external: true };

test("typing part of a name suggests the saved external contact and Enter adds it", async ({ page }) => {
  const { requests } = await sharingPage(page, null, { mailConfigured: true, users: [...people, klaus] });
  await page.locator("#resultShareButton").click();
  await expect(page.locator("#createShareButton")).toBeEnabled();
  await page.getByRole("radio", { name: "Selected people" }).check();
  await expect(page.locator("#shareAccessHint")).toContainText("one-time code");
  await page.locator("#sharePeopleSearch").fill("kl");
  await expect(page.getByRole("option")).toHaveCount(1);
  await expect(page.getByRole("option")).toContainText("klaus@gmail.com");
  await expect(page.getByRole("option")).toContainText("External");
  await page.locator("#sharePeopleSearch").press("Enter");
  await expect(page.locator(".share-chip")).toContainText("Code by email");
  await expect(page.locator("#sharePeopleSearch")).toHaveValue("");
  await expect(page.locator("#shareSelectedCount")).toHaveText("1 person selected");
  await page.locator("#sharePeopleSearch").fill("petra@example.org");
  await page.locator("#sharePeopleSearch").press("Enter");
  await expect(page.locator("#shareSelectedCount")).toHaveText("2 people selected");
  await page.locator("#shareNotify").check();
  await page.locator("#shareMessage").fill("Bitte bis Freitag ansehen.");
  await expect(page.locator("#createShareButton")).toHaveText("Share and send 2 invitations");
  await page.locator("#createShareButton").click();
  await expect(page.locator("#shareDialog .feature-status")).toContainText("Invitations sent to 2 people");
  expect(requests[0]).toMatchObject({
    access: "selected", recipients: ["klaus@gmail.com", "petra@example.org"],
    notify: true, message: "Bitte bis Freitag ansehen.", blockDownload: false,
  });
  await expect(page.locator("#shareNotify")).not.toBeChecked();
  await expect(page.locator(".share-chip")).toHaveCount(2);
});

test("without email delivery external people cannot be added and invitations are hidden", async ({ page }) => {
  const { requests } = await sharingPage(page, null, { users: [...people, { ...klaus, canSelect: false }] });
  await page.locator("#resultShareButton").click();
  await expect(page.locator("#createShareButton")).toBeEnabled();
  await page.getByRole("radio", { name: "Selected people" }).check();
  await expect(page.locator("#shareNotifyOptions")).toBeHidden();
  await page.locator("#sharePeopleSearch").fill("klaus");
  await expect(page.getByRole("option", { name: /Klaus Berater/ })).toHaveAttribute("aria-disabled", "true");
  await expect(page.getByRole("option", { name: /Klaus Berater/ })).toContainText("Needs email setup");
  await page.locator("#sharePeopleSearch").fill("someone@example.org");
  await page.locator("#sharePeopleSearch").press("Enter");
  await expect(page.locator("#shareSelectedCount")).toHaveText("No people selected");
  expect(await page.locator("#sharePeopleSearch").evaluate((input) => input.validationMessage)).toContain("Email delivery is not set up");
  expect(requests).toHaveLength(0);
});

test("organization access and blocked downloads are saved and shown again", async ({ page }) => {
  const { requests } = await sharingPage(page);
  await page.locator("#resultShareButton").click();
  await expect(page.locator("#createShareButton")).toBeEnabled();
  await page.getByRole("radio", { name: "My organization" }).check();
  await expect(page.locator("#shareAccessHint")).toContainText("sternberg-consulting.com Microsoft account");
  await expect(page.locator("#sharePasswordOptions")).toBeHidden();
  await page.locator("#shareBlockDownload").check();
  await page.locator("#createShareButton").click();
  await expect(page.locator("#createdShareLink")).toHaveValue(/\/s\/share-ui-1$/);
  expect(requests[0]).toMatchObject({ access: "organization", recipients: [], blockDownload: true, password: "" });
  expect(requests[0]).not.toHaveProperty("notify");
  await page.locator("#shareDialog button[aria-label='Close']").click();
  await page.locator("#resultShareButton").click();
  await expect(page.getByRole("radio", { name: "My organization" })).toBeChecked();
  await expect(page.locator("#shareBlockDownload")).toBeChecked();
});

test("Copy link creates the link with the current settings and copies it in one click", async ({ page }) => {
  const { requests } = await sharingPage(page, null, { mailConfigured: true, users: [...people, klaus] });
  await page.locator("#resultShareButton").click();
  await expect(page.locator("#copyCreatedShare")).toBeEnabled();
  await page.locator("#copyCreatedShare").click();
  await expect(page.locator("#shareDialog .feature-status")).toContainText("Link created and copied");
  expect(await page.evaluate(() => window.__copiedShare)).toMatch(/\/s\/share-ui-1$/);
  expect(requests).toHaveLength(1);
  await page.locator("#copyCreatedShare").click();
  await expect(page.locator("#shareDialog .feature-status")).toHaveText("Link copied. You can paste it anywhere.");
  expect(requests).toHaveLength(1);
  await page.getByRole("radio", { name: "Selected people" }).check();
  await page.locator("#sharePeopleSearch").fill("kl");
  await page.locator("#sharePeopleSearch").press("Enter");
  await page.locator("#shareNotify").check();
  await page.locator("#copyCreatedShare").click();
  await expect(page.locator("#shareDialog .feature-status")).toContainText("Link created and copied");
  expect(requests).toHaveLength(2);
  expect(requests[1]).toMatchObject({ access: "selected", recipients: ["klaus@gmail.com"] });
  expect(requests[1]).not.toHaveProperty("notify");
  expect(await page.evaluate(() => window.__copiedShare)).toMatch(/\/s\/share-ui-2$/);
});

test("a typed full address wins over a contact whose name contains it, also with the arrow keys", async ({ page }) => {
  const confusing = { email: "klaus@gmail.com", name: "Klaus (klaus@firma.de)", savedContact: true, canSelect: true, external: true };
  const { requests } = await sharingPage(page, null, { mailConfigured: true, users: [...people, confusing] });
  await page.locator("#resultShareButton").click();
  await expect(page.locator("#createShareButton")).toBeEnabled();
  await page.getByRole("radio", { name: "Selected people" }).check();
  const input = page.locator("#sharePeopleSearch");
  await input.fill("klaus@firma.de");
  await expect(page.getByRole("option").first()).toHaveText("Invite klaus@firma.de");
  await expect(page.getByRole("option").first()).toHaveAttribute("aria-selected", "true");
  await input.press("Enter");
  await expect(page.locator(".share-chip")).toHaveCount(1);
  await expect(page.locator(".share-chip strong")).toHaveAttribute("title", "klaus@firma.de");
  await input.fill("klaus@neu.de");
  await page.locator("#sharePeopleSearch").press("ArrowDown");
  await page.locator("#sharePeopleSearch").press("ArrowUp");
  await expect(page.getByRole("option", { name: "Invite klaus@neu.de" })).toHaveAttribute("aria-selected", "true");
  await input.press("Enter");
  await input.fill("klaus (");
  await input.press("ArrowDown");
  await input.press("Enter");
  await page.locator("#createShareButton").click();
  await expect(page.locator("#createdShareLink")).toHaveValue(/\/s\/share-ui-1$/);
  expect(requests[0].recipients).toEqual(["klaus@firma.de", "klaus@neu.de", "klaus@gmail.com"]);
});

test("a typed address that is already a saved contact is picked over contacts that only mention it", async ({ page }) => {
  const users = [
    ...people,
    { email: "klaus@gmail.com", name: "Klaus (klaus@firma.de)", savedContact: true, canSelect: true, external: true },
    { email: "klaus@firma.de", name: "Klaus Work", savedContact: true, canSelect: true, external: true },
  ];
  const { requests } = await sharingPage(page, null, { mailConfigured: true, users });
  await page.locator("#resultShareButton").click();
  await expect(page.locator("#createShareButton")).toBeEnabled();
  await page.getByRole("radio", { name: "Selected people" }).check();
  await page.locator("#sharePeopleSearch").fill("KLAUS@firma.de");
  await expect(page.getByRole("option").first()).toContainText("Klaus Work");
  await page.locator("#sharePeopleSearch").press("Enter");
  await page.locator("#createShareButton").click();
  await expect(page.locator("#createdShareLink")).toHaveValue(/\/s\/share-ui-1$/);
  expect(requests[0].recipients).toEqual(["klaus@firma.de"]);
});
