// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { test } from '@rstest/core';

import { compileLynxXMLPage } from '@lynx-js/lynx-xml/transform';

import { checkLynxmlSource } from '../scripts/check-lynxml.mjs';

const execFileAsync = promisify(execFile);
const packageRoot = new URL('../', import.meta.url);
const scriptPath = fileURLToPath(
  new URL('../scripts/check-lynxml.mjs', import.meta.url),
);

test('bundled example .lynxml artifacts pass static validation', async () => {
  const examplesDir = new URL('assets/examples/', packageRoot);
  const allEntries = await readdir(examplesDir);
  const entries = allEntries.filter((name) => name.endsWith('.lynxml'));
  assert.ok(entries.length >= 3);

  for (const name of entries) {
    const source = await readFile(new URL(name, examplesDir), 'utf8');
    assert.deepEqual(
      checkLynxmlSource(source),
      { ok: true, issues: [] },
      `${name} should have zero validation issues`,
    );
  }
});

test('bundled script preserves shebang, node-only imports, bundled types, and third-party licenses', async () => {
  const scriptContent = await readFile(scriptPath, 'utf8');
  assert.ok(
    scriptContent.startsWith('#!/usr/bin/env node\n'),
    'bundled script must start with node shebang on line 1',
  );
  assert.match(scriptContent, /--- acorn \(MIT\) ---/);
  assert.match(scriptContent, /--- htmlparser2 \(MIT\) ---/);
  assert.match(scriptContent, /--- entities \(BSD-2-Clause\) ---/);
  assert.doesNotMatch(scriptContent, /--- eslint-scope/);
  assert.ok(
    scriptContent.length < 1_000_000,
    'bundled script must not bundle typescript.js',
  );

  const typesDir = new URL('scripts/types/', packageRoot);
  for (
    const rel of [
      'mts-ambient.d.ts',
      'bts-ambient.d.ts',
      'element-papi.d.ts',
      'lynx-runtime/mts.d.ts',
      'lynx-runtime/bts.d.ts',
    ]
  ) {
    const content = await readFile(new URL(rel, typesDir), 'utf8');
    assert.ok(content.length > 0, `bundled type file ${rel} must exist`);
  }

  const importSpecs = [
    ...scriptContent.matchAll(
      /^\s*import\s+(?:[^\s'"][^'"]*from\s+)?['"]([^'"]+)['"]/gm,
    ),
  ].map((match) => match[1]);
  assert.ok(importSpecs.length > 0);
  for (const spec of importSpecs) {
    assert.ok(
      spec.startsWith('node:'),
      `unexpected runtime import "${spec}" in bundled script`,
    );
  }
});

test('validates .lynxml document envelopes, section ordering, and closing tags', () => {
  const validWithBomAndComments = [
    '\uFEFF<!doctype lynx>',
    '<!-- Header comment -->',
    '<lynx engine-version="4.2">',
    '<style>.page { display: flex; }</style>',
    '<script thread="main">',
    'const page = __CreatePage("0", 0);',
    'void page;',
    '</script>',
    '</lynx>',
    '',
  ].join('\n');
  assert.deepEqual(checkLynxmlSource(validWithBomAndComments), {
    ok: true,
    issues: [],
  });

  const validWithConfig = [
    '<!doctype lynx>',
    '<lynx engine-version="4.0" config=\'{"enableAsyncRequestImage": true, "asyncRedirect": true}\'>',
    '<script thread="main">void 0;</script>',
    '</lynx>',
  ].join('\n');
  assert.deepEqual(checkLynxmlSource(validWithConfig), {
    ok: true,
    issues: [],
  });

  const validWithConfigFirst = [
    '<!doctype lynx>',
    '<lynx config=\'{"note": "> /"}\' engine-version="4.2">',
    '<script thread="main">void 0;</script>',
    '</lynx>',
  ].join('\n');
  assert.deepEqual(checkLynxmlSource(validWithConfigFirst), {
    ok: true,
    issues: [],
  });

  const validWithoutDoctypeAndAnyOrder = [
    '<lynx engine-version="4.2">',
    '<script thread="main">void 0;</script>',
    '<style>.page { display: flex; }</style>',
    '</lynx>',
  ].join('\n');
  assert.deepEqual(checkLynxmlSource(validWithoutDoctypeAndAnyOrder), {
    ok: true,
    issues: [],
  });

  const invalidCases = [
    {
      name: 'malformed root config JSON',
      source:
        '<!doctype lynx>\n<lynx engine-version="4.0" config=\'{\'><script thread="main">void 0;</script></lynx>',
      pattern: /invalid JSON in 'config' attribute/,
    },
    {
      name: 'non-object root config JSON array',
      source:
        '<!doctype lynx>\n<lynx engine-version="4.0" config=\'[]\'><script thread="main">void 0;</script></lynx>',
      pattern: /'config' must be a JSON object/,
    },
    {
      name: 'non-object root config JSON null',
      source:
        '<!doctype lynx>\n<lynx engine-version="4.0" config=\'null\'><script thread="main">void 0;</script></lynx>',
      pattern: /'config' must be a JSON object/,
    },
    {
      name: 'unsupported root attribute',
      source:
        '<!doctype lynx>\n<lynx engine-version="4.0" mode="strict"><script thread="main">void 0;</script></lynx>',
      pattern: /invalid '<lynx>' attribute/,
    },
    {
      name: 'duplicate root config attribute',
      source:
        '<!doctype lynx>\n<lynx engine-version="4.0" config=\'{}\' config=\'{}\'><script thread="main">void 0;</script></lynx>',
      pattern: /duplicate 'config' attribute/,
    },
    {
      name: 'duplicate root engine-version attribute',
      source:
        '<!doctype lynx>\n<lynx engine-version="4.0" engine-version="4.2"><script thread="main">void 0;</script></lynx>',
      pattern: /engine-version/,
    },
    {
      name: 'missing whitespace between root attributes',
      source:
        '<!doctype lynx>\n<lynx engine-version="4.0"config=\'{}\'><script thread="main">void 0;</script></lynx>',
      pattern: /invalid '<lynx>' attribute/,
    },
    {
      name: 'missing engine-version with config only',
      source:
        '<!doctype lynx>\n<lynx config=\'{}\'><script thread="main">void 0;</script></lynx>',
      pattern: /engine-version/,
    },
    {
      name: 'XML declaration',
      source:
        '<?xml version="1.0"?>\n<!doctype lynx>\n<lynx engine-version="4.2"><script thread="main">void 0;</script></lynx>',
      pattern: /expected '<lynx engine-version="\.\.\.">' root element/,
      hintPattern: /XML declarations/,
    },
    {
      name: 'non-Lynx doctype',
      source:
        '<!doctype html>\n<lynx engine-version="4.2"><script thread="main">void 0;</script></lynx>',
      pattern: /expected '<!doctype lynx>'/,
    },
    {
      name: 'empty engine-version',
      source:
        '<!doctype lynx>\n<lynx engine-version=""><script thread="main">void 0;</script></lynx>',
      pattern: /engine-version/,
    },
    {
      name: 'whitespace-only engine-version',
      source:
        '<!doctype lynx>\n<lynx engine-version="   "><script thread="main">void 0;</script></lynx>',
      pattern: /engine-version/,
    },
    {
      name: 'CDATA section',
      source:
        '<!doctype lynx>\n<lynx engine-version="4.2"><script thread="main"><![CDATA[const x = 1;]]></script></lynx>',
      pattern: /CDATA/,
    },
    {
      name: 'UI markup inside root',
      source:
        '<!doctype lynx>\n<lynx engine-version="4.2"><view></view><script thread="main">void 0;</script></lynx>',
      pattern: /unsupported top-level tag '<view>'/,
    },
    {
      name: 'missing main script without page',
      source:
        '<!doctype lynx>\n<lynx engine-version="4.2"><style></style></lynx>',
      pattern: /missing '<script thread="main">' section/,
    },
    {
      name: 'empty main script without page',
      source:
        '<!doctype lynx>\n<lynx engine-version="4.2"><script thread="main">  \n </script></lynx>',
      pattern:
        /`<script thread="main">` must not be empty when `<page>` is omitted/,
    },
    {
      name: 'literal closing script tag inside string',
      source:
        '<!doctype lynx>\n<lynx engine-version="4.2"><script thread="main">const s = "</script>";</script></lynx>',
      pattern: /unexpected content outside a section/,
      hintPattern: /literal `<\/script>`/,
    },
    {
      name: 'literal closing script tag with whitespace inside string',
      source:
        '<!doctype lynx>\n<lynx engine-version="4.2"><script thread="main">const s = "</script >";</script></lynx>',
      pattern: /Literal closing sequence `<\/script \.\.\.>`/,
      hintPattern: /literal `<\/script>`/,
    },
    {
      name:
        'literal closing script tag with whitespace inside background script',
      source:
        '<!doctype lynx>\n<lynx engine-version="4.2"><page /><script thread="background">const s = "</script >";</script></lynx>',
      pattern: /Literal closing sequence `<\/script \.\.\.>`/,
      hintPattern: /literal `<\/script>`/,
    },
    {
      name: 'literal closing style tag with whitespace inside comment',
      source:
        '<!doctype lynx>\n<lynx engine-version="4.2"><style>/* </style > */</style><script thread="main">void 0;</script></lynx>',
      pattern: /Literal closing sequence `<\/style \.\.\.>`/,
      hintPattern: /literal `<\/style>`/,
    },
    {
      name:
        'literal closing style tag before later script hints style, not script',
      source:
        '<!doctype lynx>\n<lynx engine-version="4.2"><style>/* </style> */</style><script thread="main">void 0;</script></lynx>',
      pattern: /unexpected content outside a section/,
      hintPattern: /`<style>` block cannot contain a literal `<\/style>`/,
    },
    {
      name:
        'literal closing script tag followed by style text hints script, not style',
      source:
        '<!doctype lynx>\n<lynx engine-version="4.2"><script thread="main">const html = "</script> and </style>";</script></lynx>',
      pattern: /unexpected content outside a section/,
      hintPattern: /`<script>` block cannot contain a literal `<\/script>`/,
    },
    {
      name: 'closing script tag with whitespace before >',
      source:
        '<!doctype lynx>\n<lynx engine-version="4.2"><script thread="main">void 0;</script ></lynx>',
      pattern: /missing closing tag '<\/script>'/,
    },
    {
      name: 'closing lynx tag with whitespace before >',
      source:
        '<!doctype lynx>\n<lynx engine-version="4.2"><script thread="main">void 0;</script></lynx >',
      pattern: /unexpected closing tag/,
    },
    {
      name: 'self-closing script tag',
      source:
        '<!doctype lynx>\n<lynx engine-version="4.2"><script thread="main"/></lynx>',
      pattern: /self-closing resource requires src/,
    },
  ];

  for (const { name, source, pattern, hintPattern } of invalidCases) {
    const result = checkLynxmlSource(source);
    assert.equal(result.ok, false, `${name} must fail`);
    assert.equal(result.issues[0]?.code, 'envelope-error');
    assert.match(result.issues[0]?.message ?? '', pattern);
    if (hintPattern) {
      assert.match(result.issues[0]?.hint ?? '', hintPattern);
    }
  }

  // Unexpected text before a normal <script> must not emit a misleading literal </script> hint.
  for (
    const straySource of [
      '<!doctype lynx>\n<lynx engine-version="4.2">\n  junk\n  <script thread="main">void 0;</script>\n</lynx>',
      '<!doctype lynx>\n<lynx engine-version="4.2">\n  junk<!-- </script> -->\n  <script thread="main">void 0;</script>\n</lynx>',
    ]
  ) {
    const strayResult = checkLynxmlSource(straySource);
    assert.equal(strayResult.ok, false);
    assert.equal(strayResult.issues[0]?.code, 'envelope-error');
    assert.equal(strayResult.issues[0]?.hint, undefined);
  }

  // Standalone CR and Unicode line separators map script diagnostics to the expected line and column.
  const crSeparated =
    '<!doctype lynx>\n<lynx engine-version="4.2"><page/>\r<script thread="main">\rdocument;\r</script></lynx>';
  const crResult = checkLynxmlSource(crSeparated);
  assert.equal(crResult.ok, false);
  assert.equal(crResult.issues[0]?.line, 4);
  assert.equal(crResult.issues[0]?.column, 1);
  assert.equal(crResult.issues[0]?.symbol, 'document');

  const unicodeSeparated =
    '<!doctype lynx>\n<lynx engine-version="4.2"><page/>\n<script thread="main">\u2028void 0;\u2029document;</script></lynx>';
  const unicodeResult = checkLynxmlSource(unicodeSeparated);
  assert.equal(unicodeResult.ok, false);
  assert.equal(unicodeResult.issues[0]?.line, 5);
  assert.equal(unicodeResult.issues[0]?.column, 1);
  assert.equal(unicodeResult.issues[0]?.symbol, 'document');
});

test('validates declarative <page> documents and maps page and script errors to exact positions', () => {
  const staticPage = [
    '<!doctype lynx>',
    '<lynx engine-version="4.2">',
    '  <page class="card">',
    '    <text id="title">Hello &amp; welcome</text>',
    '  </page>',
    '  <style>.card { display: flex; }</style>',
    '</lynx>',
  ].join('\n');
  assert.deepEqual(checkLynxmlSource(staticPage), { ok: true, issues: [] });

  const selfClosingPage =
    '<lynx engine-version="4.2"><page data-tip="a > b /" /></lynx>';
  assert.deepEqual(checkLynxmlSource(selfClosingPage), {
    ok: true,
    issues: [],
  });

  const loweredStaticPage = compileLynxXMLPage(staticPage);
  assert.equal(loweredStaticPage.success, true);
  assert.deepEqual(checkLynxmlSource(loweredStaticPage.xml), {
    ok: true,
    issues: [],
  });

  const interactivePage = [
    '<!doctype lynx>',
    '<lynx engine-version="4.2">',
    '  <page data-note="contains </page> and >">',
    '    <!-- </page> inside comment -->',
    '    <view class="box"><text id="count">0</text></view>',
    '  </page>',
    '  <script thread="main">',
    '    const page = __GetPageElement();',
    '    const title = __QuerySelector(page, "#count", {});',
    '    void title;',
    '  </script>',
    '  <script thread="background">',
    '    console.log(SystemInfo.pixelRatio);',
    '  </script>',
    '</lynx>',
  ].join('\n');
  assert.deepEqual(checkLynxmlSource(interactivePage), {
    ok: true,
    issues: [],
  });

  const pageWithScriptErrors = [
    '<!doctype lynx>',
    '<lynx engine-version="4.2">',
    '  <page data-note="contains </page> and >">',
    '    <!-- </page> -->',
    '    <text id="count">0</text>',
    '  </page>',
    '  <script thread="main">',
    '    const el = document.getElementById("count");',
    '    __AddEvent(el, "bindEvent", "tap", "onTap");',
    '    fetch("https://example.com");',
    '  </script>',
    '  <script thread="background">',
    '    performance.now();',
    '  </script>',
    '</lynx>',
  ].join('\n');
  const scriptErrorResult = checkLynxmlSource(pageWithScriptErrors);
  assert.equal(scriptErrorResult.ok, false);
  assert.deepEqual(
    scriptErrorResult.issues.map(({ line, column, code, thread, symbol }) => ({
      line,
      column,
      code,
      thread,
      symbol,
    })),
    [
      {
        line: 8,
        column: 16,
        code: 'undeclared-global',
        thread: 'main',
        symbol: 'document',
      },
      {
        line: 9,
        column: 5,
        code: 'forbidden-api',
        thread: 'main',
        symbol: '__AddEvent',
      },
      {
        line: 10,
        column: 5,
        code: 'wrong-thread-global',
        thread: 'main',
        symbol: 'fetch',
      },
      {
        line: 13,
        column: 5,
        code: 'undeclared-global',
        thread: 'background',
        symbol: 'performance',
      },
    ],
  );

  const invalidPageCases = [
    {
      name: 'bare text inside view',
      source: [
        '<!doctype lynx>',
        '<lynx engine-version="4.2">',
        '  <page>',
        '    <view>bare text</view>',
        '  </page>',
        '</lynx>',
      ].join('\n'),
      line: 4,
      column: 11,
      pattern: /must be wrapped in '<text>'/,
    },
    {
      name: 'inline event handler attribute',
      source: [
        '<!doctype lynx>',
        '<lynx engine-version="4.2">',
        '  <page>',
        '    <view onclick="tap()" />',
        '  </page>',
        '</lynx>',
      ].join('\n'),
      line: 4,
      column: 11,
      pattern: /attribute 'onclick' is not supported/,
    },
    {
      name: 'unsupported list element in static page',
      source: [
        '<!doctype lynx>',
        '<lynx engine-version="4.2">',
        '  <page><list /></page>',
        '</lynx>',
      ].join('\n'),
      line: 3,
      column: 9,
      pattern: /'<list>' is not supported in static '<page>' markup/,
    },
    {
      name: 'nested page element',
      source: [
        '<!doctype lynx>',
        '<lynx engine-version="4.2">',
        '  <page><page /></page>',
        '</lynx>',
      ].join('\n'),
      line: 3,
      column: 9,
      pattern: /nested '<page>' element is not supported/,
    },
  ];

  for (const { name, source, line, column, pattern } of invalidPageCases) {
    const result = checkLynxmlSource(source);
    assert.equal(result.ok, false, `${name} must fail`);
    assert.equal(result.issues[0]?.code, 'envelope-error');
    assert.equal(result.issues[0]?.line, line, `${name} line`);
    assert.equal(result.issues[0]?.column, column, `${name} column`);
    assert.match(result.issues[0]?.message ?? '', pattern);
  }
});

test('flags undeclared browser, Node, and unsupported JS globals with line, column, and hints', () => {
  const source = [
    '<!doctype lynx>',
    '<lynx engine-version="4.2">',
    '<script thread="main">',
    'const root = document.getElementById("app");',
    'Intl.NumberFormat().format(1);',
    'new Float16Array(4);',
    'this.performance.now();',
    'void root;',
    '</script>',
    '<script thread="background">',
    'const startedAt = performance.now();',
    'const viaGlobal = globalThis.performance.now();',
    'const { performance: destructuredPerf } = globalThis;',
    'const hasWin = typeof window !== "undefined";',
    'Iterator.from([]);',
    'void [startedAt, viaGlobal, destructuredPerf, hasWin];',
    '</script>',
    '</lynx>',
  ].join('\n');

  const result = checkLynxmlSource(source);
  assert.equal(result.ok, false);
  assert.deepEqual(
    result.issues.map(({ line, column, code, thread, symbol }) => ({
      line,
      column,
      code,
      thread,
      symbol,
    })),
    [
      {
        line: 4,
        column: 14,
        code: 'undeclared-global',
        thread: 'main',
        symbol: 'document',
      },
      {
        line: 5,
        column: 1,
        code: 'undeclared-global',
        thread: 'main',
        symbol: 'Intl',
      },
      {
        line: 6,
        column: 5,
        code: 'undeclared-global',
        thread: 'main',
        symbol: 'Float16Array',
      },
      {
        line: 7,
        column: 1,
        code: 'undeclared-global',
        thread: 'main',
        symbol: 'performance',
      },
      {
        line: 11,
        column: 19,
        code: 'undeclared-global',
        thread: 'background',
        symbol: 'performance',
      },
      {
        line: 12,
        column: 19,
        code: 'undeclared-global',
        thread: 'background',
        symbol: 'performance',
      },
      {
        line: 13,
        column: 9,
        code: 'undeclared-global',
        thread: 'background',
        symbol: 'performance',
      },
      {
        line: 14,
        column: 23,
        code: 'undeclared-global',
        thread: 'background',
        symbol: 'window',
      },
      {
        line: 15,
        column: 1,
        code: 'undeclared-global',
        thread: 'background',
        symbol: 'Iterator',
      },
    ],
  );
  assert.match(result.issues[4]?.hint ?? '', /Date\.now\(\)/);
  assert.match(result.issues[4]?.hint ?? '', /requestAnimationFrame/);
  assert.match(result.issues[4]?.hint ?? '', /lynx\.performance/);
});

test('global scope hints recommend an entry available on both threads', () => {
  const source = [
    '<!doctype lynx>',
    '<lynx engine-version="4.2">',
    '<script thread="main">void global; void window;</script>',
    '<script thread="background">void global; void window;</script>',
    '</lynx>',
  ].join('\n');

  const result = checkLynxmlSource(source);

  assert.equal(result.issues.length, 4);
  for (const issue of result.issues) {
    assert.equal(issue.code, 'undeclared-global');
    assert.match(issue.hint ?? '', /`globalThis`/);
    assert.doesNotMatch(issue.hint ?? '', /lynx\.SystemInfo/);
  }
  const corrected = source.replace(/\b(?:global|window)\b/g, 'globalThis');
  assert.equal(checkLynxmlSource(corrected).ok, true);
});

test('recommends LynxRuntime.getSystemInfo() for device metadata', () => {
  const source = [
    '<!doctype lynx>',
    '<lynx engine-version="4.2">',
    '<script thread="main">',
    'void navigator.platform;',
    '</script>',
    '</lynx>',
  ].join('\n');

  const result = checkLynxmlSource(source);

  assert.equal(result.ok, false);
  assert.equal(result.issues.length, 1);
  assert.equal(result.issues[0]?.symbol, 'navigator');
  assert.match(result.issues[0]?.hint ?? '', /LynxRuntime\.getSystemInfo\(\)/);
  assert.match(
    result.issues[0]?.hint ?? '',
    /global `SystemInfo` on the background thread/,
  );
  assert.doesNotMatch(result.issues[0]?.hint ?? '', /lynx\.SystemInfo/);
});

test('disallows internal lynx.SystemInfo on both threads and allows global SystemInfo on background', () => {
  const source = [
    '<!doctype lynx>',
    '<lynx engine-version="4.2">',
    '<script thread="main">',
    'void lynx.SystemInfo.pixelRatio;',
    'const api = lynx;',
    'void api.SystemInfo.pixelRatio;',
    'void SystemInfo.pixelRatio;',
    'void globalThis.SystemInfo.pixelRatio;',
    '</script>',
    '<script thread="background">',
    'void SystemInfo.pixelRatio;',
    'void globalThis.SystemInfo.pixelRatio;',
    'void lynx.SystemInfo.pixelRatio;',
    'void lynx["SystemInfo"].pixelRatio;',
    'const { SystemInfo: info } = lynx;',
    'void info;',
    'function readLocal(lynx) { return lynx.SystemInfo; }',
    '</script>',
    '</lynx>',
  ].join('\n');

  const result = checkLynxmlSource(source);

  assert.equal(result.ok, false);
  assert.deepEqual(
    result.issues.map(({ code, thread, symbol }) => ({ code, thread, symbol })),
    [
      { code: 'type-error', thread: 'main', symbol: 'lynx.SystemInfo' },
      { code: 'type-error', thread: 'main', symbol: 'lynx.SystemInfo' },
      { code: 'undeclared-global', thread: 'main', symbol: 'SystemInfo' },
      { code: 'undeclared-global', thread: 'main', symbol: 'SystemInfo' },
      {
        code: 'type-error',
        thread: 'background',
        symbol: 'lynx.SystemInfo',
      },
      {
        code: 'type-error',
        thread: 'background',
        symbol: 'lynx.SystemInfo',
      },
      {
        code: 'type-error',
        thread: 'background',
        symbol: 'lynx.SystemInfo',
      },
    ],
  );
  for (const issue of result.issues) {
    assert.match(issue.hint ?? '', /LynxRuntime\.getSystemInfo\(\)/);
  }
});

test('allows LynxRuntime.getSystemInfo() on main and page.getSystemInfo() on background', () => {
  const source = [
    '<!doctype lynx>',
    '<lynx engine-version="4.2">',
    '<page/>',
    '<script thread="main" src="https://unpkg.com/@lynx-js/lynx-runtime@0.0.5/dist/iife/mts.js"/>',
    '<script thread="main">',
    'const info = LynxRuntime.getSystemInfo();',
    'void info.pixelRatio;',
    '</script>',
    '<script thread="background" src="https://unpkg.com/@lynx-js/lynx-runtime@0.0.5/dist/iife/bts.js"/>',
    '<script thread="background">',
    'const page = LynxRuntime.bindPage();',
    'const info = page.getSystemInfo();',
    'void info.pixelRatio;',
    '</script>',
    '</lynx>',
  ].join('\n');

  assert.deepEqual(checkLynxmlSource(source), { ok: true, issues: [] });
});

test('enforces thread boundaries, forbidden compiler PAPIs, and Fiber PAPI calibration', () => {
  const source = [
    '<!doctype lynx>',
    '<lynx engine-version="4.2">',
    '<script thread="main">',
    'const page = __CreatePage("0", 0);',
    'const width = __GetComputedStyleByKey(page, "width");',
    '__AddEvent(page, "bindEvent", "tap", "onTap");',
    'fetch("https://example.com/data.json");',
    '__CreateGestureDetector();',
    '__GetComputedStyles(page);',
    'processData({});',
    'void __globalProps;',
    'updateGlobalProps({});',
    'void width;',
    '</script>',
    '<script thread="background">',
    'fetch("https://example.com/data.json");',
    'const bridge = NativeModules.bridge;',
    'const ratio = globalThis.SystemInfo.pixelRatio;',
    'const el = lynx.getElementById("card");',
    'void [bridge, ratio, el];',
    '__FlushElementTree();',
    'globalThis.fetch("https://example.com/data.json");',
    'getElementById("card");',
    'new URL("https://example.com/data.json");',
    'TextCodecHelper.encode("x");',
    'new TextDecoder();',
    'void LynxJSBI;',
    '</script>',
    '</lynx>',
  ].join('\n');

  const result = checkLynxmlSource(source);
  assert.equal(result.ok, false);
  assert.deepEqual(
    result.issues.map(({ line, code, thread, symbol }) => ({
      line,
      code,
      thread,
      symbol,
    })),
    [
      {
        line: 6,
        code: 'forbidden-api',
        thread: 'main',
        symbol: '__AddEvent',
      },
      {
        line: 7,
        code: 'wrong-thread-global',
        thread: 'main',
        symbol: 'fetch',
      },
      {
        line: 8,
        code: 'undeclared-global',
        thread: 'main',
        symbol: '__CreateGestureDetector',
      },
      {
        line: 9,
        code: 'undeclared-global',
        thread: 'main',
        symbol: '__GetComputedStyles',
      },
      {
        line: 10,
        code: 'undeclared-global',
        thread: 'main',
        symbol: 'processData',
      },
      {
        line: 11,
        code: 'undeclared-global',
        thread: 'main',
        symbol: '__globalProps',
      },
      {
        line: 12,
        code: 'undeclared-global',
        thread: 'main',
        symbol: 'updateGlobalProps',
      },
      {
        line: 21,
        code: 'wrong-thread-global',
        thread: 'background',
        symbol: '__FlushElementTree',
      },
      {
        line: 22,
        code: 'undeclared-global',
        thread: 'background',
        symbol: 'fetch',
      },
      {
        line: 23,
        code: 'undeclared-global',
        thread: 'background',
        symbol: 'getElementById',
      },
      {
        line: 24,
        code: 'undeclared-global',
        thread: 'background',
        symbol: 'URL',
      },
      {
        line: 25,
        code: 'undeclared-global',
        thread: 'background',
        symbol: 'TextCodecHelper',
      },
      {
        line: 26,
        code: 'undeclared-global',
        thread: 'background',
        symbol: 'TextDecoder',
      },
      {
        line: 27,
        code: 'undeclared-global',
        thread: 'background',
        symbol: 'LynxJSBI',
      },
    ],
  );
  assert.match(result.issues[5]?.hint ?? '', /LynxRuntime\.getGlobalProps\(\)/);
  assert.match(
    result.issues[5]?.hint ?? '',
    /LynxRuntime\.onGlobalPropsChanged\(\)/,
  );
  assert.match(result.issues[6]?.hint ?? '', /LynxRuntime\.getGlobalProps\(\)/);
  assert.match(
    result.issues[6]?.hint ?? '',
    /LynxRuntime\.onGlobalPropsChanged\(\)/,
  );
  assert.doesNotMatch(result.issues[6]?.hint ?? '', /globalThis/);
  assert.match(result.issues[8]?.hint ?? '', /bare identifier/);
  assert.doesNotMatch(result.issues[12]?.hint ?? '', /TextCodecHelper/);
});

test('models background factory wrapper parameters, this receiver, and brace boundaries', () => {
  const validBg = [
    '<!doctype lynx>',
    '<lynx engine-version="4.2">',
    '<script thread="main">void 0;</script>',
    '<script thread="background">',
    'this.lynx.getCoreContext();',
    'console.log(new.target);',
    'var navigator = { userAgent: "custom" };',
    'if (navigator.userAgent === "") return;',
    '</script>',
    '</lynx>',
  ].join('\n');
  assert.deepEqual(checkLynxmlSource(validBg), { ok: true, issues: [] });

  const invalidBgThisWrite = [
    '<!doctype lynx>',
    '<lynx engine-version="4.2">',
    '<script thread="main">void 0;</script>',
    '<script thread="background">',
    'this.performance = { now: Date.now };',
    'performance.now();',
    '</script>',
    '</lynx>',
  ].join('\n');
  const bgThisResult = checkLynxmlSource(invalidBgThisWrite);
  assert.equal(bgThisResult.ok, false);
  assert.equal(bgThisResult.issues[0]?.symbol, 'performance');

  const fetchCollision = checkLynxmlSource(
    [
      '<!doctype lynx>',
      '<lynx engine-version="4.2">',
      '<script thread="main">void 0;</script>',
      '<script thread="background">',
      'const fetch = () => {};',
      'fetch();',
      '</script>',
      '</lynx>',
    ].join('\n'),
  );
  assert.equal(fetchCollision.ok, false);
  assert.equal(fetchCollision.issues[0]?.code, 'syntax-error');
  assert.equal(fetchCollision.issues[0]?.symbol, 'fetch');
  assert.match(fetchCollision.issues[0]?.hint ?? '', /app-service\.js/);

  const braceEscape = checkLynxmlSource(
    [
      '<!doctype lynx>',
      '<lynx engine-version="4.2">',
      '<script thread="main">void 0;</script>',
      '<script thread="background">',
      '}); (function(){',
      '</script>',
      '</lynx>',
    ].join('\n'),
  );
  assert.equal(braceEscape.ok, false);
  assert.equal(braceEscape.issues[0]?.code, 'syntax-error');
});

test('supports lexical shadowing and standard globalThis / main-thread global definitions', () => {
  const validSource = [
    '<!doctype lynx>',
    '<lynx engine-version="4.2">',
    '<script thread="main">',
    'Object.defineProperty(globalThis, "definedSlot", { value: 1 });',
    'globalThis.extraState = 2;',
    'var classicState = globalThis.classicState ?? 0;',
    'function classicHelper() { return 4; }',
    'function localShadows(window) {',
    '  const { performance } = { performance: 5 };',
    '  return window + performance;',
    '}',
    'void (definedSlot + extraState + classicState + globalThis.classicHelper() + localShadows(1));',
    '</script>',
    '</lynx>',
  ].join('\n');

  assert.deepEqual(checkLynxmlSource(validSource), { ok: true, issues: [] });

  const selfReadInvalid = checkLynxmlSource(
    [
      '<!doctype lynx>',
      '<lynx engine-version="4.2">',
      '<script thread="main">',
      'globalThis.performance ||= globalThis.performance.now();',
      '__AddEvent(__GetPageElement(), "bindEvent", "tap", "onTap");',
      '</script>',
      '</lynx>',
    ].join('\n'),
  );
  assert.equal(selfReadInvalid.ok, false);
  assert.deepEqual(
    selfReadInvalid.issues.map(({ line, column, code, symbol }) => ({
      line,
      column,
      code,
      symbol,
    })),
    [
      { line: 4, column: 1, code: 'undeclared-global', symbol: 'performance' },
      { line: 4, column: 28, code: 'undeclared-global', symbol: 'performance' },
      { line: 5, column: 1, code: 'forbidden-api', symbol: '__AddEvent' },
    ],
  );
});

test('rejects ESM import/export, dynamic import(...), with, and supports CLI JSON mode', async () => {
  const staticImport = checkLynxmlSource(
    [
      '<!doctype lynx>',
      '<lynx engine-version="4.2">',
      '<script thread="main">',
      'import { helper } from "./helper.js";',
      'helper();',
      '</script>',
      '</lynx>',
    ].join('\n'),
  );
  assert.equal(staticImport.ok, false);
  assert.equal(staticImport.issues[0]?.code, 'unsupported-syntax');

  const dynamicImportAndWith = checkLynxmlSource(
    [
      '<!doctype lynx>',
      '<lynx engine-version="4.2">',
      '<script thread="main">void 0;</script>',
      '<script thread="background">',
      'with ({}) {}',
      'import(performance.now());',
      '</script>',
      '</lynx>',
    ].join('\n'),
  );
  assert.equal(dynamicImportAndWith.ok, false);
  assert.deepEqual(
    dynamicImportAndWith.issues.map(({ code, symbol }) => ({ code, symbol })),
    [
      { code: 'unsupported-syntax', symbol: undefined },
      { code: 'unsupported-syntax', symbol: undefined },
      { code: 'undeclared-global', symbol: 'performance' },
    ],
  );

  const counterPath = fileURLToPath(
    new URL('assets/examples/counter.lynxml', packageRoot),
  );
  const { stdout } = await execFileAsync(process.execPath, [
    scriptPath,
    '--json',
    counterPath,
  ]);
  assert.equal(JSON.parse(stdout).ok, true);

  const badDoc = [
    '<!doctype lynx>',
    '<lynx engine-version="4.2">',
    '<script thread="main">void 0;</script>',
    '<script thread="background">performance.now();</script>',
    '</lynx>',
  ].join('\n');

  await assert.rejects(
    () =>
      new Promise((resolvePromise, rejectPromise) => {
        const child = execFile(
          process.execPath,
          [scriptPath, '--json', '-'],
          (error, out) => {
            if (error) {
              error.stdout = out;
              rejectPromise(error);
              return;
            }
            resolvePromise(out);
          },
        );
        child.stdin?.end(badDoc);
      }),
    (error) => {
      assert.equal(error.code, 1);
      assert.equal(JSON.parse(error.stdout).ok, false);
      return true;
    },
  );
});

test('validates multi-script .lynxml with external LynxRuntime scripts', () => {
  const validWithRuntimeSrc = [
    '<!doctype lynx>',
    '<lynx engine-version="4.2">',
    '<style>.title { color: #111; }</style>',
    '<page><text id="title" class="title">Hello</text></page>',
    '<script thread="main" src="https://unpkg.com/@lynx-js/lynx-runtime@0.0.5/dist/iife/mts.js"></script>',
    '<script thread="main">',
    'const helper = 1;',
    '</script>',
    '<script thread="main">',
    'LynxRuntime.onRenderPage(() => {',
    '  const page = __GetPageElement();',
    '  void page;',
    '  void helper;',
    '});',
    '</script>',
    '<script thread="background" src="https://unpkg.com/@lynx-js/lynx-runtime@0.0.5/dist/iife/bts.js"></script>',
    '<script thread="background">',
    'const page = LynxRuntime.bindPage();',
    'page.sendMessage("ready", {});',
    '</script>',
    '</lynx>',
  ].join('\n');
  assert.deepEqual(checkLynxmlSource(validWithRuntimeSrc), {
    ok: true,
    issues: [],
  });

  const missingRuntimeSrc = [
    '<!doctype lynx>',
    '<lynx engine-version="4.2">',
    '<page><text>Hello</text></page>',
    '<script thread="main">',
    'LynxRuntime.onRenderPage(() => {});',
    '</script>',
    '</lynx>',
  ].join('\n');
  const missingResult = checkLynxmlSource(missingRuntimeSrc);
  assert.equal(missingResult.ok, false);
  assert.deepEqual(
    missingResult.issues.map(({ line, code, symbol }) => ({
      line,
      code,
      symbol,
    })),
    [{ line: 5, code: 'undeclared-global', symbol: 'LynxRuntime' }],
  );

  // Runtime <script src> appearing after the consumer script must not satisfy earlier usage.
  const lateRuntimeSrc = [
    '<!doctype lynx>',
    '<lynx engine-version="4.2">',
    '<page><text>Hello</text></page>',
    '<script thread="main">LynxRuntime.onRenderPage(() => {});</script>',
    '<script thread="main" src="https://unpkg.com/@lynx-js/lynx-runtime@0.0.5/dist/iife/mts.js"></script>',
    '</lynx>',
  ].join('\n');
  assert.deepEqual(
    checkLynxmlSource(lateRuntimeSrc).issues.map(({ line, code, symbol }) => ({
      line,
      code,
      symbol,
    })),
    [{ line: 4, code: 'undeclared-global', symbol: 'LynxRuntime' }],
  );

  // Async runtime <script src>, wrong-thread runtime, and query-string spoofing must not declare LynxRuntime.
  for (
    const badSrcTag of [
      '<script thread="main" async src="https://unpkg.com/@lynx-js/lynx-runtime@0.0.5/dist/iife/mts.js"/>',
      '<script thread="main" src="https://unpkg.com/@lynx-js/lynx-runtime@0.0.5/dist/iife/bts.js"/>',
      '<script thread="main" src="https://example.com/other.js?next=https://cdn.example/@lynx-js/lynx-runtime@0.0.5/dist/iife/mts.js"/>',
    ]
  ) {
    const doc = [
      '<!doctype lynx>',
      '<lynx engine-version="4.2">',
      '<page><text>Hello</text></page>',
      badSrcTag,
      '<script thread="main">LynxRuntime.onRenderPage(() => {});</script>',
      '</lynx>',
    ].join('\n');
    assert.deepEqual(
      checkLynxmlSource(doc).issues.map(({ code, symbol }) => ({
        code,
        symbol,
      })),
      [{ code: 'undeclared-global', symbol: 'LynxRuntime' }],
    );
  }

  // Quoted pseudo-attributes must not break offset locating.
  const quotedPseudoAttr = [
    '<!doctype lynx>',
    '<lynx engine-version="4.2">',
    '<page/>',
    '<script async="src=" thread="main">unknownFn();</script>',
    '</lynx>',
  ].join('\n');
  assert.deepEqual(
    checkLynxmlSource(quotedPseudoAttr).issues.map((
      { line, code, symbol },
    ) => ({
      line,
      code,
      symbol,
    })),
    [{ line: 4, code: 'undeclared-global', symbol: 'unknownFn' }],
  );

  // Shared lexical scope across inline scripts on the same thread:
  // duplicate lexical declarations fail with exact line mapping, while
  // cross-block globalThis/var/function references succeed.
  const duplicateLexical = [
    '<!doctype lynx>',
    '<lynx engine-version="4.2">',
    '<page/>',
    '<script thread="main">let x = 0;</script>',
    '<script thread="main">const x = 2; void x;</script>',
    '</lynx>',
  ].join('\n');
  const dupResult = checkLynxmlSource(duplicateLexical);
  assert.equal(dupResult.ok, false);
  assert.equal(dupResult.issues[0]?.code, 'syntax-error');
  assert.equal(dupResult.issues[0]?.line, 5);

  const sharedCrossBlock = [
    '<!doctype lynx>',
    '<lynx engine-version="4.2">',
    '<page/>',
    '<script thread="main">globalThis.foo = 1; var bar = 2; function readLate() { return lateVal; }</script>',
    '<script thread="main">const lateVal = 3; void globalThis.foo; void globalThis.bar; void readLate();</script>',
    '</lynx>',
  ].join('\n');
  assert.deepEqual(checkLynxmlSource(sharedCrossBlock), {
    ok: true,
    issues: [],
  });

  // Top-level lexical redeclaration of LynxRuntime conflicts with the loaded IIFE on MTS and BTS,
  // while function-local shadowing remains allowed.
  for (
    const [thread, entry] of [
      ['main', 'mts'],
      ['background', 'bts'],
    ]
  ) {
    for (
      const decl of [
        'const LynxRuntime = {}; void LynxRuntime;',
        'let LynxRuntime = 1; void LynxRuntime;',
        'class LynxRuntime {} void LynxRuntime;',
      ]
    ) {
      const conflictDoc = [
        '<!doctype lynx>',
        '<lynx engine-version="4.2">',
        '<page/>',
        `<script thread="${thread}" src="https://unpkg.com/@lynx-js/lynx-runtime@0.0.5/dist/iife/${entry}.js"/>`,
        `<script thread="${thread}">${decl}</script>`,
        '</lynx>',
      ].join('\n');
      const res = checkLynxmlSource(conflictDoc);
      assert.equal(res.ok, false, `${thread} ${decl} must fail`);
      assert.equal(res.issues[0]?.code, 'syntax-error');
      assert.equal(res.issues[0]?.line, 5);
    }

    const localShadowDoc = [
      '<!doctype lynx>',
      '<lynx engine-version="4.2">',
      '<page/>',
      `<script thread="${thread}" src="https://unpkg.com/@lynx-js/lynx-runtime@0.0.5/dist/iife/${entry}.js"/>`,
      `<script thread="${thread}">function f() { const LynxRuntime = {}; return LynxRuntime; } void f();</script>`,
      '</lynx>',
    ].join('\n');
    assert.deepEqual(checkLynxmlSource(localShadowDoc), {
      ok: true,
      issues: [],
    });

    const duplicateRuntimeDoc = [
      '<!doctype lynx>',
      '<lynx engine-version="4.2">',
      '<page/>',
      `<script thread="${thread}" src="https://unpkg.com/@lynx-js/lynx-runtime@0.0.5/dist/iife/${entry}.js"/>`,
      `<script thread="${thread}" src="https://unpkg.com/@lynx-js/lynx-runtime@0.0.5/dist/iife/${entry}.js"/>`,
      '</lynx>',
    ].join('\n');
    const dupRuntime = checkLynxmlSource(duplicateRuntimeDoc);
    assert.equal(dupRuntime.ok, false);
    assert.equal(dupRuntime.issues[0]?.code, 'envelope-error');
    assert.equal(dupRuntime.issues[0]?.line, 5);

    const asyncThenSyncDuplicateDoc = [
      '<!doctype lynx>',
      '<lynx engine-version="4.2">',
      '<page/>',
      `<script thread="${thread}" async src="https://unpkg.com/@lynx-js/lynx-runtime@0.0.5/dist/iife/${entry}.js"/>`,
      `<script thread="${thread}" src="https://unpkg.com/@lynx-js/lynx-runtime@0.0.5/dist/iife/${entry}.js"/>`,
      `<script thread="${thread}">void LynxRuntime;</script>`,
      '</lynx>',
    ].join('\n');
    const asyncDupRuntime = checkLynxmlSource(asyncThenSyncDuplicateDoc);
    assert.equal(asyncDupRuntime.ok, false);
    assert.equal(asyncDupRuntime.issues[0]?.code, 'envelope-error');
    assert.equal(asyncDupRuntime.issues[0]?.line, 5);

    const globalThisRuntimeDoc = [
      '<!doctype lynx>',
      '<lynx engine-version="4.2">',
      '<page/>',
      `<script thread="${thread}" src="https://unpkg.com/@lynx-js/lynx-runtime@0.0.5/dist/iife/${entry}.js"/>`,
      `<script thread="${thread}">void globalThis.LynxRuntime; const { LynxRuntime: rt } = globalThis; void rt;</script>`,
      '</lynx>',
    ].join('\n');
    if (thread === 'main') {
      assert.deepEqual(checkLynxmlSource(globalThisRuntimeDoc), {
        ok: true,
        issues: [],
      });
    } else {
      // BTS IIFE declares `var LynxRuntime;` inside the `app-service.js` factory wrapper,
      // not on `globalThis`.
      const btsGlobalRes = checkLynxmlSource(globalThisRuntimeDoc);
      assert.equal(btsGlobalRes.ok, false);
      assert.deepEqual(
        btsGlobalRes.issues.map(({ code, symbol }) => ({ code, symbol })),
        [
          { code: 'undeclared-global', symbol: 'LynxRuntime' },
          { code: 'undeclared-global', symbol: 'LynxRuntime' },
        ],
      );
    }

    const globalThisRuntimeBeforeLoad = [
      '<!doctype lynx>',
      '<lynx engine-version="4.2">',
      '<page/>',
      `<script thread="${thread}">void globalThis.LynxRuntime;</script>`,
      `<script thread="${thread}" src="https://unpkg.com/@lynx-js/lynx-runtime@0.0.5/dist/iife/${entry}.js"/>`,
      '</lynx>',
    ].join('\n');
    assert.deepEqual(
      checkLynxmlSource(globalThisRuntimeBeforeLoad).issues.map(
        ({ line, code, symbol }) => ({ line, code, symbol }),
      ),
      [{ line: 4, code: 'undeclared-global', symbol: 'LynxRuntime' }],
    );
  }

  // BTS GlobalProps hints recommend page.getGlobalProps() / page.onGlobalPropsChanged() via bindPage().
  const btsGlobalProps = checkLynxmlSource(
    [
      '<!doctype lynx>',
      '<lynx engine-version="4.2">',
      '<page/>',
      '<script thread="background">',
      'void __globalProps;',
      'updateGlobalProps();',
      '</script>',
      '</lynx>',
    ].join('\n'),
  );
  assert.equal(btsGlobalProps.ok, false);
  for (const issue of btsGlobalProps.issues) {
    assert.match(issue.hint ?? '', /LynxRuntime\.bindPage\(\)/);
    assert.match(issue.hint ?? '', /page\.getGlobalProps\(\)/);
    assert.match(issue.hint ?? '', /page\.onGlobalPropsChanged\(\)/);
    assert.doesNotMatch(issue.hint ?? '', /LynxRuntime\.getGlobalProps\(\)/);
  }
});

test('catches cross-thread lynx/LynxRuntime members and Element PAPI type errors with zero plain-JS false positives', () => {
  const typeErrorsDoc = [
    '<!doctype lynx>',
    '<lynx engine-version="4.2">',
    '<page><view id="box"/></page>',
    '<script thread="main" src="https://unpkg.com/@lynx-js/lynx-runtime@0.0.5/dist/iife/mts.js"/>',
    '<script thread="main">',
    'const page = __GetPageElement();',
    'lynx.createSelectorQuery();',
    'const api = lynx;',
    'api.createSelectorQuery();',
    'lynx["createSelectorQuery"]();',
    'globalThis.lynx.getElementById("box");',
    'lynx.nonexistentMethod();',
    '__AddEventListener(page, "tap", () => {});',
    '__SetInlineStyles(page, 123);',
    'LynxRuntime.bindPage();',
    '</script>',
    '<script thread="background" src="https://unpkg.com/@lynx-js/lynx-runtime@0.0.5/dist/iife/bts.js"/>',
    '<script thread="background">',
    'LynxRuntime.onRenderPage(() => {});',
    'const page = LynxRuntime.bindPage();',
    'page.nonexistentMethod();',
    'lynx.nonexistentMethod();',
    '</script>',
    '</lynx>',
  ].join('\n');

  const result = checkLynxmlSource(typeErrorsDoc);
  assert.equal(result.ok, false);
  assert.deepEqual(
    result.issues.map(({ line, code, thread, symbol }) => ({
      line,
      code,
      thread,
      symbol,
    })),
    [
      {
        line: 7,
        code: 'wrong-thread-global',
        thread: 'main',
        symbol: 'lynx.createSelectorQuery',
      },
      {
        line: 9,
        code: 'wrong-thread-global',
        thread: 'main',
        symbol: 'lynx.createSelectorQuery',
      },
      {
        line: 10,
        code: 'wrong-thread-global',
        thread: 'main',
        symbol: 'lynx.createSelectorQuery',
      },
      {
        line: 11,
        code: 'wrong-thread-global',
        thread: 'main',
        symbol: 'lynx.getElementById',
      },
      {
        line: 12,
        code: 'type-error',
        thread: 'main',
        symbol: 'lynx.nonexistentMethod',
      },
      {
        line: 13,
        code: 'type-error',
        thread: 'main',
        symbol: undefined,
      },
      {
        line: 14,
        code: 'type-error',
        thread: 'main',
        symbol: undefined,
      },
      {
        line: 15,
        code: 'wrong-thread-global',
        thread: 'main',
        symbol: 'LynxRuntime.bindPage',
      },
      {
        line: 19,
        code: 'wrong-thread-global',
        thread: 'background',
        symbol: 'LynxRuntime.onRenderPage',
      },
      {
        line: 21,
        code: 'type-error',
        thread: 'background',
        symbol: 'nonexistentMethod',
      },
      {
        line: 22,
        code: 'type-error',
        thread: 'background',
        symbol: 'lynx.nonexistentMethod',
      },
    ],
  );

  // Plain dynamic JS objects and `unknown` message/UI payloads must not trigger false positives.
  const dynamicJsValid = [
    '<!doctype lynx>',
    '<lynx engine-version="4.2">',
    '<page><view id="scroller"/></page>',
    '<script thread="main" src="https://unpkg.com/@lynx-js/lynx-runtime@0.0.5/dist/iife/mts.js"/>',
    '<script thread="main">',
    'const refs = {};',
    'const state = { count: 0 };',
    'LynxRuntime.onRenderPage(() => {',
    '  const page = __GetPageElement();',
    '  refs.scroller = __QuerySelector(page, "#scroller", {});',
    '  __InvokeUIMethod(refs.scroller, "boundingClientRect", {}, (res) => {',
    '    state.lastWidth = res.data.width;',
    '  });',
    '});',
    'LynxRuntime.onMessage("calc", (payload) => {',
    '  state.result = payload.monthly + payload.total;',
    '});',
    '</script>',
    '<script thread="background" src="https://unpkg.com/@lynx-js/lynx-runtime@0.0.5/dist/iife/bts.js"/>',
    '<script thread="background">',
    'const page = LynxRuntime.bindPage();',
    'const cache = {};',
    'page.onMessage("ping", (payload) => {',
    '  cache.last = payload.nonce;',
    '  page.sendMessage("calc", { monthly: 100, total: 1200 });',
    '});',
    '</script>',
    '</lynx>',
  ].join('\n');
  assert.deepEqual(checkLynxmlSource(dynamicJsValid), { ok: true, issues: [] });
});

test('rejects @ts-nocheck, @ts-ignore, and @ts-expect-error comments but allows strings', () => {
  const withDirectives = [
    '<!doctype lynx>',
    '<lynx engine-version="4.2">',
    '<script thread="main">',
    '// @ts-nocheck',
    'const okString = "// @ts-ignore inside string";',
    '/* @ts-ignore */',
    'void okString;',
    '</script>',
    '<script thread="background">',
    '// @ts-expect-error',
    'void 0;',
    '</script>',
    '</lynx>',
  ].join('\n');

  const result = checkLynxmlSource(withDirectives);
  assert.equal(result.ok, false);
  assert.deepEqual(
    result.issues.map(({ line, code, thread }) => ({ line, code, thread })),
    [
      { line: 4, code: 'unsupported-syntax', thread: 'main' },
      { line: 6, code: 'unsupported-syntax', thread: 'main' },
      { line: 10, code: 'unsupported-syntax', thread: 'background' },
    ],
  );
});

test('gracefully falls back with a warning when typescript is unavailable without failing Layer A', async () => {
  const prev = process.env.LYNX_CHECK_TYPESCRIPT_PATH;
  process.env.LYNX_CHECK_TYPESCRIPT_PATH = 'disabled';
  try {
    const typeOnlyIssueDoc = [
      '<!doctype lynx>',
      '<lynx engine-version="4.2">',
      '<script thread="main">',
      'lynx.createSelectorQuery();',
      '</script>',
      '</lynx>',
    ].join('\n');

    const fallbackResult = checkLynxmlSource(typeOnlyIssueDoc);
    assert.equal(fallbackResult.ok, true);
    assert.deepEqual(fallbackResult.issues, []);
    assert.ok((fallbackResult.warnings?.length ?? 0) > 0);

    // Layer A checks (syntax, BTS wrapper collision, directives) must still fail.
    const layerABadDoc = [
      '<!doctype lynx>',
      '<lynx engine-version="4.2">',
      '<script thread="main">',
      '// @ts-ignore',
      'void 0;',
      '</script>',
      '<script thread="background">',
      'const fetch = () => {};',
      '</script>',
      '</lynx>',
    ].join('\n');
    const layerAResult = checkLynxmlSource(layerABadDoc);
    assert.equal(layerAResult.ok, false);
    assert.deepEqual(
      layerAResult.issues.map(({ code, thread }) => ({ code, thread })),
      [
        { code: 'unsupported-syntax', thread: 'main' },
        { code: 'syntax-error', thread: 'background' },
      ],
    );
  } finally {
    if (prev === undefined) {
      delete process.env.LYNX_CHECK_TYPESCRIPT_PATH;
    } else {
      process.env.LYNX_CHECK_TYPESCRIPT_PATH = prev;
    }
  }

  // CLI exits 0 with warning in both text and JSON modes when typescript is disabled.
  const counterPath = fileURLToPath(
    new URL('assets/examples/counter.lynxml', packageRoot),
  );
  const env = { ...process.env, LYNX_CHECK_TYPESCRIPT_PATH: 'disabled' };
  const textRun = await execFileAsync(process.execPath, [
    scriptPath,
    counterPath,
  ], { env });
  assert.match(textRun.stdout, /^OK /);
  assert.match(textRun.stderr, /^WARN /);

  const jsonRun = await execFileAsync(process.execPath, [
    scriptPath,
    '--json',
    counterPath,
  ], { env });
  const parsedJson = JSON.parse(jsonRun.stdout);
  assert.equal(parsedJson.ok, true);
  assert.ok(
    Array.isArray(parsedJson.warnings) && parsedJson.warnings.length > 0,
  );
});

test('handles call-diagnostic attribution, unknown host payloads, shorthand/CommonJS globals, computed keys, BTS init timing, and JSDoc types', () => {
  // 1. Suppression directive variants (triple-slash, JSDoc, multiline block, uppercase).
  const suppressionVariants = [
    '<!doctype lynx>',
    '<lynx engine-version="4.2">',
    '<script thread="main">/// @ts-nocheck\nvoid 0;</script>',
    '<script thread="main">/** @ts-ignore */\n/*\n * @ts-expect-error */\n// @TS-NOCHECK\nvoid 0;</script>',
    '</lynx>',
  ].join('\n');
  const suppressionRes = checkLynxmlSource(suppressionVariants);
  assert.equal(suppressionRes.ok, false);
  assert.equal(
    suppressionRes.issues.filter((i) => i.code === 'unsupported-syntax').length,
    4,
  );

  // 2. Call-diagnostic attribution in both directions + options TS2322 + non-callable platform properties.
  const callAttributionBad = [
    '<!doctype lynx>',
    '<lynx engine-version="4.2">',
    '<page/>',
    '<script thread="main" src="https://unpkg.com/@lynx-js/lynx-runtime@0.0.5/dist/iife/mts.js"/>',
    '<script thread="main">',
    'function id() { return "a"; }',
    'const page = __GetPageElement();',
    '__CreateView(String(1));',
    '__CreateView(id());',
    '__AddEventListener(page, "tap", () => {}, { capture: "yes" });',
    'LynxRuntime.flushElementTree({ triggerLayout: "no" });',
    'lynx.targetSdkVersion();',
    '__CreateRawText(123);',
    '</script>',
    '</lynx>',
  ].join('\n');
  const callBadRes = checkLynxmlSource(callAttributionBad);
  assert.equal(callBadRes.ok, false);
  assert.deepEqual(
    callBadRes.issues.map(({ line, code }) => ({ line, code })),
    [
      { line: 8, code: 'type-error' },
      { line: 9, code: 'type-error' },
      { line: 10, code: 'type-error' },
      { line: 11, code: 'type-error' },
      { line: 12, code: 'type-error' },
      { line: 13, code: 'type-error' },
    ],
  );

  // User functions receiving platform calls, dynamic `unknown` host payloads, JSDoc types, and valid BTS APIs must pass.
  const callAttributionAndUnknownGood = [
    '<!doctype lynx>',
    '<lynx engine-version="4.2">',
    '<page><view id="box"/></page>',
    '<script thread="main" src="https://unpkg.com/@lynx-js/lynx-runtime@0.0.5/dist/iife/mts.js"/>',
    '<script thread="main">',
    '/** @param {MyData} data */',
    'function render(data) { void data; }',
    'const f = () => {};',
    'f(__GetPageElement());',
    'f(LynxRuntime.getSystemInfo());',
    'LynxRuntime.onRenderPage((data) => {',
    '  const page = __GetPageElement();',
    '  __CreateRawText(data.title);',
    '  const init = LynxRuntime.getInitData();',
    '  __SetInlineStyles(page, init.style);',
    '  const ds = __GetDataset(page);',
    '  __SetID(page, ds.id);',
    '  render(data);',
    '});',
    'function readDyn(k) { return globalThis[k]; }',
    'void readDyn;',
    '</script>',
    '<script thread="background" src="https://unpkg.com/@lynx-js/lynx-runtime@0.0.5/dist/iife/bts.js"/>',
    '<script thread="background">',
    'lynx.createSelectorQuery().select("#box").setNativeProps({ opacity: 0.5 }).exec();',
    'fetch("https://example.com").then((res) => res.clone().text());',
    'var { window } = { window: { ok: true } };',
    'void window.ok;',
    'var navigator = { read() { return navigator; } };',
    'void navigator.read();',
    '</script>',
    '</lynx>',
  ].join('\n');
  assert.deepEqual(checkLynxmlSource(callAttributionAndUnknownGood), {
    ok: true,
    issues: [],
  });

  // 3. Shorthand properties, CommonJS specials, forbidden API declarations, computed keys, chained access.
  const shorthandAndComputedBad = [
    '<!doctype lynx>',
    '<lynx engine-version="4.2">',
    '<page/>',
    '<script thread="main">',
    'const deps = { fetch, NativeModules, __AddEvent, Intl };',
    'const pkg = require("some-package");',
    'module.exports = pkg;',
    'var __CreateIf;',
    'globalThis.__CreateFor = () => {};',
    'const k1 = "fetch"; globalThis[k1]();',
    'const k2 = "createSelectorQuery"; lynx[k2]();',
    'globalThis.lynx["SystemInfo"];',
    'lynx.getJSContext()["bad"]();',
    'const { ["fetch"]: f } = globalThis;',
    'void [deps, f];',
    '</script>',
    '<script thread="background">',
    'const btsDeps = { window, document, require, Intl, __CreateView };',
    'void btsDeps;',
    '</script>',
    '</lynx>',
  ].join('\n');
  const scRes = checkLynxmlSource(shorthandAndComputedBad);
  assert.equal(scRes.ok, false);
  const scPairs = scRes.issues.map(({ line, code, thread, symbol }) => ({
    line,
    code,
    thread,
    symbol,
  }));
  assert.deepEqual(scPairs, [
    { line: 5, code: 'wrong-thread-global', thread: 'main', symbol: 'fetch' },
    {
      line: 5,
      code: 'wrong-thread-global',
      thread: 'main',
      symbol: 'NativeModules',
    },
    { line: 5, code: 'forbidden-api', thread: 'main', symbol: '__AddEvent' },
    { line: 5, code: 'undeclared-global', thread: 'main', symbol: 'Intl' },
    { line: 6, code: 'undeclared-global', thread: 'main', symbol: 'require' },
    { line: 7, code: 'undeclared-global', thread: 'main', symbol: 'module' },
    { line: 8, code: 'forbidden-api', thread: 'main', symbol: '__CreateIf' },
    { line: 9, code: 'forbidden-api', thread: 'main', symbol: '__CreateFor' },
    { line: 10, code: 'wrong-thread-global', thread: 'main', symbol: 'fetch' },
    {
      line: 11,
      code: 'wrong-thread-global',
      thread: 'main',
      symbol: 'lynx.createSelectorQuery',
    },
    {
      line: 12,
      code: 'type-error',
      thread: 'main',
      symbol: 'lynx.SystemInfo',
    },
    { line: 13, code: 'type-error', thread: 'main', symbol: 'bad' },
    { line: 14, code: 'wrong-thread-global', thread: 'main', symbol: 'fetch' },
    {
      line: 18,
      code: 'undeclared-global',
      thread: 'background',
      symbol: 'window',
    },
    {
      line: 18,
      code: 'undeclared-global',
      thread: 'background',
      symbol: 'document',
    },
    {
      line: 18,
      code: 'undeclared-global',
      thread: 'background',
      symbol: 'require',
    },
    {
      line: 18,
      code: 'undeclared-global',
      thread: 'background',
      symbol: 'Intl',
    },
    {
      line: 18,
      code: 'wrong-thread-global',
      thread: 'background',
      symbol: '__CreateView',
    },
  ]);

  // 4. BTS LynxRuntime destructuring redeclaration, var preservation, and early shorthand/destructuring reads.
  for (
    const snippet of [
      'const { LynxRuntime } = {}; void LynxRuntime;',
      'const [LynxRuntime] = [0]; void LynxRuntime;',
    ]
  ) {
    const res = checkLynxmlSource(
      [
        '<!doctype lynx>',
        '<lynx engine-version="4.2">',
        '<page/>',
        '<script thread="background" src="https://unpkg.com/@lynx-js/lynx-runtime@0.0.5/dist/iife/bts.js"/>',
        `<script thread="background">${snippet}</script>`,
        '</lynx>',
      ].join('\n'),
    );
    assert.equal(res.ok, false, `${snippet} must fail`);
    assert.equal(res.issues[0]?.code, 'syntax-error');
    assert.equal(res.issues[0]?.symbol, 'LynxRuntime');
  }

  const varRuntimePreserved = checkLynxmlSource(
    [
      '<!doctype lynx>',
      '<lynx engine-version="4.2">',
      '<page/>',
      '<script thread="background" src="https://unpkg.com/@lynx-js/lynx-runtime@0.0.5/dist/iife/bts.js"/>',
      '<script thread="background">var LynxRuntime; LynxRuntime.onRenderPage(() => {});</script>',
      '</lynx>',
    ].join('\n'),
  );
  assert.equal(varRuntimePreserved.ok, false);
  assert.equal(varRuntimePreserved.issues[0]?.code, 'wrong-thread-global');
  assert.equal(
    varRuntimePreserved.issues[0]?.symbol,
    'LynxRuntime.onRenderPage',
  );

  const earlyRuntimeVariants = checkLynxmlSource(
    [
      '<!doctype lynx>',
      '<lynx engine-version="4.2">',
      '<page/>',
      '<script thread="main">',
      'const a = { LynxRuntime };',
      'let b; ({ LynxRuntime: b } = globalThis);',
      'const { ["LynxRuntime"]: c } = globalThis;',
      'void [a, b, c];',
      '</script>',
      '<script thread="main" src="https://unpkg.com/@lynx-js/lynx-runtime@0.0.5/dist/iife/mts.js"/>',
      '</lynx>',
    ].join('\n'),
  );
  assert.equal(earlyRuntimeVariants.ok, false);
  assert.deepEqual(
    earlyRuntimeVariants.issues.map(({ line, code, symbol }) => ({
      line,
      code,
      symbol,
    })),
    [
      { line: 5, code: 'undeclared-global', symbol: 'LynxRuntime' },
      { line: 6, code: 'undeclared-global', symbol: 'LynxRuntime' },
      { line: 7, code: 'undeclared-global', symbol: 'LynxRuntime' },
    ],
  );

  // 5. BTS restricted param initialization order checks.
  for (
    const snippet of [
      'window.foo(); var window = {};',
      'window.foo(); function init() { window = {}; } void init;',
    ]
  ) {
    const res = checkLynxmlSource(
      [
        '<!doctype lynx>',
        '<lynx engine-version="4.2">',
        '<page/>',
        `<script thread="background">${snippet}</script>`,
        '</lynx>',
      ].join('\n'),
    );
    assert.equal(res.ok, false, `${snippet} must fail`);
    assert.equal(res.issues[0]?.code, 'undeclared-global');
    assert.equal(res.issues[0]?.symbol, 'window');
  }

  // 6. Unicode whitespace / extra-star / suffix suppression bypasses across blocks.
  const suppressionBypassRes = checkLynxmlSource(
    [
      '<!doctype lynx>',
      '<lynx engine-version="4.2">',
      '<script thread="main">//\u00A0@ts-nocheck\nvoid 0;</script>',
      '<script thread="main">/*** @ts-ignore */\nlynx.SystemInfo;\n// @ts-ignoreExtra\nlynx.createSelectorQuery();</script>',
      '</lynx>',
    ].join('\n'),
  );
  assert.equal(suppressionBypassRes.ok, false);
  assert.equal(
    suppressionBypassRes.issues.filter((i) => i.code === 'unsupported-syntax')
      .length,
    3,
  );

  // 7. Equal-arity nested call attribution (TS2554) in both directions.
  const equalArityBad = checkLynxmlSource(
    [
      '<!doctype lynx>',
      '<lynx engine-version="4.2">',
      '<page/>',
      '<script thread="main" src="https://unpkg.com/@lynx-js/lynx-runtime@0.0.5/dist/iife/mts.js"/>',
      '<script thread="main">',
      'const page = __GetPageElement();',
      'const g = (x) => x;',
      '__GetPageElement(Number(1));',
      'LynxRuntime.getSystemInfo(Number(1));',
      'g(__AddEventListener(page, "tap", () => {}));',
      '</script>',
      '<script thread="background" src="https://unpkg.com/@lynx-js/lynx-runtime@0.0.5/dist/iife/bts.js"/>',
      '<script thread="background">',
      'LynxRuntime.bindPage(String(1));',
      '</script>',
      '</lynx>',
    ].join('\n'),
  );
  assert.equal(equalArityBad.ok, false);
  assert.deepEqual(
    equalArityBad.issues.map(({ line, code, thread }) => ({
      line,
      code,
      thread,
    })),
    [
      { line: 8, code: 'type-error', thread: 'main' },
      { line: 9, code: 'type-error', thread: 'main' },
      { line: 10, code: 'type-error', thread: 'main' },
      { line: 14, code: 'type-error', thread: 'background' },
    ],
  );

  const equalArityAndBtsPerfGood = checkLynxmlSource(
    [
      '<!doctype lynx>',
      '<lynx engine-version="4.2">',
      '<page/>',
      '<script thread="main">',
      'const f = () => {};',
      'f(__CreateView(1));',
      'const module = { exports: {} };',
      'module.exports = 42;',
      'const obj = { get module() { return 1; } };',
      'void [module, obj];',
      '</script>',
      '<script thread="background">',
      'const listener = { onSetup() {}, onUpdate() {} };',
      'lynx.performance._bindPipelineIdWithTimingFlag?.("p1", "flag");',
      'lynx.performance.addTimingListener?.(listener);',
      'lynx.performance.removeTimingListener?.(listener);',
      'lynx.performance.removeAllTimingListener?.();',
      '</script>',
      '</lynx>',
    ].join('\n'),
  );
  assert.deepEqual(equalArityAndBtsPerfGood, { ok: true, issues: [] });

  // 8. Nested-block forbidden `var`, `Object.defineProperty` forbidden write, and BTS CommonJS writes.
  const nestedForbiddenAndBtsCjs = checkLynxmlSource(
    [
      '<!doctype lynx>',
      '<lynx engine-version="4.2">',
      '<page/>',
      '<script thread="main">',
      'if (true) { var __AddEvent; }',
      'Object.defineProperty(globalThis, "__CreateStyleObject", { value: () => {} });',
      '</script>',
      '<script thread="background">',
      'module.exports = 42;',
      'exports.foo = 1;',
      '</script>',
      '</lynx>',
    ].join('\n'),
  );
  assert.equal(nestedForbiddenAndBtsCjs.ok, false);
  assert.deepEqual(
    nestedForbiddenAndBtsCjs.issues.map(({ line, code, thread, symbol }) => ({
      line,
      code,
      thread,
      symbol,
    })),
    [
      { line: 5, code: 'forbidden-api', thread: 'main', symbol: '__AddEvent' },
      {
        line: 6,
        code: 'forbidden-api',
        thread: 'main',
        symbol: '__CreateStyleObject',
      },
      {
        line: 9,
        code: 'undeclared-global',
        thread: 'background',
        symbol: 'module',
      },
      {
        line: 10,
        code: 'undeclared-global',
        thread: 'background',
        symbol: 'exports',
      },
    ],
  );
});

test('validates <style> blocks and inline style attributes against @lynx-js/css-defines', () => {
  const validCss = checkLynxmlSource(
    [
      '<!doctype lynx>',
      '<lynx engine-version="4.2">',
      '<style src="https://example.com/theme.css"></style>',
      '<style>',
      '/* Valid Lynx CSS with custom props, url() semicolons, !important, and @keyframes */',
      '.page {',
      '  --brand: #173f35;',
      '  display: flex;',
      '  flex-direction: column;',
      '  gap: 12px !important;',
      '  background-image: url(data:image/png;base64,abc);',
      '  pointer-events: auto;',
      '  visibility: visible;',
      '}',
      '@keyframes fade-in {',
      '  from { opacity: 0; }',
      '  50% { opacity: 0.5; }',
      '  to { opacity: 1; }',
      '}',
      '</style>',
      '<page class="page"><text style="color: #111; font-size: 14px;">ok</text></page>',
      '</lynx>',
    ].join('\n'),
  );
  assert.deepEqual(validCss, { ok: true, issues: [] });

  const invalidPropsAndAtRules = checkLynxmlSource(
    [
      '<!doctype lynx>',
      '<lynx engine-version="4.2">',
      '<style>',
      '@media (max-width: 400px) {',
      '  .card { width: 100%; }',
      '}',
      '@import "https://example.com/a.css";',
      '.summary {',
      '  lines: 2;',
      '  -webkit-line-clamp: 2;',
      '  backdrop-filter: blur(8px);',
      '  object-fit: cover;',
      '}',
      '@keyframes bad {',
      '  from { text-transform: uppercase; }',
      '}',
      '</style>',
      '<page><text style="lines: 3;">hi</text></page>',
      '</lynx>',
    ].join('\n'),
  );
  assert.equal(invalidPropsAndAtRules.ok, false);
  assert.deepEqual(
    invalidPropsAndAtRules.issues.map(({ line, column, code, message }) => ({
      line,
      column,
      code,
      message,
    })),
    [
      {
        line: 4,
        column: 1,
        code: 'style-error',
        message: 'Unsupported CSS at-rule `@media` in `<style>`.',
      },
      {
        line: 7,
        column: 1,
        code: 'style-error',
        message: 'Unsupported CSS at-rule `@import` in `<style>`.',
      },
      {
        line: 9,
        column: 3,
        code: 'style-error',
        message: 'Unknown Lynx CSS property `lines` in `<style>`.',
      },
      {
        line: 10,
        column: 3,
        code: 'style-error',
        message: 'Unknown Lynx CSS property `-webkit-line-clamp` in `<style>`.',
      },
      {
        line: 11,
        column: 3,
        code: 'style-error',
        message: 'Unknown Lynx CSS property `backdrop-filter` in `<style>`.',
      },
      {
        line: 12,
        column: 3,
        code: 'style-error',
        message: 'Unknown Lynx CSS property `object-fit` in `<style>`.',
      },
      {
        line: 15,
        column: 10,
        code: 'style-error',
        message: 'Unknown Lynx CSS property `text-transform` in `<style>`.',
      },
      {
        line: 18,
        column: 13,
        code: 'style-error',
        message:
          'Unknown Lynx CSS property `lines` in inline `style` attribute.',
      },
    ],
  );
  assert.match(invalidPropsAndAtRules.issues[2].hint ?? '', /text-maxline/);
  assert.match(invalidPropsAndAtRules.issues[3].hint ?? '', /text-maxline/);
  assert.match(invalidPropsAndAtRules.issues[5].hint ?? '', /mode/);

  const malformedCss = checkLynxmlSource(
    [
      '<!doctype lynx>',
      '<lynx engine-version="4.2">',
      '<style>',
      '.parent {',
      '  .nested { color: red; }',
      '  color: ;',
      '}',
      '</style>',
      '<page/>',
      '</lynx>',
    ].join('\n'),
  );
  assert.equal(malformedCss.ok, false);
  assert.deepEqual(
    malformedCss.issues.map(({ line, code }) => ({ line, code })),
    [
      { line: 5, code: 'style-error' },
      { line: 6, code: 'style-error' },
    ],
  );
});

test('validates <page> HTML/deprecated tags, CSS-only XML attributes, and <svg> leaf usage', () => {
  const validPage = checkLynxmlSource(
    [
      '<!doctype lynx>',
      '<lynx engine-version="4.2">',
      '<style>.icon { width: 24px; height: 24px; }</style>',
      '<page>',
      '  <scroll-view scroll-orientation="vertical">',
      '    <view>',
      '      <text text-maxline="2">Hello</text>',
      '      <image src="https://example.com/a.png" mode="aspectFill" />',
      '      <svg class="icon" content="&lt;svg viewBox=&quot;0 0 24 24&quot;&gt;&lt;circle cx=&quot;12&quot; cy=&quot;12&quot; r=&quot;10&quot;/&gt;&lt;/svg&gt;" />',
      '      <x-input placeholder="Type here" />',
      '      <x-popup position="bottom" visibility="visible" />',
      '    </view>',
      '  </scroll-view>',
      '</page>',
      '</lynx>',
    ].join('\n'),
  );
  assert.deepEqual(validPage, { ok: true, issues: [] });

  const invalidPage = checkLynxmlSource(
    [
      '<!doctype lynx>',
      '<lynx engine-version="4.2">',
      '<page display="flex">',
      '  <view visibility="hidden">',
      '    <div class="box"><text>ok</text></div>',
      '    <input placeholder="name" />',
      '    <text font-size="14px"><span class="unit"><text>.00</text></span></text>',
      '    <svg viewBox="0 0 24 24"><path d="M0 0L24 24" /><circle cx="12" cy="12" r="5" /></svg>',
      '  </view>',
      '</page>',
      '</lynx>',
    ].join('\n'),
  );
  assert.equal(invalidPage.ok, false);
  assert.deepEqual(
    invalidPage.issues.map(({ line, column, code, message }) => ({
      line,
      column,
      code,
      message,
    })),
    [
      {
        line: 3,
        column: 7,
        code: 'page-error',
        message:
          'CSS property `display` cannot be set as an XML attribute on `<page>`.',
      },
      {
        line: 4,
        column: 9,
        code: 'page-error',
        message:
          'CSS property `visibility` cannot be set as an XML attribute on `<view>`.',
      },
      {
        line: 5,
        column: 5,
        code: 'page-error',
        message: 'Element `<div>` is not supported in `.lynxml` `<page>`.',
      },
      {
        line: 6,
        column: 5,
        code: 'page-error',
        message: 'Element `<input>` is not supported in `.lynxml` `<page>`.',
      },
      {
        line: 7,
        column: 11,
        code: 'page-error',
        message:
          'CSS property `font-size` cannot be set as an XML attribute on `<text>`.',
      },
      {
        line: 7,
        column: 28,
        code: 'page-error',
        message: 'Element `<span>` is not supported in `.lynxml` `<page>`.',
      },
      {
        line: 8,
        column: 30,
        code: 'page-error',
        message:
          'Lynx `<svg>` does not support child elements such as `<path>`.',
      },
    ],
  );
  assert.match(invalidPage.issues[3].hint ?? '', /<x-input>/);
  assert.match(invalidPage.issues[6].hint ?? '', /content/);
});

test('handles CSS escapes, Unicode idents, url() tokens, keyframes/selector grammar, unclosed inline tokens, SVG text, and prototype keys', () => {
  // Valid CSS with escapes, Unicode custom props & keyframes, unquoted url() with `/*` and `\(`, custom prop blocks, and CRLF line continuation.
  const validEdgeCss = checkLynxmlSource(
    [
      '<!doctype lynx>',
      '<lynx engine-version="4.2">',
      '<style>',
      '.a\\{b {',
      '  --主题: red;',
      '  color: var(--主题);',
      '  c\\6f lor: #111;',
      '  --x: foo\\;bar;',
      '  --y: [a;b];',
      '  --z: {a:b;c:d};',
      '  background-image: url(https://img.example/a/*b.png);',
      '  mask-image: url(a\\(b.png);',
      '  content: "hello\\\r\nworld";',
      '}',
      '@keyframes 渐变 {',
      '  0%, 100% { opacity: 1; }',
      '  from, to { opacity: 0.5; }',
      '}',
      '</style>',
      '<page><constructor/></page>',
      '</lynx>',
    ].join('\n'),
  );
  assert.deepEqual(validEdgeCss, { ok: true, issues: [] });

  // Invalid selectors and invalid @keyframes must be rejected.
  const invalidSelectorsAndKeyframes = [
    '.a, { color: red; }',
    '. { color: red; }',
    '.a > { color: red; }',
    '@keyframes 123 { from { opacity: 1; } }',
    '@keyframes "" { to { opacity: 1; } }',
    '@keyframes fade { middle { opacity: 1; } }',
    '@keyframes fade { -5%, 120% { opacity: 1; } }',
    '@keyframes fade { from to { opacity: 1; } }',
    '@keyframes fade { @media print { color: red; } }',
    '.a { color: red); }',
    '.a { --x: [a; }',
  ];
  for (const snippet of invalidSelectorsAndKeyframes) {
    const res = checkLynxmlSource(
      `<!doctype lynx><lynx engine-version="4.2"><style>${snippet}</style><page/></lynx>`,
    );
    assert.equal(res.ok, false, `Expected CSS snippet to fail: ${snippet}`);
    assert.ok(
      res.issues.every((i) => i.code === 'style-error'),
      `Expected style-error for: ${snippet}`,
    );
  }

  // Unclosed inline strings, functions, and stray terminators must be rejected.
  const invalidInlineStyles = [
    '<view style="width:calc(100% - 10px; lines:2"/>',
    '<view style="font-family:&quot;missing"/>',
    '<view style="color:red}"/>',
    '<view style="opacity:1)"/>',
  ];
  for (const el of invalidInlineStyles) {
    const res = checkLynxmlSource(
      `<!doctype lynx><lynx engine-version="4.2"><page>${el}</page></lynx>`,
    );
    assert.equal(res.ok, false, `Expected inline style to fail: ${el}`);
    assert.ok(res.issues.some((i) => i.code === 'style-error'));
  }

  // Prototype-key CSS properties must return string hints (never Object.prototype methods).
  const protoCss = checkLynxmlSource(
    '<!doctype lynx><lynx engine-version="4.2"><style>.a { constructor: 1; __proto__: red; }</style><page/></lynx>',
  );
  assert.equal(protoCss.ok, false);
  assert.equal(protoCss.issues.length, 2);
  for (const issue of protoCss.issues) {
    assert.equal(typeof issue.hint, 'string');
  }

  // `<svg>logo</svg>` reports SVG leaf error directly instead of telling user to wrap in `<text>`.
  const svgInnerText = checkLynxmlSource(
    '<!doctype lynx><lynx engine-version="4.2"><page><svg>logo</svg></page></lynx>',
  );
  assert.equal(svgInnerText.ok, false);
  assert.equal(svgInnerText.issues[0].code, 'page-error');
  assert.match(svgInnerText.issues[0].hint ?? '', /content/);

  // `<frame>`, `<wrapper>`, expanded CSS-only attrs, and additional HTML tags.
  const extraPageChecks = checkLynxmlSource(
    [
      '<!doctype lynx>',
      '<lynx engine-version="4.2">',
      '<page>',
      '  <frame visibility="hidden"/>',
      '  <wrapper display="flex"/>',
      '  <view min-width="20px" row-gap="5px" border-top="1px solid red"/>',
      '  <iframe/><details/>',
      '</page>',
      '</lynx>',
    ].join('\n'),
  );
  assert.equal(extraPageChecks.ok, false);
  assert.equal(extraPageChecks.issues.length, 7);
});
