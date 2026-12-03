// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { Component, options, render } from 'preact';
import { expect, it, vi } from 'vitest';
import { initProfileHook } from '../../../src/snapshot/debug/profileHooks';
import {
  hydrateBackgroundSnapshotRoot,
  removeCommitHookForTesting,
  replaceCommitHook,
} from '../../../src/snapshot/lifecycle/patch/commit';
import {
  backgroundSnapshotDocument,
  createBackgroundSnapshotRoot,
} from '../../../src/snapshot/snapshot/backgroundSnapshot';
import { globalEnvManager } from '../utils/envManager';
import { waitSchedule } from '../utils/nativeMethod';

it('measures the rendered root patch while the page is hydrated or still waiting', async () => {
  globalEnvManager.resetEnv();
  globalEnvManager.switchToBackground();
  const previous = { ...options };
  const previousSetState = Component.prototype.setState;
  replaceCommitHook();
  initProfileHook();
  let counter;
  class Counter extends Component {
    state = { count: 0 };
    render() {
      counter = this;
      return <view id={String(this.state.count)} />;
    }
  }
  const root = createBackgroundSnapshotRoot(vi.fn());
  try {
    render(<Counter />, root);
    hydrateBackgroundSnapshotRoot(root, { id: -100, type: 'root' });
    let count = 0;
    const markers = () =>
      lynx.performance.profileMark.mock.calls.filter(([name, options]) =>
        name === 'ReactLynx::diffFinishNoPatch' && options.args.componentName === 'Counter'
      );
    for (const pageReady of [true, false]) {
      backgroundSnapshotDocument.pending.patch = pageReady ? [] : undefined;
      lynx.performance.profileMark.mockClear();
      counter.setState({ count: ++count });
      await waitSchedule();
      expect(markers()).toEqual([]);
      lynx.performance.profileMark.mockClear();
      counter.forceUpdate();
      await waitSchedule();
      expect(markers().length).toBeGreaterThan(0);
    }
  } finally {
    render(null, root);
    removeCommitHookForTesting();
    for (const key of Object.keys(options)) delete options[key];
    Object.assign(options, previous);
    Component.prototype.setState = previousSetState;
    globalEnvManager.resetEnv();
  }
});
