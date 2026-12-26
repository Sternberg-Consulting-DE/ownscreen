import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { fileURLToPath } from "node:url";
test("Image analysis sends only reviewed edited pixels and honors local-only mode and rejected sessions", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 960, height: 800 } });
  page.setDefaultTimeout(5000);
  await page.route("https://studio.test/**", route => {
    const path = new URL(route.request().url()).pathname.slice(1);
    return route.fulfill({
      path: fileURLToPath(new URL("../../standalone/native/ui/" + path, import.meta.url)),
    });
  });
  await page.addInitScript(() => {
    window.sent = [];
    window.localMode = true;
    window.__TAURI__ = {
      core: {
        invoke: async (cmd, data) => {
          if (cmd === "sources") return [{ name: "Test", id: "demo" }];
          if (cmd === "screenshot") {
            const c = document.createElement("canvas");
            c.width = 400;
            c.height = 300;
            const ctx = c.getContext("2d");
            ctx.fillStyle = "#fff";
            ctx.fillRect(0, 0, 400, 300);
            return (await new Promise(resolve => c.toBlob(resolve))).arrayBuffer();
          }
          if (cmd === "local_only") return window.localMode;
          if (cmd === "local_models") return ["vision:local"];
          if (cmd === "assistant_status") {
            if (window.denied) throw Error("Sign in first");
            return data.provider === "codex" ? "ChatGPT" : "Claude.ai";
          }
          if (cmd === "analyze_image") {
            window.sent.push(data.analysis);
            if (window.failed) throw Error("Model unavailable");
            return "Answer <b>test</b>";
          }
          return false;
        },
      },
    };
  });
  await page.goto("https://studio.test/index.html");
  await page.selectOption("#source", "demo");
  await page.click("#photo");
  await page.click("#snap");
  await page.waitForSelector("#draft");
  await page.selectOption("#tool", "redact");
  const box = await page.locator("#draft").boundingBox();
  await page.mouse.move(box.x + 25, box.y + 25);
  await page.mouse.down();
  await page.mouse.move(box.x + 150, box.y + 150);
  await page.mouse.up();
  await page.click("#inspectPhoto");
  await page.waitForSelector("#vision[open]");
  assert.equal(await page.locator("#visionProvider option").count(), 2);
  await page.selectOption("#visionProvider", "ollama");
  assert.ok(await page.isDisabled("#visionSend"));
  await page.selectOption("#visionLocal", "vision:local");
  await page.fill("#visionQuestion", "What is visible?");
  assert.equal(await page.evaluate(() => window.sent.length), 0);
  const preview = await page.evaluate(() => {
    const img = document.querySelector("#visionPreview");
    const c = document.createElement("canvas");
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const ctx = c.getContext("2d");
    ctx.drawImage(img, 0, 0);
    return {
      dark: ctx.getImageData(50, 50, 1, 1).data[0],
      light: ctx.getImageData(375, 275, 1, 1).data[0],
      data: img.src.split(",")[1],
    };
  });
  assert.ok(preview.dark < 10 && preview.light > 245);
  await page.click("#visionSend");
  assert.deepEqual(await page.evaluate(() => window.sent[0]), {
    provider: "ollama",
    model: "vision:local",
    account: "",
    question: "What is visible?",
    consent: true,
    image: preview.data,
  });
  assert.equal(await page.inputValue("#visionAnswer"), "Answer <b>test</b>");
  await page.click("#visionClose");
  await page.waitForFunction(() => !document.querySelector("#visionPreview").hasAttribute("src"));
  assert.equal(await page.inputValue("#visionAnswer"), "");
  await page.evaluate(() => {
    window.localMode = false;
    window.denied = true;
  });
  await page.click("#inspectPhoto");
  await page.waitForSelector("#vision[open]");
  await page.selectOption("#visionProvider", "codex");
  await page.waitForFunction(() =>
    document.querySelector("#visionStatus").textContent.includes("Sign in"),
  );
  assert.ok(await page.isDisabled("#visionSend"));
  await page.evaluate(() => {
    window.denied = false;
    window.failed = true;
  });
  await page.selectOption("#visionProvider", "claude");
  await page.waitForSelector("#visionSend:enabled");
  assert.equal(await page.evaluate(() => window.sent.length), 1);
  await page.click("#visionSend");
  assert.match(await page.innerText("#visionStatus"), /Model unavailable/);
  assert.equal(await page.evaluate(() => window.sent.length), 2);
  await page.evaluate(() => {
    window.failed = false;
  });
  await page.selectOption("#visionProvider", "codex");
  await page.fill("#visionModel", "demo");
  await page.fill("#visionQuestion", " ");
  assert.ok(await page.isDisabled("#visionSend"));
  await page.fill("#visionQuestion", "Describe");
  await page.click("#visionSend");
  assert.deepEqual(
    await page.evaluate(() => window.sent.map(a => [a.provider, a.account, a.model])),
    [
      ["ollama", "", "vision:local"],
      ["claude", "Claude.ai", ""],
      ["codex", "ChatGPT", "demo"],
    ],
  );
  // The connected plan is chosen already, and the image still waits for a click.
  await page.click("#visionClose");
  await page.evaluate(() => localStorage.setItem("ownscreen.assistant", "claude"));
  await page.click("#inspectPhoto");
  await page.waitForSelector("#visionSend:enabled");
  assert.equal(await page.inputValue("#visionProvider"), "claude");
  assert.equal(await page.evaluate(() => window.sent.length), 3);
});
