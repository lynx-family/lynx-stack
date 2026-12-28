// Copyright (C) 2025 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Derived from `packages/web-platform/web-core`,
// `ts/client/mainthread/Background.ts`.
//
// A card's place in a background-thread (BTS) Worker: which Worker the card runs
// in, and when the Worker ends. What the card and the page say to each other
// there is `background-thread.ts`'s.
//
// The views of one document that carry the same `lynx-group-id` share a
// Worker, web-core's rule (`Background.ts`); a view without one has a Worker
// of its own. With `lynx-group-scope="page"` the group is that of the page's
// same-origin frames (`page-worker-group.ts`), or the document's, with a
// warning, where frames cannot share one. So an instance does not own a
// Worker: it joins and leaves, and the last card to leave ends the Worker.
//
// A frame that is removed or navigates while the page's Worker goes on
// disconnects none of its views. `pagehide` is where that shows, and what is
// posted there must be posted synchronously.

import type { LynxGroupScope } from '../client/types.ts';
import { acquirePageWorker, type PageWorker } from './page-worker-group.ts';

export interface BackgroundWorker {
  /** Takes the start message of the card. */
  readonly receiver: Worker | MessagePort;
  /** Leaves the Worker, which ends when this was the last card there. */
  leave(): void;
}

function createWorker(): Worker {
  return new Worker(new URL('../background/index.js', import.meta.url), {
    type: 'module',
    name: 'lynx-bg',
  });
}

interface Group {
  worker: Worker;
  cards: number;
}

const documentGroups = new Map<number, Group>();

function joinDocumentGroup(id: number): PageWorker {
  const group = documentGroups.get(id) ?? { worker: createWorker(), cards: 0 };
  documentGroups.set(id, group);
  group.cards += 1;
  return {
    receiver: group.worker,
    errors: group.worker,
    release() {
      group.cards -= 1;
      if (group.cards > 0) return;
      documentGroups.delete(id);
      group.worker.terminate();
    },
  };
}

function ownWorker(): PageWorker {
  const worker = createWorker();
  return {
    receiver: worker,
    errors: worker,
    release() {
      worker.terminate();
    },
  };
}

/** The page's Worker for a view that asks for it, or `undefined` with a warning. The texts are web-core's. */
function joinPageGroup(
  id: number | undefined,
  scope: string,
): PageWorker | undefined {
  if (scope === 'document') return undefined;
  if (scope !== 'page') {
    console.warn(
      `[lynx-web] Unknown lynx-group-scope "${scope}", using "document" instead.`,
    );
    return undefined;
  }
  if (id === undefined) {
    console.warn(
      '[lynx-web] lynx-group-scope="page" has no effect without lynx-group-id.',
    );
    return undefined;
  }
  const pageWorker = acquirePageWorker(id, createWorker);
  if (pageWorker === undefined) {
    console.warn(
      '[lynx-web] lynx-group-scope="page" cannot share a worker from this frame, using "document" instead. Without a same-origin page, it needs SharedWorker, and this frame must not be inside a shadow root.',
    );
  }
  return pageWorker;
}

/**
 * Joins the BTS Worker of `groupId`, or starts one for this card alone.
 * `failed` hears that the Worker could not be loaded, and `hidden` that the
 * frame is going away while its page's Worker may go on.
 */
export function joinBackgroundWorker(
  groupId: number | undefined,
  groupScope: LynxGroupScope,
  failed: (error: Error) => void,
  hidden: () => void,
): BackgroundWorker {
  const pageWorker = joinPageGroup(groupId, groupScope);
  const { receiver, errors, release } = pageWorker
    ?? (groupId === undefined ? ownWorker() : joinDocumentGroup(groupId));
  // What a script of the Worker throws and nothing catches arrives as an
  // `ErrorEvent`, which the browser logs; it ends no card.
  const failedToLoad = (event: Event): void => {
    if ('message' in event) return;
    failed(new Error('the BTS Worker failed to load'));
  };
  const onPageHide = (event: PageTransitionEvent): void => {
    // The whole page enters the back/forward cache and may come back.
    if (!event.persisted) hidden();
  };
  errors.addEventListener('error', failedToLoad);
  if (pageWorker !== undefined) {
    window.addEventListener('pagehide', onPageHide);
  }
  let left = false;
  return {
    receiver,
    leave() {
      if (left) return;
      left = true;
      window.removeEventListener('pagehide', onPageHide);
      errors.removeEventListener('error', failedToLoad);
      release();
    },
  };
}
