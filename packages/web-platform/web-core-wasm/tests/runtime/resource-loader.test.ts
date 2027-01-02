// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// How the page loads a bundle (`ts/runtime/resource-loader.ts`) directly for
// binary `.web.bundle` archives and via the engine's Worker for buildless Lynx
// XML: the request and its `fetch` event, what a load answers for a bundle, for
// Lynx XML and for what is neither, that a bundle which breaks in a later
// section gives nothing, and that loads of one URL do not mix.
//
// What a view makes of a load is in
// `web-core-e2e/tests/web-core-wasm/bundle.spec.ts`, with the browser's own
// Worker and network.

import { encodeLynxXML } from '@lynx-js/web-core/encode';
import type { LynxFetchEvent } from '@lynx-js/web-core/decode-worker/client';
import { beforeEach, describe, expect, rstest, test } from '@rstest/core';

import type {
  BundleSections,
  LoadedBundle,
} from '../../ts/runtime/protocol.ts';
import { bundleSections } from '../support/bundle-sections.ts';

interface Asked {
  path: string;
  accept: string | null;
}
const asked: Asked[] = [];
const workers: string[] = [];

class MockEngineXmlWorker extends EventTarget {
  constructor(url: string | URL) {
    super();
    workers.push(String(url));
  }

  postMessage(data: { compileXml?: number; source?: string }): void {
    if (data.compileXml === undefined || data.source === undefined) return;
    const id = data.compileXml;
    const compiled = encodeLynxXML(data.source);
    queueMicrotask(() => {
      const answer = compiled.success
        ? { compiledXml: id, bytes: Uint8Array.from(compiled.buffer) }
        : { compiledXml: id, error: compiled.message };
      this.dispatchEvent(new MessageEvent('message', { data: answer }));
    });
  }

  terminate(): void {}
}

const xml = (color: string, more = ''): string =>
  `<lynx engine-version="4.2"><style>.a { color: ${color} }</style><script thread="main">
const page = __CreatePage('0', 0)
__SetClasses(page, 'a')
__FlushElementTree()
</script>${more}</lynx>`;

function encode(color: string): Uint8Array<ArrayBuffer> {
  const encoded = encodeLynxXML(xml(color));
  if (!encoded.success) throw new Error(encoded.message);
  return Uint8Array.from(encoded.buffer);
}
const red = encode('red');
const blue = encode('blue');

const withBackground = (more = ''): string =>
  xml('red', `<script thread="background">globalThis.ran = 1</script>${more}`);

const files: Record<string, BodyInit> = {
  '/red.web.bundle': red,
  '/blue.web.bundle': blue,
  '/cut.web.bundle': red.subarray(0, red.length - 20),
  // An empty section with a label no bundle has.
  '/label.web.bundle': Uint8Array.from([...red, 8, 0, 0, 0, 0, 0, 0, 0]),
  '/card.xml': xml('red'),
  '/two.xml': withBackground(),
  '/named-script.xml': withBackground(
    '<script thread="background" src="https://cards.example/a.js"></script>',
  ),
  '/named-style.xml': withBackground(
    '<style src="https://cards.example/a.css"></style>',
  ),
  '/several.xml': withBackground('<script thread="background">1</script>'),
  '/other.bin': 'neither a bundle nor a card',
  '/card.json': '{"styleInfo":{}}',
};

const ORIGIN = 'http://cards.example';

const nativeFetch = globalThis.fetch;
Object.assign(globalThis, {
  Worker: MockEngineXmlWorker,
  fetch: async (input: string | URL, init?: RequestInit) => {
    const url = new URL(input);
    if (url.protocol !== 'http:') return nativeFetch(input, init);
    asked.push({
      path: url.pathname,
      accept: new Headers(init?.headers).get('Accept'),
    });
    const body = files[url.pathname];
    return body === undefined
      ? new Response(null, { status: 404, statusText: 'Not Found' })
      : new Response(body);
  },
});
const { loadBundle, viewFetchEvent } = await import(
  '../../ts/runtime/resource-loader.ts'
);

function load(
  path: string,
  listener?: (event: LynxFetchEvent) => void,
): Promise<LoadedBundle> {
  const target = new EventTarget();
  if (listener !== undefined) {
    target.addEventListener('fetch', listener as (event: Event) => void);
  }
  return loadBundle(target, `${ORIGIN}${path}`);
}

/** A load a listener answers with `response`. */
const answered = (path: string, response: unknown): Promise<LoadedBundle> =>
  load(path, (event) => {
    event.respondWith(response as Promise<Response>);
  });

/** The sections with the configuration as what its JSON says. */
const read = ({ config, ...sections }: BundleSections) => ({
  ...sections,
  config: JSON.parse(config!) as unknown,
});

beforeEach(() => {
  asked.length = 0;
});

