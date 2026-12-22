import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { fileURLToPath } from "node:url";
const root = new URL("../../", import.meta.url);
test("desktop reminder fits, treats the invitation as text and sends only one decision", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const [locale, action, joined] of [
    ["de", "record", false],
    ["fr", "join", false],
    ["es", "later", false],
    ["en", "dismiss", true],
    ["de", "already", false],
    ["C", "later", false],
  ]) {
    const page = await browser.newPage({
      locale: locale === "C" ? "en" : locale,
      viewport: { width: 440, height: 392 },
      colorScheme: locale === "de" ? "dark" : "light",
    });
    if (locale === "C")
      await page.addInitScript(() => Object.defineProperty(navigator, "language", { value: "C" }));
    page.setDefaultTimeout(4000);
    await page.route("https://studio.test/*", route => {
      const name = new URL(route.request().url()).pathname.slice(1);
      const path =
        {
          "tokens.css": "chrome-extension/tokens.css",
          "recorder.svg": "chrome-extension/icons/recorder.svg",
        }[name] || "standalone/native/meetings/ui/" + name;
      return route.fulfill({ path: fileURLToPath(new URL(path, root)) });
    });
    await page.addInitScript(
      ([joined, possible]) => {
        window.actions = [];
        window.__TAURI__ = {
          core: {
            invoke: async (cmd, data) => {
              if (cmd === "meeting_details")
                return {
                  id: "test",
                  title:
                    "<b>Planning</b> 2027 • Product status and upcoming milestones for the entire department",
                  platform: "Microsoft Teams",
                  start: Date.now() / 1000 + 117,
                  end: Date.now() / 1000 + 3717,
                  detail: "Screen + microphone",
                  joined,
                  possible,
                };
              window.actions.push(data);
            },
          },
        };
      },
      [joined, action === "already"],
    );
    await page.goto("https://studio.test/meeting.html");
    await page.waitForSelector("main");
    if (locale === "C") {
      assert.equal(await page.getAttribute("html", "lang"), "en");
      assert.equal(await page.textContent("#record span"), "Join & record");
      assert.match(await page.textContent("#when"), /2 minutes/);
      assert.match(await page.textContent("#time"), / – /);
    }
    assert.equal(await page.locator("#title b").count(), 0);
    assert.equal(await page.isVisible("#already"), action === "already");
    assert.equal(await page.locator("#join").isHidden(), joined);
    assert.equal(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <= innerWidth &&
          document.documentElement.scrollHeight <= innerHeight,
      ),
      true,
    );
    if (action === "dismiss") await page.keyboard.press("Escape");
    else await page.click("#" + action);
    await page.keyboard.press("Escape");
    assert.deepEqual(await page.evaluate(() => window.actions), [{ id: "test", action }]);
    await page.close();
  }
});

test("Only the newest invitation can replace a reminder, including after an action fails", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.route("https://studio.test/*", route => {
    const name = new URL(route.request().url()).pathname.slice(1);
    const path =
      {
        "tokens.css": "chrome-extension/tokens.css",
        "recorder.svg": "chrome-extension/icons/recorder.svg",
      }[name] || "standalone/native/meetings/ui/" + name;
    return route.fulfill({ path: fileURLToPath(new URL(path, root)) });
  });
  await page.addInitScript(() => {
    window.actions = [];
    window.reads = [];
    window.refresh = () => window.dispatchEvent(new Event("ownscreen-card-refresh"));
    window.answer = (index, id) =>
      window.reads[index].resolve({
        id,
        title: "Meeting " + id,
        platform: "Zoom",
        joined: false,
        possible: false,
        start: 0,
        detail: "",
      });
    window.__TAURI__ = {
      core: {
        invoke: (cmd, data) =>
          new Promise((resolve, reject) => {
            if (cmd === "meeting_details") window.reads.push({ resolve, reject });
            else {
              window.actions.push(data);
              window.fail = () => reject("Launch failed");
            }
          }),
      },
    };
  });
  await page.goto("https://studio.test/meeting.html");
  await page.evaluate(() => {
    window.refresh();
    window.refresh();
    window.answer(2, 3);
    window.answer(0, 1);
    window.reads[1].reject("Outdated");
  });
  assert.equal(await page.textContent("#title"), "Meeting 3");
  assert.equal(await page.textContent("#status"), "");
  await page.evaluate(() => window.refresh());
  await page.click("#join");
  await page.evaluate(() => {
    window.answer(3, 4);
    window.refresh();
    window.fail();
  });
  await page.waitForFunction(() => window.reads.length === 5);
  assert.equal(await page.textContent("#title"), "Meeting 3");
  await page.evaluate(() => window.answer(4, 3));
  assert.equal(await page.textContent("#status"), "Launch failed");
  await page.click("#join");
  await page.evaluate(() => {
    window.refresh();
    window.fail();
  });
  await page.waitForFunction(() => window.reads.length === 6);
  await page.evaluate(() => window.answer(5, 5));
  assert.equal(await page.textContent("#title"), "Meeting 5");
  assert.equal(await page.textContent("#status"), "");
  await page.click("#record");
  assert.deepEqual(await page.evaluate(() => window.actions), [
    { id: 3, action: "join" },
    { id: 3, action: "join" },
    { id: 5, action: "record" },
  ]);
});

