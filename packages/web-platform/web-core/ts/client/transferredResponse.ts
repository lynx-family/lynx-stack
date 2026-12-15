// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

// The worker half of a `fetch` event answered on the main thread: it turns a
// posted `TransferredResponse` back into a `Response`, so the worker reads and
// decodes the body exactly as it would read one it fetched itself.

import type {
  ResponseBodyPortMessage,
  TransferredResponse,
} from '../types/index.js';

/**
 * Reads a body the main thread streams to `port` chunk by chunk.
 */
export function streamFromPort(port: MessagePort): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      port.onmessage = (event: MessageEvent<ResponseBodyPortMessage>) => {
        const message = event.data;
        switch (message.type) {
          case 'chunk':
            controller.enqueue(message.chunk);
            break;
          case 'done':
            port.close();
            controller.close();
            break;
          case 'error':
            port.close();
            controller.error(new TypeError(message.message));
            break;
        }
      };
    },
    cancel() {
      port.postMessage({ type: 'cancel' });
      port.close();
    },
  });
}

/**
 * Rebuilds the `Response` that a `fetch` event listener gave `respondWith()`.
 */
export function reviveResponse(transferred: TransferredResponse): Response {
  const { body, status, statusText, headers } = transferred;
  return new Response(
    body === null
      ? null
      : body.type === 'stream'
      ? body.stream
      : streamFromPort(body.port),
    { status, statusText, headers },
  );
}

/**
 * Whether a worker should let the main thread answer a fetch of `url`.
 *
 * Like a service worker, a `fetch` event is only fired for http(s) requests:
 * the `blob:` urls of decoded bundle chunks are read directly.
 */
export function toInterceptedUrl(url: string): string | undefined {
  try {
    const parsed = new URL(url, globalThis.location?.href);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
      ? parsed.href
      : undefined;
  } catch {
    return undefined;
  }
}