describe('a bundle', () => {
  test('is given by its sections, with the bytes it has', async () => {
    const { sections } = await load('/red.web.bundle');
    expect(read(sections)).toEqual(read(bundleSections(red)));
    expect(asked).toEqual([{
      path: '/red.web.bundle',
      accept: 'application/octet-stream, application/json',
    }]);
    expect(workers).toHaveLength(0);
  });

  test('is asked for by a fetch event with the same request', async () => {
    const heard: unknown[] = [];
    await load('/red.web.bundle', ({ type, request, bubbles, composed }) => {
      heard.push([
        type,
        request.url,
        request.headers.get('Accept'),
        bubbles,
        composed,
      ]);
    });
    expect(heard).toEqual([
      ['fetch', `${ORIGIN}/red.web.bundle`, asked[0]?.accept, true, true],
    ]);
  });

  test('comes from a listener in place of the network', async () => {
    const { sections } = await answered('/none', new Response(blue));
    expect(read(sections)).toEqual(read(bundleSections(blue)));
    expect(asked).toEqual([]);
  });

  test('is its own for each of three loads of one URL at once', async () => {
    const path = '/same.web.bundle';
    const later = new Promise((resolve) => setTimeout(resolve, 50));
    const loads = await Promise.allSettled([
      answered(path, later.then(() => new Response(red))),
      answered(path, new Response(blue)),
      answered(path, new Response(files['/cut.web.bundle'])),
    ]);
    const [first, second, third] = loads.map((load) =>
      load.status === 'fulfilled' ? read(load.value.sections) : load.status
    );
    expect(first).toEqual(read(bundleSections(red)));
    expect(second).toEqual(read(bundleSections(blue)));
    expect(third).toBe('rejected');
  });
});

/** The name and the message of what a load fails with. */
const failure = (loading: Promise<LoadedBundle>): Promise<string> =>
  loading.then(() => 'loaded', String);

describe('a load fails', () => {
  test('for a bundle the server does not have', async () => {
    expect(await failure(load('/none')))
      .toBe('Error: Failed to fetch template: Not Found');
  });

  test('for an answer with another status than 200', async () => {
    const response = new Response('x', { status: 201, statusText: 'Created' });
    expect(await failure(answered('/none', response)))
      .toBe('Error: Failed to fetch template: Created');
  });

  test('for an answer that is no response', async () => {
    expect(await failure(answered('/none', 'text')))
      .toBe('TypeError: respondWith() did not resolve to a Response.');
  });

  test('for an answer that rejects', async () => {
    const offline = Promise.reject(new Error('offline'));
    expect(await failure(answered('/none', offline)))
      .toBe('TypeError: The fetch event response was rejected: offline');
  });

  test('for a section nobody knows after whole ones', async () => {
    expect(await failure(load('/label.web.bundle')))
      .toBe('Error: Unknown section label: 8');
  });

  test('for a bundle that is cut and for a file that is none', async () => {
    expect(await failure(load('/cut.web.bundle'))).not.toBe('loaded');
    expect(await failure(load('/other.bin'))).not.toBe('loaded');
  });

  test('for a JSON artifact, with the reason of the worker', async () => {
    expect(await failure(load('/card.json')))
      .toContain('Cannot post raw sections of');
  });
});

describe('Lynx XML', () => {
  /** Whether each script of a load can still be read by its URL. */
  const readable = (urls: string[]): Promise<boolean[]> =>
    Promise.all(
      urls.map((url) =>
        fetch(url).then((response) => response.ok, () => false)
      ),
    );

  test('is compiled to the sections of a bundle', async () => {
    const { sections } = await load('/card.xml');
    expect(Object.keys(sections).toSorted())
      .toEqual(Object.keys(bundleSections(red)).toSorted());
  });

  test('has its background script by path, with a URL that can be read', async () => {
    const { manifest } = await load('/two.xml');
    expect(Object.keys(manifest)).toEqual(['/app-service.js']);
    expect(await readable(Object.values(manifest))).toEqual([true]);
  });

  for (
    const [what, path] of [
      ['a script by URL', '/named-script.xml'],
      ['a style sheet by URL', '/named-style.xml'],
      ['several scripts of one thread', '/several.xml'],
    ] as const
  ) {
    test(`with ${what} is refused, and its script URLs are revoked`, async () => {
      const made = rstest.spyOn(URL, 'createObjectURL');
      try {
        expect(await failure(load(path))).toBe(
          'Error: this card names a script or style sheet by URL, or has several scripts of one thread, which web-core-wasm does not support yet',
        );
        const urls = made.mock.results.map(({ value }) => value as string);
        expect(urls.length).toBeGreaterThan(0);
        expect(await readable(urls)).toEqual(urls.map(() => false));
      } finally {
        made.mockRestore();
      }
    });
  }
});

describe('the fetch of a background script', () => {
  const answerOf = (listener: (event: LynxFetchEvent) => void) => {
    const target = new EventTarget();
    target.addEventListener('fetch', listener as (event: Event) => void);
    return viewFetchEvent(target, `${ORIGIN}/data.json`);
  };

  test('has no answer when no listener responds', async () => {
    const heard: string[] = [];
    expect(
      await answerOf(({ request }) => {
        heard.push(request.url);
      }),
    ).toEqual({ data: undefined });
    expect(heard).toEqual([`${ORIGIN}/data.json`]);
  });

  test('has the response of a listener, whose body is transferred', async () => {
    const { data, transfer } = await answerOf((event) => {
      event.respondWith(new Response('text', { status: 201 }));
    });
    const { response } = data as {
      response: { status: number; body: { stream: ReadableStream } };
    };
    expect(response.status).toBe(201);
    expect(transfer).toEqual([response.body.stream]);
  });

  test('has the message of what a listener fails with', async () => {
    expect(
      await answerOf((event) => {
        event.respondWith(Promise.reject(new Error('offline')));
      }),
    ).toEqual({
      data: { error: 'The fetch event response was rejected: offline' },
    });
  });
});

test('binary bundles spawn no worker and Lynx XML shares the engine worker', async () => {
  await Promise.all([load('/red.web.bundle'), load('/blue.web.bundle')]);
  await load('/card.xml');
  await load('/two.xml');
  expect(workers).toHaveLength(1);
  expect(workers[0]).toContain('engine-worker');
});
