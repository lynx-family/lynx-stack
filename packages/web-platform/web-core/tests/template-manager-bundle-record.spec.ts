// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import './jsdom.js';
import { beforeEach, describe, expect, rstest, test } from '@rstest/core';
import { encode, type TasmJSONInfo } from '../ts/encode/index.js';
import type { LynxViewInstance } from '../ts/client/mainthread/LynxViewInstance.js';

// Executes the worker script, which registers its message handler.
await import('../ts/client/decodeWorker/decode.worker.js');
const { templateManager } = await import(
  '../ts/client/mainthread/TemplateManager.js'
);

const tasm: TasmJSONInfo = {
  styleInfo: {},
  manifest: { '/app-service.js': 'globalThis.__bts = 1;' },
  cardType: 'react',
  appType: 'card',
  pageConfig: { enableCSSSelector: true },
  lepusCode: { root: 'globalThis.__mts = 1;' },
  customSections: { 'my-section': { content: 'some content' } },
  elementTemplates: {},
};

const completeRecord = {
  config: {
    cardType: 'react',
    isLazy: 'false',
    enableCSSSelector: 'true',
  },
  lepusCode: { root: expect.stringMatching(/^blob:/) },
  customSections: expect.any(ArrayBuffer),
  styleSheet: expect.anything(),
  backgroundCode: { '/app-service.js': expect.stringMatching(/^blob:/) },
};

type Call = [name: string, ...args: unknown[]];

/**
 * A view that records its callbacks in order. The callbacks that read the
 * record of the bundle also record the part a `LynxViewInstance` reads.
 */
function createView(isDisposed = () => false) {
  const calls: Call[] = [];
  const instance = {
    onPageConfigReady: (config: unknown) => {
      calls.push(['onPageConfigReady', config]);
    },
    onStyleInfoReady: (url: string) => {
      if (isDisposed()) return;
      calls.push([
        'onStyleInfoReady',
        url,
        templateManager.getStyleSheet(url),
      ]);
    },
    onMTSScriptsLoaded: (url: string, isLazy: boolean) => {
      if (isDisposed()) return;
      calls.push([
        'onMTSScriptsLoaded',
        url,
        isLazy,
        templateManager.getBundle(url)?.lepusCode,
      ]);
    },
    onBTSScriptsLoaded: (url: string) => {
      if (isDisposed()) return;
      calls.push([
        'onBTSScriptsLoaded',
        url,
        templateManager.getBundle(url)?.backgroundCode,
      ]);
    },
    backgroundThread: {
      markTiming: (name: string) => {
        calls.push(['markTiming', name]);
      },
    },
  } as unknown as LynxViewInstance;
  return { calls, instance };
}

function load(url: string, instance: Promise<LynxViewInstance>) {
  return templateManager.fetchBundle(
    url,
    instance,
    document.createElement('div'),
    false,
    false,
    false,
    false,
  );
}

function serve(body: BodyInit) {
  globalThis.fetch = rstest.fn(async () => new Response(body));
}

/** Serves `head`, and lets the test decide how the response ends. */
function serveOpenStream(head: Uint8Array) {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  serve(
    new ReadableStream<Uint8Array>({
      start(streamController) {
        controller = streamController;
        controller.enqueue(head);
      },
    }),
  );
  return controller;
}

/** Waits until the callbacks of all the messages handled so far have run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

/** The callbacks a view gets from a bundle that is already loaded. */
function callsFromCache(url: string): Call[] {
  const record = templateManager.getBundle(url)!;
  return [
    ['markTiming', 'decode_start'],
    ['onPageConfigReady', completeRecord.config],
    ['onStyleInfoReady', url, record.styleSheet],
    ['onMTSScriptsLoaded', url, false, record.lepusCode],
    ['onBTSScriptsLoaded', url, record.backgroundCode],
  ];
}

/** The callbacks of the view that loads the bundle, in section order. */
function callsFromLoad(url: string): Call[] {
  const record = templateManager.getBundle(url)!;
  return [
    ['markTiming', 'fetch_start'],
    ['markTiming', 'decode_start'],
    ['onPageConfigReady', completeRecord.config],
    ['onMTSScriptsLoaded', url, false, record.lepusCode],
    ['onStyleInfoReady', url, record.styleSheet],
    ['onBTSScriptsLoaded', url, record.backgroundCode],
    ['markTiming', 'decode_end'],
    ['markTiming', 'load_template_start'],
  ];
}

