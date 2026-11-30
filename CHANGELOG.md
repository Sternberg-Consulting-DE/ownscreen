# Changelog

## Unreleased

- "Delete recording" also deletes the copy saved to OneDrive or Google Drive: it moves to the recycle bin or trash there, and shared links stop working. If the online copy cannot be deleted, the recording is kept and an error is shown. Automatic cleanup of old recordings still keeps online copies.
- "Meine Aufnahmen" is now a page of its own in the extension: every video and screenshot kept in this browser as a card with preview, length and where it is saved, with filters, playback, download, sharing and delete. The editor and Settings always link to it.
- Videos saved to the recording folder get short names: the title and the day, such as "Screen recording 30-11-2026.mp4".
- The Google Drive folder dialog explains that Google's window only selects folders and that a new folder is created here in the next step.
- In the video editor, the left and right arrow keys jump 5 seconds back and forward.
- On "Meine Aufnahmen", a video plays inside its card's preview instead of below the card, with buttons for full screen and close in its corner.
- Sharing on "Meine Aufnahmen" opens a dialog instead of growing the card. Before a recording is online, the share panel (also in the editor and the popup) says to save it online first and marks OneDrive and Google Drive with their logo and a check mark when already signed in.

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
