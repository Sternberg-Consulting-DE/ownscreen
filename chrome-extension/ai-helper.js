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

// Must run directly from a click, before any other await.
export function requestHelperPermission() {
  const permissions = globalThis.chrome?.permissions;
  return permissions?.request ? permissions.request(permission) : Promise.resolve(Boolean(globalThis.chrome?.runtime?.sendNativeMessage));
}

export async function helperRequest(message) {
  const chrome = globalThis.chrome;
  if (!chrome?.runtime?.id) throw new HelperError("unavailable", "The helper works only in the OwnScreen extension.");
  if (chrome.permissions?.contains && !await chrome.permissions.contains(permission))
    throw new HelperError("permission", "Allow OwnScreen to use the helper on this computer.");
  let reply;
  try { reply = await chrome.runtime.sendNativeMessage(HELPER_HOST, message); }
  catch (error) {
    // Chrome: "Specified native messaging host not found." Firefox: "No such native application …".
    // A helper registered for another extension ID: "Access to the specified native messaging host is forbidden."
    if (/not found|no such native application|forbidden/i.test(error?.message || "")) throw new HelperError("missing", "The OwnScreen helper is not installed on this computer.");
    throw new HelperError("failed", "The OwnScreen helper did not start or stopped unexpectedly.");
  }
  if (!reply?.ok) throw new HelperError(reply?.code || "failed", reply?.message || "The helper could not complete the request.");
  return reply;
}

// One command installs the helper: get.sh on macOS and Linux, get.ps1 on Windows.
export const HELPER_SOURCE = "https://raw.githubusercontent.com/Sternberg-Consulting-DE/ownscreen/main/helper";
export function helperInstallCommand(os, extensionId) {
  const id = /^[a-p]{32}$/.test(extensionId || "") && extensionId !== CHROME_EXTENSION_ID ? extensionId : "";
  return os === "win" ? `${id ? `$env:OWNSCREEN_EXTENSION_ID='${id}'; ` : ""}irm ${HELPER_SOURCE}/get.ps1 | iex`
    : `curl -fsSL ${HELPER_SOURCE}/get.sh | ${id ? `OWNSCREEN_EXTENSION_ID=${id} ` : ""}sh`;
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
export function helperSetupPrompt({ route, os, browser, language, labels, extensionId }) {
  const system = SYSTEMS[os] || SYSTEMS.linux, signIn = route === "chatgpt", cli = PLAN_CLIS[route] || PLAN_CLIS.codex;
  const command = helperInstallCommand(os, extensionId);
  const steps = [
    `Open ${system.terminal} (${system.open}). Check Node.js with \`node --version\`. It must be version 22 or later. If it is missing or older, help me install the LTS version from https://nodejs.org, then open a new ${system.terminal} window.`,
    ...signIn ? [] : [
      `Install ${cli.name} (${cli.url}): paste \`${cli.install(os)}\` into ${system.terminal} and press Enter.`,
      `Sign in once: run \`${cli.login}\` in ${system.terminal} and sign in with my ${cli.plan} account in the browser window that opens.`],
    `Install the OwnScreen helper: paste this command into ${system.terminal} and press Enter. It should end with “The OwnScreen helper is installed.”\n   ${command}`,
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
    `If a step fails, ask me to copy the exact message from ${system.terminal} and explain what it means. Avoid commands that need administrator rights (sudo) unless there is no other way.`,
  ].join("\n\n");
}
