// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { Fragment, options } from 'preact';
import type { VNode } from 'preact';
import { COMMIT, COMPONENT, PARENT_DOM } from '../../../../src/shared/render-constants.js';
import { __root } from '../../../../src/element-template/runtime/page/root-instance.js';

export function commitPage(): void {
  options[COMMIT]?.({ type: Fragment, [COMPONENT]: { [PARENT_DOM]: __root } } as VNode, []);
}
