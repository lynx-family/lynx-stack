// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// What the page does for a card that asks it (`PageRequests` in `protocol.ts`):
// the calls into the document's decode worker.
//
// A handler's own failure is the caller's to hear. An answer that cannot be
// cloned is a failure as well.

import type { LynxViewElement } from '../client/lynx-view.ts';
import { describedError } from '../shared/describe.ts';
import type {
  BundleSections,
  LoadedBundle,
  PageAnswerMessage,
  PageRequestMessage,
  PageRequests,
} from './protocol.ts';
import { decodeBundle, loadBundle } from './resource-loader.ts';

export interface PageRequestHost {
  readonly element: LynxViewElement;
  /** The absolute URL of the card's bundle. */
  readonly cardUrl: string;
  post(message: PageAnswerMessage, transfer: Transferable[]): void;
}

/** The buffers of a bundle's sections, which are the receiver's from then on. */
export function buffersOf(sections: BundleSections): Transferable[] {
  const buffers = Object.values(sections).flatMap((section) =>
    ArrayBuffer.isView(section) ? [section.buffer as ArrayBuffer] : []
  );
  return [...new Set(buffers)];
}

type Calls = {
  [Call in keyof PageRequests]: (
    ...args: Parameters<PageRequests[Call]>
  ) => ReturnType<PageRequests[Call]> | Promise<ReturnType<PageRequests[Call]>>;
};

/** Answers the requests of one card. */
export function pageRequests(
  host: PageRequestHost,
): (message: PageRequestMessage) => void {
  const { element, cardUrl } = host;
  const calls: Calls = {
    loadBundle: (url) => loadBundle(element, url),
    decodeBundle: (bytes) =>
      decodeBundle(cardUrl, bytes as Uint8Array<ArrayBuffer>),
  };

  const transferOf = (call: keyof PageRequests, value: unknown) => {
    switch (call) {
      case 'loadBundle':
        return buffersOf((value as LoadedBundle).sections);
      case 'decodeBundle':
        return buffersOf(value as BundleSections);
      default:
        return [];
    }
  };

  return async ({ id, call, args }) => {
    const run = calls[call] as (...given: unknown[]) => unknown;
    const answer = (
      failed: boolean,
      value: unknown,
      transfer: Transferable[] = [],
    ): void => {
      host.post({ type: 'pageAnswer', id, failed, value }, transfer);
    };
    try {
      const value = await run(...args);
      answer(false, value, transferOf(call, value));
    } catch (error) {
      try {
        answer(true, error);
      } catch {
        answer(true, describedError(error));
      }
    }
  };
}
