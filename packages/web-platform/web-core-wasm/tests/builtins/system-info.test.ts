// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// `web-core-wasm:system-info`: the runtime constants every realm's `SystemInfo`
// starts from, and what a screen adds to them. Which screen a realm passes is
// the host's.

import { describe, expect, it } from '@rstest/core';
import { createSystemInfo } from '../../ts/builtins/system-info.ts';

describe('createSystemInfo', () => {
  it('answers the two runtime constants without a screen', () => {
    expect(createSystemInfo()).toEqual({
      platform: 'web',
      lynxSdkVersion: '4.1.0',
    });
  });

  it('answers a frozen object, a new one per call', () => {
    const first = createSystemInfo();
    expect(Object.isFrozen(first)).toBe(true);
    expect(createSystemInfo()).not.toBe(first);
  });

  it('adds the screen\'s members to the constants', () => {
    const screen = { pixelRatio: 2, pixelWidth: 750, pixelHeight: 1334 };
    const info = createSystemInfo(screen);
    expect(info).toEqual({
      platform: 'web',
      lynxSdkVersion: '4.1.0',
      pixelRatio: 2,
      pixelWidth: 750,
      pixelHeight: 1334,
    });
    expect(Object.isFrozen(info)).toBe(true);
    // The screen object is copied, not frozen or kept.
    expect(Object.isFrozen(screen)).toBe(false);
  });
});
