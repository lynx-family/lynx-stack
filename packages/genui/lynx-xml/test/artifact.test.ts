// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

import { expect, rstest, test } from '@rstest/core';

import {
  assembleLynxXmlArtifact,
  normalizeLynxXmlArtifact,
  toNativeLynxXmlArtifact,
} from '../src/index.js';

const page =
  '<page class="flex flex-col"><text id="count">8 &amp; 9</text></page>';

function document(content: string, script?: string) {
  return `<!doctype lynx>\n<lynx engine-version="4.2">${content}${
    script === undefined ? '' : `<script thread="main">${script}</script>`
  }</lynx>`;
}

test('a static page needs neither a main script nor an inline runtime', () => {
  const source = document(page);
  expect(normalizeLynxXmlArtifact(source)).toBe(source);
  const result = assembleLynxXmlArtifact(source);
  expect(result).toEqual({ text: source });
  const native = toNativeLynxXmlArtifact(source);
  expect(native).toContain('__CreateRawText("8 & 9")');
  expect(native).not.toContain('<page');
  expect(toNativeLynxXmlArtifact(native)).toBe(native);
});

test('inlines the official MTS script after directives and preserves raw page, script and CSS contents', () => {
  const background =
    '<script thread="background">const sample = "<page></page>";</script>';
  const script = `"use strict"
const example = '<style></style><page></page>';
LynxRuntime.onRenderPage(() => __GetPageElement());
throw new Error("never execute model code");`;
  const source = document(
    `<!-- <page/> -->${background}<style>.flex { display: flex; }</style>`,
    script,
  )
    .replace('</lynx>', `${page}</lynx>`);
  const { text } = assembleLynxXmlArtifact(source);
  const iife = readFileSync(
    new URL(import.meta.resolve('@lynx-js/lynx-runtime/iife/mts')),
    'utf8',
  );
  expect(text.split(iife)).toHaveLength(2);
  expect(text).toContain(
    '<script thread="main">"use strict"\n// BEGIN @lynx-js/lynx-runtime',
  );
  expect(text.indexOf(iife)).toBeLessThan(text.indexOf('const example'));
  expect(text).toContain(script.slice(script.indexOf('const example')));
  expect(text).toContain(background);
  expect(text).toContain(page);
  expect(text).not.toMatch(/__CreatePage|createFragment|definePage/u);
  const native = toNativeLynxXmlArtifact(text);
  expect(native).toContain(background);
  expect(native).toContain(iife);
  expect(native.indexOf('__CreatePage')).toBeLessThan(native.indexOf(iife));
});

function background(code: string) {
  return `<script thread="background">${code}</script>`;
}

test('inlines the background runtime only when a background script uses it', () => {
  const main = 'LynxRuntime.onRenderPage(() => {});';
  const authored = '"use strict";\nconst app = LynxRuntime.bindPage();';
  const { text } = assembleLynxXmlArtifact(
    document(page + background(authored), main),
  );
  const bts = readFileSync(
    new URL(import.meta.resolve('@lynx-js/lynx-runtime/iife/bts')),
    'utf8',
  );
  expect(text.split(bts)).toHaveLength(2);
  expect(text).toContain(
    '<script thread="background">"use strict";\n// BEGIN @lynx-js/lynx-runtime iife/bts',
  );
  expect(text.indexOf(bts)).toBeLessThan(
    text.indexOf('const app = LynxRuntime.bindPage()'),
  );
  expect(toNativeLynxXmlArtifact(text)).toContain(bts);
  const legacy = background('const name = "LynxRuntime";');
  expect(assembleLynxXmlArtifact(document(page + legacy, main)).text).toContain(
    legacy,
  );
});

test('forwards host updates through the real runtime and stops dispatch after teardown', () => {
  const script = `
LynxRuntime.onRenderPage(data => render(data));
LynxRuntime.onUpdateData((patch, options) => {
  update(patch);
  LynxRuntime.flushElementTree(options);
});
LynxRuntime.onDestroy(() => cleanup());`;
  const { text } = assembleLynxXmlArtifact(document(page, script));
  const handlers = new Map<string, (event: { data: unknown[] }) => void>();
  const host = {
    addEventListener: (
      name: string,
      handler: (event: { data: unknown[] }) => void,
    ) => handlers.set(name, handler),
    removeEventListener: (name: string) => handlers.delete(name),
  };
  const render = rstest.fn();
  const update = rstest.fn();
  const cleanup = rstest.fn();
  const flush = rstest.fn();
  runInNewContext(
    text.split('<script thread="main">')[1]!.split('</script>')[0]! + `
    renderPage({ count: 8 });
    updatePage({ count: 9 }, { nativeUpdateDataOrder: 3 });`,
    {
      lynx: { getEngine: () => host, getNative: () => host },
      render,
      update,
      cleanup,
      __FlushElementTree: flush,
    },
  );
  expect(render).toHaveBeenCalledWith({ count: 8 });
  expect(update).toHaveBeenCalledWith({ count: 9 });
  expect(flush).toHaveBeenCalledTimes(1);
  expect(flush).toHaveBeenCalledWith(undefined, { nativeUpdateDataOrder: 3 });
  handlers.get('__DestroyLifetime')!({ data: [] });
  handlers.get('__UpdatePage')!({ data: [{ count: 10 }] });
  expect(cleanup).toHaveBeenCalledTimes(1);
  expect(update).toHaveBeenCalledTimes(1);
});

test.each([
  [document('<template><view/></template>', ''), 'unsupported top-level tag'],
  [document('', 'const sample = "<page/>";'), 'Expected one <page>'],
  [document(page + page), 'duplicate'],
  [document('<page><text id="x"/><view id="x"/></page>'), 'Duplicate XML id'],
  [document('<page><view>raw</view></page>'), 'wrapped in'],
  [document('<page><view onclick="tap"/></page>'), 'attach events'],
  [document(`<page><text>${'x'.repeat(100001)}</text></page>`), '100000'],
  [
    document(`<page>${'<view>'.repeat(65)}${'</view>'.repeat(65)}</page>`),
    '64 levels',
  ],
  [document(page, '__CreatePage("0", 0);'), 'runtime creates'],
  [document(page, 'definePage({});'), 'LynxRuntime.onRenderPage'],
  [document(page, 'const LynxRuntime = {};'), 'must not be shadowed'],
  [document(page, 'lynx.getEngine();'), 'Use LynxRuntime'],
  [document(page, '__FlushElementTree();'), 'LynxRuntime.flushElementTree'],
])('rejects invalid page or runtime input %#', (source, message) => {
  expect(() => assembleLynxXmlArtifact(source)).toThrow(message);
});
