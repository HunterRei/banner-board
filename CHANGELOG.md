# Changelog

## 1.2.0
- PNG optimization works out of the box: sharp (WebAssembly build) is now built in and is the default
- Choose between sharp and pngquant with **Banner Board: Choose PNG Optimizer** or `bannerBoard.pngOptimizer`; if pngquant is selected but missing, the built-in optimizer is offered for that run
- New `bannerBoard.pngQuality` setting for both optimizers (the old `pngquantQuality` is still read)
- Already-optimized PNGs are skipped, so running Optimize again never degrades screenshots
- THIRD_PARTY_NOTICES.md lists every bundled package and its license
- Requires VS Code 1.90 or newer (sharp needs Node 20.9+)

## 1.1.0
- Spec check: "Fits inside 300×250". Flags visible elements overflowing the banner at the end frame, with overflow per side. Clipped content is ignored, and elements outside only during the animation are noted separately.
- Renamed "Self-contained" to "All files inside folder" so file checks and layout checks don't read alike
- Spec check: page scroll. Warns when content is larger than the banner and html/body don't hide overflow.

## 1.0.0
First Marketplace release.
- GSAP 2 banners are detected and labelled ("GSAP 2 · no scrub"); pause and scrub require GSAP 3
- Extension icon, Marketplace metadata, Compatibility section in README

## 0.4.1
- Toggle buttons (Console, Specs, background) show a clear pressed state
- Toggles and one-off actions are visually separated in the toolbar

## 0.4.0
- Per-banner console: logs, warnings, uncaught errors, promise rejections and failed asset loads, with error badges on each tile
- Fix: changing zoom or toggling a size no longer reloads every banner

## 0.3.0
- Optimize screenshot PNGs with pngquant (button, command, or automatically after capture)
- Fix: toolbar buttons no longer stay disabled until the "screenshots saved" notification is dismissed

## 0.2.1
- Fix: screenshots now animate in every size (each banner gets its own headless browser)

## 0.2.0
- Spec checks: zipped weight, asset folder weight, clickTag, ad.size, files outside the folder, missing files, animation length
- Screenshots driven by `HTML/config.json`: timed frames, expanded ISI, full-length ISI
- Export one zip per size plus an all-sizes bundle for vendor handoff
- Preview backgrounds: editor, white, black, checkerboard
- DevTools button

## 0.1.0
- Tiled preview of every size folder, Replay all, GSAP 3 pause and scrub, reload on save, zoom
