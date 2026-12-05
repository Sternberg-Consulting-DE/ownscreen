# Chrome Web Store release

OwnScreen is free to download. Google requires the publisher to register, enable two-step verification, accept the developer agreement and pay the one-time developer registration fee.

1. Open the OwnScreen item in the [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole).
2. Run `npm ci`, `npm run ocr:extension` and `npm run aec:extension`. Configure both [online storage clients](online-storage-setup.md), then run `npm run package:extension:store` with their client IDs. Upload `artifacts/OwnScreen-Chrome-Web-Store.zip`. The manifest is at the root of the ZIP. To try the package before the upload, unpack `artifacts/OwnScreen-Chrome-Web-Store-Test.zip` instead and load it unpacked. It is the same package with the `key`, so it has the store ID and OneDrive and Google Drive sign-in work. An unpacked copy of the store ZIP gets an ID from its folder, and both sign-ins refuse it.
3. Use a clear single purpose in the listing. “Record your display, window, tab or a selected area. Edit, download and save recordings on your device or in your own online drive.” The Alpha label in the Store title and short description comes from the ZIP. Use the listing description below or the matching localized description from the publishing workspace for the Store listing's long description.
4. Add store screenshots using synthetic recordings. Set the listing price to free and choose public visibility once ready. The [publisher guide](https://developer.chrome.com/docs/webstore/publish/) lists the required listing fields and images.
5. Complete the privacy and permission declarations for the actual package. Use the [homepage](https://sternberg-consulting.com/en/ownscreen/) and [privacy policy](https://sternberg-consulting.com/en/ownscreen/#privacy). Explain that capture and editing are initiated by the user and that AI sends the selected image or transcript to a provider only when the user runs an action, and that the feedback form sends only what the user typed (plus version and browser, and for bug reports the sanitized diagnostic log unless unticked) to the OwnScreen feedback service when they click Send. Declare "Personally identifiable information" (optional reply email) and "User-generated content" for feedback, not sold and used only to answer it.
6. Submit for review. Use the same Store item for later releases.

| Manifest permission | Why OwnScreen uses it |
| --- | --- |
| `activeTab`, `scripting` | Capture the current tab, capture an area, and draw temporary annotations at the user's request. |
| `desktopCapture`, `tabCapture`, `offscreen` | Obtain the selected media source and capture or assemble files after the popup closes. |
| `storage` | Save recorder preferences and session state. |
| `downloads`, `clipboardWrite` | Save files or copy edited screenshots on request. |
| `contextMenus` | Provide user-invoked capture actions in the context menu. |
| `identity` | Sign in to the user's own OneDrive or Google Drive when they connect it, to save recordings and create share links there. |
| `nativeMessaging` *(optional)* | Requested only when the user explicitly chooses to connect their own ChatGPT or Claude subscription in AI settings and clicks Allow. Communicates exclusively with the user-installed, open-source OwnScreen Helper native binary (`com.sternberg_consulting.ownscreen`) to handle local OAuth sign-in or invoke the user's local Claude Code / Codex CLI. No code is downloaded or executed by the extension. |
| Host access to `http://*/*` and `https://*/*` | Show the frameless recording control bar inside the page the user is viewing, draw the countdown there, keep the bar out of the recorded tab, and — only after the user switches on meeting detection — notice a starting Google Meet, Teams or Zoom call and ask whether to record it. The same access lets an AI request the user runs reach the provider they selected. OwnScreen reads no page content. |

## Listing description

> Alpha version for early testing. OneDrive and Google Drive connections are experimental and may fail.
>
> OwnScreen records your screen, a window, a Chrome tab or a selected area – with microphone, system sound and an optional camera bubble. A floating bar lets you pause and stop at any time.
>
> • Edit screenshots and trim videos right in the browser
> • Save recordings on your computer or in a folder of your choice
> • Try saving to your own OneDrive or Google Drive and creating share links
> • Local recording works without an account. Cloud uploads go directly from your browser to your chosen drive
>
> Bugs and ideas: use Feedback in the menu or https://github.com/Sternberg-Consulting-DE/ownscreen/issues

## Automatic updates

For each release, increase `version` in `chrome-extension/manifest.json`. Build the ZIP, upload it under **Package → Upload new package** in the existing Store item, and submit for review. After the new release publishes, Chrome installs it automatically for people using that Store item. The ordinary unpacked development build is reloaded directly in Chrome and has its own extension identity and browser storage.

The [Chrome Web Store API](https://developer.chrome.com/docs/webstore/using-api) can automate package uploads and review submissions after the first manual listing. Keep any publisher credentials in your release environment. GitHub releases and Chrome Web Store releases are separate.

[Google's registration guide](https://developer.chrome.com/docs/webstore/register/) · [Update a Store item](https://developer.chrome.com/docs/webstore/update) · [Program policies](https://developer.chrome.com/docs/webstore/program-policies/policies)
