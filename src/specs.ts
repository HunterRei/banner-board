import * as fs from 'fs';
import * as path from 'path';
import { Banner } from './scan';
import { listFiles, zipFolder } from './zip';

export interface SpecLimits {
  maxWeightKB: number;      // zipped weight limit
  maxAssetWeightKB: number; // asset folder limit, 0 = report only
  assetFolder: string;      // e.g. "img"
}

export interface Check {
  id: string;
  label: string;
  status: 'ok' | 'warn' | 'info';
  detail?: string;
}

export interface Spec {
  name: string;
  diskBytes: number;
  zipBytes: number;
  assetBytes: number;
  assetCount: number;
  checks: Check[];
}

export const kb = (b: number) => `${(b / 1024).toFixed(1)} KB`;

export function checkBanner(root: string, b: Banner, limits: SpecLimits): Spec {
  const dir = path.join(root, b.name);
  const files = listFiles(dir);
  const size = (f: string) => fs.statSync(path.join(dir, f)).size;

  const diskBytes = files.reduce((s, f) => s + size(f), 0);
  const zipBytes = zipFolder(dir).length;

  const prefix = limits.assetFolder.replace(/\/$/, '') + '/';
  const assets = files.filter((f) => f.startsWith(prefix));
  const assetBytes = assets.reduce((s, f) => s + size(f), 0);

  const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  const code = [html, ...files.filter((f) => /\.js$/i.test(f) && !/\.min\.js$/i.test(f)).map((f) => fs.readFileSync(path.join(dir, f), 'utf8'))].join('\n');

  const checks: Check[] = [];

  // Weight: the zip is what ad servers / vendors measure.
  const maxBytes = limits.maxWeightKB * 1024;
  checks.push({
    id: 'weight',
    label: `Zip weight ${kb(zipBytes)} / ${limits.maxWeightKB} KB`,
    status: zipBytes <= maxBytes ? 'ok' : 'warn',
    detail: `${kb(diskBytes)} on disk, ${files.length} files`,
  });

  // Asset folder weight.
  if (limits.maxAssetWeightKB > 0) {
    checks.push({
      id: 'assets',
      label: `${prefix} ${kb(assetBytes)} / ${limits.maxAssetWeightKB} KB`,
      status: assetBytes <= limits.maxAssetWeightKB * 1024 ? 'ok' : 'warn',
      detail: `${assets.length} files`,
    });
  } else {
    checks.push({ id: 'assets', label: `${prefix} ${kb(assetBytes)}`, status: 'info', detail: `${assets.length} files` });
  }
  const heaviest = assets.map((f) => ({ f, s: size(f) })).sort((a, b) => b.s - a.s).slice(0, 3);
  if (heaviest.length) {
    checks[checks.length - 1].detail += ` · heaviest: ${heaviest.map((h) => `${h.f.slice(prefix.length)} (${kb(h.s)})`).join(', ')}`;
  }

  // clickTag
  const hasClickTag = /clickTag/i.test(code);
  checks.push({ id: 'clicktag', label: hasClickTag ? 'clickTag found' : 'No clickTag', status: hasClickTag ? 'ok' : 'warn' });

  // ad.size meta matches folder
  const meta = html.match(/<meta[^>]+name=["']ad\.size["'][^>]*>/i)?.[0];
  if (!meta) {
    checks.push({ id: 'adsize', label: 'No ad.size meta tag', status: 'warn', detail: `Expected <meta name="ad.size" content="width=${b.width},height=${b.height}">` });
  } else {
    const w = Number(meta.match(/width\s*=\s*(\d+)/i)?.[1]);
    const h = Number(meta.match(/height\s*=\s*(\d+)/i)?.[1]);
    const ok = w === b.width && h === b.height;
    checks.push({ id: 'adsize', label: ok ? 'ad.size matches' : `ad.size is ${w}x${h}`, status: ok ? 'ok' : 'warn', detail: ok ? undefined : `Folder is ${b.name}` });
  }

  // References outside the folder won't survive zipping.
  const outside = [...new Set([...html.matchAll(/(?:src|href)\s*=\s*["'](\.\.\/[^"']+)/gi)].map((m) => m[1]))];
  checks.push(
    outside.length
      ? { id: 'external', label: outside.length === 1 ? '1 file referenced from outside the folder' : `${outside.length} files referenced from outside the folder`, status: 'warn', detail: `Not included in the zip: ${outside.join(', ')}` }
      : { id: 'external', label: 'All files inside folder', status: 'ok' },
  );

  // Missing local assets referenced in index.html.
  const refs = [...html.matchAll(/(?:src|href)\s*=\s*["']([^"':#?]+)["']/gi)].map((m) => m[1]).filter((r) => !r.startsWith('../') && !/^\/\//.test(r));
  const missing = [...new Set(refs.filter((r) => !fs.existsSync(path.join(dir, r))))];
  if (missing.length) checks.push({ id: 'missing', label: `${missing.length} missing file(s)`, status: 'warn', detail: missing.join(', ') });

  return { name: b.name, diskBytes, zipBytes, assetBytes, assetCount: assets.length, checks };
}
