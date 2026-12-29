// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Derived from `packages/web-platform/web-core`,
// `ts/client/mainthread/pageWorkerGroup.ts`.
//
// The Worker of a `lynx-group-id` with `lynx-group-scope="page"`, shared
// between the same-origin frames of one top-level page. A dedicated Worker
// ends with the frame that created it, so the frame of the first view cannot
// own it. Two owners outlive that frame:
//
// - the top-level window, when it can run this frame's scripts. The Worker
//   and the table of groups are made in the window's own realm, so a removed
//   frame can be collected.
// - otherwise a `SharedWorker`, which lives until its last frame is gone.
//   Every tab that knows its name can join it, so the first frame picks a
//   random name and the others look it up in the page's frames. Same-origin
//   frames of a page run on one thread, so two cannot pick at once.
//
// Where neither can be used the answer is `undefined`, and the caller falls
// back to the document's group.
//
// What differs from upstream: the table keys are this package's own, since
// its Workers are files of its own, the result names the
// object whose `error` event reports a Worker that could not be loaded, and
// the release guards itself against a second call in the caller.

type WorkerArguments = ConstructorParameters<typeof Worker>;

/** A Worker owned by the top-level page. */
interface OwnedGroup {
  worker: Worker;
  runningCards: number;
}

/** The cards of one frame that use a `SharedWorker`. */
interface SharedGroup {
  name: string;
  runningCards: number;
}

// `Symbol.for` answers the same symbol in every frame.
const ownedGroupsKey: unique symbol = Symbol.for(
  'web-core-wasm/owned-worker-groups',
) as never;
const sharedGroupsKey: unique symbol = Symbol.for(
  'web-core-wasm/shared-worker-groups',
) as never;

type FrameWindow =
  & Window
  & typeof globalThis
  & {
    [ownedGroupsKey]?: Map<string, OwnedGroup>;
    [sharedGroupsKey]?: Map<string, SharedGroup>;
  };

export interface PageWorker {
  /** Receives the start message of a card. */
  readonly receiver: Worker | MessagePort;
  /** Hears `error` when the Worker cannot be loaded. */
  readonly errors: Worker | SharedWorker;
  /** Leaves the group, once. The last card to leave stops the Worker. */
  release(): void;
}

/**
 * The top-level window, if a Worker it owns can run this frame's scripts.
 *
 * Reaching `window.top` is not enough. A cross-origin frame in between, or the
 * `credentialless` attribute, puts this frame in another storage partition,
 * where the page's Worker cannot read this frame's `blob:` scripts. The card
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
 * The arguments `createWorker` passes to `new Worker(...)`.
 *
 * Bundlers only emit a Worker chunk for a literal `new Worker(new URL(...))`.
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
  if (captured === undefined) throw new Error('createWorker made no Worker');
  return captured;
}

function acquireOwnedWorker(
  owner: FrameWindow,
  key: string,
  [url, options]: WorkerArguments,
): PageWorker {
  const groups =
    (owner[ownedGroupsKey] ??= new owner.Map<string, OwnedGroup>());
  let group = groups.get(key);
  if (group === undefined) {
    group = new owner.Object() as OwnedGroup;
    group.worker = new owner.Worker(url, options);
    group.runningCards = 0;
    groups.set(key, group);
  }
  group.runningCards += 1;

  const { worker } = group;
  const joined = group;
  return {
    receiver: worker,
    errors: worker,
    release() {
      joined.runningCards -= 1;
      if (joined.runningCards > 0) return;
      groups.delete(key);
      worker.terminate();
    },
  };
}

/** Every frame of the page. Frames inside a shadow root are not listed. */
function* walkFrames(frame: Window): Generator<Window> {
  yield frame;
  for (let index = 0; index < frame.length; index += 1) {
    yield* walkFrames(frame[index] as Window);
  }
}

function isListed(top: Window): boolean {
  for (const frame of walkFrames(top)) if (frame === window) return true;
  return false;
}

function findSharedWorkerName(top: Window, key: string): string | undefined {
  for (const frame of walkFrames(top)) {
    try {
      const group = (frame as FrameWindow)[sharedGroupsKey]?.get(key);
      if (group !== undefined) return group.name;
    } catch {
      // This frame is cross-origin.
    }
  }
  return undefined;
}

function acquireSharedWorker(
  key: string,
  [url, options]: WorkerArguments,
): PageWorker | undefined {
  const top = window.top as Window;
  // Other frames could not find the name in a frame that is not listed.
  if (!isListed(top)) return undefined;

  const name = findSharedWorkerName(top, key)
    ?? [options?.name, ...crypto.getRandomValues(new Uint32Array(4))].join('-');
  let worker: SharedWorker;
  try {
    worker = new SharedWorker(url, { ...options, name });
  } catch {
    // Not supported, or blocked for this frame, such as by its sandbox.
    return undefined;
  }

  const groups = ((window as FrameWindow)[sharedGroupsKey] ??= new Map());
  const group = groups.get(key) ?? { name, runningCards: 0 };
  group.runningCards += 1;
  groups.set(key, group);

  return {
    receiver: worker.port,
    errors: worker,
    release() {
      group.runningCards -= 1;
      if (group.runningCards === 0) groups.delete(key);
      // Nobody can look up the name anymore, so nobody joins a closing Worker.
      if (findSharedWorkerName(top, key) === undefined) {
        // web-core's `closeSharedWorkerMessage`: its Worker ends itself.
        worker.port.postMessage('close');
      }
      worker.port.close();
    },
  };
}

/**
 * Joins the Worker this page uses for `groupId`, or answers `undefined` if
 * this frame cannot share a Worker with other frames.
 */
export function acquirePageWorker(
  groupId: number,
  createWorker: () => Worker,
): PageWorker | undefined {
  const args = captureWorkerArguments(createWorker);
  // Builds with different Worker scripts may not understand each other.
  const key = `${String(groupId)}:${String(args[0])}`;
  const owner = findOwner();
  return owner === undefined
    ? acquireSharedWorker(key, args)
    : acquireOwnedWorker(owner, key, args);
}
