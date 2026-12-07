// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { afterEach, expect, it } from 'vitest';

import renderToString from '../../../src/snapshot/renderToOpcodes';
import { SnapshotInstance } from '../../../src/snapshot/snapshot/snapshot';
import { globalEnvManager } from '../utils/envManager';

afterEach(() => globalEnvManager.resetEnv());

it('keeps background patch and commit profiling out of main-thread component rendering', () => {
  globalEnvManager.switchToMainThread();
  function MainThreadComponent() {
    return <view />;
  }
  lynx.performance.profileMark.mockClear();
  renderToString(<MainThreadComponent />, null, new SnapshotInstance('root'));
  expect(lynx.performance.profileStart).toHaveBeenCalledWith('ReactLynx::render::MainThreadComponent');
  expect(lynx.performance.profileStart.mock.calls.some(([name]) => name === 'ReactLynx::commit')).toBe(false);
  expect(lynx.performance.profileMark.mock.calls.some(([name]) => name === 'ReactLynx::diffFinishNoPatch')).toBe(false);
});
