# Changelog

## Unreleased

- The web recorder and the portable recorder accept a shared screen in newer Firefox versions, which report its size only after its metadata. A source that never shows a picture asks to be chosen again instead of hanging or recording an empty video.
- The post-recording review prompt now appears every ten finished recordings with a "Don't ask again" checkbox, a personal header with portrait and ISO consulting link, and direct Chrome Web Store and Google review buttons with icons.
- Saved videos open again after their previous editor tab has closed.
- The editor has a two-row header like the web app: My recordings, Feedback, Settings, the theme switch and New recording on top, then the title with its date and a "…" menu. After a recording, the player and its side panel stay centred on wide screens.
- GitHub Actions runs the backend, extension and browser checks on pushes and pull requests. Dependabot monitors dependency updates.
- Sharing from the extension after saving to OneDrive or Google Drive offers "Anyone with the link", "My organization" and "Selected people". Selected people get an invitation email from Microsoft or Google, with an optional message. Saved contacts are suggested while typing and stay in this browser; Settings has a new "Kontakte" section to rename or delete them. "Copy link" creates the link with the current settings and copies it in one click. Link expiry and blocking downloads appear only where the account supports them; otherwise the panel says why.

## 1.5.3

- Added a Firefox build and aligned its recording start flow with Chrome.
- Kept Stop visible in the folded controls where space allows and improved theme picker spacing.
- Google Drive disconnect now revokes access for the connected account.
