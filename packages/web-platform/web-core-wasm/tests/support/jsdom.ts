// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The globals of a page for a test that runs in Node, from jsdom. A test imports
// this module before any module that reads them. It has those the tests need and
// no others: jsdom lays nothing out, has no Worker and no constructable style
// sheets, so what needs one of these is a Playwright spec
// (`web-core-e2e/tests/web-core-wasm/`).

import { JSDOM } from 'jsdom';

const { window } = new JSDOM(undefined, { url: 'http://localhost/' });

/** The window itself, for its events: jsdom dispatches none of Node's. */
export const page = window;

Object.assign(globalThis, {
  document: window.document,
  customElements: window.customElements,
  CustomEvent: window.CustomEvent,
  HTMLElement: window.HTMLElement,
  HTMLInputElement: window.HTMLInputElement,
  Image: window['Image'],
});
