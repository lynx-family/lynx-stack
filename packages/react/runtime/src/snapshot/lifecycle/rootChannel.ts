// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { bindPage } from '@lynx-js/lynx-runtime/bts';
import { onMessage, sendMessage } from '@lynx-js/lynx-runtime/mts';

import type { PatchList, PatchOptions } from './patch/commit.js';
import { cardLifetime } from '../../core/card-lifetime.js';
import { onReloadScopedMessage, sendReloadScopedMessage } from '../../core/reload-scoped-event.js';
import { getReloadVersion } from '../../core/reload-version.js';
import { registerDestroyTask } from '../../core/runtime-destroy.js';
import type { SerializedSnapshotInstance } from '../snapshot/types.js';

export type RootMessage =
  | { kind: 'first-screen'; frame: SerializedSnapshotInstance }
  | { kind: 'request-first-screen' }
  | { kind: 'update'; patchList: PatchList; patchOptions: PatchOptions }
  | { kind: 'unmount' };

interface RootPacket {
  rootId: string | number;
  generation: number;
  message: RootMessage;
  reloadVersion: number;
}

interface ChannelState {
  generations: Map<string | number, number>;
  receivers: Map<string, (message: RootMessage) => void>;
  pending: Map<string, RootMessage>;
  nextRootId: number;
  send: typeof sendMessage;
}

const states = new Map<boolean, ChannelState>();
const generations = /*#__PURE__*/ cardLifetime(
  'containerRootGenerations',
  () => new Map<boolean, Map<string | number, number>>(),
);
const eventName = 'rLynxContainerRoot';

/** The first background render requests its frame if MTS published before registration. */
export function initializeRootChannel(): void {
  const main = __MAIN_THREAD__;
  if (states.has(main)) return;
  let counters = generations.get(main);
  if (!counters) generations.set(main, counters = new Map<string | number, number>());
  const channel = __MAIN_THREAD__ ? { onMessage, sendMessage } : bindPage();
  const state: ChannelState = {
    send: channel.sendMessage,
    generations: counters,
    receivers: new Map(),
    pending: new Map(),
    nextRootId: 0,
  };
  states.set(main, state);
  const remove = onReloadScopedMessage<RootPacket>(channel.onMessage, eventName, packet => {
    const key = JSON.stringify([packet.rootId, packet.generation, packet.reloadVersion]);
    const receive = state.receivers.get(key);
    if (receive) {
      try {
        receive(packet.message);
      } catch (error) {
        lynx.reportError(error as Error);
      }
    } else if (
      packet.generation <= (state.generations.get(packet.rootId) ?? 0) && packet.message.kind !== 'unmount'
    ) {
      sendReloadScopedMessage(state.send, eventName, { ...packet, message: { kind: 'unmount' } });
    } else if (!main && packet.generation > (state.generations.get(packet.rootId) ?? 0)) {
      // Only an as-yet uncreated background root can claim an early first screen.
      state.pending.set(key, packet.message);
    }
  });
  const native = lynx.getNative();
  const unregister = registerDestroyTask(dispose);
  native.addEventListener('__DestroyLifetime', dispose);
  function dispose(): void {
    remove();
    states.delete(main);
    state.pending.clear();
    native.removeEventListener('__DestroyLifetime', dispose);
    unregister();
  }
}

export function registerRootChannel(selector: string | undefined, receive: (message: RootMessage) => void): {
  send(message: RootMessage): void;
  accept(): void;
  remove(): void;
} {
  initializeRootChannel();
  const main = __MAIN_THREAD__;
  const state = states.get(main)!;
  const rootId = selector ?? state.nextRootId++;
  const generation = (state.generations.get(rootId) ?? 0) + 1;
  state.generations.set(rootId, generation);
  const key = JSON.stringify([rootId, generation, getReloadVersion()]);
  state.receivers.set(key, receive);
  return {
    send(message) {
      sendReloadScopedMessage(state.send, eventName, { rootId, generation, message });
    },
    accept() {
      const pending = state.pending.get(key);
      state.pending.delete(key);
      if (pending) receive(pending);
    },
    remove() {
      state.receivers.delete(key);
      state.pending.delete(key);
    },
  };
}

export function clearPendingRootMessages(main: boolean): void {
  const state = states.get(main);
  if (state) {
    state.pending.clear();
    state.nextRootId = 0;
  }
  // Page reload has its own transport version, so unclaimed first-screen roots
  // must not skew the next page's ordinal pairing.
  const counters = generations.get(main);
  if (counters) {
    for (const id of counters.keys()) {
      if (typeof id === 'number') counters.delete(id);
    }
  }
}
