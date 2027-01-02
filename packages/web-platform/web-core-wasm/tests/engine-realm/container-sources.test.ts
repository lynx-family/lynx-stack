// Copyright 2027 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { expect, test } from '@rstest/core';

import {
  decodeCustomSections,
  decodeLepusCode,
  parsePageConfig,
  placeContainerSources,
  wrapFunctionBody,
} from '../../ts/engine-realm/container-sources.ts';

function encodeStringMap(entries: [string, string][]): Uint8Array {
  const utf8 = new TextEncoder();
  const chunks: Uint8Array[] = [];
  let total = 4;
  for (const [k, v] of entries) {
    const kb = utf8.encode(k);
    const vb = utf8.encode(v);
    chunks.push(kb, vb);
    total += 8 + kb.byteLength + vb.byteLength;
  }
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, entries.length, true);
  let pos = 4;
  for (const chunk of chunks) {
    view.setUint32(pos, chunk.byteLength, true);
    pos += 4;
    out.set(chunk, pos);
    pos += chunk.byteLength;
  }
  return out;
}

test('parses page config flags strictly for the string "true"', () => {
  expect(
    parsePageConfig(
      JSON.stringify({
        enableCSSSelector: 'true',
        defaultDisplayLinear: 'false',
        defaultOverflowVisible: true,
        enableCSSInheritance: 'TRUE',
        isLazy: 'true',
        enableJSDataProcessor: 'true',
      }),
    ),
  ).toEqual({
    defaultDisplayLinear: false,
    defaultOverflowVisible: false,
    enableCSSSelector: true,
    enableCSSInheritance: false,
    isLazy: true,
    enableJSDataProcessor: true,
  });
  expect(() => parsePageConfig('[]')).toThrow('expected a JSON object');
  expect(() => parsePageConfig('{')).toThrow('invalid JSON');
});

test('decodes lepusCode string maps and rejects truncated or trailing data', () => {
  const encoded = encodeStringMap([
    ['root', 'renderPage();'],
    ['chunk', 'void 0;'],
  ]);
  const map = decodeLepusCode(encoded);
  expect([...map.entries()]).toEqual([
    ['root', 'renderPage();'],
    ['chunk', 'void 0;'],
  ]);
  expect(() => decodeLepusCode(encoded.subarray(0, encoded.byteLength - 2)))
    .toThrow('unexpected end of input');
  const trailing = new Uint8Array(encoded.byteLength + 1);
  trailing.set(encoded);
  expect(() => decodeLepusCode(trailing)).toThrow('trailing bytes');
});

test('wraps lazy and non-lazy function bodies and json custom sections', () => {
  const prologue =
    '"use strict"; const navigator = void 0, postMessage = void 0; let window = void 0; ';
  expect(wrapFunctionBody('lepus', 'root', false, 'f();')).toBe(
    `${prologue}(function () { f();\n})();`,
  );
  expect(wrapFunctionBody('lepus', 'root', true, 'expr')).toBe(
    `${prologue}(function () { module.exports = expr\n})();`,
  );
  expect(wrapFunctionBody('lepus', 'main-thread', true, '')).toBe(
    `${prologue}(function () { \n})();`,
  );
  expect(wrapFunctionBody('custom', '/data.json', false, '{"a":1}')).toBe(
    '{"a":1}',
  );
  expect(wrapFunctionBody('lepus', 'data.json', false, 'f();')).toBe(
    `${prologue}(function () { f();\n})();`,
  );
});

test('places container sources under section URLs and refuses collisions', () => {
  const target = new Map<string, string>();
  const container = 'https://example.com/cards/basic.web.bundle?v=1';
  placeContainerSources(
    target,
    container,
    false,
    new Map([['root', 'r();']]),
    { utils: { content: 'u();' } },
  );
  expect(
    target.get('https://example.com/cards/basic.web.bundle/root.js?v=1'),
  ).toContain('r();');
  expect(
    target.get('https://example.com/cards/basic.web.bundle/utils.js?v=1'),
  ).toContain('u();');

  expect(() =>
    placeContainerSources(
      target,
      'https://example.com/card.web.bundle',
      false,
      new Map([['x', 'f();']]),
      { x: { content: 'g();' } },
    )
  ).toThrow(
    'two different sections of the container are placed at https://example.com/card.web.bundle/x.js',
  );
});

test('decodes UTF-16LE custom sections and rejects odd lengths', () => {
  const json = '{"theme":{"content":"dark"}}';
  const bytes = new Uint8Array(json.length * 2);
  for (let i = 0; i < json.length; i += 1) {
    bytes[i * 2] = json.charCodeAt(i);
  }
  expect(decodeCustomSections(bytes)).toEqual({ theme: { content: 'dark' } });
  expect(() => decodeCustomSections(new Uint8Array([1, 2, 3]))).toThrow(
    'odd length',
  );
});
