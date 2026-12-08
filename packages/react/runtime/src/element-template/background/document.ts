// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { BackgroundElementTemplateInstance } from './instance.js';
import type { ElementTemplateUpdateCommandStream } from '../protocol/types.js';

export class BackgroundElementTemplateRoot {
  ops: ElementTemplateUpdateCommandStream = [];

  createElement!: (type: string) => BackgroundElementTemplateInstance;
  createTextNode!: (text: string | number) => BackgroundElementTemplateInstance;

  createElementNS(_namespace: string | null, type: string): BackgroundElementTemplateInstance {
    return this.createElement(type);
  }

  takeOps(): ElementTemplateUpdateCommandStream {
    const ops = this.ops;
    this.ops = [];
    return ops;
  }
}

export const pageElementTemplateRoot: BackgroundElementTemplateRoot =
  /* @__PURE__ */ new BackgroundElementTemplateRoot();
