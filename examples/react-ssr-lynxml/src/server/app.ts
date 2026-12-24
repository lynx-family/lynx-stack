import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import { Hono } from 'hono';

import { DEFAULT_INIT_DATA, render, resolveExampleRoot } from './render.js';
import type { PageInitData } from '../types.js';

const require = createRequire(import.meta.url);

const MIME_TYPES: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
};

function resolveWebCoreClientProdDir(): string {
  const pkgPath = require.resolve('@lynx-js/web-core/package.json');
  return path.resolve(path.dirname(pkgPath), 'dist/client_prod');
}

function parseInitDataFromQuery(
  title: string | undefined,
  countParam: string | undefined,
): PageInitData {
  const parsedCount = countParam === undefined
    ? Number.NaN
    : Number.parseInt(countParam, 10);
  const initialCount = Number.isFinite(parsedCount)
    ? parsedCount
    : (DEFAULT_INIT_DATA.initialCount ?? 0);

  return {
    ...DEFAULT_INIT_DATA,
    headline: title && title.trim().length > 0
      ? title
      : DEFAULT_INIT_DATA.headline,
    initialCount,
  };
}

export interface CreateSsrAppOptions {
  /** Directory containing `main.web.bundle`. Defaults to `dist/`. */
  distDir?: string;
  /** Directory containing `@lynx-js/web-core/dist/client_prod`. */
  webCoreClientDir?: string;
}

export function createSsrApp(options: CreateSsrAppOptions = {}): Hono {
  const distDir = options.distDir ?? path.join(resolveExampleRoot(), 'dist');
  const webCoreClientDir = options.webCoreClientDir
    ?? resolveWebCoreClientProdDir();
  const app = new Hono();

  app.get('/health', (c) => c.json({ ok: true }));

  for (const [route, mode] of [['/', 'ssr'], ['/csr', 'csr']] as const) {
    app.get(route, (c) => {
      const initData = parseInitDataFromQuery(
        c.req.query('title'),
        c.req.query('count'),
      );
      if (c.req.query('deferBts') === '1') initData.deferBts = true;
      const delay = c.req.query('delay');
      const bundleUrl = delay
        ? `/main.web.bundle?delay=${encodeURIComponent(delay)}`
        : '/main.web.bundle';
      return c.html(render(initData, { mode, bundleUrl }));
    });
  }

  app.get('/page.lynxml', (c) => {
    const initData = parseInitDataFromQuery(
      c.req.query('title'),
      c.req.query('count'),
    );
    return c.text(render(initData, { mode: 'lynxml' }), 200, {
      'content-type': 'text/plain; charset=utf-8',
    });
  });

  app.get('/main.web.bundle', async (c) => {
    const delayParam = c.req.query('delay');
    if (delayParam !== undefined) {
      const delayMs = Math.min(
        Math.max(Number.parseInt(delayParam, 10) || 0, 0),
        10_000,
      );
      if (delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
    const bundlePath = path.join(distDir, 'main.web.bundle');
    if (!fs.existsSync(bundlePath)) {
      return c.text(
        'main.web.bundle not built yet. Run pnpm run build first.',
        404,
      );
    }
    const content = fs.readFileSync(bundlePath);
    return c.body(new Uint8Array(content), 200, {
      'content-type': 'application/octet-stream',
      'cache-control': 'no-cache',
    });
  });

  app.get('/@lynx-web/*', (c) => {
    const prefix = '/@lynx-web/';
    const relPath = c.req.path.slice(prefix.length);
    const resolved = path.resolve(webCoreClientDir, relPath);
    if (
      !resolved.startsWith(webCoreClientDir + path.sep)
      || !fs.existsSync(resolved)
    ) {
      return c.text('Not found', 404);
    }
    const stat = fs.statSync(resolved);
    if (!stat.isFile()) {
      return c.text('Not found', 404);
    }
    const ext = path.extname(resolved);
    const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
    const content = fs.readFileSync(resolved);
    return c.body(new Uint8Array(content), 200, {
      'content-type': contentType,
    });
  });

  return app;
}
