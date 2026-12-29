// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// What the page does for a card that asks it (`PageRequests` in `protocol.ts`),
// for its main-thread or its background script: the calls into the element's
// handlers, its events, and the document's decode worker.
//
// The card is in the engine's Worker, and so is the end of the channel to its
// background script. So an answer that transfers something does it twice: the
// message names its transferables too, for the next hop.
//
// A handler's own failure is the caller's to hear. An answer that cannot be
// cloned is a failure as well.

import type { LynxViewElement } from '../client/lynx-view.ts';
import { describedError } from '../shared/describe.ts';
import type {
  BundleSections,
  LoadedBundle,
  NapiDispatchMessage,
  PageAnswerMessage,
  PageRequestMessage,
  PageRequests,
  Transferring,
} from './protocol.ts';
import { decodeBundle, loadBundle, viewFetchEvent } from './resource-loader.ts';

export interface PageRequestHost {
  readonly element: LynxViewElement;
  /** The absolute URL of the card's bundle. */
  readonly cardUrl: string;
  post(
    message: PageAnswerMessage | NapiDispatchMessage,
    transfer: Transferable[],
  ): void;
  reportError(error: Error, release: string): void;
  /** Takes over the blob URLs of a container's background scripts. */
  own(manifest: LoadedBundle['manifest']): void;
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
    async loadBundle(url) {
      const bundle = await loadBundle(element, url);
      host.own(bundle.manifest);
      return bundle;
    },
    decodeBundle: (bytes) =>
      decodeBundle(cardUrl, bytes as Uint8Array<ArrayBuffer>),
    dispatchFetchEvent: (url) => viewFetchEvent(element, url),
    nativeModulesCall: (name, data, module): unknown =>
      element.onNativeModulesCall?.(name, data, module),
    napiModulesCall: (name, data, module) =>
      element.onNapiModulesCall?.(name, data, module, element, (event) => {
        host.post({ type: 'napiDispatch', data: event }, []);
      }),
    dispatchViewEvent(type, detail) {
      element.dispatchEvent(
        new CustomEvent(type, {
          detail,
          bubbles: true,
          cancelable: true,
          composed: true,
        }),
      );
    },
    reportError(error, release) {
      host.reportError(error, release);
    },
    reload() {
      element.reload();
    },
  };

  const transferOf = (call: keyof PageRequests, value: unknown) => {
    switch (call) {
      case 'loadBundle':
        return buffersOf((value as LoadedBundle).sections);
      case 'decodeBundle':
        return buffersOf(value as BundleSections);
      case 'dispatchFetchEvent':
      case 'napiModulesCall':
        return (value as Transferring | undefined)?.transfer ?? [];
      default:
        return [];
    }
  };

  return async ({ id, call, args }) => {
    const run = calls[call] as (...given: unknown[]) => unknown;
    if (id === undefined) {
      run(...args);
      return;
    }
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
