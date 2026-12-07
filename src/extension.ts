import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { BannerServer } from './server';
import { scanBanners, resolveRoot } from './scan';
import { checkBanner, kb, Spec } from './specs';
import { createZip, zipFolder } from './zip';
import { findBrowser } from './browser';
import { captureAll, loadConfig, SCREENSHOT_FOLDER } from './screenshots';
import { findPngquant, optimizePngs, OptimizeResult, Engine } from './optimize';

const ZIP_FOLDER = '_zips';
const boards = new Map<string, Board>();
let lastActive: Board | undefined;
let output: vscode.OutputChannel;

export function activate(context: vscode.ExtensionContext) {
  output = vscode.window.createOutputChannel('Banner Board');
  context.subscriptions.push(
    output,
    vscode.commands.registerCommand('bannerBoard.open', (uri?: vscode.Uri) => openBoard(context, uri)),
    vscode.commands.registerCommand('bannerBoard.screenshots', async (uri?: vscode.Uri) => (await boardFor(context, uri))?.screenshots()),
    vscode.commands.registerCommand('bannerBoard.exportZips', async (uri?: vscode.Uri) => (await boardFor(context, uri))?.exportZips()),
    vscode.commands.registerCommand('bannerBoard.chooseOptimizer', chooseOptimizer),
    vscode.commands.registerCommand('bannerBoard.optimizePngs', async (uri?: vscode.Uri) => (await boardFor(context, uri))?.optimize()),
  );
}

export function deactivate() {
  boards.forEach((b) => b.panel.dispose());
}

async function openBoard(context: vscode.ExtensionContext, uri?: vscode.Uri) {
  const root = await pickRoot(uri);
  if (!root) return;
  const existing = boards.get(root);
  if (existing) {
    existing.panel.reveal();
    return existing;
  }
  const board = new Board(context, root);
  boards.set(root, board);
  lastActive = board;
  board.panel.onDidDispose(() => {
    boards.delete(root);
    if (lastActive === board) lastActive = undefined;
  });
  board.panel.onDidChangeViewState((e) => e.webviewPanel.active && (lastActive = board));
  await board.init();
  return board;
}

/** Commands run on the right-clicked folder's board, else the last active board, else a new one. */
async function boardFor(context: vscode.ExtensionContext, uri?: vscode.Uri) {
  if (!uri && lastActive) return lastActive;
  return openBoard(context, uri);
}

const cfg = () => vscode.workspace.getConfiguration('bannerBoard');

function pngquantInstallCommand() {
  return process.platform === 'darwin' ? 'brew install pngquant' : process.platform === 'win32' ? 'winget install pngquant' : 'sudo apt install pngquant';
}

/** bannerBoard.pngQuality, falling back to the pre-1.2 bannerBoard.pngquantQuality if the user set that. */
function pngQuality(): string {
  const c = cfg();
  const legacy = c.inspect<string>('pngquantQuality');
  const current = c.inspect<string>('pngQuality');
  const userSet = (i?: { globalValue?: string; workspaceValue?: string; workspaceFolderValue?: string }) => i?.workspaceFolderValue ?? i?.workspaceValue ?? i?.globalValue;
  return userSet(current) ?? userSet(legacy) ?? c.get<string>('pngQuality', '75-90');
}

async function chooseOptimizer() {
  const current = cfg().get<Engine>('pngOptimizer', 'sharp');
  const pq = findPngquant(cfg().get<string>('pngquantPath', ''));
  const items: (vscode.QuickPickItem & { engine: Engine })[] = [
    {
      engine: 'sharp',
      label: `${current === 'sharp' ? '$(check) ' : ''}sharp (built-in)`,
      description: 'Recommended',
      detail: 'Works with no install. About 56% smaller files in testing, with smooth gradients.',
    },
    {
      engine: 'pngquant',
      label: `${current === 'pngquant' ? '$(check) ' : ''}pngquant`,
      description: pq ? `Installed: ${pq}` : `Not installed: ${pngquantInstallCommand()}`,
      detail: 'Separate install. Files about 4% smaller than sharp in testing; uses the full quality range.',
    },
  ];
  const pick = await vscode.window.showQuickPick(items, { title: 'PNG optimizer for screenshots', placeHolder: `Current: ${current}` });
  if (!pick) return;
  await cfg().update('pngOptimizer', pick.engine, vscode.ConfigurationTarget.Global);
  if (pick.engine === 'pngquant' && !pq) {
    const p = await vscode.window.showWarningMessage(`pngquant selected, but it isn't installed yet. Install it with "${pngquantInstallCommand()}".`, 'Copy Install Command');
    if (p) vscode.env.clipboard.writeText(pngquantInstallCommand());
  } else {
    vscode.window.showInformationMessage(`PNG optimizer: ${pick.engine === 'sharp' ? 'sharp (built-in)' : 'pngquant'}`);
  }
}
const sizePattern = () => cfg().get<string>('sizePattern', '^(\\d+)x(\\d+)');

