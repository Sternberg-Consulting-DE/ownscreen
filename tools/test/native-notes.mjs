import { fileURLToPath } from "node:url";
import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";

test("Transcript review is local, each provider requires an explicit send and notes clear on close", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 520, height: 580 } });
  page.setDefaultTimeout(4000);
  await page.addInitScript(() => {
    window.calls = [];
    window.__TAURI__ = {
      core: {
        invoke: async (cmd, data) => {
          window.calls.push({ cmd, data });
          if (cmd === "sources") return [];
          if (cmd === "local_transcript") return "Meet on Monday.";
          if (cmd === "assistant_status")
            return data.provider === "codex" ? "ChatGPT" : "Claude.ai";
          if (cmd === "summarize") return "Test summary";
          if (cmd === "save_notes") return "Notes-test.txt";
          return false;
        },
      },
    };
  });
  await page.goto(new URL("../../standalone/native/ui/index.html", import.meta.url).href);
  for (const provider of ["codex", "claude"]) {
    await page.evaluate(() => {
      window.calls = [];
      window.openNotes("fixture.mp4");
    });
    assert.equal(await page.inputValue("#transcript"), "");
    await page.click("#transcribe");
    assert.equal(await page.inputValue("#transcript"), "Meet on Monday.");
    assert.equal(await page.isDisabled("#summarize"), true);
    await page.fill("#transcript", "Edited");
    await page.selectOption("#provider", provider);
    assert.equal(await page.evaluate(() => window.calls.some(c => c.cmd === "summarize")), false);
    await page.click("#summarize");
    assert.deepEqual(
      await page.evaluate(() => window.calls.find(c => c.cmd === "summarize").data),
      { provider, account: provider === "codex" ? "ChatGPT" : "Claude.ai", text: "Edited" },
    );
    await page.keyboard.press("Escape");
    assert.equal(await page.isVisible("#notes"), true);
    await page.click("#saveNotes");
    assert.deepEqual(
      await page.evaluate(() => window.calls.find(c => c.cmd === "save_notes").data),
      { name: "fixture.mp4", transcript: "Edited", summary: "Test summary" },
    );
    await page.click("#closeNotes");
    assert.equal(await page.isVisible("#notes"), false);
  }
});

test("Custom transcript questions keep previous answers and separate model preferences", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(4000);
  await page.addInitScript(() => {
    window.requests = [];
    window.__TAURI__ = {
      core: {
        invoke: async (cmd, data) => {
          if (cmd === "sources") return [];
          if (cmd === "assistant_status")
            return data.provider === "codex" ? "ChatGPT" : "Claude.ai";
          if (cmd === "summarize") {
            window.requests.push(data);
            return "Monday";
          }
        },
      },
    };
  });
  await page.goto(new URL("../../standalone/native/ui/index.html", import.meta.url).href);
  await page.evaluate(() => window.openNotes("fixture.mp4"));
  await page.fill("#transcript", "Meet on Monday");
  await page.fill("#summary", "Previous");
  await page.selectOption("#provider", "codex");
  await page.fill("#aiModel", "model-1");
  await page.fill("#aiQuestion", "When?");
  await page.selectOption("#provider", "claude");
  assert.equal(await page.inputValue("#aiModel"), "");
  await page.selectOption("#provider", "codex");
  assert.equal(await page.inputValue("#aiModel"), "model-1");
  assert.deepEqual(await page.evaluate(() => window.requests), []);
  await page.click("#summarize");
  assert.deepEqual(await page.evaluate(() => window.requests), [
    {
      provider: "codex",
      account: "ChatGPT",
      model: "model-1",
      question: "When?",
      text: "Meet on Monday",
    },
  ]);
  assert.equal(await page.inputValue("#summary"), "Previous\n\nWhen?\nMonday");
  await page.click("#closeNotes");
  await page.click("#closeNotes");
  assert.equal(await page.inputValue("#aiQuestion"), "");
});

