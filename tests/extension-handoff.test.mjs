import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { createHandler } from "../helper/host.mjs";
import { desktopJoinedRoom } from "../chrome-extension/ai-helper.js";

test("The helper honors only fresh matching joins and ignores title and credentials", async t => {
  const folder = await mkdtemp(join(tmpdir(), "joins-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const handle = createHandler({ folder });
  const browser = {
    permissions: { contains: async () => true },
    runtime: { sendNativeMessage: (_, message) => handle(message) },
  };
  for (const [room, url] of [
    ["meet/abc-defg-hij", "https://meet.google.com/abc-defg-hij?private=query"],
    ["zoom/123", "https://us02.zoom.us/wc/123/join?pwd=private"],
    ["teams/1234", "https://teams.live.com/meet/1234"],
    ["teams/123456789", "https://teams.microsoft.com/l/meetup-join/123456789/0"],
  ]) {
    const digest = createHash("sha256").update(room).digest("hex");
    const path = join(folder, "joined-" + digest + "-example");
    assert.equal(await desktopJoinedRoom(url, browser), false);
    await writeFile(path, "");
    assert.equal(await desktopJoinedRoom(url, browser), true);
    const old = new Date(Date.now() - 121000);
    await utimes(path, old, old);
    assert.equal(await desktopJoinedRoom(url, browser), false);
  }
  assert.equal((await handle({ type: "meeting.joined", digest: "../" })).joined, false);
});
test("Missing permission, a failed, outdated or unresponsive helper keep prompts enabled", async () => {
  let calls = 0;
  const ask = (send, allowed = true) =>
    desktopJoinedRoom("https://zoom.us/j/123", {
      permissions: { contains: async () => allowed },
      runtime: {
        sendNativeMessage: () => {
          calls++;
          return send();
        },
      },
    });
  assert.equal(await ask(() => ({ ok: true, joined: true }), false), false);
  assert.equal(calls, 0);
  assert.equal(await ask(() => Promise.reject(Error("Missing"))), false);
  assert.equal(await ask(() => ({ ok: false })), false);
  assert.equal(await ask(() => new Promise(() => {})), false);
});
