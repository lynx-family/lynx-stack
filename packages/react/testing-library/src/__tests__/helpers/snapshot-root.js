// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { cloneElement, render as preactRender } from 'preact';
import { act } from 'preact/test-utils';
import { within } from '@testing-library/dom';
import { withWorkletRoot, WorkletRootScope } from '@lynx-js/react/worklet-runtime/bindings';

import { hydrateBackgroundSnapshotRoot } from '../../../../runtime/lib/snapshot/lifecycle/patch/commit.js';
import { updateSnapshotRoot } from '../../../../runtime/lib/snapshot/lifecycle/patch/updateMainThread.js';
import { destroyBackgroundSnapshotRoot } from '../../../../runtime/lib/snapshot/lifecycle/root.js';
import { destroyMainThreadSnapshotRoot } from '../../../../runtime/lib/snapshot/lifecycle/mainThreadRoot.js';
import { render as renderMainThread } from '../../../../runtime/lib/snapshot/renderToOpcodes/index.js';
import { createBackgroundSnapshotRoot } from '../../../../runtime/lib/snapshot/snapshot/backgroundSnapshot.js';
import { SnapshotInstance } from '../../../../runtime/lib/snapshot/snapshot/snapshot.js';

/** Test-only native host adapter. Creating a root does not deliver its first screen. */
export function renderSnapshotRoot(ui, container, { ordered = false, deferCommits = false } = {}) {
  const scope = new WorkletRootScope();
  lynxTestingEnv.switchToMainThread();
  const mainRoot = new SnapshotInstance('root');
  mainRoot.__elements = [container];
  mainRoot.__element_root = container;
  act(() => withWorkletRoot(scope, () => renderMainThread(cloneElement(ui), undefined, mainRoot)));
  const frame = JSON.parse(JSON.stringify(mainRoot));

  lynxTestingEnv.switchToBackgroundThread();
  const commits = [];
  function apply({ patchList, patchOptions, onApplied }) {
    lynxTestingEnv.switchToMainThread();
    updateSnapshotRoot(
      { data: JSON.stringify(patchList), patchOptions },
      0,
      scope,
    );
    lynxTestingEnv.switchToBackgroundThread();
    if (!ordered) onApplied();
  }
  const backgroundRoot = createBackgroundSnapshotRoot((patchList, patchOptions, onApplied) => {
    const commit = { patchList, patchOptions, onApplied };
    if (deferCommits) commits.push(commit);
    else apply(commit);
  }, ordered ? 'ordered' : 'native');
  act(() => preactRender(cloneElement(ui), backgroundRoot));

  return {
    ...within(container),
    container,
    hydrate: () => act(() => hydrateBackgroundSnapshotRoot(backgroundRoot, frame)),
    flush: () =>
      act(() => {
        while (commits.length) apply(commits.shift());
      }),
    unmount: () => {
      lynxTestingEnv.switchToBackgroundThread();
      // Commit Portal removals before retiring the document's patch buffer.
      act(() => preactRender(null, backgroundRoot));
      lynxTestingEnv.switchToMainThread();
      destroyMainThreadSnapshotRoot(mainRoot, scope);
      lynxTestingEnv.switchToBackgroundThread();
      act(() => destroyBackgroundSnapshotRoot(backgroundRoot));
    },
  };
}
