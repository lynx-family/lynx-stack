// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { describe, expect, test } from '@rstest/core';

import {
  assembleLynxXmlArtifact,
  formatLynxXmlValidationIssues,
  toNativeLynxXmlArtifact,
  validateLynxXmlArtifact,
} from '../src/index.js';

describe('validateLynxXmlArtifact', () => {
  test('accepts assembled declarative page artifacts compiled with StylePreset and LynxRuntime', () => {
    const authored = [
      '<!doctype lynx>',
      '<lynx engine-version="4.2">',
      '<page class="flex flex-col"><scroll-view class="flex flex-col w-full h-screen" scroll-orientation="vertical"><text id="count">0</text></scroll-view></page>',
      '<script thread="main">',
      'let count = 0;',
      'LynxRuntime.onRenderPage(() => {',
      '  const page = __GetPageElement();',
      '  const label = __QuerySelector(page, "#count", {});',
      '  const raw = __GetChildren(label)[0];',
      '  const opts = {};',
      '  function onTap() {',
      '    count += 1;',
      '    __SetAttribute(raw, "text", String(count));',
      '    LynxRuntime.flushElementTree();',
      '  }',
      '  __AddEventListener(label, "tap", onTap, opts);',
      '  LynxRuntime.onDestroy(() => __RemoveEventListener(label, "tap", onTap, opts));',
      '});',
      '</script>',
      '<style>.custom { color: #111827; }</style>',
      '</lynx>',
    ].join('\n');

    const assembled = assembleLynxXmlArtifact(authored, {
      stylePreset: 'default',
    });
    const native = toNativeLynxXmlArtifact(assembled.text);

    expect(
      validateLynxXmlArtifact(native, { disallowBackgroundScript: true }),
    ).toEqual({
      ok: true,
      issues: [],
    });
  });

  test('reports forbidden APIs and browser globals with deduplicated hints', () => {
    const invalid = [
      '<!doctype lynx>',
      '<lynx engine-version="4.2">',
      '<script thread="main">',
      'const el = document.getElementById("root");',
      'const el2 = document.querySelector("view");',
      '__AddEvent(el, "tap", "onTap");',
      '</script>',
      '</lynx>',
    ].join('\n');

    const result = validateLynxXmlArtifact(invalid);
    expect(result.ok).toBe(false);
    expect(result.issues.map(issue => issue.code)).toEqual([
      'undeclared-global',
      'undeclared-global',
      'forbidden-api',
    ]);

    const formatted = formatLynxXmlValidationIssues(result.issues);
    expect(formatted).toEqual([
      expect.stringContaining('[undeclared-global/main]'),
      expect.stringContaining('Hint: `document` is undefined in Lynx.'),
      expect.stringContaining('[undeclared-global/main]'),
      expect.stringContaining('[forbidden-api/main]'),
      expect.stringContaining('Hint:'),
    ]);
  });

  test('reports JavaScript syntax errors', () => {
    const invalid = [
      '<!doctype lynx>',
      '<lynx engine-version="4.2">',
      '<script thread="main">',
      'const broken = (;',
      '</script>',
      '</lynx>',
    ].join('\n');

    const result = validateLynxXmlArtifact(invalid);
    expect(result.ok).toBe(false);
    expect(result.issues).toEqual([
      expect.objectContaining({
        code: 'syntax-error',
        thread: 'main',
      }),
    ]);
    expect(formatLynxXmlValidationIssues(result.issues)).toEqual([
      expect.stringContaining('[syntax-error/main]'),
    ]);
  });

  test('rejects background scripts when disallowBackgroundScript is enabled', () => {
    const withBackground = [
      '<!doctype lynx>',
      '<lynx engine-version="4.2">',
      '<script thread="main">const page = __CreatePage("0", 0); void page;</script>',
      '<script thread="background">fetch("https://example.test/data");</script>',
      '</lynx>',
    ].join('\n');

    expect(validateLynxXmlArtifact(withBackground).ok).toBe(true);
    const strict = validateLynxXmlArtifact(withBackground, {
      disallowBackgroundScript: true,
    });
    expect(strict.ok).toBe(false);
    expect(strict.issues[0]?.message).toContain('main-thread-only');
  });

  test('adapts hints to GenUI declarative page + LynxRuntime contract and omits positions when requested', () => {
    const invalid = [
      '<!doctype lynx>',
      '<lynx engine-version="4.2">',
      '<script thread="main">',
      'fetch("https://example.test/data");',
      'const el = document.getElementById("root");',
      'const el2 = document.querySelector("view");',
      'React.createElement("view");',
      'processData({});',
      'toString();',
      '__AddEvent(el, "tap", "onTap");',
      'import("./extra.js");',
      '</script>',
      '</lynx>',
    ].join('\n');

    const result = validateLynxXmlArtifact(invalid);
    expect(result.ok).toBe(false);

    const formatted = formatLynxXmlValidationIssues(result.issues, {
      genuiContract: true,
      includePositions: false,
    });
    const joined = formatted.join('\n');

    expect(joined).not.toMatch(/^line \d+:\d+/mu);
    expect(joined).not.toContain('Move async requests');
    expect(joined).toContain('do not add a background script');
    expect(joined).not.toContain('fetchBundle');
    expect(joined).not.toContain('loadScript');
    expect(joined).not.toContain('__CreatePage');
    expect(joined).not.toContain('Element PAPI directly');
    expect(joined).toContain('author declarative `<page>` markup');
    expect(joined).not.toContain('Define `processData` on `globalThis`');
    expect(joined).not.toContain('[native code]');
    expect(joined).toContain('__GetPageElement()');
    expect(joined).toContain('LynxRuntime.flushElementTree()');
    expect(
      formatted.filter(line =>
        line.includes('[undeclared-global/main] `document`')
      ),
    ).toHaveLength(1);
  });
});
