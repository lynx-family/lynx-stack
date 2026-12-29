// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The Worker that runs the cards' background scripts: web-core's own, on
// `@lynx-js/lynx-core`. `ts/runtime/background-worker.ts` starts it,
// `ts/runtime/background-thread.ts` starts a card in it, and
// `ts/engine-worker/background-thread.ts` speaks web-core's messages with the
// card. What the page itself has to tell it is heard by `end-card.ts`, which has
// to come first.

import './end-card.ts';
import '@lynx-js/web-core/background';
