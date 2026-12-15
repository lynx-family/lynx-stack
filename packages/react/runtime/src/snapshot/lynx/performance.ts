// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { installTimingHooks } from '../../core/performance.js';
import { pageSnapshotRoot } from '../snapshot/backgroundSnapshot.js';

export function initTimingAPI(): void {
  pageSnapshotRoot.timing!.resetTimingState();
  installTimingHooks();
}
