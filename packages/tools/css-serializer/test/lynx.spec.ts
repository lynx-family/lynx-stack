/*
// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
*/

import { test, expect } from 'vitest';

import { parse } from '../src/index.js';
import { readCode } from './utils.js';
import { removeFunctionWhiteSpace } from '../src/plugins/index';

test('clip-path', () => {
  expect(
    parse(readCode('clip-path'), { plugins: [removeFunctionWhiteSpace()] })
      .root,
  ).toMatchSnapshot();
});

test('font-face', () => {
  expect(parse(readCode('font-face')).root).toMatchSnapshot();
});

test('font-face-base64', () => {
  expect(parse(readCode('font-face-base64')).root).toMatchSnapshot();
});

test('keyframes', () => {
  expect(parse(readCode('keyframes')).root).toMatchSnapshot();
});

test('import', () => {
  expect(parse(readCode('import')).root).toMatchSnapshot();
});

test('rules', () => {
  expect(parse(readCode('rules')).root).toMatchSnapshot();
});

test('attribute', () => {
  expect(parse(readCode('attribute')).root).toMatchSnapshot();
});

test('color', () => {
  expect(
    parse(readCode('color'), { plugins: [removeFunctionWhiteSpace()] }).root,
  ).toMatchSnapshot();
});

test('comment', () => {
  expect(parse(readCode('comment')).root).toMatchSnapshot();
});

test('dimension', () => {
  expect(parse(readCode('dimension')).root).toMatchSnapshot();
});

test('important', () => {
  expect(
    parse(readCode('important'), {
      filename: 'pages/view/index.css',
      projectRoot: '/user/test/project1',
    }).root,
  ).toMatchSnapshot();
});

test('break-rule', () => {
  expect(parse(readCode('break-rule')).root).toMatchSnapshot();
});

test('url-contain-identifier', () => {
  expect(parse(readCode('url-contain-identifier')).root).toMatchSnapshot();
});

test('function', () => {
  expect(parse(readCode('function')).root).toMatchSnapshot();
});

test('css-variable', () => {
  const { root, errors } = parse(readCode('css-variable'));
  expect(errors).toEqual([]);
  expect(root).toMatchSnapshot();
});

test.each([
  {
    value: 'var(--layout-gap, var(--dbd-space-m))',
    fallback: 'var(--dbd-space-m)',
    defaultValue: '',
    nestedDefaults: { '--dbd-space-m': '' },
  },
  {
    value: 'var(--layout-gap, var(--dbd-space-m, 16px))',
    fallback: 'var(--dbd-space-m,16px)',
    defaultValue: 'var(--dbd-space-m,16px)',
    nestedDefaults: { '--dbd-space-m': '16px' },
  },
  {
    value: 'var(--layout-gap, var(--dbd-space-m, var(--space, 16px)))',
    fallback: 'var(--dbd-space-m,var(--space,16px))',
    defaultValue: 'var(--dbd-space-m,var(--space,16px))',
    nestedDefaults: { '--dbd-space-m': 'var(--space,16px)', '--space': '16px' },
  },
  {
    value: 'var(--layout-gap, calc(var(--dbd-space-m, 16px) * 2))',
    fallback: 'calc(var(--dbd-space-m,16px)*2)',
    defaultValue: 'calc(var(--dbd-space-m,16px)*2)',
    nestedDefaults: { '--dbd-space-m': '16px' },
  },
])('preserves nested var fallback: $value', ({
  value,
  fallback,
  defaultValue,
  nestedDefaults,
}) => {
  const { root, errors } = parse(`.Stack { gap: ${value} !important; }`);

  expect(errors).toEqual([]);
  expect(root).toMatchObject([{
    type: 'StyleRule',
    style: [{
      name: 'gap',
      type: 'css_var',
      value: '{{--layout-gap}} !important',
      defaultValue,
      defaultValueMap: {
        '--layout-gap': fallback,
        ...nestedDefaults,
      },
    }],
  }]);
});

test('slash-selector', () => {
  expect(parse(readCode('slash-selector')).root).toMatchSnapshot();
});

test('aspect-ratio', () => {
  expect(parse(readCode('aspect-ratio')).root).toMatchSnapshot();
});

test('no-space-within-name-value', () => {
  expect(parse(readCode('no-space-within-name-value')).root).toMatchSnapshot();
});

test('single-at-rule', () => {
  expect(parse(readCode('single-at-rule'))).toMatchSnapshot();
});

test('css-variable-with-shorthand-properties', () => {
  expect(parse(readCode('css-variable-with-shorthand-properties')))
    .toMatchSnapshot();
});

test('set-string-mark', () => {
  expect(
    parse(readCode('string-value'), {
      plugins: [],
    }),
  ).toMatchSnapshot();
});

test('media', () => {
  expect(parse(readCode('media')).root).toMatchSnapshot();
});

test('supports', () => {
  expect(parse(readCode('supports')).root).toMatchSnapshot();
});

test('layer', () => {
  expect(parse(readCode('layer')).root).toMatchSnapshot();
});

test('nested-at-rules', () => {
  expect(parse(readCode('nested-at-rules')).root).toMatchSnapshot();
});
