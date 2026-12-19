// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { vi } from 'vitest';

import { globalEnvManager } from './envManager.js';

export function inThread<T>(main: boolean, run: () => T): T {
  const previous = __MAIN_THREAD__;
  if (main) globalEnvManager.switchToMainThread();
  else globalEnvManager.switchToBackground();
  try {
    return run();
  } finally {
    if (previous) globalEnvManager.switchToMainThread();
    else globalEnvManager.switchToBackground();
  }
}

function hostEvents() {
  const listeners = new Map<string, Map<(event: { data: unknown }) => void, boolean>>();
  return {
    addEventListener(type: string, callback: (event: { data: unknown }) => void) {
      let group = listeners.get(type);
      if (!group) listeners.set(type, group = new Map());
      group.set(callback, __MAIN_THREAD__);
    },
    removeEventListener(type: string, callback: (event: { data: unknown }) => void) {
      listeners.get(type)?.delete(callback);
    },
    fire(type: string, data: unknown) {
      for (const [callback, main] of [...(listeners.get(type) ?? [])]) {
        inThread(main, () => callback({ data }));
      }
    },
    queue(type: string, data: unknown) {
      const callbacks = [...(listeners.get(type) ?? [])];
      return () => {
        for (const [callback, main] of callbacks) inThread(main, () => callback({ data }));
      };
    },
  };
}

export function installRootHost(idKey = 'transferId') {
  const native = hostEvents();
  const errors = vi.fn();
  // MTS binds its page lifecycle to the lynx object at initialization.
  vi.spyOn(lynx, 'getNative').mockReturnValue(native as unknown as ReturnType<typeof lynx.getNative>);
  const reportError = Object.getOwnPropertyDescriptor(lynx, 'reportError');
  Object.assign(lynx, { reportError: errors });
  const packets: { type: string; data: any; deliver(): void }[] = [];
  const sent: { type: string; data: any }[] = [];
  for (const channel of [lynx.getJSContext(), lynx.getCoreContext()]) {
    const original = channel.dispatchEvent;
    vi.spyOn(channel, 'dispatchEvent').mockImplementation(event => {
      if (!event.type.startsWith('__')) return original(event);
      const main = __MAIN_THREAD__;
      const packet = {
        type: event.type,
        data: JSON.parse(event.data),
        deliver: () => inThread(main, () => original(event)),
      };
      packets.push(packet);
      sent.push(packet);
    });
  }
  return {
    native,
    restore() {
      if (reportError) Object.defineProperty(lynx, 'reportError', reportError);
      else Reflect.deleteProperty(lynx, 'reportError');
    },
    packets,
    sent,
    errors,
    take(type: string, id: string, latest = false) {
      const matches = packets.filter(packet => packet.type === type && packet.data[idKey] === id);
      const packet = latest ? matches.at(-1)! : matches[0]!;
      if (!packet) throw new Error(`Missing ${type} for ${id}`);
      packets.splice(packets.indexOf(packet), 1);
      return packet;
    },
    drain() {
      let count = 0;
      while (packets.length) {
        if (++count > 100) throw new Error('Root transport did not settle');
        packets.shift()!.deliver();
      }
    },
    send(main: boolean, type: string, data: unknown) {
      inThread(
        main,
        () => (main ? lynx.getJSContext() : lynx.getCoreContext()).dispatchEvent({ type, data: JSON.stringify(data) }),
      );
    },
  };
}
