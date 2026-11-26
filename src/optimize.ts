import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFile, execSync } from 'child_process';

/**
 * Lossy PNG optimization through the user's installed pngquant (https://pngquant.org).
 * pngquant is GPL, so it's used if installed rather than bundled.
 */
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
  pngquant: string;
  quality: string; // e.g. "75-90"
  onProgress?: (done: number, total: number) => void;
  isCancelled?: () => boolean;
}): Promise<OptimizeResult> {
  const files = listPngs(opts.dir);
  const result: OptimizeResult = { files: files.length, optimized: 0, skipped: 0, failed: [], before: 0, after: 0 };
  const queue = [...files];
  let done = 0;

  const worker = async () => {
    for (let file = queue.shift(); file; file = queue.shift()) {
      if (opts.isCancelled?.()) return;
      const before = fs.statSync(file).size;
      const code = await run(opts.pngquant, [
        '--quality', opts.quality,
        '--speed', '1',        // best quality; screenshots are small
        '--strip',             // drop metadata
        '--skip-if-larger',    // never make a file bigger
        '--force', '--ext', '.png', // overwrite in place
        '--', file,
      ]);
      const after = fs.statSync(file).size;
      result.before += before;
      result.after += after;
      if (code === 0) result.optimized++;
      else if (code === 98 || code === 99) result.skipped++; // larger / quality too low → original kept
      else result.failed.push(`${path.relative(opts.dir, file)} (exit ${code})`);
      opts.onProgress?.(++done, files.length);
    }
  };

  await Promise.all(Array.from({ length: Math.min(os.cpus().length || 4, 8) }, worker));
  return result;
}
