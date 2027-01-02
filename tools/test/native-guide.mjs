import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";

// Everything that asks for access, signs in, installs or changes a setting.
const GRANTS = [
  "start",
  "agenda_set",
  "meeting_detection",
  "calendar_connect",
  "calendar_login",
  "calendar_accounts",
  "desktop_setting",
  "manage_speech_model",
  "setup_allow",
  "setup_install",
  "setup_restart",
  "assistant_login",
];

async function open(t, platform, backend = {}, storage = {}) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 520, height: 550 } });
  page.setDefaultTimeout(5000);
  await page.addInitScript(
    ([platform, backend, storage]) => {
      Object.defineProperty(navigator, "platform", { value: platform });
      if (!sessionStorage.getItem("calls"))
        for (const [key, value] of Object.entries(storage)) localStorage.setItem(key, value);
      window.calls = JSON.parse(sessionStorage.getItem("calls") || "[]");
      window.backend = backend;
      window.pending = {};
      window.__TAURI__ = {
        core: {
          Channel: class {},
          invoke: async (cmd, data) => {
            window.calls.push({ cmd, data });
            sessionStorage.setItem("calls", JSON.stringify(window.calls));
            const answer = window.backend[cmd];
            if (answer === "wait")
              return new Promise((resolve, reject) => (window.pending[cmd] = { resolve, reject }));
            if (answer?.error) throw answer.error;
            if (answer !== undefined) return answer;
            if (cmd === "sources") return [{ name: "Display 1", id: "display-1" }];
            if (cmd === "desktop_info") return [true, false];
            if (cmd === "storage_folder") return ["/Movies/OwnScreen", 1024 ** 4, false];
            return false;
          },
        },
      };
    },
    [platform, backend, storage],
  );
  await page.goto(new URL("../../standalone/native/ui/index.html", import.meta.url).href);
  await page.waitForSelector("#source:enabled", { state: "attached" });
  return page;
}
const calls = (page, names) =>
  page.evaluate(names => window.calls.filter(c => names.includes(c.cmd)), names);
const row = (page, id) => page.locator(`#guide [data-connection=${id}]`);
const step = page => page.textContent("#guideStep");

for (const platform of ["MacIntel", "Win32", "Linux arm64"])
  test("Optional setup is resumable and never grants access on " + platform, async t => {
    const page = await open(t, platform);
    const mac = platform === "MacIntel";
    assert.equal(await page.isVisible("#guide"), false);
    await page.click("#openGuide");
    assert.equal(await page.isHidden("#guideBack"), true);
    assert.equal((await page.textContent("#guideText")).includes("macOS"), mac);
    assert.match(await row(page, "folder").innerText(), /\/Movies\/OwnScreen/);
    await page.click("#guideNext");
    assert.equal(await row(page, "calendars").count(), mac ? 1 : 0);
    assert.equal(await row(page, "outlook").count(), mac ? 0 : 1);
    await page.click("#guideNext");
    await page.click("#guideLater");
    await page.reload();
    assert.equal(await page.isVisible("#guide"), false);
    await page.click("#openGuide");
    assert.match(await step(page), /3 of 4/);
    await page.click("#guideBack");
    assert.match(await step(page), /2 of 4/);
    await page.locator("#guideSteps button", { hasText: "Finish" }).click();
    assert.match(await step(page), /4 of 4/);
    assert.ok(
      await page.evaluate(() => {
        const { scrollWidth, clientWidth } = document.getElementById("guide");
        return scrollWidth <= clientWidth;
      }),
    );
    await page.click("#guideNext");
    assert.equal(await page.isVisible("#guide"), false);
    await page.reload();
    assert.equal(await page.isVisible("#guideIntro"), false);
    await page.click("#settingsButton");
    await page.click("#replayGuide");
    assert.match(await step(page), /1 of 4/);
    await page.keyboard.press("Escape");
    await page.click("#skipGuide");
    assert.equal(await page.isVisible("#guideIntro"), false);
    assert.deepEqual(await calls(page, GRANTS), []);
  });

