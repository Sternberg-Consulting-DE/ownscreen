import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";

const offered = page =>
  page.locator("#source option").evaluateAll(options => options.map(option => option.value));

test("Desktop studio passes explicit selections to native capture and recovers from denial", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 520, height: 550 } });
  page.setDefaultTimeout(5000);
  await page.addInitScript(() => {
    window.calls = [];
    window.__TAURI__ = {
      core: {
        Channel: class {
          constructor() {
            window.channel = this;
          }
        },
        invoke: async (cmd, data) => {
          window.calls.push({ cmd, data });
          if (cmd === "active") return false;
          if (cmd === "sources") return [{ id: "window-1-42", name: "Meeting <window>" }];
          if (cmd === "start" && window.calls.filter(c => c.cmd === "start").length === 1)
            throw Error("Denied");
          if (cmd === "stop") return "Movies/OwnScreen/test.mp4";
        },
      },
    };
  });
  await page.goto(new URL("../../standalone/native/ui/index.html", import.meta.url).href);
  await page.waitForFunction(() => document.querySelector("#source").options.length === 2);
  assert.equal(await page.isDisabled("#record"), true);
  await page.selectOption("#source", "window-1-42");
  await page.selectOption("#fps", "60");
  await page.check("#audio");
  await page.click("#record");
  await page.waitForFunction(() =>
    document.querySelector("#status").textContent.includes("Denied"),
  );
  await page.click("#record");
  await page.waitForSelector("body.live");
  assert.equal(await page.isDisabled("#refresh"), true);
  assert.deepEqual(await page.evaluate(() => window.calls.at(-1).data.options), {
    id: "window-1-42",
    fps: 60,
    height: 1080,
    mic: false,
    audio: true,
    cursor: true,
  });
  await page.click("#record");
  await page.waitForFunction(() =>
    document.querySelector("#status").textContent.includes("test.mp4"),
  );
  assert.equal(await page.isDisabled("#refresh"), false);
  await page.click("#record");
  await page.waitForSelector("body.live");
  await page.evaluate(() => window.channel.onmessage(""));
  await page.waitForFunction(() => window.calls.filter(c => c.cmd === "stop").length === 2);
  assert.equal(await page.isDisabled("#refresh"), false);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 520);
});

test("calendar changes are coalesced, disconnect cancels pending reads and joining never starts capture", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(4000);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "platform", { value: "MacIntel" });
    window.calls = [];
    window.__TAURI__ = {
      core: {
        invoke: async (cmd, data) => {
          window.calls.push({ cmd, data });
          if (cmd === "sources") return [{ id: "a", name: "Demo" }];
          if (cmd === "calendar_connect")
            return [
              ["x", "<b>Calendar</b>"],
              ["y", "Other"],
            ];
        },
      },
    };
  });
  await page.goto(new URL("../../standalone/native/ui/index.html", import.meta.url).href);
  await page.click("#calendarButton");
  await page.click("#connect");
  await page.check("#accounts input[value=x]");
  assert.equal(await page.locator("#accounts b").count(), 0);
  await page.click("#apply");
  await page.evaluate(() => {
    for (let i = 0; i < 5; i++) window.dispatchEvent(new Event("ownscreen-calendar-changed"));
  });
  await page.waitForFunction(() => window.calls.filter(c => c.cmd === "calendar_sync").length >= 2);
  await page.evaluate(() => window.dispatchEvent(new Event("ownscreen-meeting-armed")));
  await page.waitForFunction(() =>
    document.querySelector("#status").textContent.includes("After joining"),
  );
  await page.click("#calendarButton");
  await page.evaluate(() => window.dispatchEvent(new Event("ownscreen-calendar-changed")));
  await page.click("#disconnect");
  await page.waitForTimeout(500);
  const commands = await page.evaluate(() => window.calls);
  assert.deepEqual(
    commands.filter(c => c.cmd === "calendar_sync").map(c => c.data.profiles),
    [["x"], ["x"], []],
  );
  assert.equal(
    commands.some(c => c.cmd === "start"),
    false,
  );
});

