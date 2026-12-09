// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import './jsdom.js';
import { Rpc } from '@lynx-js/web-worker-rpc';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  rstest,
  test,
} from '@rstest/core';
import {
  dispatchFetchEvent,
  LynxFetchEvent,
  transferResponse,
  type TransferableResponse,
} from '../ts/client/mainthread/LynxFetchEvent.js';
import {
  reviveResponse,
  toInterceptedUrl,
} from '../ts/client/transferredResponse.js';
import { registerFetchEventHandler } from '../ts/client/mainthread/crossThreadHandlers/registerFetchEventHandler.js';
import { createFetchWithEvent } from '../ts/client/background/background-apis/createFetchWithEvent.js';
import { createChunkLoading } from '../ts/client/background/background-apis/createChunkLoading.js';
import type { LynxViewInstance } from '../ts/client/mainthread/LynxViewInstance.js';
import type {
  BundleInitReturnObj,
  TransferredResponse,
} from '../ts/types/index.js';

/** Posts a response across a real channel, as the worker messages do. */
function post(transferable: TransferableResponse): Promise<Response> {
  const { port1, port2 } = new MessageChannel();
  return new Promise((resolve) => {
    port2.onmessage = (event: MessageEvent<TransferredResponse>) => {
      port1.close();
      port2.close();
      resolve(reviveResponse(event.data));
    };
    port1.postMessage(transferable.response, transferable.transfer);
  });
}

function captureEvent(target: EventTarget): LynxFetchEvent[] {
  const events: LynxFetchEvent[] = [];
  target.addEventListener('fetch', (event) => {
    events.push(event as LynxFetchEvent);
  });
  return events;
}

const request = () => new Request('https://example.com/main.web.bundle');

describe('LynxFetchEvent', () => {
  test('is not answered when no listener calls respondWith()', () => {
    const view = document.createElement('div');
    expect(dispatchFetchEvent(view, request())).toBeUndefined();

    const events = captureEvent(view);
    expect(dispatchFetchEvent(view, request())).toBeUndefined();
    expect(events).toHaveLength(1);
    expect(events[0]).toBeInstanceOf(LynxFetchEvent);
    expect(events[0]!.request.url).toBe('https://example.com/main.web.bundle');
  });

  test('bubbles to an ancestor that answers for its views', async () => {
    const parent = document.createElement('div');
    const view = document.createElement('div');
    parent.append(view);
    parent.addEventListener('fetch', (event) => {
      expect(event.target).toBe(view);
      (event as LynxFetchEvent).respondWith(new Response('from parent'));
    });

    const response = await post((await dispatchFetchEvent(view, request()))!);
    expect(await response.text()).toBe('from parent');
  });

  test('respondWith() stops the other listeners and works once', async () => {
    const view = document.createElement('div');
    const parent = document.createElement('div');
    parent.append(view);
    const later = rstest.fn();
    let secondCall: unknown;
    view.addEventListener('fetch', (event) => {
      const fetchEvent = event as LynxFetchEvent;
      fetchEvent.respondWith(new Response('first'));
      try {
        fetchEvent.respondWith(new Response('second'));
      } catch (error) {
        secondCall = error;
      }
    });
    view.addEventListener('fetch', later);
    parent.addEventListener('fetch', later);

    const response = await post((await dispatchFetchEvent(view, request()))!);
    expect(await response.text()).toBe('first');
    expect(later).not.toHaveBeenCalled();
    expect(secondCall).toBeInstanceOf(DOMException);
    expect((secondCall as DOMException).name).toBe('InvalidStateError');
  });

  test('respondWith() after the dispatch throws InvalidStateError', () => {
    const view = document.createElement('div');
    const events = captureEvent(view);
    expect(dispatchFetchEvent(view, request())).toBeUndefined();
    expect(() => events[0]!.respondWith(new Response('late'))).toThrow(
      expect.objectContaining({ name: 'InvalidStateError' }),
    );
  });

  test.each([
    ['a rejected promise', () => Promise.reject(new Error('offline'))],
    ['an error response', () => Response.error()],
    ['a value that is not a Response', () => 'text' as unknown as Response],
    ['a used body', () => {
      const response = new Response('used');
      void response.text();
      return response;
    }],
  ])('fails with a network error for %s', async (_, respond) => {
    const view = document.createElement('div');
    view.addEventListener('fetch', (event) => {
      (event as LynxFetchEvent).respondWith(respond());
    });
    await expect(dispatchFetchEvent(view, request())).rejects.toBeInstanceOf(
      TypeError,
    );
  });
});

