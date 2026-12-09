// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

/**
 * The body of a {@link TransferredResponse}.
 *
 * `stream` is the response body itself, transferred. Where the browser cannot
 * transfer a `ReadableStream`, the main thread reads the body and posts each
 * chunk to `port` with its `ArrayBuffer` transferred (see
 * {@link ResponseBodyPortMessage}).
 */
export type TransferredResponseBody =
  | { type: 'stream'; stream: ReadableStream<Uint8Array> }
  | { type: 'port'; port: MessagePort };

/**
 * A `Response` given to `respondWith()` on the main thread, in a form that can
 * be posted to the worker that asked for it. The body is never read on the main
 * thread beyond forwarding its chunks.
 */
export interface TransferredResponse {
  status: number;
  statusText: string;
  headers: [name: string, value: string][];
  body: TransferredResponseBody | null;
}

/**
 * The messages on a {@link TransferredResponseBody} port, main thread to
 * worker. The worker posts `{ type: 'cancel' }` back when it stops reading.
 */
export type ResponseBodyPortMessage =
  | { type: 'chunk'; chunk: Uint8Array }
  | { type: 'done' }
  | { type: 'error'; message: string };

/**
 * The answer of the main thread to a worker's fetch:
 * - `undefined`: no listener called `respondWith()`; the worker fetches the
 *   resource itself.
 * - `{ response }`: the response to use.
 * - `{ error }`: the fetch fails with a network error.
 */
export type FetchEventResult =
  | { response: TransferredResponse }
  | { error: string }
  | undefined;