/** Use the right-clicked folder, or find banner roots in the workspace. */
async function pickRoot(uri?: vscode.Uri): Promise<string | undefined> {
  const pattern = sizePattern();
  if (uri) {
    const root = resolveRoot(uri.fsPath, pattern);
    if (!root) vscode.window.showWarningMessage(`No banner size folders (e.g. 300x250/index.html) found in ${path.basename(uri.fsPath)}.`);
    return root;
  }

  const re = new RegExp(pattern);
  const files = await vscode.workspace.findFiles('**/index.html', '{**/node_modules/**,**/_zips/**,**/_screenshots/**}', 2000);
  const roots = new Set<string>();
  for (const f of files) {
    const sizeDir = path.dirname(f.fsPath);
    if (re.test(path.basename(sizeDir))) roots.add(path.dirname(sizeDir));
  }

  if (roots.size === 0) {
    const picked = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, openLabel: 'Open as Banner Board' });
    return picked ? pickRoot(picked[0]) : undefined;
  }
  if (roots.size === 1) return [...roots][0];

  const items = [...roots].map((r) => ({ label: vscode.workspace.asRelativePath(r), root: r }));
  return (await vscode.window.showQuickPick(items, { placeHolder: 'Which banner set?' }))?.root;
}

class Board {
  panel: vscode.WebviewPanel;
  private server: BannerServer;
  private watcher?: vscode.FileSystemWatcher;
  private pending = new Set<string>();
  private timer?: NodeJS.Timeout;
  private base = '';
  private localBase = '';
  private specs: Spec[] = [];
  private busy = false;

  constructor(private context: vscode.ExtensionContext, private root: string) {
    const media = vscode.Uri.joinPath(context.extensionUri, 'media');
    this.server = new BannerServer(root, vscode.Uri.joinPath(media, 'helper.js').fsPath);
    this.panel = vscode.window.createWebviewPanel('bannerBoard', `Banners: ${projectName(root)}`, vscode.ViewColumn.Active, {
      enableScripts: true,
      retainContextWhenHidden: true, // keep iframes (and their animation state) alive across tab switches
      localResourceRoots: [media],
    });
    this.panel.onDidDispose(() => this.dispose());
    this.panel.webview.onDidReceiveMessage((m) => this.onMessage(m));
  }

  async init() {
    const port = await this.server.start();
    this.localBase = `http://127.0.0.1:${port}`;
    const external = await vscode.env.asExternalUri(vscode.Uri.parse(`http://localhost:${port}/`));
    this.base = external.toString(true).replace(/\/$/, '');
    this.panel.webview.html = this.html();
    this.watch();
  }

  private banners() {
    return scanBanners(this.root, sizePattern());
  }

  private send() {
    const c = cfg();
    const banners = this.banners();
    const limits = {
      maxWeightKB: c.get<number>('maxWeightKB', 150),
      maxAssetWeightKB: c.get<number>('maxAssetWeightKB', 0),
      assetFolder: c.get<string>('assetFolder', 'img'),
    };
    this.specs = banners.map((b) => {
      try {
        return checkBanner(this.root, b, limits);
      } catch (e) {
        return { name: b.name, diskBytes: 0, zipBytes: 0, assetBytes: 0, assetCount: 0, checks: [{ id: 'error', label: 'Spec check failed', status: 'warn', detail: String(e) }] } as Spec;
      }
    });
    this.panel.webview.postMessage({
      type: 'init',
      base: this.base,
      title: projectName(this.root),
      autoReload: c.get<boolean>('autoReload', true),
      maxDurationSec: c.get<number>('maxDurationSec', 30),
      banners,
      specs: this.specs,
    });
  }

