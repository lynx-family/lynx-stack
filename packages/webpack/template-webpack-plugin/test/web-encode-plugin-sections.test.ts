// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { describe, expect, test } from '@rstest/core';

import { parse } from '@lynx-js/css-serializer';

import { routeSections } from '../src/WebEncodePlugin.js';

describe('WebEncodePlugin: routes the sections of a bundle without a root', () => {
  test('the main thread rides lepusCode and the background the manifest', () => {
    const { lepusCode, manifest, customSections } = routeSections({
      'utils__main-thread': { encoding: 'JsBytecode', content: 'mts source' },
      utils: { content: 'bts source' },
    });

    expect(lepusCode).toStrictEqual({ 'utils__main-thread': 'mts source' });
    // `readScript` looks a background chunk up by path, the way a card carries
    // its own `/app-service.js`.
    expect(manifest).toStrictEqual({ '/utils': 'bts source' });
    expect(customSections).toStrictEqual({});
  });

  test('named CSS sections share the global scope in source order', () => {
    const shared = parse('.button { color: red; }').root;
    const button = parse('.button { color: blue; }').root;
    const sections = {
      'shared:CSS': { encoding: 'CSS', content: { ruleList: shared } },
      'button:CSS': { encoding: 'CSS', content: { ruleList: button } },
    } as const;
    const { styleInfo, lepusCode, manifest, customSections } = routeSections(
      sections,
    );

    expect(styleInfo).toStrictEqual({ 0: [...shared, ...button] });
    expect(lepusCode).toStrictEqual({});
    expect(manifest).toStrictEqual({});
    // Kept under its name too, for the `CustomSectionsStyleInfo` section.
    expect(customSections).toStrictEqual(sections);
  });

  test('preserves structured metadata alongside legacy main-thread and CSS sections', () => {
    const sections = {
      'main-thread': { content: 'legacy mts source' },
      background: { content: 'bts source' },
      'remote:CSS': { encoding: 'CSS' as const, content: { ruleList: [] } },
      metadata: { content: { dependencies: ['remote'] } },
    };
    expect(routeSections(sections)).toStrictEqual({
      styleInfo: { 0: [] },
      lepusCode: { 'main-thread': 'legacy mts source' },
      manifest: { '/background': 'bts source' },
      customSections: {
        'remote:CSS': sections['remote:CSS'],
        metadata: sections.metadata,
      },
    });
  });

  test('keeps an external background entry named main-thread in the manifest', () => {
    expect(routeSections({
      'main-thread': { content: 'background source' },
      'main-thread__main-thread': {
        encoding: 'JsBytecode',
        content: 'main-thread source',
      },
    }, true)).toStrictEqual({
      styleInfo: {},
      manifest: { '/main-thread': 'background source' },
      lepusCode: { 'main-thread__main-thread': 'main-thread source' },
      customSections: {},
    });
  });
});
