// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { Component, render } from 'preact';
import { afterEach, expect, it } from 'vitest';

import renderToString from '../../../src/snapshot/renderToOpcodes';
import { createPortal } from '../../../src/snapshot/lynx/portals';
import { replaceCommitHook } from '../../../src/snapshot/lifecycle/patch/commit';
import { BackgroundSnapshotRoot, pageSnapshotRoot } from '../../../src/snapshot/snapshot/backgroundSnapshot';
import { SnapshotInstance } from '../../../src/snapshot/snapshot/snapshot';
import { globalEnvManager } from '../utils/envManager';

afterEach(() => globalEnvManager.resetEnv());

it('skips patch profiling when a Preact host has no owner document', () => {
  globalEnvManager.switchToBackground();
  function Hostless() {
    return null;
  }
  lynx.performance.profileMark.mockClear();
  render(<Hostless />, { nodeType: 1 });
  expect(lynx.performance.profileMark.mock.calls.some(([name]) => name === 'ReactLynx::diffFinishNoPatch')).toBe(false);
});

it('profiles an empty nested Portal commit but counts changes flushed by the Portal', () => {
  globalEnvManager.switchToBackground();
  replaceCommitHook();
  const container = pageSnapshotRoot.createElement('root');
  pageSnapshotRoot.patch = [];
  const target = { _nodeSelectToken: { type: 0, identifier: '#target' } };
  function Parent({ label }) {
    return createPortal(<text>{label}</text>, target);
  }
  function noPatchComponents(label) {
    lynx.performance.profileMark.mockClear();
    render(<Parent label={label} />, container);
    return lynx.performance.profileMark.mock.calls
      .filter(([name]) => name === 'ReactLynx::diffFinishNoPatch')
      .map(([, opts]) => opts.args.componentName);
  }
  noPatchComponents('first');
  expect(noPatchComponents('first')).toEqual(expect.arrayContaining(['Parent', 'Portal']));
  expect(noPatchComponents('second')).not.toContain('Parent');
});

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

it('tracks diffFinishNoPatch against each component root patch independently of pageSnapshotRoot', () => {
  globalEnvManager.resetEnv();
  globalEnvManager.switchToBackground();

  const independentRoot = new BackgroundSnapshotRoot();
  const container = independentRoot.createElement('root');
  independentRoot.patch = [];

  class Counter extends Component {
    render() {
      return <view id={String(this.props.count)} />;
    }
  }

  const markers = () =>
    lynx.performance.profileMark.mock.calls.filter(([name, opts]) =>
      name === 'ReactLynx::diffFinishNoPatch' && opts.args.componentName === 'Counter'
    );

  // Page is not hydrated (`patch === undefined`), independent root IS hydrated (`patch = []`).
  pageSnapshotRoot.patch = undefined;
  lynx.performance.profileMark.mockClear();
  render(<Counter count={0} />, container);
  expect(markers()).toEqual([]);

  // Same props -> no patch on independentRoot -> emits diffFinishNoPatch even while pageSnapshotRoot.patch is undefined.
  lynx.performance.profileMark.mockClear();
  render(<Counter count={0} />, container);
  expect(markers().length).toBeGreaterThan(0);

  // Page IS hydrated (`patch = []`), independent root updates -> emits patch on independentRoot, must NOT mark NoPatch.
  pageSnapshotRoot.patch = [];
  lynx.performance.profileMark.mockClear();
  render(<Counter count={1} />, container);
  expect(markers()).toEqual([]);
});
