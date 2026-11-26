import * as fs from 'fs';
import * as path from 'path';

export interface Banner {
  name: string;   // folder name, e.g. "300x250"
  width: number;
  height: number;
}

/** Find size folders (e.g. 300x250/index.html) directly inside root. */
export function scanBanners(root: string, pattern: string): Banner[] {
  const re = new RegExp(pattern);
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const banners: Banner[] = [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const m = e.name.match(re);
    if (!m) continue;
    if (!fs.existsSync(path.join(root, e.name, 'index.html'))) continue;
    banners.push({ name: e.name, width: Number(m[1]), height: Number(m[2]) });
  }
  // Tallest first, so skyscrapers sit side by side and short formats (leaderboards) wrap below.
  return banners.sort((a, b) => b.height - a.height || b.width - a.width);
}

/** Is this folder a banner root (has size folders) — or a size folder itself? */
export function resolveRoot(folder: string, pattern: string): string | undefined {
  if (scanBanners(folder, pattern).length) return folder;
  const parent = path.dirname(folder);
  if (new RegExp(pattern).test(path.basename(folder)) && scanBanners(parent, pattern).length) return parent;
  return undefined;
}