test("Countdown can be cancelled before capture. Pause, resume, time limits and discard respect the current take", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.clock.install();
  await page.addInitScript(() => {
    window.calls = [];
    window.__TAURI__ = {
      core: {
        Channel: class {},
        invoke: async (cmd, data) => {
          window.calls.push({ cmd, data });
          if (cmd === "sources") return [{ id: "screen", name: "Demo" }];
          if (cmd === "pause") return 2000;
          if (cmd === "stop") return "Saved.mp4";
          return false;
        },
      },
    };
  });
  await page.goto(new URL("../../standalone/native/ui/index.html", import.meta.url).href);
  await page.selectOption("#source", "screen");
  await page.click("#timing summary");
  await page.fill("#takeName", "Demo");
  await page.selectOption("#countdown", "3");
  await page.selectOption("#limit", "5");
  await page.click("#record");
  await page.keyboard.press("Escape");
  await page.clock.fastForward(5000);
  assert.equal(await page.evaluate(() => window.calls.some(c => c.cmd === "start")), false);
  await page.click("#record");
  await page.clock.runFor(3100);
  await page.waitForSelector("body.live");
  assert.equal(
    await page.evaluate(() => window.calls.find(c => c.cmd === "start").data.name),
    "Demo",
  );
  await page.click("#pause");
  await page.clock.fastForward(305000);
  assert.equal(await page.innerText("#timer"), "00:02");
  assert.equal(await page.evaluate(() => window.calls.some(c => c.cmd === "stop")), false);
  await page.click("#pause");
  await page.clock.fastForward(299000);
  assert.deepEqual(await page.evaluate(() => window.calls.find(c => c.cmd === "stop").data), {
    discard: false,
  });
  await page.selectOption("#countdown", "0");
  await page.click("#record");
  await page.click("#discard");
  assert.equal(await page.evaluate(() => window.calls.filter(c => c.cmd === "stop").length), 1);
  await page.click("#discard");
  assert.deepEqual(
    await page.evaluate(() => window.calls.filter(c => c.cmd === "stop").at(-1).data),
    { discard: true },
  );
  await page.reload();
  assert.equal(await page.inputValue("#limit"), "5");
});

for (const platform of ["Win32", "Linux x86_64"]) {
  test(`${platform} meeting detection is opt-in, recovers from denial and can be disabled`, async t => {
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    await page.addInitScript(platform => {
      Object.defineProperty(navigator, "platform", { value: platform });
      window.calls = [];
      window.__TAURI__ = {
        core: {
          invoke: async (cmd, data) => {
            window.calls.push({ cmd, data });
            if (cmd === "sources") return [];
            if (cmd === "meeting_detection" && window.calls.filter(c => c.cmd === cmd).length === 1)
              throw Error("Audio unavailable");
          },
        },
      };
    }, platform);
    await page.goto(new URL("../../standalone/native/ui/index.html", import.meta.url).href);
    await page.click("#calendarButton");
    assert.equal(await page.isVisible("#connect"), false);
    assert.equal(await page.isChecked("#detectCalls"), false);
    await page.click("#detectCalls");
    await page.waitForFunction(() =>
      document.querySelector("#calendarMessage").textContent.includes("Audio unavailable"),
    );
    assert.equal(await page.isChecked("#detectCalls"), false);
    await page.check("#detectCalls");
    await page.waitForFunction(() => localStorage.getItem("ownscreen.calls") === "true");
    await page.click("#disconnect");
    await page.waitForFunction(() => localStorage.getItem("ownscreen.calls") === "false");
    const calls = await page.evaluate(() => window.calls);
    assert.deepEqual(
      calls.filter(c => c.cmd === "meeting_detection").map(c => c.data.enabled),
      [true, true, false],
    );
    assert.equal(
      calls.some(c => c.cmd.startsWith("calendar_") || c.cmd === "start"),
      false,
    );
  });
}