test("A new installation opens the guide once and asks macOS only after a click", async t => {
  const status = { screen: false, microphone: true, installer: true };
  const page = await open(t, "MacIntel", { setup_status: status, setup_allow: status });
  await page.waitForSelector("#guide[open]");
  assert.deepEqual(await calls(page, GRANTS), []);
  assert.equal(await row(page, "microphone").getAttribute("data-status"), "ready");
  await row(page, "screen").getByText("Allow", { exact: true }).click();
  await row(page, "screen").getByText("Reopen OwnScreen").click();
  assert.deepEqual(
    (await calls(page, GRANTS)).map(c => c.cmd),
    ["setup_allow", "setup_restart"],
  );
  // The restart returns to the same step, with the permission in place.
  await page.addInitScript(() => (window.backend.setup_status.screen = true));
  await page.reload();
  await page.waitForSelector("#guide[open]");
  await page.waitForSelector('#guide [data-connection=screen][data-status="ready"]');
  await page.click("#guideLater");
  await page.reload();
  await page.waitForSelector("#source:enabled", { state: "attached" });
  assert.equal(await page.isVisible("#guide"), false);
});

test("The guide never covers a recording", async t => {
  const status = { screen: null, microphone: null, installer: false };
  const start = page =>
    page.evaluate(() => {
      document.getElementById("countdown").value = "0";
      document.getElementById("record").click();
    });
  const early = await open(t, "Linux x86_64", { setup_status: "wait" });
  await start(early);
  await early.waitForSelector("body.taking");
  await early.evaluate(status => window.pending.setup_status.resolve(status), status);
  assert.equal(await early.isVisible("#guide"), false);
  // It has not been seen yet, so the next launch offers it.
  assert.equal(await early.evaluate(() => localStorage.getItem("desktop.guide")), null);

  const page = await open(t, "Linux x86_64", { setup_status: status });
  await page.waitForSelector("#guide[open]");
  await start(page);
  await page.waitForSelector("body.taking");
  assert.equal(await page.isVisible("#guide"), false);
  assert.ok(await page.isVisible("#liveActions"));

  // The shortcut and a meeting chosen in a reminder also continue past the open guide.
  const shortcut = await open(t, "Linux x86_64", { setup_status: status });
  await shortcut.waitForSelector("#guide[open]");
  await shortcut.evaluate(() => {
    document.getElementById("countdown").value = "0";
    window.dispatchEvent(new Event("ownscreen-toggle"));
  });
  await shortcut.waitForSelector("body.taking");
  assert.equal(await shortcut.isVisible("#guide"), false);
  const meeting = await open(t, "Linux x86_64", { setup_status: status });
  await meeting.waitForSelector("#guide[open]");
  await meeting.evaluate(() =>
    window.dispatchEvent(new CustomEvent("ownscreen-meeting-armed", { detail: "Zoom" })),
  );
  await meeting.waitForSelector("#guide", { state: "hidden" });
});

test("A refused restart does not reopen the guide, and the keyboard focus stays visible", async t => {
  const page = await open(
    t,
    "MacIntel",
    {
      setup_status: { screen: false, microphone: false },
      setup_allow: { screen: false, microphone: false },
      setup_restart: { error: "Finish recording or saving first." },
    },
    { "desktop.guide": "0" },
  );
  await page.click("#openGuide");
  await page.getByRole("button", { name: "Allow, Microphone" }).waitFor();
  await page.getByRole("button", { name: "Allow, Screen recording" }).click();
  await row(page, "screen").getByText("Reopen OwnScreen").click();
  await page.waitForFunction(() =>
    /Finish recording/.test(document.querySelector("#guide [data-connection=screen]").innerText),
  );
  await page.click("#guideLater");
  await page.reload();
  await page.waitForSelector("#source:enabled", { state: "attached" });
  assert.equal(await page.isVisible("#guide"), false);
  await page.click("#openGuide");
  await page.evaluate(() => (window.backend.setup_allow = { screen: true, microphone: false }));
  await page.getByRole("button", { name: "Allow, Screen recording" }).focus();
  await page.keyboard.press("Enter");
  await page.waitForSelector('#guide [data-connection=screen][data-status="ready"]');
  assert.deepEqual(
    await page.evaluate(() => [
      document.activeElement.dataset.connection,
      getComputedStyle(document.activeElement).outlineStyle,
    ]),
    ["screen", "solid"],
  );
});

test("A blocked screen offers the permission step instead of an empty list", async t => {
  const page = await open(
    t,
    "MacIntel",
    { sources: { error: "declined TCC" }, setup_status: { screen: false, microphone: false } },
    { "desktop.guide": "done" },
  );
  assert.ok(await page.isVisible("#accessIntro"));
  await page.click("#fixAccess");
  assert.match(await step(page), /1 of 4/);
  await page.click("#guideLater");
  await page.evaluate(() => delete window.backend.sources);
  await page.click("#refresh");
  await page.waitForSelector("#accessIntro", { state: "hidden" });
});

