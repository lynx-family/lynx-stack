// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type * as MTS from '@lynx-js/lynx-runtime/mts';
import { createMainThreadScope } from '@lynx-js/lynx-runtime/scope';
import type {
  HostContextProxy,
  HostMessageEvent,
} from '@lynx-js/lynx-runtime/scope';
import type { ElementRef } from '@lynx-js/type-element-api';

import { createPort, snapshot } from './channel.js';
import type { Data, Input } from './channel.js';
import type { IslandRenderContext, IslandRenderer } from '../main.js';

/**
 * Create a renderer factory that gives each mount its own main-thread runtime.
 * Call the factory once per mount. The host owns the root element and calls
 * `dispose` even when script setup or the initial render throws.
 *
 * @param setup - Register main-thread callbacks for this mount.
 * @param channel - Shared key of the paired background entry. Omit for a main-thread-only island.
 * @public
 * @example
 * ```ts
 * import { createIsland } from '@lynx-js/islands/runtime';
 * export const create = createIsland(runtime => {
 *   runtime.onRenderPage(draw);
 *   runtime.onUpdateData(draw);
 * });
 * ```
 */
export function createIsland(
  setup: (runtime: typeof MTS) => void,
  channel?: string,
): () => IslandRenderer<Record<string, unknown>> {
  return () => {
    const bridge = channel ? createBridge(channel) : undefined;
    const scope = createMainThreadScope({ context: bridge?.port });
    const { runtime } = scope;
    if (bridge) {
      runtime.onGlobalPropsChanged(props =>
        bridge.send({ kind: 'globalProps', props })
      );
      runtime.onDestroy(bridge.dispose);
    }
    return {
      render(context: IslandRenderContext & { root?: ElementRef }, props) {
        const root = context.root ?? context.container;
        scope.runHostUpdate(() => {
          bridge?.mount(root, props);
          setup(runtime);
          scope.render(props, { initPage: root });
        });
      },
      update(props) {
        if (runtime.isDestroyed()) return;
        scope.runHostUpdate(() => {
          bridge?.send({ kind: 'update', props });
          scope.update(props, { resetPageData: true });
        });
      },
      ...(bridge && { onBackgroundReady: bridge.ready }),
      dispose: () => scope.destroy(),
    };
  };
}

let nextMount = 0;

// Queue lifecycle inputs and script messages in order until the background
// module is ready. A mount can be disposed before that happens.
function createBridge(channel: string) {
  const peer = globalThis.lynx?.getJSContext?.() as
    | HostContextProxy
    | undefined;
  if (!peer) {
    throw new Error('[islands/runtime] requires lynx.getJSContext()');
  }
  let id: string | undefined;
  let pending: Input[] | undefined = [];
  function send(input: Input): void {
    if (id === undefined) return;
    if (pending) pending.push(snapshot(input));
    else peer!.dispatchEvent({ type: channel, data: { id, input } });
  }
  const port = createPort(event => send({ kind: 'message', event }));
  const receive = (event: HostMessageEvent<HostMessageEvent>): void =>
    port.receive(event.data);
  return {
    port,
    send,
    mount(root: ElementRef, props: Data) {
      // Several producers may share a container. Keep each lifetime distinct.
      id = __GetElementUniqueID(root) + ':' + ++nextMount;
      peer.addEventListener(channel + ':' + id, receive);
      send({ kind: 'mount', props });
    },
    ready(this: void) {
      const inputs = pending;
      pending = undefined;
      if (inputs) { for (const input of inputs) send(input); }
    },
    dispose(this: void) {
      if (id === undefined) return;
      peer.removeEventListener(channel + ':' + id, receive);
      if (!pending) send({ kind: 'dispose' });
      id = undefined;
      pending = undefined;
    },
  };
}
