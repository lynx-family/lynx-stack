// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The page's clock and animation frames, in place of the realm's own.
//
// The realm is a frame's window (`ts/runtime/engine-realm.ts`), whose time
// origin is the moment the frame was made. The engine's clock is the one the
// browser runs the page's animations on, and a frame's timestamp must be on the
// clock a card reads, so `performance`, `requestAnimationFrame` and
// `cancelAnimationFrame` are the page's everywhere in the realm, the card's
// code included. The program imports this module first, before any other
// reads them.
//
// The three belong to the page's window, so they are bound to it. A callback
// is still the realm's function, and the browser runs none of a frame that is
// gone.

const page = globalThis.parent;

Object.assign(globalThis, {
  performance: page.performance,
  requestAnimationFrame: page.requestAnimationFrame.bind(page),
  cancelAnimationFrame: page.cancelAnimationFrame.bind(page),
});

export {};