test("One click connects every Mac calendar, and each can be removed again", async t => {
  const page = await open(t, "MacIntel", {
    calendar_connect: [
      ["a", "Google · Team"],
      ["b", "Exchange · Work"],
    ],
  });
  await page.click("#openGuide");
  await page.click("#guideNext");
  assert.deepEqual(await calls(page, ["calendar_connect", "calendar_sync"]), []);
  await row(page, "calendars").getByText("Connect", { exact: true }).click();
  await page.waitForSelector('#guide [data-connection=calendars][data-status="ready"]');
  const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem("ownscreen.calendars")));
  assert.deepEqual(await saved(), ["a", "b"]);
  await page.locator(".calendar-list input").first().uncheck();
  assert.deepEqual(await saved(), ["b"]);
  assert.deepEqual((await calls(page, ["calendar_sync"])).at(-1).data, { profiles: ["b"] });
  await page.evaluate(() => (window.backend.calendar_connect = []));
  await row(page, "calendars").getByText("Choose").click();
  assert.match(await row(page, "calendars").innerText(), /no calendars yet/);
  await row(page, "calendars").getByText("Add account").click();
  assert.equal((await calls(page, ["calendar_accounts"])).length, 1);
});

test("The guide and Meetings show the same calendar choice, and an empty choice is not connected", async t => {
  const page = await open(t, "MacIntel", {
    calendar_connect: [
      ["a", "Google · Team"],
      ["b", "Exchange · Work"],
    ],
  });
  const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem("ownscreen.calendars")));
  await page.click("#openGuide");
  await page.click("#guideNext");
  await row(page, "calendars").getByText("Connect", { exact: true }).click();
  await page.waitForSelector('#guide [data-connection=calendars][data-status="ready"]');
  await page.locator(".calendar-list input").nth(0).uncheck();
  assert.match(await row(page, "calendars").innerText(), /1 calendar\b/);
  await page.locator(".calendar-list input").nth(1).uncheck();
  assert.equal(await row(page, "calendars").getAttribute("data-status"), "todo");
  await page.click("#guideLater");
  await page.click("#calendarButton");
  await page.locator("#accounts input").nth(0).check();
  await page.click("#apply");
  await page.click("#openGuide");
  assert.ok(await page.locator(".calendar-list input").nth(0).isChecked());
  await page.locator(".calendar-list input").nth(1).check();
  assert.deepEqual(await saved(), ["a", "b"]);
  assert.match(await row(page, "calendars").innerText(), /2 calendars/);
});

test("Calendars that arrive after adding an account join the earlier choice", async t => {
  const page = await open(
    t,
    "MacIntel",
    { calendar_connect: [["a", "iCloud · Work"]] },
    { "ownscreen.calendars": '["a"]' },
  );
  await page.click("#openGuide");
  await page.click("#guideNext");
  await row(page, "calendars").getByText("Add account").click();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.waitForSelector('#guide [data-connection=calendars][data-status="ready"]');
  await page.evaluate(
    () =>
      (window.backend.calendar_connect = [
        ["a", "iCloud · Work"],
        ["b", "Exchange · Calendar"],
      ]),
  );
  await page.waitForSelector(".calendar-list input[value=b]:checked");
  assert.match(await row(page, "calendars").innerText(), /2 calendars/);
  assert.equal(await page.evaluate(() => localStorage.getItem("ownscreen.calendars")), '["a","b"]');
});

test("Turning reminders off ends a calendar connection that is still pending", async t => {
  const turnOff = async page => {
    await page.click("#guideLater");
    await page.click("#calendarButton");
    await page.click("#disconnect");
  };
  const mac = await open(t, "MacIntel", { calendar_connect: "wait" });
  await mac.click("#openGuide");
  await mac.click("#guideNext");
  await row(mac, "calendars").getByText("Connect", { exact: true }).click();
  await turnOff(mac);
  await mac.evaluate(() => window.pending.calendar_connect.resolve([["a", "Google · Team"]]));
  await mac.click("#openGuide");
  assert.equal(await row(mac, "calendars").getAttribute("data-status"), "todo");
  assert.equal(await mac.evaluate(() => localStorage.getItem("ownscreen.calendars")), null);
  assert.ok((await calls(mac, ["calendar_sync"])).every(c => !c.data.profiles.length));

  const windows = await open(t, "Win32", { calendar_login: "wait" });
  await windows.click("#openGuide");
  await windows.click("#guideNext");
  await row(windows, "google").getByText("Sign in").click();
  await windows.evaluate(() => (window.first = window.pending.calendar_login));
  await turnOff(windows);
  await windows.evaluate(() => window.first.resolve("late@example.com"));
  await windows.click("#openGuide");
  assert.equal(await row(windows, "google").getAttribute("data-status"), "todo");
  assert.ok((await calls(windows, ["calendar_login"])).some(c => c.data.cancel));
  assert.deepEqual(await calls(windows, ["agenda_set"]), []);
});

