// Build: bundle the extension, vendor sharp's WebAssembly build, and write THIRD_PARTY_NOTICES.md.
//
// sharp can't be bundled by esbuild (it loads a .wasm/native module at runtime), so it's
// marked external and copied, with its dependency closure, into dist/node_modules.
// Only the WebAssembly build (@img/sharp-wasm32) is shipped: one package for every
// platform, so there's a single .vsix instead of one per OS/CPU.

const esbuild = require('esbuild');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const dist = path.join(root, 'dist');
const watch = process.argv.includes('--watch');

const VENDOR_ENTRY = ['sharp', '@img/sharp-wasm32'];

function pkgDir(name) {
  return path.join(root, 'node_modules', name);
}

function readPkg(name) {
  return JSON.parse(fs.readFileSync(path.join(pkgDir(name), 'package.json'), 'utf8'));
}

/** Dependency closure (regular dependencies only, not optional/peer). */
function closure(names) {
  const seen = new Set();
  const visit = (n) => {
    if (seen.has(n)) return;
    if (!fs.existsSync(pkgDir(n))) throw new Error(`Missing ${n} in node_modules. Run npm install.`);
    seen.add(n);
    Object.keys(readPkg(n).dependencies || {}).forEach(visit);
  };
  names.forEach(visit);
  return [...seen];
}

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    if (e.name === 'node_modules') continue; // nested deps are vendored separately
    const s = path.join(src, e.name), d = path.join(dest, e.name);
    if (e.isDirectory()) copyDir(s, d);
    else if (e.isFile()) fs.copyFileSync(s, d);
  }
}

function vendor() {
  const out = path.join(dist, 'node_modules');
  fs.rmSync(out, { recursive: true, force: true });
  const pkgs = closure(VENDOR_ENTRY);
  for (const p of pkgs) copyDir(pkgDir(p), path.join(out, p));
  return pkgs;
}

/** Package names that ended up inside dist/extension.js. */
function bundledPackages(metafile) {
  const names = new Set();
  for (const input of Object.keys(metafile.inputs)) {
    const m = input.match(/node_modules\/((?:@[^/]+\/)?[^/]+)\//);
    if (m) names.add(m[1]);
  }
  return [...names];
}

function licenseText(name) {
  const dir = pkgDir(name);
  const file = fs.readdirSync(dir).find((f) => /^(licen[cs]e|copying|notice)(\.|$)/i.test(f));
  return file ? fs.readFileSync(path.join(dir, file), 'utf8').trim() : null;
}

function writeNotices(bundled, vendored) {
  const all = [...new Set([...bundled, ...vendored])].sort();
  const lines = [
    '# Third-party notices',
    '',
    'Banner Board includes the following third-party software. Each is used under its own license, reproduced below.',
    '',
    '| Package | Version | License | How it is included |',
    '| --- | --- | --- | --- |',
  ];
  for (const n of all) {
    const p = readPkg(n);
    lines.push(`| ${n} | ${p.version} | ${p.license || 'see below'} | ${vendored.includes(n) ? 'shipped in dist/node_modules' : 'bundled in dist/extension.js'} |`);
  }
  // sharp-wasm32 lists the native libraries compiled into it (libvips, libpng, imagequant, …).
  const versions = path.join(pkgDir('@img/sharp-wasm32'), 'versions.json');
  if (fs.existsSync(versions)) {
    lines.push('', '`@img/sharp-wasm32` contains these libraries compiled to WebAssembly: ' +
      Object.entries(JSON.parse(fs.readFileSync(versions, 'utf8'))).map(([k, v]) => `${k} ${v}`).join(', ') + '.');
  }
  for (const n of all) {
    const p = readPkg(n);
    lines.push('', '---', '', `## ${n} ${p.version}`, '', `License: ${p.license || 'unspecified'}`);
    const repo = typeof p.repository === 'string' ? p.repository : p.repository?.url;
    if (repo) lines.push(`Source: ${repo.replace(/^git\+/, '')}`);
    const text = licenseText(n);
    lines.push('', text ? '```\n' + text + '\n```' : '_No license file in the package; see the license field above._');
  }
  fs.writeFileSync(path.join(root, 'THIRD_PARTY_NOTICES.md'), lines.join('\n') + '\n');
  return all.length;
}

async function main() {
  const options = {
    entryPoints: [path.join(root, 'src/extension.ts')],
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'cjs',
    outfile: path.join(dist, 'extension.js'),
    external: ['vscode', 'sharp'],
    charset: 'utf8',
    minify: !watch,
    sourcemap: watch,
    metafile: true,
    logLevel: 'warning',
  };
  if (watch) {
    vendor();
    const ctx = await esbuild.context(options);
    await ctx.watch();
    console.log('watching…');
    return;
  }
  const result = await esbuild.build(options);
  const vendored = vendor();
  const count = writeNotices(bundledPackages(result.metafile), vendored);
  console.log(`built dist/extension.js · vendored ${vendored.join(', ')} · notices for ${count} packages`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
