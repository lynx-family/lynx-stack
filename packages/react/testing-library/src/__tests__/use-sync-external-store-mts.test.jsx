import '@testing-library/jest-dom';
import { useSyncExternalStore } from '@lynx-js/react';
import { describe, expect, test, vi } from 'vitest';
import { create } from 'zustand';
import { render } from '..';

function createExternalStore(initialValue) {
  let state = initialValue;
  const listeners = new Set();
  return {
    getInitialState: vi.fn(() => initialValue),
    getState: vi.fn(() => state),
    setState(next) {
      state = next;
      listeners.forEach((l) => l());
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

describe('useSyncExternalStore on main thread first-screen render', () => {
  test('MTS first screen uses getSnapshot instead of getServerSnapshot', () => {
    const store = createExternalStore('initial');

    // Simulate updating external store synchronously (e.g. from initData) before first-screen render
    store.setState('updated');

    function App() {
      // Mirrors Zustand v4: useSyncExternalStore(api.subscribe, api.getState, api.getServerState || api.getInitialState)
      const value = useSyncExternalStore(
        store.subscribe,
        store.getState,
        store.getInitialState,
      );
      return <text>{value}</text>;
    }

    const { container } = render(<App />, {
      enableMainThread: true,
      enableBackgroundThread: false,
    });

    // renderToOpcodes sets `options[SKIP_EFFECTS] = true` (`options.__s = true`),
    // so ReactLynx's `useSyncExternalStore` reads `getSnapshot` (`store.getState`)
    // directly on MTS instead of falling back to `getServerSnapshot`.
    expect(container).toMatchInlineSnapshot(`
      <page>
        <text>
          updated
        </text>
      </page>
    `);
    expect(store.getState).toHaveBeenCalled();
    expect(store.getInitialState).not.toHaveBeenCalled();
  });

  test('BTS render uses getSnapshot and renders updated value', () => {
    const store = createExternalStore('initial');
    store.setState('updated');

    function App() {
      const value = useSyncExternalStore(
        store.subscribe,
        store.getState,
        store.getInitialState,
      );
      return <text>{value}</text>;
    }

    const { container } = render(<App />, {
      enableMainThread: false,
      enableBackgroundThread: true,
    });

    expect(container).toMatchInlineSnapshot(`
      <page>
        <text>
          updated
        </text>
      </page>
    `);
    expect(store.getState).toHaveBeenCalled();
    expect(store.getInitialState).not.toHaveBeenCalled();
  });
});

describe('zustand on main thread first-screen render', () => {
  test('MTS first screen renders updated zustand state instead of initial state', () => {
    const useStore = create(() => ({ value: 'initial' }));

    // Simulate updating zustand store synchronously (e.g. from initData) before first-screen render
    useStore.setState({ value: 'updated' });

    function App() {
      const value = useStore((s) => s.value);
      return <text>{value}</text>;
    }

    const { container } = render(<App />, {
      enableMainThread: true,
      enableBackgroundThread: false,
    });

    // zustand passes `api.getInitialState` as the 3rd arg (`getServerSnapshot`)
    // to `useSyncExternalStore`; MTS first-screen render should still read `getState`.
    expect(container).toMatchInlineSnapshot(`
      <page>
        <text>
          updated
        </text>
      </page>
    `);
  });

  test('BTS render reads updated zustand state', () => {
    const useStore = create(() => ({ value: 'initial' }));
    useStore.setState({ value: 'updated' });

    function App() {
      const value = useStore((s) => s.value);
      return <text>{value}</text>;
    }

    const { container } = render(<App />, {
      enableMainThread: false,
      enableBackgroundThread: true,
    });

    expect(container).toMatchInlineSnapshot(`
      <page>
        <text>
          updated
        </text>
      </page>
    `);
  });
});