test("Turning reminders off also ends the search for calendars of a new account", async t => {
  const page = await open(
    t,
    "MacIntel",
    { calendar_connect: [["a", "iCloud · Work"]] },
    { "ownscreen.calendars": '["a"]' },
  );
  await page.click("#openGuide");
  await page.click("#guideNext");
  await row(page, "calendars").getByText("Add account").click();
  await page.waitForFunction(() => window.calls.some(c => c.cmd === "calendar_connect"));
  await page.evaluate(() => {
    window.backend.calendar_connect = "wait";
    window.dispatchEvent(new Event("focus"));
  });
  await page.waitForFunction(() => window.pending.calendar_connect);
  await page.click("#guideLater");
  await page.click("#calendarButton");
  await page.click("#disconnect");
  await page.waitForFunction(() => !document.getElementById("calendars").open);
  await page.waitForTimeout(100);
  await page.evaluate(() => {
    window.backend.calendar_connect = [
      ["a", "iCloud · Work"],
      ["b", "Exchange · Calendar"],
    ];
    window.before = window.calls.length;
    window.pending.calendar_connect.resolve([["a", "iCloud · Work"]]);
  });
  await page.waitForTimeout(300);
  assert.deepEqual(await page.evaluate(() => window.calls.slice(window.before)), []);
  assert.equal(await page.evaluate(() => localStorage.getItem("ownscreen.calendars")), null);
});

test("A calendar that cannot be read is not shown as connected", async t => {
  const page = await open(t, "Win32", {
    calendar_login: "work@example.com",
    agenda_set: { error: "Calendar access denied" },
  });
  await page.click("#openGuide");
  await page.click("#guideNext");
  await row(page, "outlook").getByText("Sign in").click();
  await page.waitForFunction(() =>
    /access denied/.test(document.querySelector("#guide [data-connection=outlook]").innerText),
  );
  assert.equal(await row(page, "outlook").getAttribute("data-status"), "todo");
  await page.evaluate(() => delete window.backend.agenda_set);
  await row(page, "outlook").getByText("Try again").click();
  await page.waitForSelector('#guide [data-connection=outlook][data-status="ready"]');
  // A later background refresh keeps the row honest.
  const announce = name =>
    page.evaluate(name => window.dispatchEvent(new Event("ownscreen-outlook-" + name)), name);
  await announce("failed");
  assert.match(await row(page, "outlook").innerText(), /Refresh failed/);
  await announce("updated");
  assert.equal(await row(page, "outlook").getAttribute("data-status"), "ready");
});

test("Signing in to Outlook connects the calendar without a second step", async t => {
  const page = await open(t, "Win32", { calendar_login: "wait" });
  await page.click("#openGuide");
  await page.click("#guideNext");
  await row(page, "outlook").getByText("Sign in").click();
  await row(page, "outlook").getByText("Cancel").click();
  await page.evaluate(() => window.pending.calendar_login.resolve("late@example.com"));
  assert.equal(await page.evaluate(() => localStorage.getItem("ownscreen.agenda.outlook")), null);
  await row(page, "outlook").getByText("Sign in").click();
  await page.evaluate(() => window.pending.calendar_login.resolve("work@example.com"));
  await page.waitForSelector('#guide [data-connection=outlook][data-status="ready"]');
  assert.match(await row(page, "outlook").innerText(), /work@example\.com/);
  assert.deepEqual(
    (await calls(page, ["agenda_set"])).map(c => c.data),
    [{ source: "outlook", account: "work@example.com" }],
  );
  await page.evaluate(() => (window.backend.calendar_login = { error: "Install gws" }));
  await row(page, "google").getByText("Sign in").click();
  assert.match(await row(page, "google").innerText(), /skip this/);
});

