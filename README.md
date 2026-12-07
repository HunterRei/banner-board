# Banner Board

See every banner size side by side in one VS Code panel, then spec-check, screenshot and zip them for handoff without leaving the editor.

## Features

**Preview**
- **Tiled preview** of every size folder (`300x250/`, `728x90/`, …) at true pixel size
- **Replay all** reloads every banner at the same moment, so you can compare timing across sizes
- **Pause and scrub** every GSAP 3 timeline together (CSS/Web Animations too). GSAP 2 isn't supported for this; see [Compatibility](#compatibility).
- **Reload on save**: editing `300x250/index.html` reloads just that banner, and shared files reload all of them
- **Zoom**: Fit, 50–200%
- **Preview background**: editor, white, black or checkerboard, for checking edges and borders
- Show or hide sizes, open any banner in an external browser, reveal it in Explorer
- Built-in server, so you don't need live-server or CodeKit

**Console** (›_ Console), per size:
- Each banner's `console.log/warn/error`, uncaught errors, unhandled promise rejections, and failed asset loads (a missing `img/…`, a CDN script that didn't load) appear under that banner.
- A badge on each tile shows the count: red ✖ for errors, yellow ⚠ for warnings. The toolbar shows the total error count.
- Capture starts before the banner's own scripts run, so errors from `<head>` scripts are caught too.
- The console clears on every reload, so it always shows the current run.

**Spec check** (✓ Specs), per size:
- Zipped weight against a limit (default 150 KB). The zip is what vendors and ad servers measure.
- Total weight of the asset folder (`img/`), with the three heaviest files listed and an optional limit
- `clickTag` present
- `<meta name="ad.size">` matches the folder name
- **All files inside folder:** flags files referenced from outside the size folder (`../`), which won't make it into the zip
- Missing local files referenced in `index.html`
- **Fits inside the banner:** visible elements overflowing the banner at the end frame, listed with how far they overflow (e.g. `a#cta → right +12px`). Content clipped by an `overflow: hidden` container doesn't count, and elements outside the banner only while animating in are noted but not flagged.
- **Page scroll:** content larger than the banner with no overflow hidden on `html` or `body`, which can cause scrollbars in ad slots
- GSAP animation length against a limit (default 30s)

**Screenshots** (📷): captures timed frames and ISI shots for every size, driven by `HTML/config.json`. See below.

**Optimize PNGs** (🗜): compresses every PNG in `_screenshots/` in place, with no install needed. It's also offered on the "screenshots saved" notification, and it can run automatically after every capture. You can switch to [pngquant](https://pngquant.org/) if you prefer; see [PNG optimization](#png-optimization).

**Export zips** (⇩): writes one zip per size, with `index.html` at the zip root, plus an `_all-sizes.zip` bundle to send to the vendor. Junk like `.DS_Store` is skipped. If any size has spec warnings, it asks you to confirm first.

## Usage

Right-click the folder that contains your size folders (e.g. `HTML/`) and choose **Open Banner Board**. The context menu also has **Capture Screenshots**, **Optimize Screenshot PNGs** and **Export Zips for Handoff**. These, plus **Choose PNG Optimizer**, are in the Command Palette under "Banner Board".

```
PROJECT/
└── HTML/
    ├── config.json        ← screenshot settings (created with defaults if missing)
    ├── 160x600/index.html, img/
    ├── 300x250/index.html, img/
    ├── 300x600/index.html, img/
    ├── 728x90/index.html,  img/
    ├── _screenshots/      ← output
    └── _zips/             ← output
```

| Key | Action |
| --- | --- |
| `Space` | Pause / play |
| `R` | Replay all |
| `←` / `→` | Step 0.1s (hold Shift for 1s) |

## Inspecting elements and the console

The per-tile console covers most debugging. For the full DevTools, click **⚙ DevTools** in the toolbar, or run **Developer: Open Webview Developer Tools** from the Command Palette (`⇧⌘P`).

Each banner runs in its own iframe inside the board:
- **Console:** pick the banner from the context dropdown at the top of the Console tab (it shows as `127.0.0.1`, one entry per size).
- **Elements:** expand the board's `<iframe>` for that size to inspect the banner's DOM, or use the element picker directly on the banner.

## Screenshots

This uses the same `config.json` format as the team's `bannerScreenshots` CLI and writes the same file names to `HTML/_screenshots/<size>/`:

- `300x250-4.png`, `300x250-9.png`, …: one per entry in `timmings`
- `300x250-isi-expand.png`: the ISI expanded (via `isi_handler()`, or a click on `isiExpandButton`), scrollbar visible
- `300x250-isi-full.png`: the full-length ISI, with the scrollbar and expand button hidden

```json
{
  "isi": true,
  "expandISI": true,
  "isiAutoScroll": true,
  "startDelay": 1,
  "timmings": [4, 9, 14],
  "adContainer": "#container_ad",
  "isiContainer": "#containerISI",
  "isiContent": "#scroller",
  "isiExpandButton": "#isi_btn",
  "isiScrollBar": ".iScrollVerticalScrollbar",
  "piBottomObject": "#isiPiBottom",
  "extraSpaceBottomISI": 15,
  "extraCSS": "",
  "728x90": { "isi": false }
}
```

