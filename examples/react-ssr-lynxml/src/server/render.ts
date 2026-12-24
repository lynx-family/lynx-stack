import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseLynxXML, validateLynxXMLPage } from '@lynx-js/lynx-xml/parser';
import { createElement } from '@lynx-js/react';
import { renderToLynxXML } from '@lynx-js/react/server';
import { encodeLynxXML } from '@lynx-js/web-core/encode';
import { executeTemplate } from '@lynx-js/web-core/server';

import { App } from '../App.js';
import type { PageInitData } from '../types.js';

const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url));

export function resolveExampleRoot(): string {
  let dir = CURRENT_DIR;
  for (;;) {
    if (fs.existsSync(path.join(dir, 'package.json'))) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      throw new Error(
        'Could not locate @lynx-js/example-react-ssr-lynxml root',
      );
    }
    dir = parent;
  }
}

let cachedCss: string | undefined;

function readExampleStyles(): string {
  cachedCss ??= fs.readFileSync(
    path.join(resolveExampleRoot(), 'src/styles.css'),
    'utf8',
  );
  return cachedCss;
}

function escapeHtmlAttribute(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('\'', '&#39;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

export const DEFAULT_INIT_DATA: PageInitData = {
  headline: 'ReactLynx Server Rendering',
  subtitle:
    'Static first-screen .lynxml rendered via Preact and displayed on Lynx for Web.',
  initialCount: 0,
  items: [
    {
      id: 'item-1',
      title: 'Standard ReactLynx Components',
      tag: '@lynx-js/react',
      summary:
        'Write normal components with useInitData, useState, and Lynx tags.',
    },
    {
      id: 'item-2',
      title: 'Minimal Preact Server Adapter',
      tag: '@lynx-js/react/server',
      summary:
        'Uses preact-render-to-string with lightweight .lynxml normalization.',
    },
    {
      id: 'item-3',
      title: 'Ready for Lynx for Web',
      tag: '@lynx-js/web-core',
      summary:
        'Render directly in <lynx-view> or pre-render Declarative Shadow DOM.',
    },
  ],
};

function renderHtmlDocument(title: string, body: string): string {
  return [
    '<!DOCTYPE html>',
    '<html lang="en">',
    '<head>',
    '  <meta charset="UTF-8" />',
    '  <meta name="viewport" content="width=device-width, initial-scale=1.0" />',
    `  <title>${escapeHtmlAttribute(title)}</title>`,
    '  <link rel="stylesheet" href="/@lynx-web/static/css/client.css" />',
    '  <script type="module" src="/@lynx-web/static/js/client.js"></script>',
    '  <style>html, body { margin: 0; padding: 0; background: #f4f6fb; }</style>',
    '</head>',
    '<body>',
    body,
    '</body>',
    '</html>',
  ].join('\n');
}

type RenderOptions =
  | { mode: 'lynxml' }
  | { mode: 'ssr' | 'csr'; bundleUrl: string };

/** Render one response from the current request's data, without writing files. */
export function render(initData: PageInitData, options: RenderOptions): string {
  if (options.mode === 'lynxml') {
    const xml = renderXml(initData);
    const parsed = parseLynxXML(xml);
    if (!parsed.success) throw new Error(parsed.error.formattedMessage);
    if (!parsed.page) throw new Error('Expected a <page> section.');
    const validation = validateLynxXMLPage(parsed.page);
    if (!validation.success) throw new Error(validation.message);
    return xml;
  }

  const attrs = [
    `id="reactlynx-${options.mode}-view"`,
    'height="auto"',
    `url="${escapeHtmlAttribute(options.bundleUrl)}"`,
    `init-data="${escapeHtmlAttribute(JSON.stringify(initData))}"`,
  ].join(' ');
  const body = options.mode === 'csr'
    ? `<lynx-view ${attrs}></lynx-view>`
    : renderShadowDom(renderXml(initData), attrs);
  return renderHtmlDocument(
    `${initData.headline} (${options.mode.toUpperCase()})`,
    body,
  );
}

function renderXml(initData: PageInitData): string {
  const css = readExampleStyles();
  return renderToLynxXML(createElement(App, null), {
    initData: initData as unknown as Record<string, unknown>,
    enableMainThread: true,
    styles: [css],
    config: { enableCSSSelector: true },
  });
}

function renderShadowDom(xml: string, attrs: string): string {
  const encoded = encodeLynxXML(xml);
  if (!encoded.success) {
    throw new Error(`encodeLynxXML failed: ${encoded.message}`);
  }

  const dsdHtml = executeTemplate(
    Buffer.from(encoded.buffer),
    {},
    {},
    [],
    false,
    false,
    attrs,
  );
  if (!dsdHtml) {
    throw new Error('executeTemplate returned empty HTML');
  }

  return dsdHtml;
}
