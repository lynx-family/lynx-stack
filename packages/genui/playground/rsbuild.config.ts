// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { networkInterfaces } from 'node:os';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';

import { defineConfig } from '@rsbuild/core';
import type { RsbuildPlugin } from '@rsbuild/core';
import { pluginReact } from '@rsbuild/plugin-react';

import { toNativeLynxXmlArtifact } from '@lynx-js/genui/lynx-xml';

import { resolveGenuiServerUrl } from './genui-server-url.js';
import { assembleLynxXmlExample } from './src/mock/lynx-xml.js';
import { OPENUI_CANVAS_RELATIVITY_RAW } from './src/mock/openui-canvas.js';

const PORT = Number(process.env.PORT ?? 3000);
const GENUI_SERVER_URL = resolveGenuiServerUrl(process.env.GENUI_SERVER_URL);
const PHASE_TWO_SCREENSHOT_DIRECTORY = fileURLToPath(
  new URL('./src/pages/bench/assets/phase-two/screenshots', import.meta.url),
);
const HAS_PHASE_TWO_SCREENSHOTS = existsSync(PHASE_TWO_SCREENSHOT_DIRECTORY)
  && readdirSync(PHASE_TWO_SCREENSHOT_DIRECTORY).some((fileName) =>
    fileName.endsWith('.png')
  );
const CLIENT_PAYLOAD_STORE_ENABLED = process.env.NODE_ENV !== 'production'
  && process.env.A2UI_PLAYGROUND_CLIENT_PAYLOAD_PUBLISH !== '0';

// In-memory A2UI payload store. Keeps the dev-bundle / render URLs short
// enough to fit inside a scannable QR code.
interface StoredPayload {
  messages?: unknown;
  actionMocks?: unknown;
  rawText?: string;
  createdAt: number;
}
const payloadStore = new Map<string, StoredPayload>();
const PAYLOAD_TTL_MS = 30 * 60 * 1000; // 30 minutes

function gcPayloads(): void {
  const now = Date.now();
  for (const [id, p] of payloadStore) {
    if (now - p.createdAt > PAYLOAD_TTL_MS) {
      payloadStore.delete(id);
    }
  }
}

function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch (e) {
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

function sendText(res: ServerResponse, status: number, body: string): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 'no-store');
  res.end(body);
}

function a2uiPayloadMiddleware(
  req: IncomingMessage,
  res: ServerResponse,
  next: () => void,
): void {
  const url = req.url ?? '';

  if (
    req.method === 'OPTIONS'
    && (
      url.startsWith('/__a2ui_payload')
      || url.startsWith('/__a2ui/')
      || url.startsWith('/__openui_payload')
      || url.startsWith('/__openui/')
    )
  ) {
    res.statusCode = 204;
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.end();
    return;
  }

  if (req.method === 'POST' && url.startsWith('/__a2ui_payload')) {
    void (async () => {
      try {
        gcPayloads();
        const body = (await readJsonBody(req)) as {
          messages?: unknown;
          actionMocks?: unknown;
        };
        const id = randomUUID();
        payloadStore.set(id, {
          messages: body.messages,
          actionMocks: body.actionMocks,
          createdAt: Date.now(),
        });
        sendJson(res, 200, {
          id,
          messagesUrl: `/__a2ui/${id}/messages`,
          actionMocksUrl: body.actionMocks === undefined
            ? undefined
            : `/__a2ui/${id}/actionMocks`,
        });
      } catch (e) {
        sendJson(res, 400, {
          error: e instanceof Error ? e.message : 'bad request',
        });
      }
    })();
    return;
  }

  if (req.method === 'POST' && url.startsWith('/__openui_payload')) {
    void (async () => {
      try {
        gcPayloads();
        const body = (await readJsonBody(req)) as {
          rawText?: unknown;
        };
        if (typeof body.rawText !== 'string') {
          sendJson(res, 400, { error: 'rawText is required' });
          return;
        }
        const id = randomUUID();
        payloadStore.set(id, {
          rawText: body.rawText,
          createdAt: Date.now(),
        });
        sendJson(res, 200, {
          id,
          rawTextUrl: `/__openui/${id}/rawText`,
        });
      } catch (e) {
        sendJson(res, 400, {
          error: e instanceof Error ? e.message : 'bad request',
        });
      }
    })();
    return;
  }

  if (req.method === 'GET' && url.startsWith('/__a2ui/')) {
    // Sweep expired entries before reads too — otherwise an idle dev
    // server keeps stale payloads retrievable far past the TTL.
    gcPayloads();
    const m = /^\/__a2ui\/([^/]+)\/(messages|actionMocks)(?:\?|$)/.exec(url);
    if (m) {
      const [, id, field] = m;
      const entry = id ? payloadStore.get(id) : undefined;
      if (entry) {
        const value = field === 'messages'
          ? entry.messages
          : entry.actionMocks;
        sendJson(res, 200, value ?? null);
        return;
      }
    }
    sendJson(res, 404, { error: 'not found' });
    return;
  }

  if (req.method === 'GET' && url.startsWith('/__openui/')) {
    gcPayloads();
    const m = /^\/__openui\/([^/]+)\/rawText(?:\?|$)/.exec(url);
    if (m) {
      const [, id] = m;
      const entry = id ? payloadStore.get(id) : undefined;
      if (typeof entry?.rawText === 'string') {
        sendText(res, 200, entry.rawText);
        return;
      }
    }
    sendJson(res, 404, { error: 'not found' });
    return;
  }

  next();
}

