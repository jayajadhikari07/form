import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number.parseInt(process.env.PORT || '3000', 10);
const HOST = process.env.HOST || '0.0.0.0';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

const BLOCKED_ROOT_FILES = new Set([
  'server.js',
  'package.json',
  'package-lock.json',
  'bun.lock',
  'metadata.json',
]);

function sendText(res, statusCode, message) {
  res.writeHead(statusCode, {
    'Content-Type': 'text/plain; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(message);
}

function resolvePublicFile(rawUrlPath) {
  let pathname;
  try {
    pathname = decodeURIComponent(rawUrlPath);
  } catch {
    return { status: 400 };
  }

  if (pathname.includes('\0')) {
    return { status: 400 };
  }

  const normalizedPath = pathname === '/' ? '/index.html' : pathname;
  const relativePath = path.posix.normalize(normalizedPath).replace(/^\/+/, '');
  if (!relativePath || relativePath === '..' || relativePath.startsWith('../')) {
    return { status: 403 };
  }

  const segments = relativePath.split('/');
  if (
    segments.some((segment) => segment.startsWith('.')) ||
    segments[0] === 'node_modules' ||
    (segments.length === 1 && BLOCKED_ROOT_FILES.has(segments[0]))
  ) {
    return { status: 404 };
  }

  const resolvedPath = path.resolve(ROOT_DIR, ...segments);
  const rootPrefix = ROOT_DIR.endsWith(path.sep) ? ROOT_DIR : `${ROOT_DIR}${path.sep}`;
  if (!resolvedPath.startsWith(rootPrefix)) {
    return { status: 403 };
  }

  return { status: 200, filePath: resolvedPath };
}

const server = http.createServer((req, res) => {
  const method = req.method || 'GET';
  if (method !== 'GET' && method !== 'HEAD') {
    sendText(res, 405, 'Method Not Allowed');
    return;
  }

  let rawPathname;
  try {
    const parsedUrl = new URL(req.url || '/', 'http://localhost');
    rawPathname = parsedUrl.pathname;
  } catch {
    sendText(res, 400, 'Bad Request');
    return;
  }

  const target = resolvePublicFile(rawPathname);
  if (target.status !== 200 || !target.filePath) {
    sendText(res, target.status, target.status === 404 ? 'Not Found' : 'Forbidden');
    return;
  }

  fs.stat(target.filePath, (statErr, stats) => {
    if (statErr || !stats.isFile()) {
      sendText(res, 404, 'Not Found');
      return;
    }

    const ext = path.extname(target.filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';

    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': stats.size,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });

    if (method === 'HEAD') {
      res.end();
      return;
    }

    const stream = fs.createReadStream(target.filePath);
    stream.on('error', () => {
      if (!res.headersSent) {
        sendText(res, 500, 'Internal Server Error');
      } else {
        res.destroy();
      }
    });
    stream.pipe(res);
  });
});

server.listen(PORT, HOST, () => {
  console.log(`FORM static preview running at http://localhost:${PORT}`);
});