  private watch() {
    this.watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(this.root), '**/*'));
    const onChange = (uri: vscode.Uri) => {
      const rel = path.relative(this.root, uri.fsPath);
      const top = rel.split(path.sep)[0];
      if (top.startsWith('_') || top.startsWith('.')) return; // our own output (_screenshots, _zips) and dotfiles
      // A change inside a size folder reloads only that banner; anything else (shared assets, config) reloads all.
      this.pending.add(rel.includes(path.sep) ? top : '*');
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.flush(), 150);
    };
    this.watcher.onDidChange(onChange);
    this.watcher.onDidCreate(onChange);
    this.watcher.onDidDelete(onChange);
  }

  private flush() {
    const names = [...this.pending];
    this.pending.clear();
    this.send(); // rescan sizes + rerun spec checks
    this.panel.webview.postMessage({ type: 'fileChanged', names: names.includes('*') ? null : names });
  }

  private onMessage(m: { type: string; name?: string }) {
    switch (m.type) {
      case 'ready':
        return this.send();
      case 'openExternal':
        return vscode.env.openExternal(vscode.Uri.parse(`${this.base}/${m.name ? encodeURIComponent(m.name) + '/' : ''}`));
      case 'revealFolder':
        if (m.name) vscode.commands.executeCommand('revealInExplorer', vscode.Uri.file(path.join(this.root, m.name, 'index.html')));
        return;
      case 'devtools':
        return vscode.commands.executeCommand('workbench.action.webview.openDeveloperTools');
      case 'screenshots':
        return this.screenshots();
      case 'exportZips':
        return this.exportZips();
      case 'optimize':
        return this.optimize();
    }
  }

  private setBusy(what: string | null) {
    this.busy = !!what;
    this.panel.webview.postMessage({ type: 'busy', what });
  }

  // ---------- zip export ----------

  async exportZips() {
    if (this.busy) return;
    this.send();
    const banners = this.banners();
    if (!banners.length) return;

    const warned = this.specs.filter((s) => s.checks.some((c) => c.status === 'warn'));
    if (warned.length) {
      const detail = warned
        .map((s) => `${s.name}: ${s.checks.filter((c) => c.status === 'warn').map((c) => c.label).join(', ')}`)
        .join('\n');
      const go = await vscode.window.showWarningMessage(
        `${warned.length} size(s) have spec warnings. Export anyway?`,
        { modal: true, detail },
        'Export anyway',
      );
      if (go !== 'Export anyway') return;
    }

    this.setBusy('zips');
    try {
      const name = projectName(this.root);
      const outDir = path.join(this.root, ZIP_FOLDER);
      fs.mkdirSync(outDir, { recursive: true });
      const zips = banners.map((b) => ({ name: `${name}_${b.name}.zip`, data: zipFolder(path.join(this.root, b.name)) }));
      zips.forEach((z) => fs.writeFileSync(path.join(outDir, z.name), z.data));
      const bundle = `${name}_all-sizes.zip`;
      fs.writeFileSync(path.join(outDir, bundle), createZip(zips));

      output.appendLine(`[zips] ${new Date().toLocaleTimeString()} → ${outDir}`);
      zips.forEach((z) => output.appendLine(`  ${z.name}  ${kb(z.data.length)}`));
      output.appendLine(`  ${bundle}  (all sizes)`);

      const pick = await vscode.window.showInformationMessage(
        `Exported ${zips.length} zips + ${bundle} to ${ZIP_FOLDER}/`,
        'Reveal in Finder',
      );
      if (pick) vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(path.join(outDir, bundle)));
    } catch (e) {
      vscode.window.showErrorMessage(`Zip export failed: ${(e as Error).message}`);
    } finally {
      this.setBusy(null);
    }
  }

  // ---------- screenshots ----------

  async screenshots() {
    if (this.busy) return;
    const browserPath = findBrowser(cfg().get<string>('browserPath', ''));
    if (!browserPath) {
      const pick = await vscode.window.showErrorMessage(
        'Screenshots need Chrome, Edge, Brave or Vivaldi installed. Set bannerBoard.browserPath if yours is elsewhere.',
        'Open Settings',
      );
      if (pick) vscode.commands.executeCommand('workbench.action.openSettings', 'bannerBoard.browserPath');
      return;
    }

    let rawConfig: Record<string, any>;
    try {
      const { config, created } = loadConfig(this.root);
      rawConfig = config;
      if (created) vscode.window.showInformationMessage('No config.json found, so one was created with defaults (a frame every second for 15s).');
    } catch (e) {
      vscode.window.showErrorMessage(`config.json is invalid: ${(e as Error).message}`);
      return;
    }

    const banners = this.banners();
    let summary: { count: number; errors: string[] } | undefined;
    this.setBusy('screenshots');
    output.appendLine(`[screenshots] ${new Date().toLocaleTimeString()} using ${browserPath}`);
    try {
      const results = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: 'Banner screenshots', cancellable: true },
        (progress, token) =>
          captureAll({
            root: this.root,
            banners,
            baseUrl: this.localBase,
            browserPath,
            scale: cfg().get<number>('screenshotScale', 1),
            rawConfig,
            onProgress: (msg) => progress.report({ message: msg }),
            isCancelled: () => token.isCancellationRequested,
          }),
      );

      let count = 0;
      const errors: string[] = [];
      for (const r of results) {
        count += r.files.length;
        output.appendLine(`  ${r.size}: ${r.files.length} images`);
        r.errors.forEach((e) => {
          output.appendLine(`    ⚠ ${e}`);
          errors.push(`${r.size}: ${e}`);
        });
      }
      summary = { count, errors };
    } catch (e) {
      output.appendLine(`  ✖ ${(e as Error).stack ?? e}`);
      vscode.window.showErrorMessage(`Screenshots failed: ${(e as Error).message}`, 'Show Log').then((p) => p && output.show());
    } finally {
      this.setBusy(null);
    }
    if (!summary || !summary.count) return;

    const outDir = path.join(this.root, SCREENSHOT_FOLDER);
    let msg = `Saved ${summary.count} screenshots to ${SCREENSHOT_FOLDER}/` + (summary.errors.length ? ` with ${summary.errors.length} warning(s)` : '');
    const actions = ['Reveal in Finder'];
    if (cfg().get<boolean>('optimizeAfterScreenshots', false)) {
      const r = await this.optimize(true);
      if (r) msg += ` · optimized ${kb(r.before)} → ${kb(r.after)}`;
    } else {
      actions.unshift('Optimize PNGs');
    }
    if (summary.errors.length) actions.push('Show Log');
    const pick = await (summary.errors.length ? vscode.window.showWarningMessage(msg, ...actions) : vscode.window.showInformationMessage(msg, ...actions));
    if (pick === 'Optimize PNGs') this.optimize();
    if (pick === 'Reveal in Finder') vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(path.join(outDir, banners[0]?.name ?? '')));
    if (pick === 'Show Log') output.show();
  }

  // ---------- PNG optimization ----------

  /** Run pngquant over every PNG in _screenshots/. `quiet` skips the result toast (caller reports). */
  async optimize(quiet = false): Promise<OptimizeResult | undefined> {
    if (this.busy) return;
    const outDir = path.join(this.root, SCREENSHOT_FOLDER);
    if (!fs.existsSync(outDir)) {
      vscode.window.showInformationMessage(`No ${SCREENSHOT_FOLDER}/ folder yet. Capture screenshots first.`);
      return;
    }
    // Engine: sharp (built in) unless the user chose pngquant. A missing pngquant offers sharp for this run.
    let engine: Engine = cfg().get<Engine>('pngOptimizer', 'sharp');
    let bin: string | undefined;
    if (engine === 'pngquant') {
      bin = findPngquant(cfg().get<string>('pngquantPath', ''));
      if (!bin) {
        const pick = await vscode.window.showWarningMessage(
          `pngquant is selected as the PNG optimizer but isn't installed. Install it with "${pngquantInstallCommand()}", or use the built-in optimizer.`,
          'Use Built-in This Time', 'Copy Install Command', 'Open Settings',
        );
        if (pick === 'Copy Install Command') vscode.env.clipboard.writeText(pngquantInstallCommand());
        if (pick === 'Open Settings') vscode.commands.executeCommand('workbench.action.openSettings', 'bannerBoard.pngOptimizer');
        if (pick !== 'Use Built-in This Time') return;
        engine = 'sharp';
      }
    }

    const quality = pngQuality();
    const label = engine === 'sharp' ? 'sharp (built-in)' : 'pngquant';
    this.setBusy('optimize');
    output.appendLine(`[optimize] ${new Date().toLocaleTimeString()} ${label}${bin ? ` (${bin})` : ''}, quality ${quality}`);
    let r: OptimizeResult | undefined;
    try {
      r = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: `Optimizing PNGs with ${label}`, cancellable: true },
        (progress, token) =>
          optimizePngs({
            dir: outDir,
            engine,
            pngquant: bin,
            quality,
            onProgress: (done, total) => progress.report({ message: `${done}/${total}`, increment: 100 / total }),
            isCancelled: () => token.isCancellationRequested,
          }),
      );
      const saved = r.before ? Math.round((1 - r.after / r.before) * 100) : 0;
      output.appendLine(`  ${r.optimized} optimized, ${r.skipped} kept as-is, ${r.failed.length} failed · ${kb(r.before)} → ${kb(r.after)} (−${saved}%)`);
      r.failed.forEach((f) => output.appendLine(`    ⚠ ${f}`));
      if (!quiet) {
        const msg = `Optimized ${r.files} PNGs with ${engine}: ${kb(r.before)} → ${kb(r.after)} (−${saved}%)` + (r.failed.length ? `, ${r.failed.length} failed` : '');
        (r.failed.length ? vscode.window.showWarningMessage(msg, 'Show Log') : vscode.window.showInformationMessage(msg)).then((p) => p && output.show());
      }
    } catch (e) {
      output.appendLine(`  ✖ ${(e as Error).stack ?? e}`);
      const msg = engine === 'sharp'
        ? `The built-in PNG optimizer couldn't run: ${(e as Error).message.split('\n')[0]}. You can switch to pngquant instead.`
        : `PNG optimization failed: ${(e as Error).message}`;
      vscode.window.showErrorMessage(msg, 'Show Log', ...(engine === 'sharp' ? ['Choose Optimizer'] : [])).then((p) => {
        if (p === 'Show Log') output.show();
        if (p === 'Choose Optimizer') vscode.commands.executeCommand('bannerBoard.chooseOptimizer');
      });
    } finally {
      this.setBusy(null);
    }
    return r;
  }

  // ---------- webview ----------

  private html(): string {
    const w = this.panel.webview;
    const nonce = crypto.randomBytes(16).toString('base64');
    const media = (f: string) => w.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', f));
    const origin = new URL(this.base).origin;
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src ${origin} http://localhost:* http://127.0.0.1:*; style-src ${w.cspSource}; script-src 'nonce-${nonce}'; font-src ${w.cspSource};">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${media('board.css')}">
<title>Banner Board</title>
</head>
<body>
<header class="toolbar">
  <div class="group">
    <button id="replay" class="primary" title="Reload every banner at once (R)">↻ Replay all</button>
    <button id="playpause" title="Pause/resume GSAP in every banner (Space)">❚❚ Pause</button>
  </div>
  <div class="group scrub">
    <input id="scrub" type="range" min="0" max="15" step="0.01" value="0" title="Scrub all GSAP timelines (← →)">
    <span id="time">0.00s</span>
  </div>
  <div class="group">
    <label>Zoom
      <select id="zoom">
        <option value="fit">Fit</option>
        <option value="0.5">50%</option>
        <option value="0.75">75%</option>
        <option value="1" selected>100%</option>
        <option value="1.5">150%</option>
        <option value="2">200%</option>
      </select>
    </label>
    <div class="seg" id="bg" title="Preview background">
      <button aria-pressed="false" data-bg="editor" title="Editor background">◐</button>
      <button aria-pressed="false" data-bg="white" title="White">□</button>
      <button aria-pressed="false" data-bg="black" title="Black">■</button>
      <button aria-pressed="false" data-bg="checker" title="Checkerboard">▦</button>
    </div>
    <label class="check"><input id="autoreload" type="checkbox" checked> Reload on save</label>
  </div>
  <div class="group">
    <button id="console" class="toggle" aria-pressed="false" title="Show console output under every banner">›_ Console <span id="consolesummary"></span></button>
    <button id="specs" class="toggle" aria-pressed="false" title="Show spec checks under every banner">✓ Specs <span id="specsummary"></span></button>
  </div>
  <div class="group divided">
    <button id="shots" title="Capture screenshots using HTML/config.json">📷 Screenshots</button>
    <button id="optimize" title="Optimize every PNG in _screenshots/ (sharp built-in, or pngquant: Banner Board: Choose PNG Optimizer)">🗜 Optimize PNGs</button>
    <button id="zips" title="Zip every size for vendor handoff">⇩ Export zips</button>
    <button id="devtools" title="Open Webview Developer Tools (inspect elements, console)">⚙ DevTools</button>
  </div>
  <div class="group chips" id="chips"></div>
</header>
<main id="board"></main>
<script nonce="${nonce}" src="${media('board.js')}"></script>
</body>
</html>`;
  }

  dispose() {
    clearTimeout(this.timer);
    this.watcher?.dispose();
    this.server.dispose();
  }
}

/** "…/AXS-AVH-9570875794/HTML" → "AXS-AVH-9570875794" */
function projectName(root: string) {
  const base = path.basename(root);
  return /^(html|dist|build|banners?)$/i.test(base) ? path.basename(path.dirname(root)) : base;
}
