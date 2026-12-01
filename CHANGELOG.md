# Changelog

## Unreleased

- The AI assistant settings are redesigned. Providers are cards in three groups: plans you already pay for, API keys, and Ollama for free on this computer. The model is chosen from a list with OwnScreen's recommendations first: the Codex CLI's models for the ChatGPT plan, the models your key can use for OpenAI, Anthropic and Gemini, OpenRouter's live list with prices, search and filters, and the models downloaded in Ollama. A model that is not listed can still be typed in. An API key is checked as soon as it is entered.
- The ChatGPT plan now runs through the Codex CLI you signed in to with `codex login`, like the Claude plan runs through Claude Code. The helper's own "Sign in with ChatGPT" and its token file are gone. The plans and Ollama show a setup checklist that checks itself every few seconds and at once when you come back to the page: allow the helper, install it, install the CLI, sign in (Ollama: start Ollama, download a model). Each step has its command with a copy button. "Check again" is gone. The helper reports whether each CLI is signed in and, for Codex, its models (helper 2.0.0; run the install command again).
- The AI assistant dialog no longer asks for provider, model and key: it uses the setup saved in the settings, shown as one line with a "Change" link. Summarize (Explain for screenshots), Ask and Translate are tabs. The result shows its title, summary, key points and action items as sections, with Copy, "Run again" and, for videos in the editor, "Use as recording title". A key typed into the dialog for one request is no longer possible. Before the AI setup is saved, the dialog only offers to open the settings.
- OpenRouter: the recommended models are now the newest Kimi, Gemini Flash, Claude Haiku, DeepSeek Flash and GPT mini, so the list stays current without an update, and the whole list is sorted newest first. The default OpenRouter model is now the newest Kimi (`~moonshotai/kimi-latest`) instead of `openai/gpt-4.1-mini`, in the extension and on the server (`AI_MODEL` still overrides it there). Thinking is turned off where the model allows it, so answers come faster and cheaper.

- "Delete recording" also deletes the copy saved to OneDrive or Google Drive: it moves to the recycle bin or trash there, and shared links stop working. If the online copy cannot be deleted, the recording is kept and an error is shown. Automatic cleanup of old recordings still keeps online copies.
- "Meine Aufnahmen" is now a page of its own in the extension: every video and screenshot kept in this browser as a card with preview, length and where it is saved, with filters, playback, download, sharing and delete. The editor and Settings always link to it.
- Videos saved to the recording folder get short names: the title and the day, such as "Screen recording 30-11-2026.mp4".
- The Google Drive folder dialog explains that Google's window only selects folders and that a new folder is created here in the next step.
- In the video editor, the left and right arrow keys jump 5 seconds back and forward.
- On "Meine Aufnahmen", a video plays inside its card's preview instead of below the card, with buttons for full screen and close in its corner.
- Sharing on "Meine Aufnahmen" opens a dialog instead of growing the card. Before a recording is online, the share panel (also in the editor and the popup) says to save it online first and marks OneDrive and Google Drive with their logo and a check mark when already signed in.
- Collections ("Sammlungen") on "Meine Aufnahmen": a sidebar lists all recordings, unsorted ones and your own collections. Create, rename, reorder (by dragging) and delete collections; deleting one keeps its recordings. Drag a card, or several selected cards, onto a collection to move it, or use the new "Move to…" button on each card. Every card has a checkbox (Shift selects a range); a bar at the bottom moves, downloads or deletes the selection. The Videos/Screenshots filter works inside a collection. On narrow windows the collections sit in a row above the cards.

- The web recorder and the portable recorder accept a shared screen in newer Firefox versions, which report its size only after its metadata. A source that never shows a picture asks to be chosen again instead of hanging or recording an empty video.
- The Firefox Add-ons package starts at version 0.1.0. Remote AI requests use Firefox's optional data permissions.
- The post-recording review prompt now appears every ten finished recordings with a "Don't ask again" checkbox, a personal header with portrait and ISO consulting link, and direct Chrome Web Store and Google review buttons with icons.
- Saved videos open again after their previous editor tab has closed.
- The editor has a two-row header like the web app: My recordings, Feedback, Settings, the theme switch and New recording on top, then the title with its date and a "…" menu. After a recording, the player and its side panel stay centred on wide screens.
- GitHub Actions runs the backend, extension and browser checks on pushes and pull requests. Dependabot monitors dependency updates.
- Sharing from the extension after saving to OneDrive or Google Drive offers "Anyone with the link", "My organization" and "Selected people". Selected people get an invitation email from Microsoft or Google, with an optional message. Saved contacts are suggested while typing and stay in this browser; Settings has a new "Kontakte" section to rename or delete them. "Copy link" creates the link with the current settings and copies it in one click. Link expiry and blocking downloads appear only where the account supports them; otherwise the panel says why.

## 1.5.3

- Added a Firefox build and aligned its recording start flow with Chrome.
- Kept Stop visible in the folded controls where space allows and improved theme picker spacing.
- Google Drive disconnect now revokes access for the connected account.
