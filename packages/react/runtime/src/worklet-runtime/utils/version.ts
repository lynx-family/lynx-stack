// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { getSystemInfo } from '@lynx-js/lynx-runtime/mts';

import { isVersionGt } from '../../shared/version.js';

export function isSdkVersionGt(major: number, minor: number): boolean {
  return isVersionGt(getSystemInfo().lynxSdkVersion, major, minor);
}

export function isRunOnBackgroundEnabled(): boolean {
  return isSdkVersionGt(2, 15);
}
