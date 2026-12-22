import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";

async function setup(t, platform = "Win32") {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 520, height: 550 } });
  page.setDefaultTimeout(5000);
  await page.addInitScript(platform => {
    Object.defineProperty(navigator, "platform", { value: platform });
    window.actions = [];
    window.__TAURI__ = {
      core: {
        Channel: class {
          constructor() {
            window.ended = this;
          }
        },
        invoke: async (cmd, data) => {
          if (cmd === "start") window.startTicket = data.meetingTicket;
          if (cmd === "wait_for_meet")
            return data.code ? new Promise(resolve => (window.admit = resolve)) : false;
          if (cmd === "sources" && window.rooms) return window.rooms;
          if (cmd === "call_present") {
            window.actions.push(data.platform);
            if (window.unknown) throw Error("Lost");
            return Boolean(window.present);
          }
          if (cmd === "sources")
            return [
              { id: "display-1", name: "Display" },
              { id: "window-2", name: "Zoom Meeting" },
              { id: "portal", name: "Portal" },
            ];
          if (cmd === "compact_controls") {
            window.actions.push(data.action);
            if (window.delay && data.action === "collapse")
              return new Promise(resolve => (window.release = () => resolve(true)));
            if (window.fail === data.action) throw Error("Unavailable");
            return platform !== "Wayland";
          }
          if (["start", "pause", "resume", "stop"].includes(cmd)) window.actions.push(cmd);
          if (cmd === "pause") return 2300;
          if (cmd === "stop") return "meeting.mp4";
          return false;
        },
      },
    };
  }, platform);
  await page.goto(new URL("../../standalone/native/ui/index.html", import.meta.url).href);
  await page.selectOption("#source", "display-1");
  return page;
}
async function begin(t, opt = true) {
  const page = await setup(t);
  await page.evaluate(() => {
    document.getElementById("detectCalls").checked = true;
    window.dispatchEvent(new CustomEvent("ownscreen-meeting-armed", { detail: "Zoom" }));
  });
  await page.waitForSelector("#callOption");
  assert.equal(await page.inputValue("#source"), "window-2");
  assert.equal(await page.isChecked("#callStop"), false);
  if (opt) await page.check("#callStop");
  await page.clock.install();
  await page.click("#record");
  await page.waitForSelector("body.live");
  return page;
}
async function send(page, detail = "Zoom", event = "ended") {
  await page.evaluate(
    ([detail, event]) =>
      window.dispatchEvent(new CustomEvent("ownscreen-call-" + event, { detail })),
    [detail, event],
  );
}
test("Call loss waits for reconnection and rechecks both directions before saving once", async t => {
  const p = await begin(t);
  await send(p, "Slack");
  await p.clock.runFor(46000);
  await send(p);
  await p.clock.runFor(12000);
  await send(p, "Zoom", "returned");
  await p.clock.runFor(46000);
  assert.deepEqual(await p.evaluate(() => window.actions), ["start"]);
  await send(p);
  await p.clock.runFor(16000);
  assert.ok(await p.isVisible("#continueCall"));
  await p.clock.runFor(30000);
  assert.deepEqual(await p.evaluate(() => window.actions), ["start", "Zoom", "Zoom", "stop"]);
  assert.ok(await p.isHidden("#continueCall"));
});
test("A compact warning can be cancelled permanently for this recording", async t => {
  const p = await begin(t);
  await p.click("#compact");
  await p.setViewportSize({ width: 420, height: 116 });
  await send(p);
  await p.clock.runFor(16000);
  const box = await p.locator("#continueCall").boundingBox();
  assert.ok(box.y >= 0 && box.y + box.height <= 116 && box.x + box.width <= 420);
  await p.click("#continueCall");
  await send(p);
  await p.clock.runFor(46000);
  assert.deepEqual(await p.evaluate(() => window.actions), ["start", "collapse", "Zoom"]);
});
test("Unknown audio, resumed output, and pause never stop a recording", async t => {
  const p = await begin(t);
  await p.evaluate(() => (window.unknown = true));
  await send(p);
  await p.clock.runFor(46000);
  await p.evaluate(() => (window.unknown = false));
  await send(p);
  await p.clock.runFor(17000);
  await p.evaluate(() => (window.present = true));
  await p.clock.runFor(30000);
  await p.evaluate(() => (window.present = false));
  await send(p);
  await p.clock.runFor(17000);
  await p.click("#pause");
  await p.clock.runFor(30000);
  assert.deepEqual(await p.evaluate(() => window.actions), [
    "start",
    "Zoom",
    "Zoom",
    "Zoom",
    "Zoom",
    "pause",
  ]);
});
test("Meeting detection without explicit opt-in never schedules a stop", async t => {
  const p = await begin(t, false);
  await send(p);
  await p.clock.runFor(46000);
  assert.deepEqual(await p.evaluate(() => window.actions), ["start"]);
});