test("Calendar clients require explicit selection, isolate errors and disconnect independently", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 520, height: 550 } });
  page.setDefaultTimeout(5000);
  await page.addInitScript(() => {
    window.queries = [];
    window.__TAURI__ = {
      core: {
        invoke: async (cmd, data) => {
          if (cmd === "sources") return [];
          if (cmd === "agenda_set") {
            window.queries.push(data);
            if (data.source === "outlook" && data.account) throw Error("Sign-in required");
          }
        },
      },
    };
  });
  await page.goto(new URL("../../standalone/native/ui/index.html", import.meta.url).href);
  await page.click("#calendarButton");
  await page.click("#remoteCalendars summary");
  await page.click("#googleAgenda button");
  assert.deepEqual(await page.evaluate(() => window.queries), []);
  await page.fill("#googleAddress", "demo@example.com");
  await page.click("#googleAgenda button");
  await page.fill("#outlookAddress", "other@example.com");
  await page.click("#outlookAgenda button");
  assert.match(await page.textContent("#outlookAgenda output"), /Sign-in required/);
  assert.match(await page.textContent("#googleAgenda output"), /updated/);
  await page.evaluate(() => window.dispatchEvent(new Event("ownscreen-google-failed")));
  assert.match(await page.textContent("#googleAgenda output"), /Retrying automatically/);
  await page.evaluate(() => window.dispatchEvent(new Event("ownscreen-google-updated")));
  assert.match(await page.textContent("#googleAgenda output"), /updated/);
  await page.click("#outlookAgenda button");
  assert.equal(await page.isDisabled("#googleAddress"), true);
  await page.click("#disconnect");
  await page.waitForSelector("#calendars", { state: "hidden" });
  assert.deepEqual(await page.evaluate(() => window.queries), [
    { source: "google", account: "demo@example.com" },
    { source: "outlook", account: "other@example.com" },
    { source: "outlook", account: "" },
    { source: "google", account: "" },
  ]);
  await page.reload();
  assert.deepEqual(await page.evaluate(() => window.queries), []);
});

test("Joining clears a previously selected display and suggests only an unambiguous meeting window", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.addInitScript(() => {
    window.calls = [];
    window.options = [
      { id: "display-1", name: "Display" },
      { id: "window-2", name: "Microsoft Teams · Demo" },
    ];
    window.__TAURI__ = {
      core: {
        invoke: async cmd => {
          window.calls.push(cmd);
          if (cmd === "sources") return window.options;
        },
      },
    };
  });
  await page.goto(new URL("../../standalone/native/ui/index.html", import.meta.url).href);
  await page.selectOption("#source", "display-1");
  const arm = () =>
    page.evaluate(() =>
      window.dispatchEvent(
        new CustomEvent("ownscreen-meeting-armed", { detail: "Microsoft Teams" }),
      ),
    );
  await arm();
  await page.waitForFunction(() => document.querySelector("#source").value === "window-2");
  await page.evaluate(() =>
    window.options.push({ id: "window-3", name: "Microsoft Teams · Other" }),
  );
  await arm();
  await page.waitForFunction(() => document.querySelector("#source").options.length === 3);
  assert.deepEqual(await offered(page), ["", "window-2", "window-3"]);
  assert.equal(await page.inputValue("#source"), "");
  assert.equal(await page.isDisabled("#record"), true);
  assert.equal(await page.evaluate(() => window.calls.includes("start")), false);
});

test("Live names retain start time across pause and never hide the saved path after collisions", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.addInitScript(() => {
    window.renames = [];
    window.__TAURI__ = {
      core: {
        Channel: class {},
        invoke: async (cmd, data) => {
          if (cmd === "sources") return [{ id: "display-1", name: "Demo" }];
          if (cmd === "pause") return 333;
          if (cmd === "stop") return "/captures/demo.mp4";
          if (cmd === "name_saved_take") {
            window.renames.push(data);
            if (window.renames.length > 1) throw Error("Already exists");
            return "/captures/" + data.title + ".mp4";
          }
        },
      },
    };
  });
  await page.goto(new URL("../../standalone/native/ui/index.html", import.meta.url).href);
  await page.click("#settingsButton");
  await page.locator("#desktop summary").filter({ hasText: "Recording filenames" }).click();
  await page.selectOption("#filenameDate", "dmy");
  await page.selectOption("#filenameClock", "12");
  await page.click("#closeSettings");
  await page.reload();
  await page.selectOption("#source", "display-1");
  await page.click("#record");
  await page.waitForSelector("#liveName");
  await page.evaluate(() => window.takeNaming.begin(new Date(2026, 11, 21, 0, 4, 5)));
  await page.fill("#liveName", "Standup");
  await page.click("#pause");
  await page.getByRole("button", { name: "Resume" }).click();
  await page.click("#record");
  await page.waitForFunction(() => window.renames.length === 1);
  assert.equal(
    await page.textContent("#status"),
    "Saved to /captures/Standup 21-12-2026 12-04-05 AM.mp4",
  );
  await page.click("#record");
  await page.fill("#liveName", "Standup");
  await page.click("#record");
  await page.waitForFunction(() => window.renames.length === 2);
  assert.match(await page.textContent("#status"), /Saved to \/captures\/demo.mp4.*Already exists/);
});

