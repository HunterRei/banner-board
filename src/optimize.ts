import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFile, execSync } from 'child_process';

/**
 * Lossy PNG optimization with one of two engines:
 *  - sharp (default): bundled WebAssembly build, works with no install.
 *  - pngquant: the user's installed CLI (https://pngquant.org). GPL, so it's run as a separate
 *    program rather than bundled.
 * Both quantize to an 8-bit palette (sharp uses the same libimagequant family internally).
 */

export type Engine = 'sharp' | 'pngquant';

/** "75-90" → { min: 75, max: 90 }; "85" → { min: 0, max: 85 }. */
export function parseQuality(q: string): { min: number; max: number } {
  const m = String(q).trim().match(/^(\d{1,3})(?:\s*-\s*(\d{1,3}))?$/);
  if (!m) return { min: 75, max: 90 };
  const clamp = (n: number) => Math.max(0, Math.min(100, n));
  return m[2] ? { min: clamp(+m[1]), max: clamp(+m[2]) } : { min: 0, max: clamp(+m[1]) };
}

let sharpModule: any;
/** Load the bundled sharp lazily (first use only), so activation stays fast. */
export async function loadSharp(): Promise<any> {
  if (!sharpModule) {
    const mod: any = await import('sharp');
    sharpModule = mod.default ?? mod;
  }
  return sharpModule;
}
export function findPngquant(override?: string): string | undefined {
  if (override && fs.existsSync(override)) return override;
  const exe = process.platform === 'win32' ? 'pngquant.exe' : 'pngquant';
  // VS Code launched from the Dock doesn't get Homebrew's PATH, so check the usual spots too.
  const candidates = ['/opt/homebrew/bin/pngquant', '/usr/local/bin/pngquant', '/usr/bin/pngquant'];
  try {
    const found = execSync(process.platform === 'win32' ? `where ${exe}` : `command -v ${exe}`, { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString().split(/\r?\n/)[0].trim();
    if (found) candidates.unshift(found);
  } catch { /* not on PATH */ }
  return candidates.find((c) => fs.existsSync(c));
}

export interface OptimizeResult {
  files: number;
  optimized: number;
  skipped: number;     // already optimal, or quality floor not reachable: original kept
  failed: string[];
  before: number;
  after: number;
}

function listPngs(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...listPngs(p));
    else if (e.isFile() && /\.png$/i.test(e.name)) out.push(p);
  }
  return out;
}

function run(bin: string, args: string[]): Promise<number> {
  return new Promise((resolve) => {
    execFile(bin, args, { timeout: 120_000 }, (err) => {
      resolve(err ? (typeof (err as any).code === 'number' ? (err as any).code : -1) : 0);
    });
  });
}

/** Optimize every PNG under dir in place, in parallel. */
export async function optimizePngs(opts: {
  dir: string;
  engine: Engine;
  pngquant?: string; // binary path, required for the pngquant engine
  quality: string; // e.g. "75-90"
  onProgress?: (done: number, total: number) => void;
  isCancelled?: () => boolean;
}): Promise<OptimizeResult> {
  const files = listPngs(opts.dir);
  const result: OptimizeResult = { files: files.length, optimized: 0, skipped: 0, failed: [], before: 0, after: 0 };
  const queue = [...files];
  const q = parseQuality(opts.quality);
  if (opts.engine === 'sharp') await loadSharp(); // fail once, up front, if it can't load
  let done = 0;

  const worker = async () => {
    for (let file = queue.shift(); file; file = queue.shift()) {
      if (opts.isCancelled?.()) return;
      const before = fs.statSync(file).size;
      let outcome: string;
      try {
        // Already 8-bit palette (optimized before): re-quantizing would only lose more quality.
        outcome = isPalettePng(file) ? 'skipped' : opts.engine === 'sharp' ? await viaSharp(file, before, q) : await viaPngquant(opts.pngquant!, file, opts.quality);
      } catch (e) {
        outcome = (e as Error).message.split('\n')[0];
      }
      const after = fs.statSync(file).size;
      result.before += before;
      result.after += after;
      if (outcome === 'optimized') result.optimized++;
      else if (outcome === 'skipped') result.skipped++;
      else result.failed.push(`${path.relative(opts.dir, file)} (${outcome})`);
      opts.onProgress?.(++done, files.length);
    }
  };

  await Promise.all(Array.from({ length: Math.min(os.cpus().length || 4, 8) }, worker));
  return result;
}

/** PNG colour type 3 (indexed) in the IHDR chunk: byte 25 of the file. */
export function isPalettePng(file: string): boolean {
  const fd = fs.openSync(file, 'r');
  try {
    const head = Buffer.alloc(26);
    fs.readSync(fd, head, 0, 26, 0);
    return head.toString('latin1', 12, 16) === 'IHDR' && head[25] === 3;
  } finally {
    fs.closeSync(fd);
  }
}

async function viaPngquant(bin: string, file: string, quality: string): Promise<string> {
  const code = await run(bin, [
    '--quality', quality,
    '--speed', '1',             // best quality; screenshots are small
    '--strip',                  // drop metadata
    '--skip-if-larger',         // never make a file bigger
    '--force', '--ext', '.png', // overwrite in place
    '--', file,
  ]);
  if (code === 0) return 'optimized';
  if (code === 98 || code === 99) return 'skipped'; // larger, or quality floor not reachable: original kept
  return `exit ${code}`;
}

async function viaSharp(file: string, before: number, q: { min: number; max: number }): Promise<string> {
  const sharp = await loadSharp();
  const input = fs.readFileSync(file);
  // palette: quantize to ≤256 colours, like pngquant. sharp has no quality floor, so the upper
  // value is used. Metadata is dropped by default.
  const out: Buffer = await sharp(input).png({ palette: true, quality: q.max, effort: 7, compressionLevel: 9 }).toBuffer();
  if (out.length >= before) return 'skipped'; // never make a file bigger
  const tmp = file + '.bb-tmp';
  fs.writeFileSync(tmp, out);
  fs.renameSync(tmp, file); // atomic replace, so an interrupted write can't corrupt the screenshot
  return 'optimized';
}
