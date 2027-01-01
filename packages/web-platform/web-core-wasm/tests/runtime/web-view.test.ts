// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The attributes and the UI methods of a web view (`ts/runtime/web-view.ts`). What
// its pages load and post is in `web-core-e2e/tests/web-core-wasm/web-view.spec.ts`,
// because the `<iframe>` of jsdom runs no page.

import '../support/jsdom.ts';

import { expect, test } from '@rstest/core';

import { WebView } from '../../ts/runtime/web-view.ts';

function open() {
  const frame = document.createElement('iframe');
  return { frame, view: new WebView(frame, () => {}) };
}

test('src and html are attributes of the frame, and no other parameter is', () => {
  const { frame, view } = open();
  view.parameterChanged('src', 'http://localhost/a.html');
  view.parameterChanged('html', '<p>');
  view.parameterChanged('class', 'x');
  expect(frame.getAttributeNames()).toEqual(['src', 'srcdoc']);
  expect(frame.getAttribute('srcdoc')).toBe('<p>');
  view.parameterChanged('src', null);
  expect(frame.getAttributeNames()).toEqual(['srcdoc']);
});

test('reload is the one UI method', () => {
  expect(Object.keys(open().view.methods)).toEqual(['reload']);
});
