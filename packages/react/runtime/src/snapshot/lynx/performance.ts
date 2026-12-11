// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { initTimingAPI as initCoreTimingAPI } from '../../core/performance.js';
import type { BackgroundSnapshotRoot } from '../snapshot/backgroundSnapshot.js';

function shouldStartUpdatePipeline(ownerDocument?: unknown): boolean {
  const root = ownerDocument as BackgroundSnapshotRoot | undefined;
  return Boolean(root?.patch && root.timing);
}

function shouldTrackLegacyTiming(ownerDocument?: unknown): boolean {
  if (!ownerDocument) {
    return true;
  }
  return Boolean((ownerDocument as BackgroundSnapshotRoot).timing);
}

function initTimingAPI(): void {
  initCoreTimingAPI({
    shouldStartUpdatePipeline,
    shouldTrackLegacyTiming,
  });
}

/**
 * @internal
 */
export { initTimingAPI };