test("Separate audio is opt-in and resets when either input is disabled", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.addInitScript(() => {
    window.__TAURI__ = {
      core: {
        Channel: class {},
        invoke: async (cmd, data) => {
          if (cmd === "sources") return [{ id: "display-1", name: "Synthetic screen" }];
          if (cmd === "active") return false;
          if (cmd === "start") window.selection = data.options;
        },
      },
    };
  });
  await page.goto(new URL("../../standalone/native/ui/index.html", import.meta.url).href);
  await page.selectOption("#source", "display-1");
  await page.check("#mic");
  assert.equal(await page.isVisible("#separate"), false);
  await page.check("#audio");
  for (const id of ["mic", "audio"]) {
    assert.equal(await page.isChecked("#separate"), false);
    await page.check("#separate");
    await page.uncheck("#" + id);
    assert.equal(await page.isVisible("#separate"), false);
    await page.check("#" + id);
  }
  assert.equal(await page.isChecked("#separate"), false);
  await page.check("#separate");
  await page.click("#record");
  await page.waitForSelector("body.live");
  assert.equal(await page.evaluate(() => window.selection.separate), true);
});

test("Late meeting windows are suggested without overriding manual choices or recording", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.clock.install();
  await page.addInitScript(() => {
    window.__TAURI__ = {
      core: {
        invoke: async cmd => {
          if (cmd === "sources") {
            window.scans = (window.scans || 0) + 1;
            if (window.hold) return new Promise(resolve => (window.release = resolve));
            return [{ id: "display-1", name: "Screen" }, ...(window.extra || [])];
          }
          if (cmd === "start") window.started = true;
        },
      },
    };
  });
  await page.goto(new URL("../../standalone/native/ui/index.html", import.meta.url).href);
  await page.waitForFunction(() => document.querySelector("#source").options.length === 2);
  const arm = () =>
    page.evaluate(() => {
      window.extra = [];
      window.dispatchEvent(new CustomEvent("ownscreen-meeting-armed", { detail: "Zoom" }));
    });
  await arm();
  await page.evaluate(() => (window.extra = [{ id: "window-a", name: "Zoom Meeting" }]));
  await page.clock.fastForward(1100);
  assert.equal(await page.inputValue("#source"), "window-a");
  await arm();
  await page.evaluate(
    () =>
      (window.extra = [
        { id: "window-a", name: "Zoom Meeting" },
        { id: "window-b", name: "Zoom Webinar" },
      ]),
  );
  await page.clock.fastForward(1100);
  assert.equal(await page.inputValue("#source"), "");
  assert.deepEqual(await offered(page), ["", "window-a", "window-b"]);
  await arm();
  await page.evaluate(() => (window.hold = true));
  await page.clock.fastForward(1100);
  await page.selectOption("#source", "display-1");
  await page.evaluate(() => window.release([{ id: "window-a", name: "Zoom Meeting" }]));
  assert.equal(await page.inputValue("#source"), "display-1");
  await page.evaluate(() => (window.hold = false));
  await arm();
  const scans = await page.evaluate(() => window.scans);
  await page.clock.runFor(60000);
  assert.equal(await page.evaluate(() => window.scans), scans + 5);
  assert.equal(await page.evaluate(() => !!window.started), false);
});

