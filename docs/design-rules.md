# OwnScreen design rules

These rules keep every OwnScreen screen looking and behaving like one app: the Chrome/Firefox extension, the web recorder (`companion/web/`) and the portable recorder (`standalone/`). New screens follow them. When you touch an existing screen, bring the part you change in line with them.

The rules describe **look and placement only**. Applying them never removes, hides or changes a feature.

## 1. Where things go

Every full page uses the same frame:

```
┌──────────────────────────────────────────────────────────────────────┐
│ ● OwnScreen                My recordings  Feedback  Settings [+ New] │  App header (56 px)
├──────────────────────────────────────────────────────────────────────┤
│ Page title                                     [secondary] [Primary] │  Page bar
├────────────┬─────────────────────────────────────────────────────────┤
│ Side nav / │                                                         │
│ tool rail  │  Content                                                │
│ (left)     │                                                         │
│            │                                                         │
└────────────┴─────────────────────────────────────────────────────────┘
```

| Element | Position | Rule |
|---|---|---|
| **App header** | Top, full width, 56 px, logo at the left page edge | Same on every full page in all three apps: logo + "OwnScreen", then right-aligned **My recordings · Feedback · Settings · New recording**. The current page is shown with the selected pill. The header never changes between pages. Page-specific links (for example AI assistant and Keyboard shortcuts on Settings) go into that page's page bar; "Report a bug" is part of Feedback. |
| **Page bar** | Directly under the header | Page or file title on the left (editable names sit here, with the pencil icon). Actions on the right, primary action rightmost, `⋯` more menu after it. |
| **Side navigation** | Left, 220 px | Library collections, settings sections, onboarding steps. |
| **Tool rail** | Left, vertical, icon + label | Image editor and video editor use the same rail (the video editor's current layout). Options of the selected tool open in a panel next to the rail. Name, date, Save/Share and `⋯` sit in the page bar above the work area in both editors. |
| **`⋯` more menu** | Rightmost in the page bar | Opens downwards, right-aligned. All less-used actions (duplicate, export variants, delete). Delete is last and red. |
| **Filter, sort, view** | Toolbar above the content, left-aligned | Popovers open under their button, left-aligned. |
| **Status / hint text** | Footer bar at the bottom of the work area | Name, size, save state, zoom. Never above the canvas. |
| **Dialogs** | Centered modal, max 560 px | Title top-left, close `×` top-right, actions bottom-right, primary rightmost, Cancel left of it. |
| **Save bar** | Sticky at the bottom of long forms (Settings) | Note left, actions right. |
| **Toasts** | Bottom-center, 4 s | One at a time. |
| **Recording controls** | Floating bar, bottom-center of the recorded page | Timer left, pause, stop, then tools. |
| **Extension menu** | See section 7. |

Content width: lists and forms (library, settings, onboarding, feedback) are centered with `max-width: 1200px`. Editors and the recorder use the full width. The header is always full width, so the logo never jumps.

## 2. Fonts

One font stack everywhere. No web fonts.

```css
--font: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
--font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
```

| Token | Size / line height | Weight | Use |
|---|---|---|---|
| `--text-xs` | 12 / 16 | 400 | Hints, metadata, footer |
| `--text-sm` | 13 / 18 | 400, 600 | Buttons, labels, menus, extension menu body |
| `--text-md` | 14 / 20 | 400 | Body text, inputs |
| `--text-lg` | 16 / 22 | 600 | Section and panel titles, dialog titles |
| `--text-xl` | 20 / 26 | 650 | Page bar titles, file names |
| `--text-2xl` | 26 / 32 | 700 | Page titles (My recordings, Settings), onboarding headings |

Only weights 400, 600 and 650/700 (titles). No text below 12 px. Timers use `font-variant-numeric: tabular-nums`.

## 3. Colors

One token file, `tokens.css`, is linked by every page. Pages never define their own hex colors; they use these tokens. Dark values apply under `[data-theme=dark]` and `prefers-color-scheme: dark`, as `theme.js` sets them today.

| Token | Light | Dark | Use |
|---|---|---|---|
| `--bg` | `#ffffff` | `#16181d` | Page background |
| `--surface` | `#ffffff` | `#1e2128` | Cards, dialogs, menus |
| `--panel` | `#f4f6fa` | `#262a33` | Toolbars, side panels, secondary buttons |
| `--workspace` | `#eef1f6` | `#111317` | Area behind canvas and video |
| `--line` | `#e6e9f0` | `#343946` | Borders, dividers |
| `--field` | `#c3c9d4` | `#4a5162` | Input borders |
| `--text` | `#1f2430` | `#e8ebf1` | Main text |
| `--muted` | `#5e6675` | `#a3abba` | Secondary text, inactive icons |
| `--accent` | `#2a62f0` | `#8fb0ff` | Links, selected state, focus ring |
| `--accent-bg` | `#2a62f0` | `#3d6beb` | Primary button fill |
| `--accent-soft` | `#edf2ff` | `#232f4d` | Selected pills, selected cards |
| `--rec` | `#d42c41` | `#ff8090` | Recording dot, Stop, Delete, errors |
| `--rec-bg` | `#d42c41` | `#d42c41` | Stop / destructive button fill |
| `--rec-soft` | `#fdeef0` | `#3a1f25` | Error and warning-panel background |
| `--ok` | `#137a4b` | `#5fd39a` | Success text and icons only |
| `--ok-soft` | `#e8f6ef` | `#17322a` | Success background |
| `--warn` | `#8a5300` | `#f0c060` | Warning text and icons |
| `--warn-soft` | `#fff6e5` | `#3a2e14` | Warning background |

Meaning of color, without exceptions:

- **Blue** = the action to take and the current selection. Every primary button is blue.
- **Red** = recording, stop, delete, errors.
- **Green** = something succeeded. Never a button color.
- **Amber** = attention, nothing is broken yet.
- Tag colors in the library are the only extra palette.

## 4. Shape and spacing

- 4 px grid. Common gaps: 4, 8, 12, 16, 24, 32.
- Radius: inputs 6 px, buttons 8 px, cards / panels / menus 12 px, dialogs 14 px, chips and toggles fully round.
- Borders 1 px `--line`. Shadows only on floating things (menus, dialogs, floating bar): `0 8px 24px rgba(15,20,30,.12)` light, `rgba(0,0,0,.5)` dark.
- Focus: `outline: 2px solid var(--accent); outline-offset: 2px` on every interactive element, except text fields: they only turn their 1px border `var(--accent)` (shared rule in `tokens.css`), never border plus ring.

## 5. Components

| Component | Rule |
|---|---|
| **Primary button** | `--accent-bg` fill, white text, 36 px high (32 px compact), icon left. One per view. |
| **Secondary button** | `--surface` fill, 1 px `--line` border, `--text`. |
| **Ghost / icon button** | No border, `--muted` icon, `--panel` on hover, 32 × 32. Always has a tooltip and `aria-label`. |
| **Destructive** | Secondary style with `--rec` text; filled `--rec-bg` only for the final confirm. |
| **Segmented control** | `--panel` track, selected segment `--surface` with shadow (Recording / Screenshot, All / Videos / Screenshots, Trim / Cut / Mute). |
| **Selectable card** | Icon over label, 1 px `--line`; selected = `--accent-soft` fill + `--accent` border and text. |
| **Inputs and selects** | 36 px, radius 6, `--field` border, label above in `--text-sm` 600, hint below in `--text-xs` `--muted`. |
| **Disclosure** | Chevron icon (not the native triangle), title `--text-sm` 600. |
| **Banners** | Soft background of the meaning color, icon left, text in `--text`. |
| **Icons** | One outline set, 1.5 px stroke, 16 px in buttons and menus, 20 px in cards. Buttons get an icon where it helps. |

## 6. Words

- The product is called **OwnScreen** everywhere (also in the web recorder header).
- Every label follows the interface language. No mixed German and English on one screen.
- Buttons say what happens: "Start recording", "Save copy", not "OK".
- Sentence case for all labels and titles.

## 7. Extension menu

The extension menu opens as a **side panel on the right** by default (Chrome `sidePanel`, Firefox `sidebar_action`). A setting under Settings → Appearance switches back to the classic 320 px popup. Both show the same options in the same order and follow the same rules.

In the side panel, "Chrome tab" recording records the tab the panel was opened on. After switching tabs, clicking the OwnScreen icon again grants access to the new tab (a Chrome rule).

```
┌──────── 400 px, resizable ────────┐
│ ● OwnScreen      [Rec|Shot]  ⚙  ✕ │  header
├───────────────────────────────────┤
│ RECORD                            │
│ [Screen] [Window] [Tab]           │  source cards, 3 across
│ [Audio only] [Camera only]        │
│                                   │
│ SOUND AND CAMERA                  │
│ Microphone  [MacBook mic   ▾] ◉   │  device picker inline, toggle right
│ Camera      [FaceTime HD   ▾] ○   │
│ System sound                  ◉   │
│                                   │
│ SAVE TO                           │
│ (•) In browser  ( ) Folder        │
│ ( ) OneDrive    ( ) Google Drive  │
│                                   │
│ ▸ Quality and countdown           │  former settings sub-page, inline
├───────────────────────────────────┤
│ [ ⦿ Start recording            ]  │  sticky footer
│ My recordings · Settings          │
└───────────────────────────────────┘
```

While recording, the same panel shows the timer, pause and stop at the top. The panel uses all rules above (tokens, fonts, cards, buttons).
