// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The page's filter of a text field against the engine's. The cases are
// `tests/data/field-filters.json`, which the engine's own test reads as well
// (`src/engine/tests/text_field.rs`): `kept` is what is left of `value`, and
// `page: false` marks a case that the page leaves to the engine.

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { expect, test } from '@rstest/core';

import { cutToLimit, fieldFilter } from '../../ts/field-filter.ts';

interface Case {
  pattern: string | null;
  value: string;
  kept: string;
  number?: boolean;
  page?: boolean;
  caret?: number;
  keptCaret?: number;
}

const cases = JSON.parse(
  readFileSync(
    path.join(import.meta.dirname, '../data/field-filters.json'),
    'utf8',
  ),
) as Case[];

for (const { pattern, value, kept, number, page, caret, keptCaret } of cases) {
  test(`${number === true ? 'a number, ' : ''}${pattern ?? 'no pattern'} of ${value}`, () => {
    const edited = { value, caret: caret ?? value.length };
    const answer = fieldFilter(number === true, pattern)?.(edited);
    if (page === false || kept === value) {
      expect(answer).toBeUndefined();
    } else {
      expect(answer).toEqual({ value: kept, caret: keptCaret ?? kept.length });
    }
  });
}

test('a limit cuts an insertion, never inside a surrogate pair', () => {
  expect(cutToLimit('abc', 2, 4)).toBe('ab');
  expect(cutToLimit('abc', 2, 5)).toBe('abc');
  expect(cutToLimit('abc', 6, 4)).toBe('');
  expect(cutToLimit('a\u{1f600}', 2, 4)).toBe('a');
  expect(cutToLimit('abc', 6, -1)).toBe('abc');
});
