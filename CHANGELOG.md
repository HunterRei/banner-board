# Changelog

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