- Frames are captured at `startDelay + t` seconds after the page loads.
- `isiAutoScroll: true` calls `autoScrollKill()` and `myScroll.scrollTo(0, 0)` before each frame, so the ISI shows from the top.
- **Per-size overrides:** add a key named after the size (like `"728x90"` above) to override any setting for that size.
- Screenshots need a Chromium-based browser. Chrome, Edge, Brave or Vivaldi is detected automatically, or set `bannerBoard.browserPath`.

## PNG optimization

Two optimizers are available. Pick one with **Banner Board: Choose PNG Optimizer**, or the `bannerBoard.pngOptimizer` setting.

| | sharp (default) | pngquant |
| --- | --- | --- |
| Install | Nothing. Built into the extension. | `brew install pngquant` (or `winget` / `apt`) |
| Typical saving* | ~56% | ~58% |
| Gradients | Smoother | Slight dithering speckle |
| Quality setting | Uses the upper value of `pngQuality` | Uses the full min-max range, and keeps the original if it can't reach the minimum |

\*Measured on 20 test frames with gradients, photo-like areas and ISI text, at quality `75-90`. Text was identical with both.

Both reduce each image to an 8-bit palette, never make a file bigger, and skip PNGs that are already optimized, so running Optimize again is safe. Metadata is removed.

- **sharp:** the WebAssembly build of [sharp](https://sharp.pixelplumbing.com/) ships inside the extension. It works the same on macOS, Windows and Linux.
- **pngquant:** used if installed, not bundled, since it's GPL-licensed. Banner Board finds it on your PATH or in `/opt/homebrew/bin` or `/usr/local/bin`, or you can set `bannerBoard.pngquantPath`. If pngquant is selected but missing, you're offered the built-in optimizer for that run.

**Changes from the CLI:** frames now land on their labelled times. In the CLI, the first frame always waited 1s, and screenshot time accumulated between frames. Banners load over http instead of `file://`, and a single browser handles all sizes.

## Compatibility

| | GSAP 3 (`gsap.*`) | GSAP 2 (`TweenMax`, `TweenLite`, `TimelineMax`) |
| --- | --- | --- |
| Tiled preview, Replay all, reload on save | ✓ | ✓ |
| Pause / scrub / step | ✓ | ✗ |
| Animation length (spec check, scrubber range) | ✓ | ✗ |
| Console, spec checks, zip export | ✓ | ✓ |
| Screenshots | ✓ | ✓ (captured in real time, so the GSAP version doesn't matter) |

Banners using GSAP 2 show a **GSAP 2 · no scrub** badge. CSS animations and the Web Animations API can be paused and scrubbed too.

Requires VS Code 1.90 or newer. Screenshots need a Chromium-based browser (Chrome, Edge, Brave or Vivaldi). PNG optimization works out of the box; pngquant is optional.

## Settings

| Setting | Default | |
| --- | --- | --- |
| `bannerBoard.maxWeightKB` | `150` | Zipped weight limit per size |
| `bannerBoard.assetFolder` | `img` | Folder whose weight is reported |
| `bannerBoard.maxAssetWeightKB` | `0` | Asset folder limit (0 = report only) |
| `bannerBoard.maxDurationSec` | `30` | GSAP animation length limit |
| `bannerBoard.screenshotScale` | `1` | Screenshot pixel ratio (2 = retina) |
| `bannerBoard.pngOptimizer` | `sharp` | `sharp` (built-in) or `pngquant` |
| `bannerBoard.pngQuality` | `75-90` | PNG quality min-max (lower = smaller) |
| `bannerBoard.optimizeAfterScreenshots` | `false` | Optimize automatically after every capture |
| `bannerBoard.pngquantPath` | | pngquant binary, when pngquant is selected (auto-detected if empty) |
| `bannerBoard.browserPath` | | Browser for screenshots (auto-detected if empty) |
| `bannerBoard.sizePattern` | `^(\d+)x(\d+)` | Regex for size folder names |
| `bannerBoard.autoReload` | `true` | Reload on save |

## How it works

The extension serves the banner folder from a local server bound to `127.0.0.1` and loads each size in an iframe inside a webview. A small helper script is injected into each served `index.html` (never written to disk). It talks to the board over `postMessage` to pause and seek `gsap.exportRoot()`. Screenshots drive a headless browser through `puppeteer-core` against the same server.

## Licenses

Banner Board is MIT-licensed. Third-party packages included in the extension, and their licenses, are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). That file is generated at build time.

## Development

```
npm install
npm run compile   # type-check, bundle to dist/, copy in sharp, write THIRD_PARTY_NOTICES.md
# F5 in VS Code to launch the Extension Development Host
npm run package   # builds banner-board-x.y.z.vsix
```
