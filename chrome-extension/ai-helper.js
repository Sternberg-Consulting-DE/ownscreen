// Talks to the OwnScreen helper on this computer (helper/ in the repository)
// through the browser's native messaging. The helper runs the user's own,
// signed-in Codex CLI (ChatGPT plan) or Claude Code (Claude plan).
export const HELPER_HOST = "com.sternberg_consulting.ownscreen";
// The ID the helper allows by default (helper/paths.mjs). Another copy, such as an
// unpacked one without the manifest key, adds its own ID with OWNSCREEN_EXTENSION_ID.
export const CHROME_EXTENSION_ID = "ndmbcajobcjkchmnjnncojfpiokcijfk";
export const HELPER_GUIDE = "https://github.com/Sternberg-Consulting-DE/ownscreen/tree/main/helper#readme";
const permission = { permissions: ["nativeMessaging"] };

export class HelperError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

// Chrome exposes sendNativeMessage only in fresh extension contexts after an
// optional nativeMessaging grant, not in pages that were already open.
export function helperApiReady() {
  return typeof globalThis.chrome?.runtime?.sendNativeMessage === "function";
}

// Must run directly from a click, before any other await.
export function requestHelperPermission() {
  const permissions = globalThis.chrome?.permissions;
  return permissions?.request ? permissions.request(permission) : Promise.resolve(helperApiReady());
}

export async function helperRequest(message) {
  const chrome = globalThis.chrome;
  if (!chrome?.runtime?.id) throw new HelperError("unavailable", "The helper works only in the OwnScreen extension.");
  if (chrome.permissions?.contains && !await chrome.permissions.contains(permission))
    throw new HelperError("permission", "Allow OwnScreen to use the helper on this computer.");
  if (typeof chrome.runtime.sendNativeMessage !== "function")
    throw new HelperError("reload", "Reload this tab to finish enabling the OwnScreen helper.");
  let reply;
  try { reply = await chrome.runtime.sendNativeMessage(HELPER_HOST, message); }
  catch (error) {
    // Chrome: "Specified native messaging host not found." Firefox: "No such native application …".
    // A helper registered for another extension ID: "Access to the specified native messaging host is forbidden."
    if (/not found|no such native application|forbidden/i.test(error?.message || "")) throw new HelperError("missing", "The OwnScreen helper is not installed on this computer.");
    console.warn("OwnScreen helper error:", error);
    throw new HelperError("failed", "The OwnScreen helper did not start or stopped unexpectedly.");
  }
  if (!reply?.ok) throw new HelperError(reply?.code || "failed", reply?.message || "The helper could not complete the request.");
  return reply;
}

// Native standalone installers published on GitHub Releases (no Node.js required).
export const HELPER_RELEASES = "https://github.com/Sternberg-Consulting-DE/ownscreen/releases/latest/download";
const HELPER_ASSETS = Object.freeze({
  mac: "OwnScreen-Helper-macOS.pkg",
  win: "OwnScreen-Helper-Windows-x64.exe",
  linux: "ownscreen-helper_amd64.deb",
});
export function helperDownload(os) {
  const file = HELPER_ASSETS[os] || HELPER_ASSETS.linux;
  return { file, url: `${HELPER_RELEASES}/${file}` };
}

const SYSTEMS = {
  mac: { name: "macOS", terminal: "Terminal", open: "press Cmd+Space, type “Terminal” and press Enter" },
  win: { name: "Windows", terminal: "PowerShell", open: "press the Windows key, type “PowerShell” and press Enter" },
  linux: { name: "Linux", terminal: "terminal", open: "open a terminal" },
};
const LANGUAGES = { de: "German", en: "English", fr: "French", es: "Spanish" };
// The CLI behind each plan (by helper route): how to install it and sign in.
// The "chatgpt" route has no CLI: the helper signs in with ChatGPT itself.
const CHATGPT = Object.freeze({ plan: "ChatGPT (Plus or Pro)", usage: "https://chatgpt.com/settings/usage" });
export const PLAN_CLIS = Object.freeze({
  chatgpt: Object.freeze({ ...CHATGPT, name: "OwnScreen helper" }),
  codex: Object.freeze({ ...CHATGPT, name: "Codex CLI", url: "https://developers.openai.com/codex/cli",
    install: () => "npm install -g @openai/codex", login: "codex login" }),
  claude: Object.freeze({ name: "Claude Code", plan: "Claude (Pro or Max)", url: "https://docs.claude.com/en/docs/claude-code",
    install: os => os === "win" ? "irm https://claude.ai/install.ps1 | iex" : "curl -fsSL https://claude.ai/install.sh | bash", login: "claude auth login", usage: "https://claude.ai/settings/usage" }),
});

