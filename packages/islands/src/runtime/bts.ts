// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { Unsubscribe } from '@lynx-js/lynx-runtime';
import type * as BTS from '@lynx-js/lynx-runtime/bts';
import {
  createBackgroundThreadScope,
  onBackgroundPageDestroy,
} from '@lynx-js/lynx-runtime/scope';
import type {
  BackgroundThreadScope,
  HostContextProxy,
  HostMessageEvent,
} from '@lynx-js/lynx-runtime/scope';

import { createPort } from './channel.js';
import type { Packet, Port } from './channel.js';

interface BackgroundHost {
  getCoreContext?(): HostContextProxy;
  getApp?(): object;
}

declare const lynx: BackgroundHost | undefined;

// The same bundle can be evaluated through multiple URLs on one page.
const channelsKey = Symbol.for('@lynx-js/islands/runtime:channels');

/**
 * Register background scripts on the channel shared with the main-thread entry.
 * Each mounted island gets a fresh background runtime when the host signals readiness.
 * The returned disposer releases any remaining instances and the channel.
 *
 * @public
 * @param setup - Register background callbacks for this mount.
 * @param channel - Shared key of the paired main-thread entry.
 */
export function createBackgroundIsland(
  setup: (runtime: typeof BTS) => void,
  channel: string,
): Unsubscribe {
  const host = globalThis as unknown as { lynx?: BackgroundHost; tt?: object };
  const owner = typeof lynx === 'undefined' ? host.lynx : lynx;
  const peer = owner?.getCoreContext?.();
  if (!peer) {
    throw new Error('[islands/runtime] requires lynx.getCoreContext()');
  }
  const parentApp = owner?.getApp?.() ?? host.tt;
  const target = (parentApp ?? owner) as { [channelsKey]?: Set<string> };
  const channels = target[channelsKey] ?? new Set<string>();
  if (channels.has(channel)) return () => undefined;
  if (!target[channelsKey] && Object.isExtensible(target)) {
    Object.defineProperty(target, channelsKey, { value: channels });
  }
  const instances = new Map<
    string,
    { scope: BackgroundThreadScope; port: Port }
  >();
  const receive = (
    { data: { id, input } }: HostMessageEvent<Packet>,
  ): void => {
    const active = instances.get(id);
    if (input.kind === 'mount') {
      if (active) return;
      const port = createPort(event =>
        peer.dispatchEvent({ type: channel + ':' + id, data: event })
      );
      const scope = createBackgroundThreadScope({
        initData: input.props,
        context: port,
      });
      instances.set(id, { scope, port });
      try {
        setup(scope.runtime);
      } catch (error) {
        instances.delete(id);
        scope.destroy();
        throw error;
      }
      return;
    }
    if (!active) return;
    switch (input.kind) {
      case 'update':
        active.scope.update(input.props, { resetPageData: true });
        break;
      case 'globalProps':
        active.scope.updateGlobalProps(input.props);
        break;
      case 'message':
        active.port.receive(input.event);
        break;
      case 'dispose':
        instances.delete(id);
        active.scope.destroy();
        break;
    }
  };
  let disposed = false;
  function dispose(): void {
    if (disposed) return;
    disposed = true;
    channels.delete(channel);
    detach?.();
    peer!.removeEventListener(channel, receive);
    const remaining = [...instances.values()];
    instances.clear();
    let firstError: unknown;
    let failed = false;
    for (const { scope } of remaining) {
      try {
        scope.destroy();
      } catch (error) {
        if (!failed) firstError = error;
        failed = true;
      }
    }
    if (failed) throw firstError;
  }
  const detach = onBackgroundPageDestroy(dispose);
  peer.addEventListener(channel, receive);
  channels.add(channel);
  return dispose;
}
