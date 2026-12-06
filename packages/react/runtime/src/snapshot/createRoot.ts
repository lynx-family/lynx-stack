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
import { __page, __pageId } from './snapshot/definition.js';
import type { SerializedSnapshotInstance } from './snapshot/types.js';

/**
 * An independent ReactLynx tree mounted on the page or in a page container.
 * @public
 * @group Types
 */
export interface ContainerRoot {
  /**
   * Renders JSX in this container; subsequent background renders preserve component state.
   * @param jsx - The React node to render.
   */
  render(jsx: ReactNode): void;
  /** Removes this tree and its pending work without removing a supplied container or sibling roots. */
  unmount(): void;
}

const containers = new Map<boolean, Set<string>>();

/**
 * Creates an independent Snapshot root on the page or in an existing native container.
 *
 * Without a selector, roots occupy separate, layout-transparent positions on the
 * page in creation order, even when rendered in a different order or initially empty.
 * Create these first-screen roots in the same order on both threads to pair them.
 * Each background root may render later and hydrate independently.
 *
 * With a selector, call on both threads with the same selector identifying a unique,
 * empty page container, and keep that container mounted until unmount(). Selector
 * roots may be created in different orders and do not affect the order of page roots.
 * Recreating a selector after unmount requires a matching call on each thread.
 *
 * Main-thread render supplies the first screen without waiting for the background.
 * Calls before the native page and its initial data are ready render when the engine
 * initializes the page; calling the default root.render is not required.
 * Background render owns state updates. Hydration and commits are independent of
 * the default page root. A page reload retires these roots; recreate them in the new entry.
 * This API supports Snapshot bundles, not Element Template or SSR.
 * Ordered ref operations require Lynx SDK 2.16 or later.
 *
 * @param selector - An optional native container selector; omitting it mounts on the page.
 * @returns A root with independent render and unmount methods.
 * @example
 * ```tsx
 * import { createRoot } from '@lynx-js/react';
 *
 * const a = createRoot();
 * const b = createRoot();
 * a.render(<Counter name='A' />);
 * b.render(<Counter name='B' />);
 * // On the background thread, b.render(...) updates B without remounting A.
 * // a.unmount() removes A's page position and content, leaving B intact.
 * ```
 * @public
 * @group Functions
 */
export function createRoot(selector?: string): ContainerRoot {
  if (selector !== undefined && (typeof selector !== 'string' || !selector.trim())) {
    throw new Error('createRoot requires a nonempty selector.');
  }
  const main = __MAIN_THREAD__;
  let active = containers.get(main);
  if (!active) containers.set(main, active = new Set());
  if (selector !== undefined) {
    if (active.has(selector)) throw new Error(`A root already owns ${selector}.`);
    active.add(selector);
  }
  let disposed = false;
  let rendered = false;
  let jsx: ReactNode;
  let prepared: ReturnType<typeof createMainThreadSnapshotRoot> | undefined;
  let background: BackgroundSnapshotInstance | undefined;
  let frame: SerializedSnapshotInstance | undefined;
  let pageHost: FiberElement | undefined;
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
  if (__MAIN_THREAD__ && main && selector === undefined) mount();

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

  function mount(reserveOnly = false): void {
    if (disposed || prepared || !__page || ((reserveOnly || !rendered) && selector !== undefined)) return;
    try {
      let host: FiberElement;
      if (selector === undefined) {
        if (!pageHost) {
          const slot = __CreateWrapperElement(__pageId);
          __AppendElement(__page, slot);
          pageHost = slot;
        }
        host = pageHost;
      } else {
        const container = __QuerySelector(__page, selector, {});
        if (!container) throw new Error(`createRoot container not found: ${selector}`);
        host = container;
      }
      if (reserveOnly || !rendered) return;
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
    if (selector !== undefined) active!.delete(selector);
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
          if (pageHost) __RemoveElement(__page, pageHost);
        } catch (error) {
          failure ??= { value: error };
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
      pageHost = undefined;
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
