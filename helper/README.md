# OwnScreen helper

The OwnScreen helper lets the AI assistant use plans you already pay for, instead of an API key:

- **ChatGPT plan** (Plus or Pro): the helper signs you in with ChatGPT.
- **Claude plan**: the helper uses the Claude Code you already signed in to on this computer.
- **Gemini**: the helper uses the Gemini CLI you already signed in to on this computer.

Browser extensions cannot start programs or receive sign-in callbacks themselves, so these plans need this small helper. Chrome, Edge, Brave, Chromium and Firefox start it only for OwnScreen ("native messaging"). It opens no network port, except a short-lived `127.0.0.1` port during the ChatGPT sign-in.

## Install

1. Install [Node.js](https://nodejs.org) 22 or later.
2. For Claude or Gemini: install [Claude Code](https://docs.claude.com/en/docs/claude-code) or [Gemini CLI](https://github.com/google-gemini/gemini-cli) and sign in once in a terminal (`claude` or `gemini`).
3. Download this `helper` folder and run, in a terminal in that folder:

   ```sh
   node install.mjs
   ```

4. In the OwnScreen settings, under **KI-Assistent / AI assistant**, choose a plan and click **Check again**.

Run `node install.mjs` again after you install Claude Code or Gemini CLI, so the helper finds them. It records your terminal's `PATH`, because browsers start helpers with a minimal one.

To remove it: `node install.mjs --uninstall`.

## What it does with your data

- Only the text, transcript or image you choose in the assistant is sent, to the plan you chose.
- Claude Code and Gemini CLI run in an empty temporary folder, with no tools, no MCP servers and no extensions. Text from a recording can produce an answer, never an action.
- The ChatGPT sign-in follows OpenAI's [Sign in with ChatGPT for open-source apps](https://developers.openai.com/siwc/token-sharing-open-source). Its tokens are stored only in `chatgpt.json` in the OwnScreen data folder, readable only by your user account:
  - macOS: `~/Library/Application Support/OwnScreen`
  - Linux: `~/.local/share/ownscreen`
  - Windows: `%LOCALAPPDATA%\OwnScreen`

  "Sign out of ChatGPT" in the settings revokes and deletes them. Usage counts toward your ChatGPT plan; manage it at [chatgpt.com/settings/usage](https://chatgpt.com/settings/usage).

## Limits

- Gemini CLI is used for text and transcripts only, not images.
- On Windows, Claude Code and Gemini CLI must be installed as `.exe` programs to be found.
