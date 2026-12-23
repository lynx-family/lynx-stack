// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { __root } from '../../src/root';
import { SnapshotOperation } from '../../src/snapshot/lifecycle/patch/snapshotPatch';
import { snapshotManager } from '../../src/snapshot/snapshot/definition';
import { globalEnvManager } from './utils/envManager';
import { elementTree } from './utils/nativeMethod';

beforeEach(() => {
  globalEnvManager.resetEnv();
  elementTree.clear();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('root snapshot page attribute updater without importing Page', () => {
  it('registers root.update[0] statically so MTS can apply <page> patches from background-only renders', () => {
    const rootDef = snapshotManager.values.get('root');
    expect(rootDef?.update?.[0]).toBeTypeOf('function');

    // Empty main-thread first screen (e.g., <background-only><page ... /></background-only>)
    // where Page is never imported or evaluated on the main thread.
    globalEnvManager.switchToMainThread();
    __root.__jsx = null;
    renderPage();

    // Simulate BTS sending a SetAttributes patch for __root (id: -1) produced by <page />.
    const hydrationPatch = {
      data: JSON.stringify({
        patchList: [
          {
            id: 1,
            snapshotPatch: [
              SnapshotOperation.SetAttributes,
              -1,
              [
                {
                  id: 'bg-page',
                  class: 'bg-class',
                  'data-source': 'background-only',
                  __spread: true,
                },
              ],
            ],
          },
        ],
      }),
      patchOptions: {
        isHydration: true,
        reloadVersion: 0,
      },
    };

    expect(() => globalThis.rLynxChange(hydrationPatch)).not.toThrow();
    expect(__root.__element_root).toMatchInlineSnapshot(`
      <page
        class="bg-class"
        cssId="default-entry-from-native:0"
        dataset={
          {
            "source": "background-only",
          }
        }
        id="bg-page"
      />
    `);

    // Subsequent attribute update / removal on __root also works.
    const updatePatch = {
      data: JSON.stringify({
        patchList: [
          {
            id: 2,
            snapshotPatch: [
              SnapshotOperation.SetAttributes,
              -1,
              [
                {
                  id: 'bg-page-2',
                  class: undefined,
                  'data-source': 'updated',
                  __spread: true,
                },
              ],
            ],
          },
        ],
      }),
      patchOptions: {
        reloadVersion: 0,
      },
    };

    expect(() => globalThis.rLynxChange(updatePatch)).not.toThrow();
    expect(__root.__element_root).toMatchInlineSnapshot(`
      <page
        class=""
        cssId="default-entry-from-native:0"
        dataset={
          {
            "source": "updated",
          }
        }
        id="bg-page-2"
      />
    `);
  });
});
