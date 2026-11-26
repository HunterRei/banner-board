import * as http from 'http';
import * as fs from 'fs';
import * as path from 'path';
import { AddressInfo } from 'net';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
};

export const HELPER_PATH = '/__banner-board/helper.js';

/**
 * Minimal static server rooted at the banner folder. Every HTML response gets a
 * small helper script injected so the board can pause / scrub GSAP timelines.
 */
export class BannerServer {
  private server?: http.Server;
  public port = 0;

  constructor(private root: string, private helperFile: string) {}

  start(): Promise<number> {
    this.server = http.createServer((req, res) => this.handle(req, res));
    return new Promise((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(0, '127.0.0.1', () => {
        this.port = (this.server!.address() as AddressInfo).port;
        resolve(this.port);
      });
    });
  }

  dispose() {
    this.server?.close();
  }

  private handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://localhost');
    let rel = decodeURIComponent(url.pathname);

    if (rel === HELPER_PATH) {
      return this.sendFile(this.helperFile, res);
    }

    let file = path.normalize(path.join(this.root, rel));
    if (!file.startsWith(path.normalize(this.root))) {
      res.writeHead(403).end('Forbidden');
      return;
    }
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) {
      file = path.join(file, 'index.html');
    }
    this.sendFile(file, res);
  }

  private sendFile(file: string, res: http.ServerResponse) {
    fs.readFile(file, (err, data) => {
      if (err) {
        res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
        return;
      }
      const ext = path.extname(file).toLowerCase();
      const headers = {
        'Content-Type': MIME[ext] ?? 'application/octet-stream',
        'Cache-Control': 'no-store',
      };
      if (ext === '.html' || ext === '.htm') {
        res.writeHead(200, headers).end(injectHelper(data.toString('utf8')));
      } else {
        res.writeHead(200, headers).end(data);
      }
    });
  }
}

export function injectHelper(html: string): string {
  // First thing in <head>, so console/error capture is in place before the banner's own scripts run.
  const tag = `<script src="${HELPER_PATH}"></script>`;
  const head = html.match(/<head[^>]*>/i);
  if (head) {
    const i = head.index! + head[0].length;
    return html.slice(0, i) + tag + html.slice(i);
  }
  const htmlTag = html.match(/<html[^>]*>/i);
  if (htmlTag) {
    const i = htmlTag.index! + htmlTag[0].length;
    return html.slice(0, i) + tag + html.slice(i);
  }
  return tag + html;
}
