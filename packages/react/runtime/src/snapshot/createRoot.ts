// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { render } from 'preact';
import type { ComponentChild, ContainerNode } from 'preact';
import type { ReactNode } from 'react';

import { registerDestroyTask } from '../core/runtime-destroy.js';
import { noop } from '../shared/utils.js';
import { registerContainerRoot } from './lifecycle/containerRoots.js';
import {
  attachMainThreadSnapshotRoot,
  createMainThreadSnapshotRoot,
  destroyMainThreadSnapshotRoot,
} from './lifecycle/mainThreadRoot.js';
import { hydrateBackgroundSnapshotRoot, replaceCommitHook } from './lifecycle/patch/commit.js';
import { updateSnapshotRoot } from './lifecycle/patch/updateMainThread.js';
import { destroyBackgroundSnapshotRoot } from './lifecycle/root.js';
import { registerRootChannel } from './lifecycle/rootChannel.js';
import type { RootMessage } from './lifecycle/rootChannel.js';
import { createBackgroundSnapshotRoot } from './snapshot/backgroundSnapshot.js';
import type { BackgroundSnapshotInstance } from './snapshot/backgroundSnapshot.js';
import { __page } from './snapshot/definition.js';
import type { SerializedSnapshotInstance } from './snapshot/types.js';

/**
 * An independent ReactLynx tree mounted in a page container.
 * @public
 * @group Types
 */
export interface ContainerRoot {
  /**
   * Renders JSX in this container; subsequent background renders preserve component state.
   * @param jsx - The React node to render.
   */
  render(jsx: ReactNode): void;
  /** Removes this tree and its pending work without removing the container or sibling roots. */
  unmount(): void;
}

const containers = new Map<boolean, Set<string>>();

/**
 * Creates an independent Snapshot root in an existing native page container.
 *
 * Call on both threads with the same selector. The selector must identify a unique,
 * empty container owned by the page; keep that container mounted until unmount().
 * Calls for different selectors may arrive in any order. Recreating a selector
 * after unmount requires a matching createRoot call on each thread.
 *
 * Main-thread render supplies the first screen, and background render owns state
 * updates. Hydration and commits are routed independently of the default page root.
 * A page reload retires container roots; recreate them when evaluating the new entry.
 * This API supports Snapshot bundles, not Element Template or SSR.
 * Ordered ref operations require Lynx SDK 2.16 or later.
 *
 * @param selector - A native selector identifying the container on this page.
 * @returns A root with independent render and unmount methods.
 * @example
 * ```tsx
 * import { createRoot, root } from '@lynx-js/react';
 *
 * root.render(<view><view id='A' /><view id='B' /></view>);
 * const a = createRoot('#A');
 * const b = createRoot('#B');
 * a.render(<Counter name='A' />);
 * b.render(<Counter name='B' />);
 * // On the background thread, b.render(...) updates B without remounting A.
 * // a.unmount() removes A's content, leaving its container and B intact.
 * ```
 * @public
 * @group Functions
 */
export function createRoot(selector: string): ContainerRoot {
  if (typeof selector !== 'string' || !selector.trim()) throw new Error('createRoot requires a nonempty selector.');
  const main = __MAIN_THREAD__;
  let active = containers.get(main);
  if (!active) containers.set(main, active = new Set());
  if (active.has(selector)) throw new Error(`A root already owns ${selector}.`);
  active.add(selector);
  let disposed = false;
  let rendered = false;
  let jsx: ReactNode;
  let prepared: ReturnType<typeof createMainThreadSnapshotRoot> | undefined;
  let background: BackgroundSnapshotInstance | undefined;
  let frame: SerializedSnapshotInstance | undefined;
  const channel = registerRootChannel(selector, receive);
  // A registered mount callback keeps its renderer reachable even on the other thread.
  const removeLifetime = registerContainerRoot({ main, mount: __MAIN_THREAD__ ? mount : noop, dispose });
  const removeDestroy = registerDestroyTask(dispose);
  if (__BACKGROUND__ && !main) {
    replaceCommitHook();
    background = createBackgroundSnapshotRoot((patchList, patchOptions) => {
      channel.send({ kind: 'update', patchList, patchOptions });
    }, 'ordered');
  }
  channel.accept();
  if (__BACKGROUND__ && !main && !disposed && !frame) channel.send({ kind: 'request-first-screen' });

  function receive(message: RootMessage): void {
    if (message.kind === 'unmount') {
      dispose();
    } else if (__MAIN_THREAD__ && main) {
      if (message.kind === 'request-first-screen' && frame) {
        channel.send({ kind: 'first-screen', frame });
      } else if (message.kind === 'update' && prepared) {
        updateSnapshotRoot(
          { data: JSON.stringify(message.patchList), patchOptions: message.patchOptions },
          0,
          prepared.scope,
        );
      }
    } else if (__BACKGROUND__ && !main && message.kind === 'first-screen') {
      if (background!.ownerDocument.pending.patch !== undefined) return;
      frame = message.frame;
      if (rendered) acceptFrame();
    }
  }

  function acceptFrame(): void {
    const pending = frame!;
    frame = undefined;
    hydrateBackgroundSnapshotRoot(background!, pending);
  }

  function mount(): void {
    if (disposed || !rendered || prepared || !__page) return;
    try {
      const host = __QuerySelector(__page, selector, {});
      if (!host) throw new Error(`createRoot container not found: ${selector}`);
      prepared = createMainThreadSnapshotRoot(jsx);
      attachMainThreadSnapshotRoot(prepared.root, prepared.scope, host);
      frame = JSON.parse(JSON.stringify(prepared.root)) as SerializedSnapshotInstance;
      channel.send({ kind: 'first-screen', frame });
    } catch (error) {
      try {
        channel.send({ kind: 'unmount' });
      } finally {
        dispose();
      }
      throw error;
    }
    jsx = undefined;
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    channel.remove();
    removeLifetime();
    removeDestroy();
    active!.delete(selector);
    jsx = undefined;
    frame = undefined;
    try {
      if (__MAIN_THREAD__ && main) {
        let failure: { value: unknown } | undefined;
        try {
          if (prepared) destroyMainThreadSnapshotRoot(prepared.root, prepared.scope);
        } catch (error) {
          failure = { value: error };
        }
        try {
          if (__page) __FlushElementTree(__page, {});
        } catch (error) {
          failure ??= { value: error };
        }
        if (failure) throw failure.value;
      } else if (__BACKGROUND__ && !main) destroyBackgroundSnapshotRoot(background!);
    } finally {
      prepared = undefined;
      background = undefined;
    }
  }

  return {
    render(next) {
      if (disposed) throw new Error('Cannot render an unmounted root.');
      rendered = true;
      if (__MAIN_THREAD__ && main) {
        if (prepared) return;
        jsx = next;
        mount();
      } else if (__BACKGROUND__ && !main) {
        render(next as ComponentChild, background! as unknown as ContainerNode);
        if (frame) acceptFrame();
      }
    },
    unmount() {
      if (disposed) return;
      try {
        channel.send({ kind: 'unmount' });
      } finally {
        dispose();
      }
    },
  };
}
