// Serves the design system page and lets it save tokens.json and tokens.css.
// Run: node design/serve.mjs   then open http://localhost:4310
// Loopback only. Serves the files below and the fonts in fonts/. Writes only tokens.json and tokens.css.
import http from 'node:http';
import { readFile, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const dir = path.dirname(fileURLToPath(import.meta.url));
let port = Number(process.env.PORT) || 4310;
let origin = `http://localhost:${port}`;

const files = {
  '/': ['system.html', 'text/html; charset=utf-8'],
  '/system.html': ['system.html', 'text/html; charset=utf-8'],
  '/tokens.json': ['tokens.json', 'application/json; charset=utf-8'],
  '/tokens.css': ['tokens.css', 'text/css; charset=utf-8'],
};
const writable = new Set(['/tokens.json', '/tokens.css']);
let hosts = new Set([`localhost:${port}`, `127.0.0.1:${port}`]);

async function readBody(req, limit = 1_000_000) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error('too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

const server = http.createServer(async (req, res) => {
    // Refuse requests that don't come from this page (DNS rebinding, other sites).
    if (!hosts.has(req.headers.host)) return res.writeHead(403).end();
    // Says which folder it serves, so a second start can tell its own server from someone else's on the port.
    res.setHeader('x-lobby-design', encodeURIComponent(dir));
    const { pathname } = new URL(req.url, origin);
    const font = /^\/fonts\/([a-z0-9-]+\.woff2)$/i.exec(pathname);
    const entry = files[pathname] ?? (font && [`fonts/${font[1]}`, 'font/woff2']);
    if (!entry) return res.writeHead(404).end();
    const file = path.join(dir, entry[0]);

    try {
      if (req.method === 'GET') {
        const body = await readFile(file);
        res.writeHead(200, { 'content-type': entry[1], 'cache-control': 'no-store' });
        return res.end(body);
      }
      if (req.method === 'PUT' && writable.has(pathname)) {
        const o = req.headers.origin;
        if (o && o !== origin && o !== `http://127.0.0.1:${port}`) return res.writeHead(403).end();
        const body = await readBody(req);
        if (pathname === '/tokens.json') JSON.parse(body); // refuse broken JSON
        // a name of its own per write: two saves at once never share a half-written file
        const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
        await writeFile(tmp, body);
        await rename(tmp, file);
        return res.writeHead(204).end();
      }
      res.writeHead(405).end();
    } catch (err) {
      res.writeHead(err.code === 'ENOENT' ? 404 : 400).end(String(err.message));
    }
  });

// Resolves with the page's address. If this folder's design server already runs on the port, reuses it. If
// something else holds the port, serves on a free one instead, so the window never loads someone else's page.
const listen = p => new Promise((resolve, reject) => {
  const fail = err => { server.off('listening', ok); reject(err); };
  const ok = () => { server.off('error', fail); resolve(server.address().port); };
  server.once('error', fail).once('listening', ok).listen(p, '127.0.0.1');
});
const ours = () => fetch(`${origin}/tokens.json`, { method: 'HEAD', signal: AbortSignal.timeout(2000) })
  .then(r => r.headers.get('x-lobby-design') === encodeURIComponent(dir), () => false);
const use = p => { port = p; origin = `http://localhost:${p}`; hosts = new Set([`localhost:${p}`, `127.0.0.1:${p}`]); return origin; };

export async function start() {
  try {
    return use(await listen(port));
  } catch (err) {
    if (err.code !== 'EADDRINUSE') throw err;
    if (await ours()) return origin;
    const was = port;
    use(await listen(0));
    console.warn(`Port ${was} is held by something else; serving on ${port} instead.`);
    return origin;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  start().then(url => console.log(`Design system: ${url}`));
}
