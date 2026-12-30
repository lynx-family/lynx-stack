// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The names a picture loader (`ts/runtime/picture-loader.ts`) asks the view's
// `resolveResource` for, and which sources it lets be shown.
//
// jsdom loads no picture, so nothing here has loaded. The requests, what is told of
// them and what is drawn are in `web-core-e2e/tests/web-core-wasm/picture.spec.ts`.

import '../support/jsdom.ts';

import { beforeEach, expect, test } from '@rstest/core';

import type { PictureRequest } from '../../ts/ops.ts';
import { PictureLoader } from '../../ts/runtime/picture-loader.ts';

const REQUEST: PictureRequest = {
  markup: null,
  crossorigin: null,
  referrerpolicy: null,
};

let resolved: string[];
let loader: PictureLoader;

beforeEach(() => {
  resolved = [];
  loader = new PictureLoader(
    (source) => {
      resolved.push(source);
      return source.replace(/^app:/, '/pictures/');
    },
    (event) => {
      throw new Error(`nothing loads, but ${event.kind} was told`);
    },
  );
});

/** The `src` of a new element that shows `source`. */
function shown(source: string): string | null {
  const element = document.createElement('img');
  loader.show(element, source);
  return element.getAttribute('src');
}

test('a name is resolved once, as the card wrote it, however many elements show it', () => {
  loader.load('app:a.svg', REQUEST);
  loader.load('app:b.svg', REQUEST);
  expect([shown('app:a.svg'), shown('app:a.svg'), shown('app:b.svg')])
    .toEqual(['/pictures/a.svg', '/pictures/a.svg', '/pictures/b.svg']);
  expect(resolved).toEqual(['app:a.svg', 'app:b.svg']);
});

test('the name of inline markup is not resolved, and its text is what is shown', () => {
  const markup =
    '<svg xmlns="http://www.w3.org/2000/svg"\n><!-- 50% #é --></svg>';
  loader.load('svg-content:a', { ...REQUEST, markup });
  const [type, ...text] = shown('svg-content:a')!.split(',');
  expect(type).toBe('data:image/svg+xml;charset=utf-8');
  expect(decodeURIComponent(text.join(','))).toBe(markup);
  expect(resolved).toEqual([]);
});

test('a source is not shown before it is loaded, nor once it is forgotten', () => {
  const refused = 'picture app:a.svg is shown before it is loaded';
  expect(() => shown('app:a.svg')).toThrow(refused);
  loader.load('app:a.svg', REQUEST);
  loader.forget('app:a.svg');
  expect(() => shown('app:a.svg')).toThrow(refused);
  loader.load('app:a.svg', REQUEST);
  expect(shown('app:a.svg')).toBe('/pictures/a.svg');
});