test("Automatic start requires an explicit choice, a confirmed join and the same unique window", async t => {
  const p = await setup(t);
  await p.evaluate(() => {
    window.rooms = [{ id: "window-1", name: "Meet - abc-defg-hij" }];
  });
  const arm = async () => {
    await p.evaluate(() =>
      window.dispatchEvent(
        new CustomEvent("ownscreen-meeting-armed", {
          detail: { platform: "Google Meet", meetCode: "abc-defg-hij", automatic: true, ticket: 3 },
        }),
      ),
    );
    await p.waitForSelector("#cancelMeet");
  };
  await p.evaluate(() =>
    window.dispatchEvent(
      new CustomEvent("ownscreen-meeting-armed", {
        detail: { platform: "Google Meet", meetCode: "abc-defg-hij", automatic: true },
      }),
    ),
  );
  await p.waitForFunction(() =>
    document.querySelector("#status").textContent.includes("unavailable"),
  );
  await arm();
  await p.click("#cancelMeet");
  await p.evaluate(() => window.admit(true));
  await arm();
  await p.evaluate(() => window.admit(false));
  await p.waitForFunction(() =>
    document.querySelector("#status").textContent.includes("not confirmed"),
  );
  await arm();
  await p.evaluate(() => {
    window.rooms.push({ ...window.rooms[0], id: "window-3" });
    window.admit(true);
  });
  await p.waitForFunction(() =>
    document.querySelector("#status").textContent.includes("window changed"),
  );
  assert.deepEqual(await p.evaluate(() => window.actions), []);
  await p.evaluate(() => window.rooms.pop());
  await arm();
  await p.evaluate(() => window.admit(true));
  await p.waitForSelector("body.live");
  assert.deepEqual(await p.evaluate(() => window.actions), ["start"]);
});

test("Join only cancels a pending confirmation and automatic countdown, preserving manual controls", async t => {
  const p = await setup(t);
  await p.getByText("Recording name and timing", { exact: true }).click();
  await p.selectOption("#countdown", "5");
  const arm = async () => {
    await p.evaluate(() => {
      window.rooms = [{ id: "window-1", name: "Meet - abc-defg-hij" }];
      window.dispatchEvent(
        new CustomEvent("ownscreen-meeting-armed", {
          detail: { platform: "Google Meet", meetCode: "abc-defg-hij", automatic: true, ticket: 7 },
        }),
      );
    });
    await p.waitForSelector("#cancelMeet");
  };
  const join = () => p.evaluate(() => window.dispatchEvent(new Event("ownscreen-cancel-meet")));
  await arm();
  await join();
  await p.evaluate(() => window.admit(true));
  assert.equal(await p.innerText("#record"), "Start recording");
  await arm();
  await p.evaluate(() => window.admit(true));
  await p.waitForFunction(
    () => document.querySelector("#record").textContent === "Cancel countdown",
  );
  await join();
  assert.equal(await p.innerText("#record"), "Start recording");
  assert.deepEqual(await p.evaluate(() => window.actions), []);
  await p.click("#record");
  await join();
  assert.equal(await p.innerText("#record"), "Cancel countdown");
  await p.click("#record");
  await p.selectOption("#countdown", "0");
  await arm();
  await p.evaluate(() => window.admit(true));
  await p.waitForSelector("body.live");
  assert.equal(await p.evaluate(() => window.startTicket), 7);
  await join();
  assert.equal(await p.innerText("#record"), "Stop and save");
  await p.click("#record");
});
