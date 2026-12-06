// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { act } from 'preact/test-utils';
import { vi } from 'vitest';

function inThread(main, callback) {
  const previous = __MAIN_THREAD__;
  if (main) lynxTestingEnv.switchToMainThread();
  else lynxTestingEnv.switchToBackgroundThread();
  try {
    return callback();
  } finally {
    if (previous) lynxTestingEnv.switchToMainThread();
    else lynxTestingEnv.switchToBackgroundThread();
  }
}

/** Test-only native host. Transfer packets remain queued until flush is called. */
export function createTransferHost(registerComponents) {
  const listeners = new Map();
  const native = {
    addEventListener(type, callback) {
      const callbacks = listeners.get(type) ?? new Map();
      callbacks.set(callback, __MAIN_THREAD__);
      listeners.set(type, callbacks);
    },
    removeEventListener(type, callback) {
      listeners.get(type)?.delete(callback);
    },
    fire(type, data) {
      for (const [callback, main] of [...(listeners.get(type) ?? [])]) {
        inThread(main, () => callback({ data }));
      }
    },
  };
  const restore = [];
  for (const globals of [lynxTestingEnv.mainThread.globalThis, lynxTestingEnv.backgroundThread.globalThis]) {
    const api = globals.lynx;
    for (const name of ['getNative', 'getEngine']) {
      const original = Object.getOwnPropertyDescriptor(api, name);
      api[name] = () => native;
      restore.push(() => {
        if (original) Object.defineProperty(api, name, original);
        else delete api[name];
      });
    }
  }
  const packets = [];
  for (const main of [true, false]) {
    const channel = inThread(main, () => main ? lynx.getJSContext() : lynx.getCoreContext());
    const original = channel.dispatchEvent;
    const spy = vi.spyOn(channel, 'dispatchEvent').mockImplementation(event => {
      if (!event.type.startsWith('__')) return original(event);
      packets.push({
        type: event.type,
        data: JSON.parse(event.data),
        deliver: () => inThread(main, () => original(event)),
      });
    });
    restore.push(() => spy.mockRestore());
  }
  inThread(true, registerComponents);
  inThread(false, registerComponents);
  return {
    renderPage() {
      act(() => native.fire('__RenderPage', []));
    },
    create(transferId, componentName, initialProps) {
      act(() => native.fire('__CreateTransfer', { transferId, componentName, initialProps }));
    },
    destroy(transferId) {
      act(() => native.fire('__DestroyTransfer', { transferId }));
    },
    update(transferId, props) {
      act(() => native.fire('__UpdateTransfer', { transferId, props }));
    },
    reload(transferId, props) {
      act(() => native.fire('__ReloadTransfer', { transferId, props }));
    },
    deliver(type, id) {
      const index = packets.findIndex(packet => packet.type === type && packet.data.transferId === id);
      if (index < 0) throw new Error(`Missing ${type} for ${id}`);
      const [packet] = packets.splice(index, 1);
      act(() => packet.deliver());
    },
    flush(id) {
      let count = 0;
      for (;;) {
        const index = packets.findIndex(packet => id === undefined || packet.data.transferId === id);
        if (index < 0) break;
        if (++count > 100) throw new Error('Transfer packets did not settle');
        const [packet] = packets.splice(index, 1);
        act(() => packet.deliver());
      }
    },
    get(transferId) {
      return document.querySelector(`[transfer-id="${transferId}"]`);
    },
    dispose() {
      act(() => native.fire('__DestroyLifetime', {}));
      restore.reverse().forEach(reset => reset());
    },
  };
}