describe('the record of a loaded bundle', () => {
  beforeEach(() => {
    serve(encode(tasm));
  });

  test('is complete when the view is ready before the load is done', async () => {
    const url = 'http://example.com/record-usual-order';
    const { calls, instance } = createView();

    await load(url, Promise.resolve(instance));
    await settle();

    expect(templateManager.getBundle(url)).toEqual(completeRecord);
    expect(calls).toStrictEqual(callsFromLoad(url));
  });

  test('is complete for a view that is ready after the load is done', async () => {
    const url = 'http://example.com/record-late-view';
    const { calls, instance } = createView();
    const late = Promise.withResolvers<LynxViewInstance>();

    await load(url, late.promise);
    expect(calls).toStrictEqual([]);
    late.resolve(instance);
    await settle();

    expect(templateManager.getBundle(url)).toEqual(completeRecord);
    expect(calls).toStrictEqual(callsFromLoad(url));
  });

  test('is reused by a second view after a late first view', async () => {
    const url = 'http://example.com/record-second-view';
    const late = Promise.withResolvers<LynxViewInstance>();
    await load(url, late.promise);
    late.resolve(createView().instance);
    await settle();

    const second = createView();
    await load(url, Promise.resolve(second.instance));

    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(templateManager.getBundle(url)).toEqual(completeRecord);
    expect(second.calls).toStrictEqual(callsFromCache(url));
  });

  test('is complete for a second view while the first view is not ready', async () => {
    const url = 'http://example.com/record-second-view-first-pending';
    const late = Promise.withResolvers<LynxViewInstance>();
    const whileLoading = createView();
    const afterDone = createView();

    const firstLoad = load(url, late.promise);
    const secondLoad = load(url, Promise.resolve(whileLoading.instance));
    await Promise.all([firstLoad, secondLoad]);
    await load(url, Promise.resolve(afterDone.instance));

    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(templateManager.getBundle(url)).toEqual(completeRecord);
    expect(whileLoading.calls).toStrictEqual(callsFromCache(url));
    expect(afterDone.calls).toStrictEqual(callsFromCache(url));

    const first = createView();
    late.resolve(first.instance);
    await settle();
    expect(first.calls).toStrictEqual(callsFromLoad(url));
  });

  test('is not given to a second view before all sections arrived', async () => {
    const url = 'http://example.com/record-second-view-partial';
    const bytes = encode(tasm);
    // The last section, `Manifest`, is incomplete.
    const response = serveOpenStream(bytes.slice(0, -1));
    const first = createView();
    const second = createView();

    const firstLoad = load(url, Promise.resolve(first.instance));
    await settle();
    expect(first.calls.map(([name]) => name)).toContain('onStyleInfoReady');
    const secondLoad = load(url, Promise.resolve(second.instance));
    await settle();
    expect(second.calls).toStrictEqual([]);

    response.enqueue(bytes.slice(-1));
    response.close();
    await Promise.all([firstLoad, secondLoad]);

    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(second.calls).toStrictEqual(callsFromCache(url));
  });

  test.each([
    ['ready', true],
    ['not ready', false],
  ])(
    'is removed when the load fails while the view is %s',
    async (_, ready) => {
      const url = `http://example.com/record-failed-${ready}`;
      const createObjectURL = rstest.spyOn(URL, 'createObjectURL');
      const revokeObjectURL = rstest.spyOn(URL, 'revokeObjectURL');
      const consoleError = rstest.spyOn(console, 'error')
        .mockImplementation(() => {});
      try {
        // All sections arrive, and the connection is lost before the end.
        const bytes = encode(tasm);
        const response = serveOpenStream(bytes);
        const view = Promise.withResolvers<LynxViewInstance>();
        if (ready) view.resolve(createView().instance);

        const failedLoad = load(url, view.promise);
        const failure = expect(failedLoad).rejects.toThrow('Connection lost');
        await settle();
        const freeStyleSheet = rstest.spyOn(
          templateManager.getStyleSheet(url),
          'free',
        );
        response.error(new Error('Connection lost'));
        await failure;
        view.resolve(createView().instance);
        await settle();

        expect(templateManager.getBundle(url)).toBeUndefined();
        const created = createObjectURL.mock.results.map(({ value }) => value);
        expect(created).toHaveLength(2);
        expect(revokeObjectURL.mock.calls.map(([blobUrl]) => blobUrl).sort())
          .toStrictEqual(created.sort());
        expect(freeStyleSheet).toHaveBeenCalledTimes(1);

        // The next view loads the bundle again.
        serve(bytes);
        const next = createView();
        await load(url, Promise.resolve(next.instance));
        await settle();
        expect(globalThis.fetch).toHaveBeenCalledTimes(1);
        expect(templateManager.getBundle(url)).toEqual(completeRecord);
        expect(next.calls).toStrictEqual(callsFromLoad(url));
      } finally {
        createObjectURL.mockRestore();
        revokeObjectURL.mockRestore();
        consoleError.mockRestore();
      }
    },
  );

  test('is complete after the view that loaded it was disposed', async () => {
    const url = 'http://example.com/record-disposed-view';
    const bytes = encode(tasm);
    const response = serveOpenStream(bytes.slice(0, -1));
    let disposed = false;
    const first = createView(() => disposed);

    const firstLoad = load(url, Promise.resolve(first.instance));
    await settle();
    disposed = true;
    response.enqueue(bytes.slice(-1));
    response.close();
    await firstLoad;

    const second = createView();
    await load(url, Promise.resolve(second.instance));
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(templateManager.getBundle(url)).toEqual(completeRecord);
    expect(second.calls).toStrictEqual(callsFromCache(url));
  });

  test('is complete when a late view was disposed before it was ready', async () => {
    const url = 'http://example.com/record-disposed-late-view';
    const late = Promise.withResolvers<LynxViewInstance>();
    await load(url, late.promise);
    late.resolve(createView(() => true).instance);
    await settle();

    const second = createView();
    await load(url, Promise.resolve(second.instance));
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(templateManager.getBundle(url)).toEqual(completeRecord);
    expect(second.calls).toStrictEqual(callsFromCache(url));
  });
});