const a2uiPayloadPlugin: RsbuildPlugin = {
  name: 'genui-playground:payload-store',
  setup(api) {
    api.onBeforeStartDevServer(({ server }) => {
      server.middlewares.use(a2uiPayloadMiddleware);
    });
  },
};
function findLocalIp(): string {
  const ifaces = networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    const list = ifaces[name] ?? [];
    for (
      const net of list as Array<{
        address: string;
        family: string | number;
        internal: boolean;
      }>
    ) {
      const family = typeof net.family === 'string'
        ? net.family
        : `IPv${net.family}`;
      if (family === 'IPv4' && !net.internal) {
        return net.address;
      }
    }
  }
  return '127.0.0.1';
}

function buildRspeedyBundleUrl(port: number): string {
  const ip = findLocalIp();
  return `http://${ip}:${port}/a2ui.lynx.js`;
}

export default defineConfig({
  plugins: [pluginReact(), a2uiPayloadPlugin],
  source: {
    define: {
      __A2UI_PLAYGROUND_CLIENT_PAYLOAD_STORE__: JSON.stringify(
        CLIENT_PAYLOAD_STORE_ENABLED,
      ),
      __GENUI_SERVER_URL__: JSON.stringify(GENUI_SERVER_URL),
    },
    entry: {
      index: './src/entry.tsx',
      render: './src/render/index.tsx',
    },
  },
  html: {
    title: 'Lynx GenUI Playground',
    tags: [
      {
        tag: 'link',
        attrs: {
          rel: 'icon',
          type: 'image/svg+xml',
          href:
            'https://lf-lynx.tiktok-cdns.com/obj/lynx-artifacts-oss-sg/lynx-website/assets/lynx-dark-logo.svg',
        },
      },
    ],
  },
  output: {
    assetPrefix: process.env.ASSET_PREFIX,
    copy: [
      {
        from: 'src/mock/openui-canvas.ts',
        to: 'demos/openui/canvas-relativity.txt',
        transform: () => OPENUI_CANVAS_RELATIVITY_RAW,
      },
      {
        from: 'src/mock/openui/chat',
        to: 'demos/openui/chat',
        globOptions: { ignore: ['**/README.md'] },
      },
      {
        from: 'src/mock/basic/*.json',
        to: 'demos/[name][ext]',
      },
      {
        from: 'src/mock/a2ui-gallery/*.json',
        to: 'demos/[name][ext]',
      },
      {
        from: 'src/mock/lynx-xml/*.lynxml',
        to: 'demos/lynx-xml/[name][ext]',
        transform(content, path) {
          const source = assembleLynxXmlExample(
            basename(path, '.lynxml'),
            content.toString(),
          );
          return toNativeLynxXmlArtifact(source);
        },
      },
      ...(HAS_PHASE_TWO_SCREENSHOTS
        ? [{
          from: 'src/pages/bench/assets/phase-two/screenshots/*.png',
          to: 'bench/phase-two/screenshots/[name][ext]',
        }]
        : []),
    ],
  },
  tools: {
    rspack: {
      module: {
        rules: [
          {
            test: /\.(lynxml|openui)$/,
            resourceQuery: /raw/,
            type: 'asset/source',
          },
        ],
      },
    },
  },
  server: {
    port: PORT,
    host: '0.0.0.0',
    cors: {
      origin: '*',
    },
    // Rspeedy also copies public assets into www; authored files take precedence.
    publicDir: [
      {
        name: 'www',
        copyOnBuild: true,
        watch: true,
      },
      {
        name: 'public',
        copyOnBuild: true,
        watch: true,
      },
    ],
    setup: ({ server, action }) => {
      if (action !== 'dev') {
        return;
      }
      server.middlewares.use((req, res, next) => {
        if (req.url?.startsWith('/__rspeedy_url')) {
          const url = buildRspeedyBundleUrl(req.socket.localPort ?? PORT);
          res.setHeader('Content-Type', 'application/json');
          res.setHeader('Cache-Control', 'no-store');
          res.end(JSON.stringify({ url }));
          return;
        }
        next();
      });
    },
  },
});
