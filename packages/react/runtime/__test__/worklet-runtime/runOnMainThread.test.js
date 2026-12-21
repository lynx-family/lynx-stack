// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getSystemInfo } from '@lynx-js/lynx-runtime/mts';

import { runRunOnMainThreadTask } from '../../src/worklet-runtime/runOnMainThread';
import { initWorklet } from '../../src/worklet-runtime/workletRuntime';

let nativeListeners;

beforeEach(() => {
  globalThis.SystemInfo = {
    lynxSdkVersion: '2.16',
  };
  nativeListeners = new Map();
  const native = {
    addEventListener: (type, listener) => nativeListeners.set(type, listener),
    removeEventListener: type => nativeListeners.delete(type),
    dispatchEvent: vi.fn(),
  };
  const dispatchEvent = vi.fn();
  const context = { dispatchEvent, addEventListener: vi.fn(), removeEventListener: vi.fn() };
  vi.stubGlobal('lynx', { getJSContext: () => context, getNative: () => native });
  initWorklet();
  getSystemInfo();
  dispatchEvent.mockClear();
});

afterEach(() => {
  nativeListeners.get('__DestroyLifetime')?.({ type: '__DestroyLifetime', data: undefined });
  delete globalThis.lynxWorkletImpl;
  vi.unstubAllGlobals();
});

describe('runOnMainThread', () => {
  it('worklet should be called', () => {
    const fn = vi.fn(() => 'ret');
    globalThis.registerWorklet('main-thread', '1', fn);
    let worklet = {
      _wkltId: '1',
    };

    runRunOnMainThreadTask(worklet, [42], 10);
    expect(fn).toBeCalledWith(42);
    expect(globalThis.lynx.getJSContext().dispatchEvent.mock.calls).toMatchInlineSnapshot(`
      [
        [
          {
            "data": "{"resolveId":10,"returnValue":"ret","reloadVersion":0}",
            "type": "Lynx.Worklet.FunctionCallRet",
          },
        ],
      ]
    `);
  });

  it('sends a scoped return event when the worklet throws', () => {
    const error = new Error('main-thread worklet failed');
    globalThis.registerWorklet('main-thread', '1', () => {
      throw error;
    });

    expect(() => runRunOnMainThreadTask({ _wkltId: '1' }, [], 10)).toThrow(error);
    expect(globalThis.lynx.getJSContext().dispatchEvent.mock.calls).toMatchInlineSnapshot(`
      [
        [
          {
            "data": "{"resolveId":10,"reloadVersion":0}",
            "type": "Lynx.Worklet.FunctionCallRet",
          },
        ],
      ]
    `);
  });

  it('preserves the worklet error without sending a return event if MTS is destroyed during execution', () => {
    const error = new Error('main-thread worklet failed');
    globalThis.registerWorklet('main-thread', '2', () => {
      nativeListeners.get('__DestroyLifetime')?.({ type: '__DestroyLifetime', data: undefined });
      throw error;
    });

    expect(() => runRunOnMainThreadTask({ _wkltId: '2' }, [], 11)).toThrow(error);
    expect(globalThis.lynx.getJSContext().dispatchEvent).not.toHaveBeenCalled();
  });
});
