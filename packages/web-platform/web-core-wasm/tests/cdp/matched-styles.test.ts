// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The reader of the engine's `matchedStyles`, over lists as
// `src/engine/inspect.rs` describes them.

import { describe, expect, it } from '@rstest/core';
import {
  readDeclarations,
  readMatchedStyles,
} from '../../ts/shared/matched-styles.ts';

describe('readMatchedStyles', () => {
  it('reads an element without an inline style and without rules', () => {
    expect(readMatchedStyles(['0'])).toEqual({ inline: [], rules: [] });
  });

  it('reads the inline style and each rule with its place', () => {
    const fields = [
      ...['2', 'opacity', '0.5', '0', 'width', '9px', '1'],
      ...['user-agent', '', '', '1', 'view', '1', '0'],
      ...['author', '', '', '1', '.a', '1', '1', '--empty', '', '0'],
      ...['author', '0', '12', '2', '.none', '0', '.a', '1'],
      ...['1', 'content', '"3"', '1'],
    ];
    expect(readMatchedStyles(fields)).toEqual({
      inline: [
        { name: 'opacity', value: '0.5', important: false },
        { name: 'width', value: '9px', important: true },
      ],
      rules: [
        {
          origin: 'user-agent',
          sheet: undefined,
          selectors: [{ text: 'view', matches: true }],
          declarations: [],
        },
        {
          origin: 'author',
          sheet: undefined,
          selectors: [{ text: '.a', matches: true }],
          declarations: [{ name: '--empty', value: '', important: false }],
        },
        {
          origin: 'author',
          sheet: { number: 0, index: 12 },
          selectors: [
            { text: '.none', matches: false },
            { text: '.a', matches: true },
          ],
          declarations: [{ name: 'content', value: '"3"', important: true }],
        },
      ],
    });
  });
});

describe('readDeclarations', () => {
  it('reads the declarations of one rule', () => {
    expect(readDeclarations(['0'])).toEqual([]);
    expect(readDeclarations(['2', 'top', '1rpx', '0', '--a', '', '1']))
      .toEqual([
        { name: 'top', value: '1rpx', important: false },
        { name: '--a', value: '', important: true },
      ]);
  });
});
