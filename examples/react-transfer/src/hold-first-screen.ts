// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

const held = new Map<string, () => void>();

export function releaseFirstScreens(): void {
  for (const [id, deliver] of held) {
    held.delete(id);
    console.info('[transfer] deliver first screen:', id);
    deliver();
  }
}

/** Demo instrumentation only: delay opaque first screens, never the runtime's commits. */
export function withHeldFirstScreens(register: () => void): void {
  if (__MAIN_THREAD__) {
    register();
    return;
  }
  const core = lynx.getCoreContext();
  // Restore the native methods exactly after the demo's listener instrumentation.
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const originalAdd = core.addEventListener;
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const originalRemove = core.removeEventListener;
  type Listener = Parameters<typeof originalAdd>[1];
  const listeners = new Map<Listener, Listener>();
  const holds = new Set<string>();
  core.addEventListener = (type, listener) => {
    const wrapped: Listener = event => {
      if (type === '__CreateTransfer') {
        const data = JSON.parse(event.data as string) as {
          transferId: string;
          initialProps: { hold?: boolean };
        };
        if (data.initialProps.hold) holds.add(data.transferId);
      } else if (type === '__TransferSyncFirstScreen') {
        const data = JSON.parse(event.data as string) as {
          transferId: string;
          snapshot: string;
        };
        if (holds.delete(data.transferId)) {
          held.set(data.transferId, () => listener(event));
          console.info('[transfer] hold first screen:', data.transferId);
          return;
        }
      } else if (type === '__DestroyTransfer' || type === '__ReloadTransfer') {
        const data = JSON.parse(event.data as string) as { transferId: string };
        held.delete(data.transferId);
        holds.delete(data.transferId);
      }
      listener(event);
    };
    listeners.set(listener, wrapped);
    originalAdd.call(core, type, wrapped);
  };
  core.removeEventListener = (type, listener) => {
    originalRemove.call(core, type, listeners.get(listener) ?? listener);
    listeners.delete(listener);
  };
  try {
    register();
  } finally {
    core.addEventListener = originalAdd;
  }
  lynx.getNative().addEventListener('__DestroyLifetime', () => {
    held.clear();
    holds.clear();
    core.removeEventListener = originalRemove;
  });
}
