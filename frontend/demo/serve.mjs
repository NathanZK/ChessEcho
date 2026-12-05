// Serves the static demo export (frontend/out) under its base path, as GitHub Pages does: a directory answers with its
// index.html and anything else missing with 404.html. Used by demo/playwright.demo.config.ts.
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../out');
const base = process.env.NEXT_PUBLIC_BASE_PATH ?? '';
const port = Number(process.env.DEMO_PORT ?? 3100);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.wav': 'audio/wav', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.txt': 'text/plain', '.ico': 'image/x-icon' };

createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://demo');
  let file = url.pathname.startsWith(`${base}/`) ? path.join(root, decodeURIComponent(url.pathname.slice(base.length))) : '';
  if (file && !file.startsWith(root)) file = '';
  if (file && existsSync(file) && statSync(file).isDirectory()) file = path.join(file, 'index.html');
  const found = Boolean(file) && existsSync(file);
  response.writeHead(found ? 200 : 404, { 'Content-Type': types[path.extname(found ? file : '.html')] ?? 'application/octet-stream' });
  createReadStream(found ? file : path.join(root, '404.html')).pipe(response);
}).listen(port, () => console.log(`demo on http://localhost:${port}${base}/`));
