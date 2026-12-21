// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type {
  ResponseBodyPortMessage,
  TransferredResponse,
} from '../../types/index.js';

/**
 * The options of a {@link LynxFetchEvent}.
 */
export interface LynxFetchEventInit extends EventInit {
  /**
   * The request that is about to be fetched.
   */
  request: Request;
}

const responses = new WeakMap<LynxFetchEvent, Promise<Response>>();

/**
 * The `fetch` event of `<lynx-view>`, fired before the view fetches a resource
 * so that the page can provide the response, the way a service worker's
 * `FetchEvent` does.
 *
 * It is fired for the template bundles of the view (the card, its lazy
 * components and its external bundles), for external Lynx XML scripts and
 * styles over HTTP(S), and for scripts loaded asynchronously by the background
 * thread over HTTP(S). It bubbles and is composed, so a
 * listener on an ancestor can answer for several views; the view is the
 * event's `target`.
 *
 * Call {@link LynxFetchEvent.respondWith | respondWith()} synchronously in the
 * listener to provide the response. Otherwise the view fetches the request
 * itself, as it does without a listener. A template bundle that was already
 * loaded by any view in the document is reused without a new event.
 *
 * The response body is read by the thread that needs it, not by the page:
 * `respondWith()` only hands the body stream over.
 *
 * @example
 * ```ts
 * view.addEventListener('fetch', (event) => {
 *   const fetchEvent = event as LynxFetchEvent;
 *   const { request } = fetchEvent;
 *   if (new URL(request.url).pathname.endsWith('.web.bundle')) {
 *     fetchEvent.respondWith(
 *       caches.match(request).then((cached) => cached ?? fetch(request)),
 *     );
 *   }
 * });
 * ```
 */
export class LynxFetchEvent extends Event {
  /**
   * The request the view is about to fetch.
   */
  readonly request: Request;

  constructor(type: string, init: LynxFetchEventInit) {
    super(type, init);
    this.request = init.request;
  }

  /**
   * Provides the response to the request instead of letting the view fetch it.
   *
   * It must be called synchronously while the event is dispatched, at most
   * once, and stops the event from reaching other listeners. The fetch fails
   * with a network error if `response` rejects or does not resolve to a
   * `Response` whose body is unused, or if the response is an error, opaque or
   * opaque-redirect response (see `Response.type`).
   *
   * @throws `InvalidStateError` `DOMException` when called after the dispatch
   * or more than once.
   */
  respondWith(response: Response | PromiseLike<Response>): void {
    if (this.eventPhase === 0 /* Event.NONE */) {
      throw new DOMException(
        'respondWith() must be called synchronously in a fetch event listener.',
        'InvalidStateError',
      );
    }
    if (responses.has(this)) {
      throw new DOMException(
        'respondWith() has already been called.',
        'InvalidStateError',
      );
    }
    this.stopImmediatePropagation();
    responses.set(this, Promise.resolve(response));
  }
}

/**
 * A {@link TransferredResponse} with the objects to transfer when posting it.
 */
export interface TransferableResponse {
  response: TransferredResponse;
  transfer: Transferable[];
}

let streamsTransferable: boolean | undefined;

/**
 * Whether this browser can transfer a `ReadableStream` through `postMessage`.
 * Older Safari releases cannot.
 */
export function canTransferStreams(): boolean {
  if (streamsTransferable === undefined) {
    const { port1, port2 } = new MessageChannel();
    try {
      const stream = new ReadableStream();
      port1.postMessage(stream, [stream as unknown as Transferable]);
      streamsTransferable = true;
    } catch {
      streamsTransferable = false;
    } finally {
      port1.close();
      port2.close();
    }
  }
  return streamsTransferable;
}

function brandOf(value: unknown): string {
  return Object.prototype.toString.call(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Forwards `stream` to the other end of `port`, transferring the buffer of
 * each chunk instead of copying it.
 */
export function pumpStreamToPort(
  stream: ReadableStream<unknown>,
  port: MessagePort,
): void {
  const reader = stream.getReader();
  // The only message the reading side sends is a cancellation.
  port.onmessage = () => {
    reader.cancel().catch(() => {});
    port.close();
  };
  const post = (
    message: ResponseBodyPortMessage,
    transfer: Transferable[] = [],
  ) => port.postMessage(message, transfer);
  void (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          post({ type: 'done' });
          return;
        }
        if (!ArrayBuffer.isView(value)) {
          throw new TypeError('The response body must be a stream of bytes.');
        }
        let chunk = new Uint8Array(
          value.buffer,
          value.byteOffset,
          value.byteLength,
        );
        // Another chunk may be a view of the same buffer, and a shared buffer
        // cannot be transferred at all.
        if (
          chunk.byteOffset !== 0
          || chunk.byteLength !== chunk.buffer.byteLength
          || brandOf(chunk.buffer) !== '[object ArrayBuffer]'
        ) {
          chunk = chunk.slice();
        }
        post({ type: 'chunk', chunk }, [chunk.buffer]);
      }
    } catch (error) {
      post({ type: 'error', message: errorMessage(error) });
    }
  })();
}

/**
 * Checks a value given to `respondWith()` the way a service worker's fetch does,
 * and prepares it to be posted to the worker that reads its body.
 *
 * @throws `TypeError` for anything that would be a network error.
 */
export function transferResponse(
  response: unknown,
  streams: boolean = canTransferStreams(),
): TransferableResponse {
  if (brandOf(response) !== '[object Response]') {
    throw new TypeError('respondWith() did not resolve to a Response.');
  }
  const { type, status, statusText, headers, body, bodyUsed } =
    response as Response;
  if (type === 'error' || type === 'opaque' || type === 'opaqueredirect') {
    throw new TypeError(`respondWith() resolved to an ${type} response.`);
  }
  if (bodyUsed || body?.locked) {
    throw new TypeError('The body of the response is already used.');
  }
  const transfer: Transferable[] = [];
  let transferredBody: TransferredResponse['body'] = null;
  if (body) {
    if (streams) {
      transferredBody = { type: 'stream', stream: body };
      transfer.push(body as unknown as Transferable);
    } else {
      const { port1, port2 } = new MessageChannel();
      pumpStreamToPort(body, port1);
      transferredBody = { type: 'port', port: port2 };
      transfer.push(port2);
    }
  }
  return {
    response: {
      status,
      statusText,
      headers: [...headers],
      body: transferredBody,
    },
    transfer,
  };
}

/**
 * Fires a `fetch` event for `request` on `target`.
 *
 * @returns `undefined` when no listener called `respondWith()`, so the caller
 * fetches the request itself. Otherwise the response to post to the thread
 * that reads it; the promise rejects with a `TypeError` for a network error.
 */
export function dispatchFetchEvent(
  target: EventTarget,
  request: Request,
): Promise<TransferableResponse> | undefined {
  const event = new LynxFetchEvent('fetch', {
    request,
    bubbles: true,
    composed: true,
  });
  target.dispatchEvent(event);
  const response = responses.get(event);
  if (!response) {
    return undefined;
  }
  return response.then(
    (value) => transferResponse(value),
    (reason) => {
      throw new TypeError(
        `The fetch event response was rejected: ${errorMessage(reason)}`,
        { cause: reason },
      );
    },
  );
}
