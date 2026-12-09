// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { bindPage } from '@lynx-js/lynx-runtime/bts';
import { getSystemInfo as getMtsSystemInfo } from '@lynx-js/lynx-runtime/mts';

import { isVersionGt } from '../shared/version.js';

export function isSdkVersionGt(major: number, minor: number): boolean {
  const systemInfo = __LEPUS__ ? getMtsSystemInfo() : bindPage().getSystemInfo();
  return isVersionGt(systemInfo.lynxSdkVersion, major, minor);
}
