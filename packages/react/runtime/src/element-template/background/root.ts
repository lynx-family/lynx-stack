// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { BackgroundElementTemplateInstance } from './instance.js';
import type { ElementTemplateUpdateCommandStream } from '../protocol/types.js';

// Kept in a side-effect-free module separate from `instance.ts` so the shared
// Element Template entrypoint can tree-shake background instance classes out of
// `main-thread.js` when commit/profile/timing modules read `pageElementTemplateRoot`.
export class BackgroundElementTemplateRoot {
  patch: ElementTemplateUpdateCommandStream = [];

  createElement!: (type: string) => BackgroundElementTemplateInstance;
  createTextNode!: (text: string | number) => BackgroundElementTemplateInstance;

  createElementNS(_namespace: string | null, type: string): BackgroundElementTemplateInstance {
    return this.createElement(type);
  }

  takePatch(): ElementTemplateUpdateCommandStream {
    const patch = this.patch;
    this.patch = [];
    return patch;
  }
}

export const pageElementTemplateRoot: BackgroundElementTemplateRoot =
  /* @__PURE__ */ new BackgroundElementTemplateRoot();
