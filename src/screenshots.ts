import * as fs from 'fs';
import * as path from 'path';
import type { Browser, Page } from 'puppeteer-core';
import { Banner } from './scan';

/**
 * Port of the team's bannerScreenshots tool (index.js), driven by the same
 * HTML/config.json and writing the same file names to HTML/_screenshots/<size>/.
 *
 * Differences, all intentional:
 *  - Frames are shot at startDelay + t measured from page load (the original drifted:
 *    the first frame always waited 1s, and screenshot time accumulated between frames).
 *  - Banners load over http (from the board's server) instead of file://.
 *  - Viewport is set before load.
 *  - Global helpers (autoScrollKill, myScroll, isi_handler) are guarded, with a
 *    click on isiExpandButton as fallback for expanding.
 */

export interface ScreenshotConfig {
  isi: boolean;
  expandISI: boolean;
  isiAutoScroll: boolean;
  startDelay: number;
  timmings: number[];
  adContainer: string;
  isiContainer: string;
  isiContent: string;
  isiExpandButton: string;
  isiScrollBar: string;
  piBottomObject: string;
  extraSpaceBottomISI: number;
  extraCSS: string;
}

export const DEFAULT_CONFIG: ScreenshotConfig = {
  isi: false,
  expandISI: false,
  isiAutoScroll: false,
  startDelay: 0,
  timmings: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
  adContainer: '#container_ad',
  isiContainer: '#containerISI',
  isiContent: '#scroller',
  isiExpandButton: '#isi_btn',
  isiScrollBar: '.iScrollVerticalScrollbar',
  piBottomObject: '#isiPiBottom',
  extraSpaceBottomISI: 30,
  extraCSS: '',
};

export const SCREENSHOT_FOLDER = '_screenshots';

/** Read HTML/config.json, creating it with defaults if missing (same as the original tool). */
export function loadConfig(root: string): { config: Record<string, any>; created: boolean } {
  const file = path.join(root, 'config.json');
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, JSON.stringify(DEFAULT_CONFIG, null, 2));
    return { config: { ...DEFAULT_CONFIG }, created: true };
  }
  return { config: JSON.parse(fs.readFileSync(file, 'utf8')), created: false };
}

/** Merge defaults + shared config + optional per-size override, e.g. { "728x90": { "isi": false } }. */
export function configFor(raw: Record<string, any>, size: string): ScreenshotConfig {
  const c = { ...DEFAULT_CONFIG, ...raw, ...(typeof raw[size] === 'object' ? raw[size] : {}) };
  if (Array.isArray(raw.timings) && !raw.timmings) c.timmings = raw.timings; // accept the correct spelling too
  c.timmings = [...c.timmings].map(Number).filter((n) => !isNaN(n)).sort((a, b) => a - b);
  return c;
}

export interface CaptureResult {
  size: string;
  files: string[];
  errors: string[];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, Math.max(0, ms)));

export async function captureAll(opts: {
  root: string;
  banners: Banner[];
  baseUrl: string;
  browserPath: string;
  scale: number;
  rawConfig: Record<string, any>;
  onProgress?: (msg: string) => void;
  isCancelled?: () => boolean;
}): Promise<CaptureResult[]> {
  const puppeteer = await import('puppeteer-core');
  // One browser per banner: background tabs in a shared browser get requestAnimationFrame
  // paused, which freezes GSAP — every frame but the front tab's would show the first frame.
  return Promise.all(
    opts.banners.map(async (b) => {
      const browser: Browser = await puppeteer.launch({
        executablePath: opts.browserPath,
        headless: true,
        args: [
          '--hide-scrollbars',
          '--autoplay-policy=no-user-gesture-required',
          '--disable-background-timer-throttling',
          '--disable-renderer-backgrounding',
          '--disable-backgrounding-occluded-windows',
        ],
      });
      try {
        return await captureBanner(browser, b, configFor(opts.rawConfig, b.name), opts);
      } finally {
        await browser.close();
      }
    }),
  );
}