test("A plan that is already signed in is found, and the other can be connected or chosen", async t => {
  const page = await open(t, "MacIntel", {
    assistant_plans: { codex: "ready", claude: "signed-out" },
    assistant_login: "wait",
  });
  const plan = () => page.evaluate(() => localStorage.getItem("ownscreen.assistant"));
  await page.click("#openGuide");
  await page.locator("#guideSteps button", { hasText: "AI assistant" }).click();
  await page.waitForSelector('#guide [data-connection=codex][data-status="ready"]');
  assert.equal(await plan(), "codex");
  // A double-click does not cancel what its first click started.
  await row(page, "claude").getByText("Sign in").dblclick();
  assert.match(await row(page, "claude").innerText(), /in your browser/);
  assert.equal((await calls(page, ["assistant_login"])).length, 1);
  await page.evaluate(() => window.pending.assistant_login.reject("Sign-in was not finished."));
  await page.waitForFunction(() =>
    /not finished/.test(document.querySelector("#guide [data-connection=claude]").innerText),
  );
  assert.equal(await plan(), "codex");
  await row(page, "claude").getByText("Sign in").click();
  await page.evaluate(() => {
    window.backend.assistant_plans.claude = "ready";
    window.pending.assistant_login.resolve();
  });
  await page.waitForSelector('#guide [data-connection=claude][data-status="ready"]');
  assert.equal(await plan(), "claude");
  await row(page, "codex").getByText("Use this").click();
  await page.waitForFunction(() => localStorage.getItem("ownscreen.assistant") === "codex");
  // Notes start with the chosen plan and still wait for an explicit request.
  await page.evaluate(() => (window.backend.assistant_status = "ChatGPT"));
  await page.click("#guideLater");
  await page.evaluate(() => window.openNotes("fixture.mp4"));
  await page.waitForFunction(() =>
    /Connected/.test(document.getElementById("account").textContent),
  );
  assert.equal(await page.inputValue("#provider"), "codex");
  assert.ok(await page.isHidden("#planLink"));
  assert.deepEqual(await calls(page, ["summarize"]), []);
});

test("Notes with a signed-out plan offer the sign-in and continue after it", async t => {
  const page = await open(
    t,
    "MacIntel",
    {
      assistant_plans: { codex: "signed-out", claude: "signed-out" },
      assistant_status: { error: "Sign in first" },
      assistant_login: "wait",
    },
    { "desktop.guide": "done", "ownscreen.assistant": "claude" },
  );
  await page.evaluate(() => window.openNotes("fixture.mp4"));
  assert.equal(await page.inputValue("#provider"), "claude");
  const link = page.locator("#planLink [data-connection=claude]");
  await link.getByText("Sign in").click();
  await page.evaluate(() => {
    window.backend.assistant_plans.claude = "ready";
    window.backend.assistant_status = "Claude.ai";
    window.pending.assistant_login.resolve();
  });
  await page.waitForFunction(() =>
    /Connected via Claude/.test(document.getElementById("account").textContent),
  );
  assert.ok(await page.isHidden("#planLink"));
  assert.deepEqual(await calls(page, ["summarize"]), []);
});

test("Missing tools are installed on request, and sign-in waits for its own click", async t => {
  const page = await open(
    t,
    "MacIntel",
    {
      setup_status: { screen: true, microphone: true, installer: true },
      assistant_plans: { codex: "missing", claude: "other-billing" },
      speech_models: { error: "The saved speech model is not readable." },
      setup_install: "wait",
      assistant_login: "wait",
    },
    { "desktop.guide": "2" },
  );
  await page.click("#openGuide");
  await page.waitForFunction(() =>
    /not readable/.test(document.querySelector("#guide [data-connection=speech]").innerText),
  );
  await page.evaluate(() => {
    window.backend.speech_models = {
      items: [{ id: "small", bytes: 487601967, installed: false }],
      whisper: false,
      ffmpeg: true,
      selected: null,
      external: false,
    };
  });
  await row(page, "speech").getByText("Try again").click();
  assert.match(await row(page, "claude").innerText(), /API key/);
  await row(page, "codex").getByText("Install").click();
  // Nothing opens by itself when the installation ends after the guide was closed.
  await page.click("#guideLater");
  await page.evaluate(() => {
    window.backend.assistant_plans.codex = "signed-out";
    window.pending.setup_install.resolve(true);
    window.backend.setup_install = true;
  });
  await page.click("#openGuide");
  await page.waitForFunction(() =>
    /Sign in/.test(document.querySelector("#guide [data-connection=codex]").innerText),
  );
  assert.deepEqual(await calls(page, ["assistant_login"]), []);
  await row(page, "codex").getByText("Sign in", { exact: true }).click();
  assert.match(await row(page, "codex").innerText(), /in your browser/);
  await row(page, "speech").getByText("Set up").click();
  await page.waitForFunction(() => window.calls.some(c => c.cmd === "manage_speech_model"));
  const used = await calls(page, ["setup_install", "assistant_login", "manage_speech_model"]);
  assert.deepEqual(
    used.map(c => c.data.tool || c.data.provider || [c.data.action, c.data.id].join()),
    ["codex", "codex", "speech", "download,small"],
  );
});
