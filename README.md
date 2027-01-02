# OwnScreen

OwnScreen records your screen or a selected rectangle and keeps the result in your browser. It works without a OwnScreen account or a recording server.

- **Chrome extension** — record a display, window or Chrome tab, choose an area, and use the floating controls. Capture and edit screenshots, trim and mark up videos, and save files to an optional local folder.
- **Desktop browser app** — record, crop and download in Firefox, Safari and Chromium when the browser exposes the required screen capture APIs.
- **Optional online storage** — save recordings straight from your browser to your own OneDrive or Google Drive and create a share link (anyone with the link, or only your organization). No OwnScreen server is involved.
- **Optional AI assistant** — analyze screenshots or supplied text and transcripts with OpenAI, Anthropic, OpenRouter or Ollama. The recorder interface is available in English, German, French and Spanish.

[Homepage & Privacy](https://sternberg-consulting.com/en/ownscreen/) · [Open the browser app](https://ownscreen.sternberg-consulting.com/standalone/) · [Download Chrome builds](https://github.com/Sternberg-Consulting-DE/ownscreen/releases) · [Data use](https://sternberg-consulting.com/en/ownscreen/#privacy)

## Record

In Chrome, install the extension, choose a source, and turn on **Record an area** if you want to draw a rectangle in the preview. Use the floating bar to pause, stop or open recording settings. In a full-display recording the bar is visible in the video; switch it off under **Floating bar** if you prefer. Keep the pinned OwnScreen tab open while recording: Chrome ties the shared source to it. You can also end Chrome's share to save a recording. Find your copies under **Recordings in Chrome**.

In the browser app, choose a source through the browser and keep the recorder page open. Position the crop after sharing the source. The browser controls which sources and source audio are available. Turn on the microphone separately for narration. On desktop Safari and Firefox, use the in-page recording controls when an always-on-top controls window is unavailable.

## Chrome and desktop together

The Chrome extension and the desktop app can share one library on your computer. In Chrome, open **Settings → Desktop app**, choose the desktop app's `OwnScreen` folder (in Movies on a Mac, otherwise in Videos) and allow access on every visit. Recordings, screenshots, tags, collections, favorites and names are then the same in both apps. Nothing is uploaded.

Deleting a recording in one app removes it from both. The file goes to the OwnScreen trash of the desktop app, where you can restore it. Details travel in the hidden folder `.OwnScreen-Sync` beside the recordings. The desktop app reads it when you open Recordings. Settings and account sign-ins stay separate in each app.

## AI

Open **AI assistant** and choose the provider and model. For a video, paste its transcript or open a TXT, SRT or VTT transcript file. For an image, open the assistant from the Chrome image editor. The public app processes the selected text or image when you choose **Run**. It does not transcribe raw video.

| Provider | Setup |
| --- | --- |
| OpenAI | Enter your own OpenAI API key and an available model. |
| Anthropic | Enter your own Anthropic API key and an available Claude model. |
| OpenRouter | Enter your own OpenRouter API key and choose a model supporting the input you plan to send. |
| Ollama | Run Ollama on the same computer. Pull a model, such as `gemma3:4b` for image and text input, and use `http://127.0.0.1:11434`. |

Keep cloud API keys private. OwnScreen holds a key only while the assistant dialog is open. The selected cloud provider can charge for requests. A local Ollama setup can use `OLLAMA_NO_CLOUD=1`. If Ollama rejects requests from the browser, allow the exact app origin via `OLLAMA_ORIGINS` in Ollama's process environment and restart Ollama. Use `http://127.0.0.1:5173` for the local app from `npm run start:local` or `https://ownscreen.sternberg-consulting.com` for the hosted app. For Chrome, use `chrome-extension://<id>` with the ID shown on the OwnScreen extension card in `chrome://extensions`. Use a local model and the [Ollama configuration guide](https://docs.ollama.com/faq).

For a long transcript, choose a model whose context window can fit the input or process the sections separately. If the browser asks for local network access to reach Ollama, allow it for the recorder page after checking the local address.

## Repository layout

| Path | Contents |
| --- | --- |
| `chrome-extension/` | The Chrome and Firefox extension |
| `standalone/` | The browser app for Firefox, Safari and Chromium |
| `website/` | The pages served at ownscreen.sternberg-consulting.com, including the Google Drive folder picker |
| `companion/` | The optional self-hosted companion server (`server.mjs`, `lib/`) and its web app (`web/`) |
| `tests/`, `tools/` | Tests, build and release scripts |

## Run from source

Use Node.js 22.12 or newer, npm, FFmpeg, `zip`, `unzip`, and Gitleaks. On macOS, install FFmpeg and Gitleaks with `brew install ffmpeg gitleaks`.

```sh
npm ci
git config --local core.hooksPath .githooks
git config --local pull.rebase true
npm run ocr:extension
npm run aec:extension
npm run start:local
```

Open `http://127.0.0.1:5173`. To try the Chrome extension, open `chrome://extensions`, turn on Developer mode and use **Load unpacked** with the `chrome-extension` directory. GitHub release archives include the generated OCR and echo-removal files.

## Check changes

```sh
npx playwright install chromium firefox
npm run check
npm test
```

`npm test` runs backend, extension and browser tests. Recording tests use synthetic sources and the AI tests use fixture responses. On Linux, install the Chromium and Firefox dependencies with `npx playwright install --with-deps chromium firefox` and use `npm test -- --project=chromium --project=firefox`. See [AGENTS.md](AGENTS.md) for the contribution checklist.

## Release

1. Update [CHANGELOG.md](CHANGELOG.md), review security-sensitive changes and build the extension packages from the release commit.
2. Run `npm run package:extension:store` for Chrome and `npm run package:extension:firefox` for Firefox. Follow the [Chrome Store build guide](docs/chrome-web-store.md) for the OAuth settings and version record; it requires both cloud client IDs. Firefox uses the independent version in `tools/build/firefox-manifest.mjs`; see the [Firefox Add-ons guide](docs/firefox-add-ons.md). Verify each ZIP in its target browser and check its package report and version.
3. Tag the tested commit `vX.Y.Z`, attach the ZIPs to the GitHub Release and use the changelog for the release notes. Submit Store packages separately.
4. For the companion server, copy `.env.deploy.example` to `.env.deploy` and fill in your server. Use `tools/deploy/release.sh` to prepare a release, `tools/deploy/stage.sh` for acceptance and `tools/deploy/switch.sh` for the production switch. Run `switch.sh` on the server with `OWNSCREEN_DOMAIN` set to the server's domain and the backup folder of the running release as the second argument.

## Feedback and contributing

Found a bug or have an idea? Use **Feedback** in the extension menu (it opens a feedback form that sends your message directly) or [open an issue](https://github.com/Sternberg-Consulting-DE/ownscreen/issues/new?template=feedback.yml). Pull requests are welcome; see [Contributing](CONTRIBUTING.md). Contributors sign the [Contributor License Agreement](CLA.md) once.

Copyright © 2026 Jonathan Sternberg. Licensed under the GNU GPL v3 or later.

[Chrome Web Store publishing and updates](docs/chrome-web-store.md) · [GPLv3 license](LICENSE) · [Contributor License Agreement](CLA.md) · [Third-party notices](THIRD_PARTY_NOTICES.md)
