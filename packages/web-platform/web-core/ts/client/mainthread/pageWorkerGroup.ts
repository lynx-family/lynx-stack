// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { closeSharedWorkerMessage } from '../../constants.js';

type WorkerArguments = ConstructorParameters<typeof Worker>;

/** A worker owned by the top-level page. */
interface OwnedGroup {
  worker: Worker;
  runningCards: number;
}

/** The cards of one frame that use a shared worker. */
interface SharedGroup {
  name: string;
  runningCards: number;
}

// `Symbol.for` returns the same symbol in every frame.
const ownedGroupsKey: unique symbol = Symbol.for(
  '@lynx-js/web-core/owned-worker-groups',
);
const sharedGroupsKey: unique symbol = Symbol.for(
  '@lynx-js/web-core/shared-worker-groups',
);

type FrameWindow = Window & typeof globalThis & {
  [ownedGroupsKey]?: Map<string, OwnedGroup>;
  [sharedGroupsKey]?: Map<string, SharedGroup>;
};

export interface PageWorker {
  /**
   * Receives the start message of a card.
   */
  readonly port: Worker | MessagePort;
  /**
   * Leave the group. The last card to leave stops the worker.
   */
  release(): void;
}

/**
 * Find the top-level window, if a worker it owns can run this frame's scripts.
 *
 * Reaching `window.top` is not enough. A cross-origin frame in between, or the
 * `credentialless` attribute, puts this frame in another storage partition,
 * where the page's worker cannot read this frame's `blob:` scripts. The card
 * would then fail to load instead of just not being shared.
 */
function findOwner(): FrameWindow | undefined {
  if ((window as Window & { credentialless?: boolean }).credentialless) {
    return undefined;
  }
  let current: Window = window;
  try {
    while (current !== current.parent) {
      current = current.parent;
      // Reading `origin` throws for a cross-origin frame.
      if (current.origin !== window.origin) return undefined;
    }
  } catch {
    return undefined;
  }
  return current as FrameWindow;
}

/**
 * Read the arguments `createWorker` passes to `new Worker(...)`.
 *
 * Bundlers only emit a worker chunk for a literal `new Worker(new URL(...))`.
 * For `new page.Worker(new URL(...))` they silently emit the unbundled source,
 * so the global is swapped during this synchronous call instead.
 */
function captureWorkerArguments(createWorker: () => Worker): WorkerArguments {
  const originalWorker = globalThis.Worker;
  let captured: WorkerArguments | undefined;
  globalThis.Worker = class {
    constructor(...args: WorkerArguments) {
      captured = args;
    }
  } as unknown as typeof Worker;
  try {
    createWorker();
  } finally {
    globalThis.Worker = originalWorker;
  }
  return captured!;
}

function acquireOwnedWorker(
  owner: FrameWindow,
  key: string,
  [url, options]: WorkerArguments,
): PageWorker {
  // These outlive this frame. Creating them in the owner's realm lets the
  // frame be garbage collected after it is removed.
  const groups = owner[ownedGroupsKey] ??= new owner.Map<string, OwnedGroup>();
  let group = groups.get(key);
  if (!group) {
    group = new owner.Object() as OwnedGroup;
    group.worker = new owner.Worker(url, options);
    group.runningCards = 0;
    groups.set(key, group);
  }
  group.runningCards += 1;

  const joined = group;
  return {
    port: joined.worker,
    release() {
      joined.runningCards -= 1;
      if (joined.runningCards === 0) {
        groups.delete(key);
        joined.worker.terminate();
      }
    },
  };
}

/**
 * Visit every frame of the page. Frames inside a shadow root are not listed.
 */
function* walkFrames(frame: Window): Generator<Window> {
  yield frame;
  for (let i = 0; i < frame.length; i++) {
    yield* walkFrames(frame[i]!);
  }
}

function isListed(top: Window): boolean {
  for (const frame of walkFrames(top)) {
    if (frame === window) return true;
  }
  return false;
}

function findSharedWorkerName(top: Window, key: string): string | undefined {
  for (const frame of walkFrames(top)) {
    try {
      const group = (frame as FrameWindow)[sharedGroupsKey]?.get(key);
      if (group) return group.name;
    } catch {
      // This frame is cross-origin.
    }
  }
  return undefined;
}

/**
 * Share a worker without a same-origin page that could own it.
 *
 * A dedicated worker would stop together with the frame that created it. A
 * shared worker runs until its last frame is gone, but every tab that knows its
 * name can join it. So the first frame picks a random name, and the others look
 * it up. Same-origin frames of a page run on one thread, so this cannot race.
 */
function acquireSharedWorker(
  key: string,
  [url, options]: WorkerArguments,
): PageWorker | undefined {
  const top = window.top!;
  // Other frames could not find the name in a frame that is not listed.
  if (!isListed(top)) return undefined;

  const name = findSharedWorkerName(top, key)
    ?? [options?.name, ...crypto.getRandomValues(new Uint32Array(4))].join('-');
  let port: MessagePort;
  try {
    port = new SharedWorker(url, { ...options, name }).port;
  } catch {
    // Not supported, or blocked for this frame, such as by its sandbox.
    return undefined;
  }

  const groups = (window as FrameWindow)[sharedGroupsKey] ??= new Map();
  const group = groups.get(key) ?? { name, runningCards: 0 };
  group.runningCards += 1;
  groups.set(key, group);

  return {
    port,
    release() {
      group.runningCards -= 1;
      if (group.runningCards === 0) groups.delete(key);
      // Nobody can look up the name anymore, so nobody joins a closing worker.
      if (findSharedWorkerName(top, key) === undefined) {
        port.postMessage(closeSharedWorkerMessage);
      }
      port.close();
    },
  };
}

/**
 * Join the worker that this page uses for `groupId`.
 *
 * @returns `undefined` if this frame cannot share a worker with other frames.
 */
export function acquirePageWorker(
  groupId: number,
  createWorker: () => Worker,
): PageWorker | undefined {
  const args = captureWorkerArguments(createWorker);
  // Builds with different worker scripts may not understand each other.
  const key = `${groupId}:${args[0]}`;
  const owner = findOwner();
  const pageWorker = owner
    ? acquireOwnedWorker(owner, key, args)
    : acquireSharedWorker(key, args);
  if (!pageWorker) return undefined;

  let released = false;
  return {
    port: pageWorker.port,
    release() {
      if (released) return;
      released = true;
      pageWorker.release();
    },
  };
}
