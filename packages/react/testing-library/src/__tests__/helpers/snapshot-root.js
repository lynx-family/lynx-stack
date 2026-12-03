// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { cloneElement, render as preactRender } from 'preact';
import { act } from 'preact/test-utils';
import { within } from '@testing-library/dom';

import { hydrateBackgroundSnapshotRoot } from '../../../../runtime/lib/snapshot/lifecycle/patch/commit.js';
import { updateMainThread } from '../../../../runtime/lib/snapshot/lifecycle/patch/updateMainThread.js';
import { render as renderMainThread } from '../../../../runtime/lib/snapshot/renderToOpcodes/index.js';
import { createBackgroundSnapshotRoot } from '../../../../runtime/lib/snapshot/snapshot/backgroundSnapshot.js';
import { SnapshotInstance } from '../../../../runtime/lib/snapshot/snapshot/snapshot.js';

/** Test-only native host adapter. Creating a root does not deliver its first screen. */
export function renderSnapshotRoot(ui, container) {
  lynxTestingEnv.switchToMainThread();
  const mainRoot = new SnapshotInstance('root');
  mainRoot.__elements = [container];
  mainRoot.__element_root = container;
  act(() => renderMainThread(cloneElement(ui), undefined, mainRoot));
  const frame = JSON.parse(JSON.stringify(mainRoot));

  lynxTestingEnv.switchToBackgroundThread();
  const backgroundRoot = createBackgroundSnapshotRoot((patchList, patchOptions, onApplied) => {
    lynxTestingEnv.switchToMainThread();
    updateMainThread({ data: JSON.stringify(patchList), patchOptions });
    lynxTestingEnv.switchToBackgroundThread();
    onApplied();
  });
  act(() => preactRender(cloneElement(ui), backgroundRoot));

  return {
    ...within(container),
    container,
    hydrate: () => act(() => hydrateBackgroundSnapshotRoot(backgroundRoot, frame)),
    unmount: () => act(() => preactRender(null, backgroundRoot)),
  };
}
