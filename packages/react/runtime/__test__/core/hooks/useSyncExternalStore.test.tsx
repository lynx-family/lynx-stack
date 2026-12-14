// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { render } from 'preact';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { useSyncExternalStore as useMainThreadSyncExternalStore } from '../../../src/core/hooks/mainThread.js';
import { useSyncExternalStore } from '../../../src/core/hooks/react.js';
import { __root } from '../../../src/root.js';
import { replaceCommitHook } from '../../../src/snapshot/lifecycle/patch/commit.js';
import { globalEnvManager } from '../../snapshot/utils/envManager.js';
import { elementTree } from '../../snapshot/utils/nativeMethod.js';

beforeAll(() => {
  replaceCommitHook();
});

beforeEach(() => {
  globalEnvManager.resetEnv();
});

afterEach(() => {
  elementTree.clear();
  vi.restoreAllMocks();
});

describe('useSyncExternalStore', () => {
  it('reads getSnapshot instead of getServerSnapshot on the main thread', () => {
    let state = 'initial';
    const subscribe = vi.fn(() => () => {});
    const getSnapshot = vi.fn(() => state);
    const getServerSnapshot = vi.fn(() => 'initial');

    state = 'updated';

    function App() {
      const value = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
      const mainThreadValue = useMainThreadSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
      return <text>{value}-{mainThreadValue}</text>;
    }

    globalEnvManager.switchToMainThread();
    __root.__jsx = <App />;
    renderPage();

    expect(__root.__element_root).toMatchInlineSnapshot(`
      <page
        cssId="default-entry-from-native:0"
      >
        <text>
          <wrapper>
            <raw-text
              text="updated"
            />
          </wrapper>
          <raw-text
            text="-"
          />
          <wrapper>
            <raw-text
              text="updated"
            />
          </wrapper>
        </text>
      </page>
    `);
    expect(getSnapshot).toHaveBeenCalledTimes(2);
    expect(getServerSnapshot).not.toHaveBeenCalled();
    expect(subscribe).not.toHaveBeenCalled();
  });

  it('delegates to preact/compat on the background thread', () => {
    let state = 'initial';
    const listeners = new Set<() => void>();
    const subscribe = vi.fn((listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    });
    const getSnapshot = vi.fn(() => state);
    const getServerSnapshot = vi.fn(() => 'initial');

    state = 'updated';

    function App() {
      const value = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
      return <text>{value}</text>;
    }

    globalEnvManager.switchToBackground();
    render(<App />, __root as any);

    expect(getSnapshot).toHaveBeenCalled();
    expect(getServerSnapshot).not.toHaveBeenCalled();
  });
});
