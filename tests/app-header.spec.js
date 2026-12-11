// docs/design-rules.md §1: every full page has the same app header. The logo
// sits at the left page edge and never moves between pages, the pages follow in
// one order, and Settings keeps its own links in its page bar.
import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

const extension = new URL("../chrome-extension/", import.meta.url);
const NAV = ["Meine Aufnahmen", "Feedback", "Einstellungen", "Neue Aufnahme"];

// Serves the extension's files with a fake extension API that records messages.
async function openExtensionPage(page, name) {
  await page.route("**/app-header-ui/**", async route => {
    const file = new URL(route.request().url()).pathname.slice("/app-header-ui/".length);
    const type = { js: "text/javascript", html: "text/html", css: "text/css", png: "image/png", svg: "image/svg+xml" }[file.split(".").pop()];
    if (!type || !/^[a-z\d./_-]+$/i.test(file) || file.includes("..")) return route.abort();
    await route.fulfill({ contentType: type, body: await readFile(new URL(file, extension)) });
  });
  await page.addInitScript(() => {
    window.__messages = [];
    const stored = {};
    window.chrome = {
      storage: { local: {
        get: async key => (typeof key === "string" ? { [key]: stored[key] } : { ...stored }),
        set: async values => { Object.assign(stored, values); },
        remove: async () => {},
      }, onChanged: { addListener() {}, removeListener() {} } },
      runtime: {
        id: "a".repeat(32), getURL: path => `${location.origin}/app-header-ui/${path}`,
        getManifest: () => ({ version: "0.1.0" }),
        onMessage: { addListener() {} },
        sendMessage: async message => { window.__messages.push(message); return { ok: true, recordings: [] }; },
      },
      tabs: { getCurrent: async () => ({ id: 1 }) },
    };
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/app-header-ui/" + name);
  await expect(page.locator(".app-bar .app-nav")).toBeVisible();
}

async function headerLayout(page) {
  return page.locator(".app-bar").evaluate(bar => {
    const box = node => node.getBoundingClientRect();
    return {
      nav: [...bar.querySelectorAll(".app-nav > .nav-button")].map(node => node.textContent.trim()),
      current: [...bar.querySelectorAll("[aria-current=page]")].map(node => node.textContent.trim()),
      logo: box(bar.querySelector(".app-mark")).left,
      logoSize: box(bar.querySelector(".app-mark")).width,
      brandFont: getComputedStyle(bar.querySelector(".brand-name")).font,
      height: Math.round(box(bar).height),
      width: Math.round(box(bar).width),
      right: Math.round(innerWidth - box(bar.querySelector(".app-nav > :last-child")).right),
      buttonHeights: [...bar.querySelectorAll(".app-nav > .nav-button")].map(node => Math.round(box(node).height)),
    };
  });
}

test("library, editor and settings share one header: same entries, order, logo position and size", async ({ page }) => {
  const layouts = {};
  for (const name of ["library.html", "editor.html", "options.html"]) {
    await openExtensionPage(page, name);
    layouts[name] = await headerLayout(page);
  }
  const library = layouts["library.html"];
  expect(library.nav).toEqual(NAV);
  expect(library.height).toBe(56);
  expect(library.width).toBe(1440);
  expect(library.logo).toBe(24);
  expect(library.right).toBe(24);
  expect(library.logoSize).toBe(30);
  expect(new Set(library.buttonHeights)).toEqual(new Set([36]));
  for (const name of ["editor.html", "options.html"]) {
    const { current, ...layout } = layouts[name];
    const { current: _, ...expected } = library;
    expect(layout, name).toEqual(expected);
  }
  // The current page is the selected pill; the editor is not one of the pages.
  expect(library.current).toEqual(["Meine Aufnahmen"]);
  expect(layouts["options.html"].current).toEqual(["Einstellungen"]);
  expect(layouts["editor.html"].current).toEqual([]);
});

test("every header entry on Settings does what it does on the other pages", async ({ page }) => {
  await openExtensionPage(page, "options.html");
  const bar = page.locator(".app-bar");
  await expect(bar.getByRole("link", { name: "Feedback", exact: true })).toHaveAttribute("href", "feedback.html");
  for (const [name, type] of [["Meine Aufnahmen", "OPEN_LIBRARY"], ["Einstellungen", "OPEN_OPTIONS"], ["Neue Aufnahme", "SHOW_CONTROLS"]]) {
    await bar.getByRole("button", { name, exact: true }).click();
    await expect.poll(() => page.evaluate(type => window.__messages.some(message => message.type === type), type), name).toBe(true);
  }
  // The old Settings-only header entries are gone from the header.
  for (const name of ["KI-Assistent", "Tastenkürzel", "Fehler melden"]) await expect(bar.getByText(name, { exact: true })).toHaveCount(0);
});

test("Settings keeps AI assistant, keyboard shortcuts and bug reports in its page bar", async ({ page }) => {
  await openExtensionPage(page, "options.html");
  const pageBar = page.locator(".page-bar");
  await expect(pageBar.getByRole("heading", { name: "Einstellungen", level: 1 })).toBeVisible();
  const actions = pageBar.locator(".page-actions");
  await expect(actions.locator(":scope > *")).toHaveText(["KI-Assistent", "Tastenkürzel", "Fehler melden"]);
  // Right-aligned beside the title, under the header.
  const [title, assistant, header] = await Promise.all([pageBar.locator("h1"), actions.getByRole("button", { name: "KI-Assistent" }), page.locator(".app-bar")].map(node => node.boundingBox()));
  expect(assistant.x).toBeGreaterThan(title.x + title.width);
  expect(assistant.y).toBeGreaterThan(header.y + header.height);

  await actions.getByRole("button", { name: "Tastenkürzel", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__messages.some(message => message.type === "OPEN_SHORTCUTS"))).toBe(true);

  await actions.getByRole("button", { name: "KI-Assistent", exact: true }).click();
  await expect(page.locator("dialog.cd-assistant")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("dialog.cd-assistant")).toBeHidden();

  // "Fehler melden" still opens the bug report dialog; a modifier click opens the form instead.
  const bug = actions.getByRole("link", { name: "Fehler melden", exact: true });
  await expect(bug).toHaveAttribute("href", "feedback.html?kind=bug");
  await bug.click();
  await expect(page.locator("dialog.bug-report-dialog")).toBeVisible();
});

test("setup pages put the same logo at the same place as the app header", async ({ page }) => {
  await openExtensionPage(page, "library.html");
  const expected = await headerLayout(page);
  for (const name of ["welcome.html", "feedback.html"]) {
    await page.goto("/app-header-ui/" + name);
    const header = page.locator(".setup-header");
    await expect(header).toBeVisible();
    const layout = await header.evaluate(bar => ({
      logo: bar.querySelector(".app-mark").getBoundingClientRect().left,
      logoSize: bar.querySelector(".app-mark").getBoundingClientRect().width,
      brandFont: getComputedStyle(bar.querySelector(".brand-name")).font,
      height: Math.round(bar.getBoundingClientRect().height),
    }));
    expect(layout, name).toEqual({ logo: expected.logo, logoSize: expected.logoSize, brandFont: expected.brandFont, height: expected.height });
  }
  // "Skip setup" stays in the welcome header.
  await page.goto("/app-header-ui/welcome.html");
  await expect(page.locator(".setup-header #skipButton")).toBeVisible();
});

test("the web recorder uses the same header frame with its own pages", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  const bar = page.locator("header.app-bar");
  await expect(bar.locator(".brand-name")).toHaveText("OwnScreen");
  const layout = await bar.evaluate(node => ({
    logo: node.querySelector(".app-mark").getBoundingClientRect().left,
    height: Math.round(node.getBoundingClientRect().height),
    nav: [...node.querySelectorAll(".app-nav > .nav-button")].map(item => item.textContent.trim()),
    buttonHeights: [...node.querySelectorAll(".app-nav > .nav-button")].map(item => Math.round(item.getBoundingClientRect().height)),
  }));
  expect(layout).toEqual({ logo: 24, height: 56, nav: ["My recordings", "Settings", "New recording"], buttonHeights: [36, 36, 36] });
  // The current view is the selected pill.
  await bar.getByRole("button", { name: "Settings" }).click();
  await expect(bar.getByRole("button", { name: "Settings" })).toHaveAttribute("aria-current", "true");
  const accent = await page.evaluate(() => {
    const probe = document.body.appendChild(document.createElement("span"));
    probe.style.color = "var(--accent)";
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  });
  await expect(bar.getByRole("button", { name: "Settings" })).toHaveCSS("color", accent);
});

test("on a phone the header stays one 56 px row with icon buttons that keep their names", async ({ page }) => {
  for (const name of ["library.html", "editor.html", "options.html"]) {
    await openExtensionPage(page, name);
    await page.setViewportSize({ width: 390, height: 800 });
    const layout = await headerLayout(page);
    expect(layout.height, name).toBe(56);
    expect(layout.nav, name).toEqual(NAV);
    expect(layout.buttonHeights, name).toEqual([36, 36, 36, 36]);
    for (const label of NAV) await expect(page.locator(".app-nav").getByRole("button", { name: label }).or(page.locator(".app-nav").getByRole("link", { name: label }))).toBeVisible();
  }
});

test("the permission page keeps the logo beside its title on a phone", async ({ page }) => {
  await page.route("**/perm-ui/**", async route => {
    const file = new URL(route.request().url()).pathname.slice("/perm-ui/".length);
    const type = { js: "text/javascript", html: "text/html", css: "text/css", png: "image/png", svg: "image/svg+xml" }[file.split(".").pop()];
    if (!type || file.includes("..")) return route.abort();
    await route.fulfill({ contentType: type, body: await readFile(new URL(file, extension)) });
  });
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto("/perm-ui/media-permission.html");
  const [logo, title] = await Promise.all([page.locator(".setup-header .app-mark").boundingBox(), page.locator(".setup-header h1").boundingBox()]);
  expect(title.x).toBeGreaterThan(logo.x + logo.width);
  expect(Math.abs(title.y + title.height / 2 - (logo.y + logo.height / 2))).toBeLessThan(12);
});