test("screen bitrate targets persist, reach capture and can return to automatic", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 620 } });
  page.setDefaultTimeout(5000);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "platform", { value: "MacIntel" });
    window.__TAURI__ = {
      core: {
        Channel: class {},
        invoke: async (cmd, data) => {
          if (cmd === "active") return false;
          if (cmd === "sources") return [{ id: "window-1-42", name: "Fixture" }];
          if (cmd === "start") {
            window.lastStart = data.options;
            throw Error("Test capture");
          }
        },
      },
    };
  });
  await page.goto(new URL("../../standalone/native/ui/index.html", import.meta.url).href);
  assert.equal(await page.inputValue("#bitrate"), "Auto");
  for (const rate of ["Compact", "Standard", "High", "Auto"]) {
    await page.selectOption("#bitrate", rate);
    await page.reload();
    assert.equal(await page.inputValue("#bitrate"), rate);
    assert.equal(await page.isVisible("#rateNotice"), rate !== "Auto");
    await page.selectOption("#source", "window-1-42");
    await page.click("#record");
    await page.waitForFunction(() => window.lastStart);
    assert.equal(
      await page.evaluate(() => window.lastStart.bitrate),
      rate === "Auto" ? undefined : rate,
    );
  }
});

test("Meeting lookup recovers from empty and failed scans with a bounded retry budget", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.clock.install();
  await page.addInitScript(() => {
    window.scans = 0;
    window.__TAURI__ = {
      core: {
        invoke: async cmd => {
          if (cmd === "start") window.started = true;
          if (cmd !== "sources") return;
          window.scans++;
          if (window.fail) throw Error("Check permissions");
          return window.list || [];
        },
      },
    };
  });
  await page.goto(new URL("../../standalone/native/ui/index.html", import.meta.url).href);
  await page.waitForFunction(() => window.scans === 1);
  const arm = () =>
    page.evaluate(() =>
      window.dispatchEvent(new CustomEvent("ownscreen-meeting-armed", { detail: "Zoom" })),
    );
  await arm();
  await page.evaluate(() => (window.fail = true));
  await page.clock.runFor(1100);
  await page.evaluate(() => {
    window.fail = false;
    window.list = [
      { id: "display-1", name: "Screen" },
      { id: "window-z", name: "Zoom Meeting" },
    ];
  });
  await page.clock.runFor(2100);
  assert.equal(await page.inputValue("#source"), "window-z");
  assert.deepEqual(await offered(page), ["", "window-z"]);
  await page.evaluate(() => (window.fail = true));
  await arm();
  await page.clock.runFor(60000);
  assert.equal(await page.evaluate(() => window.scans), 10);
  assert.match(await page.textContent("#status"), /Check permissions/);
  await arm();
  await page.evaluate(() => {
    window.fail = false;
    window.list = [{ id: "portal", name: "Share" }];
  });
  await page.clock.runFor(60000);
  assert.equal(await page.evaluate(() => window.scans), 12);
  assert.equal(await page.locator("#source option").count(), 2);
  assert.equal(await page.inputValue("#source"), "");
  assert.equal(await page.evaluate(() => !!window.started), false);
});

test("Meet waits for the invited room and leaves ambiguous windows to the user", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.clock.install();
  await page.addInitScript(() => {
    window.titles = ["Meet - xyz-abcd-efg", "Google Meet"];
    window.__TAURI__ = {
      core: {
        invoke: async cmd => {
          if (cmd === "sources")
            return window.titles.map((name, i) => ({ name, id: "window-" + i }));
          if (cmd === "start") window.started = true;
        },
      },
    };
  });
  await page.goto(new URL("../../standalone/native/ui/index.html", import.meta.url).href);
  await page.waitForFunction(() => document.querySelector("#source").options.length === 3);
  const arm = () =>
    page.evaluate(() =>
      window.dispatchEvent(
        new CustomEvent("ownscreen-meeting-armed", {
          detail: { platform: "Google Meet", meetCode: "abc-defg-hij" },
        }),
      ),
    );
  await arm();
  await page.waitForFunction(() =>
    document.querySelector("#status").textContent.includes("After joining"),
  );
  assert.equal(await page.inputValue("#source"), "");
  await page.evaluate(() => window.titles.push("Meet – ABC-DEFG-HIJ - Chrome"));
  await page.clock.fastForward(1100);
  assert.equal(await page.inputValue("#source"), "window-2");
  await page.evaluate(() => window.titles.push("Google Meet - abc-defg-hij"));
  await arm();
  await page.waitForFunction(() => document.querySelector("#source").options.length === 5);
  assert.equal(await page.inputValue("#source"), "");
  assert.equal(await page.evaluate(() => window.started), undefined);
});
