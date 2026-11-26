import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execSync } from 'child_process';

/** Find an installed Chromium-based browser for headless screenshots. */
export function findBrowser(override?: string): string | undefined {
  if (override && fs.existsSync(override)) return override;

  const home = os.homedir();
  const candidates: string[] = [];
  if (process.platform === 'darwin') {
    for (const base of ['/Applications', path.join(home, 'Applications')]) {
      candidates.push(
        `${base}/Google Chrome.app/Contents/MacOS/Google Chrome`,
        `${base}/Microsoft Edge.app/Contents/MacOS/Microsoft Edge`,
        `${base}/Brave Browser.app/Contents/MacOS/Brave Browser`,
        `${base}/Vivaldi.app/Contents/MacOS/Vivaldi`,
        `${base}/Chromium.app/Contents/MacOS/Chromium`,
        `${base}/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary`,
      );
    }
  } else if (process.platform === 'win32') {
    const roots = [process.env['PROGRAMFILES'], process.env['PROGRAMFILES(X86)'], process.env['LOCALAPPDATA']].filter(Boolean) as string[];
    for (const r of roots) {
      candidates.push(
        `${r}\\Google\\Chrome\\Application\\chrome.exe`,
        `${r}\\Microsoft\\Edge\\Application\\msedge.exe`,
        `${r}\\BraveSoftware\\Brave-Browser\\Application\\brave.exe`,
        `${r}\\Vivaldi\\Application\\vivaldi.exe`,
      );
    }
  } else {
    for (const bin of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'brave-browser', 'vivaldi']) {
      try {
        const p = execSync(`command -v ${bin}`, { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
        if (p) candidates.push(p);
      } catch { /* not installed */ }
    }
  }
  return candidates.find((c) => fs.existsSync(c));
}
