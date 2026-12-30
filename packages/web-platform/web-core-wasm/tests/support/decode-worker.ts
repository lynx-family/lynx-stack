// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The decode worker of the page for a test in Node, which has no `Worker`: the
// program `pnpm turbo build` leaves in `dist/decode-worker/`, run in the test's
// own realm. The two sides speak over a `MessageChannel`, so a message is cloned
// and arrives a task later, as one of a Worker does.
//
// The network is a function of the test, which answers a request by its path.
// The worker's own files are read from disk.
//
// The program is imported by URL, so that the test's bundler leaves it and its
// references to its other files alone. A module runs once in a realm, so a test
// file has one worker.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const program = pathToFileURL(
  path.resolve(import.meta.dirname, '../../dist/decode-worker/index.js'),
).href;

/** The URL of each worker that was made. */
export const workers: string[] = [];

/** A request the worker made of the network. */
export interface Asked {
  path: string;
  accept: string | null;
}
export const asked: Asked[] = [];

class DecodeWorker extends EventTarget {
  readonly #port: MessagePort;

  constructor(url: string | URL) {
    super();
    workers.push(String(url));
    const { port1, port2 } = new MessageChannel();
    this.#port = port1;
    port1.onmessage = ({ data }) => {
      this.dispatchEvent(new MessageEvent('message', { data }));
    };
    Object.assign(globalThis, {
      self: globalThis,
      postMessage: (message: unknown) => {
        port2.postMessage(message);
      },
    });
    Object.defineProperty(globalThis, 'onmessage', {
      configurable: true,
      set: (handler: MessagePort['onmessage']) => {
        port2.onmessage = handler;
      },
    });
    void import(/* webpackIgnore: true */ program);
  }

  postMessage(message: unknown, transfer: Transferable[]): void {
    this.#port.postMessage(message, transfer);
  }

  /** Lets the process end. */
  terminate(): void {
    this.#port.close();
  }
}

/**
 * Puts `Worker` and `fetch` in place. `answer` is the network, by the path of a
 * URL of `http:`; it has nothing for a path that is not found.
 */
export function installDecodeWorker(
  answer: (path: string) => BodyInit | undefined,
): void {
  const { fetch } = globalThis;
  Object.assign(globalThis, {
    Worker: DecodeWorker,
    fetch: async (input: string | URL, init?: RequestInit) => {
      const url = new URL(input);
      if (url.protocol === 'file:') {
        return new Response(await readFile(url), {
          headers: { 'Content-Type': 'application/wasm' },
        });
      }
      if (url.protocol !== 'http:') return fetch(input, init);
      asked.push({
        path: url.pathname,
        accept: new Headers(init?.headers).get('Accept'),
      });
      const body = answer(url.pathname);
      return body === undefined
        ? new Response(null, { status: 404, statusText: 'Not Found' })
        : new Response(body);
    },
  });
}
