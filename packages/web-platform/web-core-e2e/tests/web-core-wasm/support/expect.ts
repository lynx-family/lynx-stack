// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// `expect` for a spec that waits for media, a load or an answer of the engine. On a
// loaded machine the first sound of a browser can take longer than the 5 s
// Playwright waits by default.

import { expect as base } from '../../../fixtures.js';

export const expect = base.configure({ timeout: 15_000 });
