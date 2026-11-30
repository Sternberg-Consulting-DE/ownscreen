# Firefox Add-ons release

## Listing for 0.1.0

| Field | Value |
| --- | --- |
| Name | OwnScreen |
| Publisher | Sternberg Consulting |
| Add-on ID | `ownscreen@sternberg-consulting.com` |
| Platform | Firefox for desktop, version 140 or later |
| Category | Photos, Music & Videos |
| License | GNU GPL v3 or later |
| Homepage | [OwnScreen](https://sternberg-consulting.com/en/ownscreen/) |
| Support | [OwnScreen issues](https://github.com/Sternberg-Consulting-DE/ownscreen/issues) |
| Privacy policy | [OwnScreen privacy policy](https://sternberg-consulting.com/en/ownscreen/#privacy) |

**Summary**

Record your screen or a window, capture and edit screenshots, and save your files locally. No OwnScreen account required.

**Description**

OwnScreen is a free, open-source recorder and screenshot editor for Firefox on desktop. Choose a screen or window in Firefox’s sharing dialog, optionally add microphone audio or a camera overlay, and save the result on your computer.

- Capture the visible page, a full scrolling page or an area of the page.
- Crop, annotate or redact screenshots, extract text with OCR, then copy or download your work.
- Trim recordings, add overlays and export an edited copy.
- Use the optional AI assistant to analyze an image or text you select. Cloud requests go to the provider you choose and can incur charges from that provider. Recording, editing and downloads work without AI.

OwnScreen stores recordings and screenshots in your browser. Reopen a recording from the library or download a copy to your computer. The interface is available in English, German, French and Spanish.

**Privacy policy text**

OwnScreen stores recordings, screenshots and settings in your Firefox profile. Screen, window, microphone and camera capture start at your request. You can delete captures from the OwnScreen library. The Firefox extension uses no analytics.

When you run an action, the optional AI assistant sends the selected image or text, its capture name when available, and your prompt and output settings to the service you choose. Firefox asks for optional data permissions before a cloud request. A cloud request includes the provider API key you entered. OpenRouter may route a request to the model provider you choose. Local Ollama requests go to the configured loopback endpoint. You can change the optional data permissions in Firefox’s Add-ons Manager. Recording, editing and export work without these permissions. [OwnScreen privacy policy](https://sternberg-consulting.com/en/ownscreen/#privacy)

## Build for review

Build with Node.js 22 or later, npm and the Info-ZIP `zip` and `unzip` commands. The build runs on macOS or Linux. Use the included lockfile and run from the source archive root.

```sh
npm ci
npm run package:extension:firefox
unzip -t artifacts/OwnScreen-Firefox.zip
```

The Firefox ZIP has `manifest.json` at its root. Check that it reports version `0.1.0` and Gecko ID `ownscreen@sternberg-consulting.com`. For review, compare the extracted files with those in the uploaded ZIP. Archive timestamps can differ.

Use the extension source tree, `package.json`, `package-lock.json`, the license and third-party notices, and the build scripts used by the commands above to assemble the source ZIP. Include these instructions as the root `README.md`. Copy only the files needed for this build. Do not include credentials, recording data, browser profiles, private companion server files or `node_modules`.

## Notes for reviewers

Local capture, editing and export require no account. On an ordinary web page, open OwnScreen from the toolbar and capture a visible or full-page screenshot. In the editor, crop or annotate it and save a PNG. To check recording, start a short screen or window recording, pick the source in Firefox and stop after a few seconds. Reopen it from the recording library and export an edited copy. Use a test page and synthetic content.

Cloud AI requests require an API key and Firefox permission for authentication information, personal communications, personally identifying information and website content. For the cloud permission check, enter a synthetic key and test text, choose a cloud provider and decline the Firefox prompt. OwnScreen should block the request. Capture and editing remain available. To test AI without a paid service, run Ollama with a local model and set the loopback endpoint in the assistant.

Dependencies are pinned in `package-lock.json`. The Firefox build copies the upstream OCR releases from npm. The editor specifies local worker, core and language data paths for text recognition. [Tesseract.js 7.0.0](https://www.npmjs.com/package/tesseract.js/v/7.0.0) · [Tesseract.js Core 7.0.0](https://www.npmjs.com/package/tesseract.js-core/v/7.0.0) · [English language data 1.0.0](https://www.npmjs.com/package/@tesseract.js-data/eng/v/1.0.0) · [German language data 1.0.0](https://www.npmjs.com/package/@tesseract.js-data/deu/v/1.0.0) · [Lucide icons 1.52.0](https://www.npmjs.com/package/lucide/v/1.52.0)

- `controls.js` inserts the static `controls-view.html` template from the package. The AI dialog template uses built-in locale strings. User inputs and provider results are assigned to text fields.
- The editor invokes the bundled Tesseract browser global through `globalThis` and passes package-local worker, core and language URLs. The upstream distributions retain their default CDN strings.
- Select Firefox for desktop only. The manifest’s Firefox 140 minimum applies to the desktop release.

## Submit

In [Mozilla Add-ons Developer Hub](https://addons.mozilla.org/en-US/developers/), choose **Submit Your First Add-on** and **On this site**. Upload the Firefox add-on ZIP, then attach the source ZIP and enter the listing and reviewer notes. Verify the version and status in **Manage Status & Versions** after submission. Use the same listing and Gecko ID for later updates. [Mozilla submission guide](https://extensionworkshop.com/documentation/publish/submitting-an-add-on/) · [Source code requirements](https://extensionworkshop.com/documentation/publish/source-code-submission/)
