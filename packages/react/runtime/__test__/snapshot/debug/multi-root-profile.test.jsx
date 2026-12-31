// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { Component, options, render } from 'preact';
import { expect, it, vi } from 'vitest';
import { removeCommitHookForTesting, replaceCommitHook } from '../../../src/snapshot/lifecycle/patch/commit';
import {
  createBackgroundSnapshotRoot,
  hydrateBackgroundSnapshotRoot,
  pageSnapshotRoot,
} from '../../../src/snapshot/lifecycle/root';
import renderToString from '../../../src/snapshot/renderToOpcodes';
import { SnapshotInstance } from '../../../src/snapshot/snapshot/snapshot';
import { globalEnvManager } from '../utils/envManager';
import { waitSchedule } from '../utils/nativeMethod';

it('measures the rendered root patch while the page is hydrated or still waiting', async () => {
  globalEnvManager.resetEnv();
  globalEnvManager.switchToBackground();
  const previous = { ...options };
  const previousSetState = Component.prototype.setState;
  replaceCommitHook();
  let counter;
  class Counter extends Component {
    state = { count: 0 };
    render() {
      counter = this;
      return <view id={String(this.state.count)} />;
    }
  }
  const dispatchPatch = vi.fn();
  const root = createBackgroundSnapshotRoot({ dispatchPatch });
  try {
    render(<Counter />, root);
    hydrateBackgroundSnapshotRoot(root, { id: -100, type: 'root' });
    expect(dispatchPatch.mock.calls[0][0].patchOptions).not.toHaveProperty('flowIds');
    let count = 0;
    const markers = () =>
      lynx.performance.profileMark.mock.calls.filter(([name, opts]) =>
        name === 'ReactLynx::diffFinishNoPatch' && opts.args.componentName === 'Counter'
      );
    for (const pageReady of [true, false]) {
      globalEnvManager.switchToMainThread();
      function MainThreadComponent() {
        return <view />;
      }
      lynx.performance.profileStart.mockClear();
      lynx.performance.profileEnd.mockClear();
      renderToString(<MainThreadComponent />, null, new SnapshotInstance('root'));
      expect(lynx.performance.profileStart).toHaveBeenCalledWith('ReactLynx::render::MainThreadComponent');
      expect(lynx.performance.profileStart.mock.calls.some(([name]) => name === 'ReactLynx::commit')).toBe(false);
      globalEnvManager.switchToBackground();
      pageSnapshotRoot.patch = pageReady ? [] : undefined;
      lynx.performance.profileMark.mockClear();
      dispatchPatch.mockClear();
      counter.setState({ count: ++count });
      await waitSchedule();
      expect(markers()).toEqual([]);
      expect(dispatchPatch).toHaveBeenCalledTimes(1);
      expect(dispatchPatch.mock.calls[0][0].patchOptions.flowIds).toHaveLength(1);
      expect(root.ownerDocument.flowIds).toBeUndefined();
      lynx.performance.profileMark.mockClear();
      counter.forceUpdate();
      await waitSchedule();
      expect(markers().length).toBeGreaterThan(0);
      expect(dispatchPatch.mock.calls[1][0].patchOptions).not.toHaveProperty('flowIds');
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

it('keeps flow IDs with the updating root when another root commits during render', async () => {
  globalEnvManager.resetEnv();
  globalEnvManager.switchToBackground();
  replaceCommitHook();
  const sendA = vi.fn();
  const sendB = vi.fn();
  const a = createBackgroundSnapshotRoot({ dispatchPatch: sendA });
  const b = createBackgroundSnapshotRoot({ dispatchPatch: sendB });
  let counter;
  class Counter extends Component {
    state = { count: 0 };
    render() {
      counter = this;
      if (this.state.count === 1) render(<view id='nested' />, b);
      return <view id={String(this.state.count)} />;
    }
  }

  try {
    render(<Counter />, a);
    render(<view id='initial' />, b);
    hydrateBackgroundSnapshotRoot(a, { id: -100, type: 'root' });
    hydrateBackgroundSnapshotRoot(b, { id: -101, type: 'root' });
    sendA.mockClear();
    sendB.mockClear();

    counter.setState({ count: 1 });
    await waitSchedule();

    expect(sendB).toHaveBeenCalledBefore(sendA);
    expect(sendB.mock.calls[0][0].patchOptions).not.toHaveProperty('flowIds');
    expect(sendA.mock.calls[0][0].patchOptions.flowIds).toHaveLength(1);
  } finally {
    render(null, a);
    render(null, b);
    removeCommitHookForTesting();
    globalEnvManager.resetEnv();
  }
});
