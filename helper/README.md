# OwnScreen helper

The OwnScreen helper lets the AI assistant use plans you already pay for, instead of an API key:

- **ChatGPT plan** (Plus or Pro): the helper signs you in with ChatGPT.
- **Claude plan**: the helper uses the Claude Code you already signed in to on this computer.

Browser extensions cannot start programs or receive sign-in callbacks themselves, so these plans need this small helper. Chrome, Edge, Brave, Chromium and Firefox start it only for OwnScreen ("native messaging"). It opens no network port, except a short-lived `127.0.0.1` port during the ChatGPT sign-in.

## Why a helper?

ChatGPT and Claude don't let other apps use their plans directly. A plan is meant for the provider's own apps; other apps get an API key, billed per use.

- **ChatGPT** allows open-source apps to use a plan through [Sign in with ChatGPT](https://developers.openai.com/siwc/token-sharing-open-source). Its sign-in must return to `127.0.0.1` on your computer, and its tokens must not be kept in the browser. A browser extension can do neither.
- **Claude** has no sign-in for other apps. Your plan works only in Claude's own programs, such as Claude Code. The helper runs the Claude Code you already signed in to.
- **Gemini**: Google stopped serving personal Google AI plans in Gemini CLI on June 18, 2026. Use Gemini with an API key instead; it needs no helper.

Browser extensions may not start programs or receive a sign-in on your computer, so this small program does it. With an API key you don't need the helper.

## Install

1. Install [Node.js](https://nodejs.org) 22 or later.
2. For Claude: install [Claude Code](https://docs.claude.com/en/docs/claude-code) (on Windows with its native installer, not npm) and sign in once in a terminal with `claude`.
3. Paste one command into a terminal and press Enter:

   - macOS and Linux (Terminal):

     ```sh
     curl -fsSL https://raw.githubusercontent.com/Sternberg-Consulting-DE/ownscreen/main/helper/get.sh | sh
     ```

   - Windows (PowerShell):

     ```powershell
     irm https://raw.githubusercontent.com/Sternberg-Consulting-DE/ownscreen/main/helper/get.ps1 | iex
     ```

   It downloads this folder to a temporary place and runs `node install.mjs`. You can also download the folder yourself and run `node install.mjs` in it.

4. In the OwnScreen settings, under **KI-Assistent / AI assistant**, choose a plan and click **Check again**.

Not sure how? Click **Copy instructions for your AI assistant** in the settings and paste them into ChatGPT, Claude or Gemini. It walks you through these steps for your computer.

Run the install command again after you install Claude Code, so the helper finds it. It records your terminal's `PATH`, because browsers start helpers with a minimal one.

To remove it: `node install.mjs --uninstall`, or `curl -fsSL …/get.sh | sh -s -- --uninstall` on macOS and Linux.

## What it does with your data

- Only the text, transcript or image you choose in the assistant is sent, to the plan you chose.
- Claude Code runs in an empty temporary folder, with no tools, no MCP servers and no user or project settings. Text from a recording can produce an answer, never an action.
- On computers managed by an organization, Claude Code may also apply the organization's own policy (for example hooks) to each request.
- The ChatGPT sign-in follows OpenAI's [Sign in with ChatGPT for open-source apps](https://developers.openai.com/siwc/token-sharing-open-source). Its tokens are stored only in `chatgpt.json` in the OwnScreen data folder, readable only by your user account:
  - macOS: `~/Library/Application Support/OwnScreen`
  - Linux: `~/.local/share/ownscreen`
  - Windows: `%LOCALAPPDATA%\OwnScreen`

  "Sign out of ChatGPT" in the settings revokes and deletes them. Usage counts toward your ChatGPT plan; manage it at [chatgpt.com/settings/usage](https://chatgpt.com/settings/usage).

## Limits

- On Windows, Claude Code must be installed with its native installer (`claude.exe`) to be found.
