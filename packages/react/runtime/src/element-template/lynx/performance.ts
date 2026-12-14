// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { initTimingAPI as initCoreTimingAPI } from '../../core/performance.js';
import { pageElementTemplateRoot } from '../background/instance.js';

function shouldTrackLegacyTiming(ownerDocument?: unknown): boolean {
  return ownerDocument === undefined || ownerDocument === pageElementTemplateRoot;
}

function shouldStartUpdatePipeline(ownerDocument?: unknown): boolean {
  return ownerDocument === pageElementTemplateRoot && pageElementTemplateRoot.patch.length > 0;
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
