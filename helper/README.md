# OwnScreen helper

The OwnScreen helper lets the AI assistant use plans you already pay for, instead of an API key:

- **ChatGPT plan** (Plus or Pro): the helper runs the [Codex CLI](https://developers.openai.com/codex/cli) you signed in to with `codex login`.
- **Claude plan** (Pro or Max): the helper runs the [Claude Code](https://docs.claude.com/en/docs/claude-code) you signed in to with `claude auth login`.

Browser extensions cannot start programs, so these plans need this small helper. Chrome, Edge, Brave, Chromium and Firefox start it only for OwnScreen ("native messaging"). It opens no network port and stores no sign-in of its own.

## Why a helper?

ChatGPT and Claude don't let other apps use their plans directly. A plan is meant for the provider's own apps, such as the Codex CLI and Claude Code; other apps get an API key, billed per use. The helper starts your own copy of those apps, the same way you would in a terminal.

- **Gemini**: Google stopped serving personal Google AI plans in Gemini CLI on June 18, 2026. Use Gemini with an API key instead; it needs no helper.

With an API key, or with Ollama on this computer, you don't need the helper.

## Install

The settings under **KI-Assistent / AI assistant** show these steps as a checklist. Each step turns green by itself within a few seconds, and each command has a copy button.

1. Install [Node.js](https://nodejs.org) 22 or later.
2. Install the CLI for your plan and sign in once:
   - ChatGPT: `npm install -g @openai/codex`, then `codex login`.
   - Claude: `curl -fsSL https://claude.ai/install.sh | bash` (Windows: `irm https://claude.ai/install.ps1 | iex`), then `claude auth login`.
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

Not sure how? Click **Copy instructions for ChatGPT, Claude or Gemini** in the settings and paste them into an AI assistant. It walks you through these steps for your computer.

Run the install command again after you install a CLI, so the helper finds it. It records your terminal's `PATH`, because browsers start helpers with a minimal one.

To remove it: `node install.mjs --uninstall`, or `curl -fsSL …/get.sh | sh -s -- --uninstall` on macOS and Linux.

## What it does with your data

- Only the text, transcript or image you choose in the assistant is sent, to the plan you chose.
- The settings ask the helper whether each CLI is installed, its version, whether it is signed in, and (Codex CLI) which models it offers. Nothing else from the CLI, such as your account's e-mail address, reaches OwnScreen.
- Each request runs in an empty temporary folder, which is deleted afterwards:
  - Codex CLI: `codex exec` with a read-only sandbox, no shell, apps, plugins or web search, without your `config.toml` (so without MCP servers) and without saving the session.
  - Claude Code: no tools, no MCP servers, no user or project settings, and no saved session.
  Text from a recording can produce an answer, never an action.
- On computers managed by an organization, the CLIs may also apply the organization's own policy to each request.
- Usage counts toward your plan. Manage it at [chatgpt.com/settings/usage](https://chatgpt.com/settings/usage) or [claude.ai/settings/usage](https://claude.ai/settings/usage).

## Limits

- On Windows, Claude Code must be installed with its native installer (`claude.exe`) to be found.
- On Windows, the ChatGPT plan does not work yet: npm installs the Codex CLI as `codex.cmd`, which the helper cannot start without a shell. Use an API key or Ollama there for now.