test("Changing the reminder language updates the current card without another invitation", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ locale: "es-ES", timezoneId: "UTC" });
  const settings = await context.newPage();
  const card = await context.newPage();
  await context.route("https://studio.test/**", route => {
    const name = new URL(route.request().url()).pathname.slice(1);
    const dir = name.startsWith("meeting.") ? "meetings/ui/" : "ui/";
    return route.fulfill({ path: fileURLToPath(new URL("standalone/native/" + dir + name, root)) });
  });
  await context.addInitScript(() => {
    window.requests = [];
    window.__TAURI__ = {
      core: {
        invoke: async cmd => {
          window.requests.push(cmd);
          if (cmd === "meeting_details")
            return {
              id: "a",
              title: "Review",
              platform: "Teams",
              detail: "",
              start: 50400,
              end: 54000,
            };
          if (cmd === "sources") return [];
          if (cmd === "active") return false;
        },
      },
    };
  });
  await settings.goto("https://studio.test/index.html");
  await settings.click("#calendarButton");
  await settings.selectOption("#reminderLanguage", "de");
  await settings.reload();
  assert.equal(await settings.inputValue("#reminderLanguage"), "de");
  await settings.click("#calendarButton");
  await card.goto("https://studio.test/meeting.html");
  await card.waitForSelector("main");
  assert.equal(await card.textContent("#record span"), "Beitreten & aufnehmen");
  assert.equal(await card.textContent("#time"), "14:00 – 15:00");
  for (const [language, label] of [
    ["fr", "Rejoindre uniquement"],
    ["en", "Join only"],
    ["es", "Solo unirme"],
    ["de", "Nur beitreten"],
    ["system", "Solo unirme"],
  ]) {
    await settings.selectOption("#reminderLanguage", language);
    await card.waitForFunction(text => document.getElementById("join").textContent === text, label);
  }
  assert.equal(await card.getAttribute("html", "lang"), "es");
  assert.deepEqual(await card.evaluate(() => window.requests), ["meeting_details"]);
  await settings.evaluate(() => localStorage.setItem("ownscreen.reminderLanguage", "constructor"));
  await settings.reload();
  assert.equal(await settings.inputValue("#reminderLanguage"), "system");
  await card.reload();
  await card.waitForSelector("main");
  assert.equal(await card.textContent("#join"), "Solo unirme");
});

test("Only the current Google Meet invitation can opt into automatic start, never Join only", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const [locale, button, expected] of [
    ["de", "record", "auto"],
    ["en", "join", "join"],
    ["fr", "record", "record"],
    ["es", "record", "auto"],
  ]) {
    const page = await browser.newPage({ locale, viewport: { width: 440, height: 448 } });
    await page.route("https://studio.test/*", route => {
      const file = new URL(route.request().url()).pathname.slice(1);
      const path =
        file === "tokens.css"
          ? "chrome-extension/tokens.css"
          : file === "recorder.svg"
            ? "chrome-extension/icons/recorder.svg"
            : "standalone/native/meetings/ui/" + file;
      return route.fulfill({ path: fileURLToPath(new URL(path, root)) });
    });
    await page.addInitScript(() => {
      window.number = 1;
      window.__TAURI__ = {
        core: {
          invoke: async (cmd, data) => {
            if (cmd === "meeting_details")
              return {
                id: window.number,
                title:
                  "Company quarterly planning meeting and budget review with all department leads",
                platform: "Google Meet",
                start: Date.now() / 1000 + 60,
                end: Date.now() / 1000 + 3600,
                detail: "Calendar",
                joined: false,
              };
            window.decision = data.action;
          },
        },
      };
    });
    await page.goto("https://studio.test/meeting.html");
    await page.waitForSelector("#autoStart");
    assert.equal(await page.isChecked("#autoStart"), false);
    await page.check("#autoStart");
    if (expected === "record") {
      await page.evaluate(() => {
        window.number++;
        window.dispatchEvent(new Event("ownscreen-card-refresh"));
      });
      await page.waitForFunction(() => !document.querySelector("#autoStart").checked);
    }
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight),
      true,
    );
    await page.click("#" + button);
    assert.equal(await page.evaluate(() => window.decision), expected);
    await page.close();
  }
});
