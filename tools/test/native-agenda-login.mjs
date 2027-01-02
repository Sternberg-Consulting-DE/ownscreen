import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";

async function setup(t, platform) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 550 } });
  page.setDefaultTimeout(4000);
  await page.addInitScript(platform => {
    Object.defineProperty(navigator, "platform", { value: platform });
    window.requests = [];
    window.auth = {};
    window.__TAURI__ = {
      core: {
        invoke: async (cmd, data) => {
          if (cmd === "sources") return [];
          if (cmd === "calendar_login") {
            if (data.cancel) {
              window.requests.push("cancel-" + data.source);
              return "";
            }
            return new Promise(
              (resolve, reject) => (window.auth[data.source] = { resolve, reject }),
            );
          }
          if (cmd === "calendar_accounts") {
            window.requests.push("accounts");
            if (window.fail) throw Error("Open Settings manually");
          }
          if (cmd === "calendar_connect")
            return structuredClone(
              window.macCalendars || [
                ["a", "Google · Team"],
                ["b", "Exchange · Team"],
              ],
            );
          if (cmd === "agenda_set") window.requests.push(data);
          return false;
        },
      },
    };
  }, platform);
  await page.goto(new URL("../../standalone/native/ui/index.html", import.meta.url).href);
  await page.click("#calendarButton");
  return page;
}
test("Sign-in only proposes an address, and each calendar is explicitly connected", async t => {
  const p = await setup(t, "Win32");
  assert.ok(await p.isHidden("#internetAccounts"));
  await p.click("#remoteCalendars summary");
  await p.click("#googleLogin");
  assert.ok(await p.isDisabled("#googleAgenda button"));
  await p.click("#outlookLogin");
  await p.evaluate(() => {
    window.auth.outlook.resolve("work@example.com");
    window.auth.google.resolve("personal@example.com");
  });
  assert.deepEqual(await p.evaluate(() => window.requests), []);
  assert.equal(await p.evaluate(() => localStorage.getItem("ownscreen.agenda.google")), null);
  assert.equal(await p.inputValue("#outlookAddress"), "work@example.com");
  assert.equal(await p.inputValue("#googleAddress"), "personal@example.com");
  await p.click("#outlookAgenda button");
  assert.ok(await p.isHidden("#outlookLogin"));
  assert.ok(await p.isVisible("#googleLogin"));
  await p.click("#googleAgenda button");
  assert.deepEqual(await p.evaluate(() => window.requests), [
    { source: "outlook", account: "work@example.com" },
    { source: "google", account: "personal@example.com" },
  ]);
  assert.equal(
    await p.evaluate(() => {
      const d = document.getElementById("calendars");
      return d.scrollWidth <= d.clientWidth;
    }),
    true,
  );
  await p.click("#googleAgenda button");
  assert.ok(await p.isVisible("#googleLogin"));
});
test("Cancellation, denial and closing the dialog cannot attach a stale account", async t => {
  const p = await setup(t, "Linux");
  await p.click("#remoteCalendars summary");
  await p.click("#googleLogin");
  await p.click("#googleLogin");
  await p.evaluate(() => window.auth.google.resolve("stale@example.com"));
  assert.equal(await p.inputValue("#googleAddress"), "");
  await p.click("#googleLogin");
  await p.evaluate(() => window.auth.google.reject("Check gws setup"));
  assert.match(await p.textContent("#googleAgenda output"), /Check gws/);
  assert.ok(await p.isEnabled("#googleAddress"));
  await p.click("#outlookLogin");
  await p.keyboard.press("Escape");
  await p.waitForFunction(() => window.requests.includes("cancel-outlook"));
  await p.evaluate(() => window.auth.outlook.resolve("late@example.com"));
  assert.equal(await p.inputValue("#outlookAddress"), "");
  assert.deepEqual(await p.evaluate(() => window.requests), ["cancel-google", "cancel-outlook"]);
});
test("Mac Internet Accounts is separate from calendar selection and never opts in by itself", async t => {
  const p = await setup(t, "MacIntel");
  await p.click("#internetAccounts");
  assert.match(await p.textContent("#calendarMessage"), /Choose calendars/);
  await p.evaluate(() => (window.fail = true));
  await p.click("#internetAccounts");
  assert.match(await p.textContent("#calendarMessage"), /manually/);
  await p.click("#connect");
  assert.deepEqual(await p.locator("#accounts label").allTextContents(), [
    "Google · Team",
    "Exchange · Team",
  ]);
  assert.equal(await p.locator("#accounts input:checked").count(), 0);
  assert.deepEqual(await p.evaluate(() => window.requests), ["accounts", "accounts"]);
});
test("Calendars of an account added on the Mac appear by themselves and are saved with Done", async t => {
  const p = await setup(t, "MacIntel");
  await p.evaluate(() => {
    localStorage.setItem("ownscreen.calendars", '["a"]');
    window.macCalendars = [
      ["a", "iCloud · Work"],
      ["b", "iCloud · Home"],
    ];
  });
  const ticked = () => p.locator("#accounts input:checked").evaluateAll(i => i.map(x => x.value));
  await p.click("#connect");
  await p.click("#internetAccounts");
  // Microsoft calendars arrive only after the user is back, one by one.
  await p.evaluate(() => window.dispatchEvent(new Event("focus")));
  await p.waitForFunction(() => /Looking/.test(calendarMessage.textContent));
  await p.locator("#accounts input[value=b]").check();
  await p.evaluate(() => window.macCalendars.push(["c", "Exchange · Calendar"]));
  await p.waitForSelector("#accounts input[value=c]");
  assert.deepEqual(await ticked(), ["a", "b", "c"]);
  assert.match(await p.textContent("#calendarMessage"), /1 new calendar selected/);
  assert.equal(await p.evaluate(() => localStorage.getItem("ownscreen.calendars")), '["a"]');
  await p.evaluate(() => window.macCalendars.push(["d", "Exchange · Team"]));
  await p.waitForSelector("#accounts input[value=d]", { timeout: 8000 });
  assert.match(await p.textContent("#calendarMessage"), /2 new calendars selected/);
  await p.click("#apply");
  assert.equal(
    await p.evaluate(() => localStorage.getItem("ownscreen.calendars")),
    '["a","b","c","d"]',
  );
  // Closing ends the search.
  await p.evaluate(() => window.macCalendars.push(["e", "Exchange · Late"]));
  await p.waitForTimeout(5500);
  assert.equal(await p.locator("#accounts input[value=e]").count(), 0);
});
test("The search for new calendars ends with the right next step", async t => {
  for (const [saved, next] of [
    [null, /^Select calendars and click Done\.$/],
    ['["a"]', /^No new calendars yet\./],
  ]) {
    const p = await setup(t, "MacIntel");
    await p.evaluate(saved => {
      if (saved) localStorage.setItem("ownscreen.calendars", saved);
      const wait = window.setTimeout;
      window.setTimeout = (run, ms) => wait(run, ms / 1000);
    }, saved);
    await p.click("#internetAccounts");
    await p.evaluate(() => window.dispatchEvent(new Event("focus")));
    await p.waitForFunction(() => /^(No new|Select)/.test(calendarMessage.textContent));
    assert.match(await p.textContent("#calendarMessage"), next);
    assert.equal(await p.locator("#accounts input").count(), 2);
  }
});