test("Local speech options persist, report progress and send no transcript to an AI provider", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.addInitScript(() => {
    window.__TAURI__ = {
      core: {
        invoke: async (cmd, data) => {
          if (cmd === "sources") return [];
          if (cmd === "local_transcript") {
            window.speech = data;
            window.dispatchEvent(new CustomEvent("ownscreen-transcribing", { detail: 600 }));
            return new Promise(resolve => {
              window.finishSpeech = resolve;
            });
          }
          if (cmd === "summarize" || cmd === "assistant_status") window.outbound = true;
        },
      },
    };
  });
  await page.goto(new URL("../../standalone/native/ui/index.html", import.meta.url).href);
  await page.evaluate(() => window.openNotes("fixture.mp4"));
  await page.selectOption("#speechLanguage", "de");
  await page.check("#speechTimes");
  await page.reload();
  await page.evaluate(() => window.openNotes("fixture.mp4"));
  await page.click("#transcribe");
  assert.deepEqual(await page.evaluate(() => window.speech), {
    name: "fixture.mp4",
    language: "de",
    timestamps: true,
  });
  assert.match(await page.textContent("#notesState"), /minute 10/);
  await page.evaluate(() => window.finishSpeech("[00:10:00.000] Beispiel"));
  assert.equal(await page.inputValue("#transcript"), "[00:10:00.000] Beispiel");
  assert.equal(await page.evaluate(() => !!window.outbound), false);
});

test("Local AI only reopens with online providers blocked and never sends a prompt on selection", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.addInitScript(() => {
    window.calls = [];
    window.__TAURI__ = {
      core: {
        invoke: async (cmd, data) => {
          if (cmd === "local_only") {
            if (data) localStorage.setItem("only", JSON.stringify(data.enabled));
            return localStorage.getItem("only") === "true";
          }
          if (cmd === "sources") return [];
          if (cmd === "local_models") return ["small:latest", "other:2b"];
          if (["local_summary", "assistant_status", "summarize"].includes(cmd))
            window.calls.push({ cmd, data });
          if (cmd === "local_summary") return "Monday";
        },
      },
    };
  });
  await page.goto(new URL("../../standalone/native/ui/index.html", import.meta.url).href);
  await page.evaluate(() => window.openNotes("fixture.mp4"));
  await page.check("#localOnly");
  await page.reload();
  await page.evaluate(() => window.openNotes("fixture.mp4"));
  assert.equal(await page.isChecked("#localOnly"), true);
  assert.equal(await page.isDisabled('#provider option[value="codex"]'), true);
  assert.equal(await page.isDisabled('#provider option[value="claude"]'), true);
  await page.fill("#transcript", "Meet Monday");
  await page.selectOption("#provider", "ollama");
  await page.selectOption("#localModel", "other:2b");
  assert.deepEqual(await page.evaluate(() => window.calls), []);
  await page.fill("#aiQuestion", "When?");
  await page.click("#summarize");
  assert.equal(await page.inputValue("#summary"), "When?\nMonday");
  assert.deepEqual(await page.evaluate(() => window.calls), [
    { cmd: "local_summary", data: { model: "other:2b", text: "Meet Monday", question: "When?" } },
  ]);
  await page.uncheck("#localOnly");
  assert.equal(await page.isDisabled('#provider option[value="codex"]'), false);
  assert.equal(await page.isDisabled("#summarize"), true);
});

test("Speaker labels use shared echo suppression and preserve simultaneous replies", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.route("https://studio.test/**", route =>
    route.fulfill({
      path: fileURLToPath(
        new URL(
          "../../standalone/native/ui/" + new URL(route.request().url()).pathname.slice(1),
          import.meta.url,
        ),
      ),
    }),
  );
  await page.addInitScript(() => {
    window.__TAURI__ = {
      core: {
        invoke: async (cmd, data) => {
          if (cmd === "sources") return [];
          if (cmd === "local_transcript" && data.speakers)
            return {
              others: [{ start: 0, end: 2, text: "Guten Morgen" }],
              me: [
                { start: 0.1, end: 2, text: "Guten Morgen!" },
                { start: 0.25, end: 0.9, text: "Hallo" },
                { start: 3.25, end: 5, text: "Alles klar" },
              ],
            };
        },
      },
    };
  });
  await page.goto("https://studio.test/index.html");
  await page.evaluate(() => window.openNotes("meeting.mp4"));
  await page.check("#speechSources");
  await page.check("#speechTimes");
  await page.selectOption("#speechLanguage", "de");
  await page.click("#transcribe");
  await page.waitForFunction(() => document.querySelector("#transcript").value);
  assert.equal(
    await page.inputValue("#transcript"),
    "[00:00:00.000] Andere: Guten Morgen · Ich: Hallo\n[00:00:03.250] Ich: Alles klar",
  );
});