// A prompt the user pastes into ChatGPT, Claude or Gemini, which then walks them
// through the setup. `labels` are the settings page's button texts in the user's language.
export function helperSetupPrompt({ route, os, browser, language, labels }) {
  const system = SYSTEMS[os] || SYSTEMS.linux, signIn = route === "chatgpt", cli = PLAN_CLIS[route] || PLAN_CLIS.codex;
  const download = helperDownload(os);
  const steps = [
    `Download and run the OwnScreen helper installer for ${system.name} (${download.file}):\n   ${download.url}`,
    ...signIn ? [] : [
      `Open ${system.terminal} (${system.open}) and install ${cli.name} (${cli.url}): paste \`${cli.install(os)}\` and press Enter.`,
      `Sign in once: run \`${cli.login}\` in ${system.terminal} and sign in with my ${cli.plan} account in the browser window that opens.`],
    `Go back to the OwnScreen settings, section “${labels.section}”. Each finished step there turns green by itself within a few seconds.`,
    ...signIn ? [`Click “${labels.signIn}” there and sign in with my ${cli.plan} account in the browser window that opens.`] : [],
  ];
  const how = signIn ? "lets me sign in with ChatGPT through a small open-source program on my computer, the OwnScreen helper"
    : `runs my own ${cli.name} through a small open-source program on my computer, the OwnScreen helper`;
  return [
    `Please help me set up the “OwnScreen helper” on my computer. I am not a technical person: guide me one step at a time, tell me exactly what to click or type, and wait for my answer before the next step. Reply in ${LANGUAGES[language] || "English"}.`,
    `Background: OwnScreen is a screen recorder for the browser. I want its AI assistant to use my ${cli.plan} subscription instead of an API key. OwnScreen ${how}. What it does and what it stores: ${HELPER_GUIDE}`,
    `My computer: ${system.name}. My browser: ${browser}.`,
    "Steps:\n" + steps.map((step, index) => `${index + 1}. ${step}`).join("\n"),
    `If a step fails, ask me to copy the exact message and explain what it means.`,
  ].join("\n\n");
}

// Only compare an exact room. Never pass the page URL, query, or tab title
// to the native messaging host. Older helpers leave the normal prompt intact.
export async function desktopJoinedRoom(url, browser, mode = "joined") {
  if (!browser.runtime?.sendNativeMessage || !browser.permissions?.contains) return false;
  let timer;
  try {
    const { protocol, hostname, pathname, username, password, port } = new URL(url);
    if (protocol !== "https:" || port || username || password) return false;
    let room;
    const parts = pathname.split("/").filter(Boolean);
    if (hostname === "meet.google.com" && parts.length === 1 && /^[a-z]{3}-[a-z]{4}-[a-z]{3}$/.test(parts[0]))
      room = "meet/" + parts[0];
    else if (/(^|\.)zoom\.us$/.test(hostname) && ["wc", "j"].includes(parts[0]) && /^\d+$/.test(parts[1]))
      room = "zoom/" + parts[1];
    else if (["teams.microsoft.com","teams.cloud.microsoft","teams.live.com"].includes(hostname) &&
      parts.length === 2 && parts[0] === "meet" && /^\d+$/.test(parts[1]))
      room = "teams/" + parts[1];
    else if (["teams.microsoft.com","teams.cloud.microsoft"].includes(hostname) &&
      parts[0] === "l" && parts[1] === "meetup-join" && parts[2]?.length > 8)
      room = "teams/" + parts[2];
    if (!room) return false;
    const check = async () => {
      if (!await browser.permissions.contains(permission)) return false;
      const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(room));
      const digest = Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, "0")).join("");
      const type = mode === "confirm" ? "meeting.confirm" : "meeting.joined";
      if (type === "meeting.confirm" && !room.startsWith("meet/")) return false;
      const reply = await browser.runtime.sendNativeMessage(HELPER_HOST, { type, digest });
      if (mode === "probe" && reply?.ok && reply.joined && reply.record && room.startsWith("meet/")) return "watch";
      return reply?.ok === true && reply.joined === true;
    };
    return await Promise.race([check(), new Promise(resolve => {
      timer = setTimeout(() => resolve(false), 650);
    })]);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