describe('transferResponse', () => {
  test('transfers the body stream with the status and headers', async () => {
    const transferable = transferResponse(
      new Response('hello', {
        status: 201,
        statusText: 'Created',
        headers: { 'x-lynx': '1' },
      }),
      true,
    );
    expect(transferable.response.body?.type).toBe('stream');
    expect(transferable.transfer).toHaveLength(1);

    const response = await post(transferable);
    expect(response.status).toBe(201);
    expect(response.statusText).toBe('Created');
    expect(response.headers.get('x-lynx')).toBe('1');
    expect(await response.text()).toBe('hello');
  });

  test('sends a body without one', async () => {
    const transferable = transferResponse(
      new Response(null, { status: 404 }),
      true,
    );
    expect(transferable.response.body).toBeNull();
    expect(transferable.transfer).toHaveLength(0);
    const response = await post(transferable);
    expect(response.status).toBe(404);
    expect(response.body).toBeNull();
  });

  test('streams the chunks through a port without a transferable stream', async () => {
    const owned = new Uint8Array([1, 2, 3]);
    const shared = new Uint8Array([4, 5, 6, 7]);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(owned);
        // Two views of one buffer: the first must not detach the second.
        controller.enqueue(shared.subarray(0, 2));
        controller.enqueue(shared.subarray(2));
        controller.close();
      },
    });
    const transferable = transferResponse(new Response(body), false);
    expect(transferable.response.body?.type).toBe('port');

    const response = await post(transferable);
    expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([
      1,
      2,
      3,
      4,
      5,
      6,
      7,
    ]);
    // A chunk that owns its buffer is transferred, the others are copied.
    expect(owned.byteLength).toBe(0);
    expect(shared.byteLength).toBe(4);
  });

  test('forwards a body error through the port', async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1]));
        controller.error(new Error('connection reset'));
      },
    });
    const response = await post(transferResponse(new Response(body), false));
    await expect(response.text()).rejects.toThrow('connection reset');
  });

  test('cancels the source when the reader cancels the port stream', async () => {
    const cancel = rstest.fn();
    const body = new ReadableStream<Uint8Array>({
      pull() {
        return new Promise(() => {});
      },
      cancel,
    });
    const response = await post(transferResponse(new Response(body), false));
    await response.body!.cancel();
    await expect.poll(() => cancel.mock.calls.length).toBe(1);
  });
});

describe('toInterceptedUrl', () => {
  test('resolves http(s) urls and skips the other schemes', () => {
    expect(toInterceptedUrl('https://example.com/a.js')).toBe(
      'https://example.com/a.js',
    );
    expect(toInterceptedUrl('/chunk.js')).toBe('http://localhost/chunk.js');
    expect(toInterceptedUrl('blob:http://localhost/1')).toBeUndefined();
    expect(toInterceptedUrl('data:text/javascript,1')).toBeUndefined();
  });
});

describe('background thread fetch', () => {
  let ports: MessagePort[];
  let view: HTMLElement;
  let fetchWithEvent: (url: string) => Promise<Response>;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    const { port1, port2 } = new MessageChannel();
    ports = [port1, port2];
    view = document.createElement('div');
    registerFetchEventHandler(
      new Rpc(port1, 'main-to-bg'),
      { parentDom: view } as unknown as LynxViewInstance,
    );
    fetchWithEvent = createFetchWithEvent(new Rpc(port2, 'bg-to-main'));
    globalThis.fetch = rstest.fn(() =>
      Promise.resolve(new Response('from network'))
    );
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    ports.forEach((port) => port.close());
  });

  test('reads the response given to respondWith()', async () => {
    const events = captureEvent(view);
    view.addEventListener('fetch', (event) => {
      (event as LynxFetchEvent).respondWith(new Response('from listener'));
    });

    const response = await fetchWithEvent('https://example.com/chunk.js');
    expect(await response.text()).toBe('from listener');
    expect(events[0]!.request.url).toBe('https://example.com/chunk.js');
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  test('fetches the resolved url itself when no listener responds', async () => {
    const events = captureEvent(view);
    const response = await fetchWithEvent('/chunk.js');
    expect(await response.text()).toBe('from network');
    expect(events[0]!.request.url).toBe('http://localhost/chunk.js');
    expect(globalThis.fetch).toHaveBeenCalledWith('http://localhost/chunk.js');
  });

  test('does not fire the event for a blob url', async () => {
    const events = captureEvent(view);
    await fetchWithEvent('blob:http://localhost/chunk');
    expect(events).toHaveLength(0);
    expect(globalThis.fetch).toHaveBeenCalledWith(
      'blob:http://localhost/chunk',
    );
  });

  test('fails with a network error', async () => {
    view.addEventListener('fetch', (event) => {
      (event as LynxFetchEvent).respondWith(Response.error());
    });
    await expect(fetchWithEvent('https://example.com/chunk.js')).rejects
      .toBeInstanceOf(TypeError);
  });

  test('rejects a url it cannot request with a TypeError', async () => {
    await expect(fetchWithEvent('https://user:secret@example.com/chunk.js'))
      .rejects.toBeInstanceOf(TypeError);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  /** Settles with the arguments `loadScriptAsync` calls its callback with. */
  const loadScriptAsync = (url: string) =>
    new Promise<[string | null, BundleInitReturnObj | undefined]>(
      (resolve) => {
        createChunkLoading('/main.web.bundle', 'react', fetchWithEvent)
          .loadScriptAsync(
            url,
            (message, exports) => resolve([message, exports]),
            '/main.web.bundle',
          );
      },
    );

  test('loads an async script through the event', async () => {
    view.addEventListener('fetch', (event) => {
      (event as LynxFetchEvent).respondWith(
        new Response('module.exports = 42;'),
      );
    });
    const [message, bundle] = await loadScriptAsync(
      'https://example.com/async-chunk.js',
    );
    expect(message).toBeNull();
    expect(bundle!.init({ tt: { NativeModules: {} } } as never)).toBe(42);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  test('reports a rejected respondWith() to the loadScriptAsync callback', async () => {
    view.addEventListener('fetch', (event) => {
      (event as LynxFetchEvent).respondWith(
        Promise.reject(new Error('offline')),
      );
    });
    const [message, bundle] = await loadScriptAsync(
      'https://example.com/async-chunk.js',
    );
    expect(message).toContain('offline');
    expect(bundle).toBeUndefined();
  });

  test('reports a failed status to the loadScriptAsync callback', async () => {
    globalThis.fetch = rstest.fn(() =>
      Promise.resolve(new Response('', { status: 404 }))
    );
    const [message, bundle] = await loadScriptAsync(
      'https://example.com/async-chunk.js',
    );
    expect(message).toContain('status: 404');
    expect(bundle).toBeUndefined();
  });
});