async function captureBanner(
  browser: Browser,
  b: Banner,
  config: ScreenshotConfig,
  opts: { root: string; baseUrl: string; scale: number; onProgress?: (m: string) => void; isCancelled?: () => boolean },
): Promise<CaptureResult> {
  const result: CaptureResult = { size: b.name, files: [], errors: [] };
  const outDir = path.join(opts.root, SCREENSHOT_FOLDER, b.name);
  fs.mkdirSync(outDir, { recursive: true });
  const shot = async (page: Page, name: string) => {
    const file = path.join(outDir, `${b.name}-${name}.png`);
    await page.screenshot({ path: file as `${string}.png` });
    result.files.push(file);
  };

  const page = (await browser.pages())[0] ?? (await browser.newPage());
  page.on('pageerror', (e) => result.errors.push(`Page error: ${(e as Error).message}`));
  try {
    await page.setViewport({ width: b.width, height: b.height, deviceScaleFactor: opts.scale });
    await page.goto(`${opts.baseUrl}/${encodeURIComponent(b.name)}/`, { waitUntil: 'load' });

    // Frames at startDelay + t, measured from load (absolute schedule, no drift).
    const start = Date.now() + config.startDelay * 1000;
    for (const t of config.timmings) {
      if (opts.isCancelled?.()) return result;
      await sleep(start + t * 1000 - Date.now());
      if (config.isi && config.isiAutoScroll) await page.evaluate(resetISI);
      await shot(page, String(t));
      opts.onProgress?.(`${b.name} @ ${t}s`);
    }

    if (!config.isi || opts.isCancelled?.()) return result;
    await sleep(1000);
    if (config.isiAutoScroll) await page.evaluate(resetISI);

    if (config.expandISI) {
      await page.evaluate(expandISI, config.isiExpandButton);
      await sleep(500);
      await shot(page, 'isi-expand'); // scrollbar intentionally visible here
      opts.onProgress?.(`${b.name} ISI expanded`);
    }

    // Full-length ISI: same height formula as the original tool.
    const heights = await page.evaluate(
      (content, pi) => {
        const h = (sel: string) => {
          const el = document.querySelector(sel);
          return el ? parseFloat(getComputedStyle(el).height) || 0 : null;
        };
        return { scroller: h(content), pi: h(pi) };
      },
      config.isiContent,
      config.piBottomObject,
    );
    if (heights.scroller === null) {
      result.errors.push(`isiContent "${config.isiContent}" not found, so the full ISI shot was skipped`);
      return result;
    }
    if (heights.pi === null) result.errors.push(`piBottomObject "${config.piBottomObject}" not found (counted as 0px)`);
    const total = Math.round(heights.scroller + (heights.pi ?? 0) + config.extraSpaceBottomISI);

    await page.setViewport({ width: b.width, height: total, deviceScaleFactor: opts.scale });
    await page.addStyleTag({
      content:
        `${config.adContainer}, ${config.isiContainer} { height: ${total}px !important; } ` +
        `${config.isiContainer} { top: 0px !important; bottom: unset !important; } ` +
        `${config.isiExpandButton}, ${config.isiScrollBar} { display: none !important; } ` +
        `#isiContent { height: unset; } ` +
        config.extraCSS,
    });
    await sleep(100);
    await shot(page, 'isi-full');
    opts.onProgress?.(`${b.name} ISI full`);
  } catch (e) {
    result.errors.push((e as Error).message);
  } finally {
    await page.close();
  }
  return result;
}

// --- run inside the banner page ---

function resetISI() {
  const w = window as any;
  try { if (typeof w.autoScrollKill === 'function') w.autoScrollKill(); } catch { /* banner-specific */ }
  try { if (w.myScroll?.scrollTo) w.myScroll.scrollTo(0, 0); } catch { /* banner-specific */ }
}

function expandISI(buttonSelector: string) {
  const w = window as any;
  if (typeof w.isi_handler === 'function') w.isi_handler();
  else (document.querySelector(buttonSelector) as HTMLElement | null)?.click();
  try { if (w.myScroll?.scrollTo) w.myScroll.scrollTo(0, 0); } catch { /* banner-specific */ }
}
