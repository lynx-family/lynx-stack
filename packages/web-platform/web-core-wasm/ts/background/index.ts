// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The Worker that runs the cards' background scripts: web-core's own, on
// `@lynx-js/lynx-core`. `ts/runtime/background-worker.ts` starts it and
// `ts/runtime/background-thread.ts` speaks its messages.

import '@lynx-js/web-core/background';
