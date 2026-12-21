// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import './jsdom.js';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  rstest,
  test,
} from '@rstest/core';
import { closeSharedWorkerMessage } from '../ts/constants.js';
import { BackgroundThread } from '../ts/client/mainthread/Background.js';
import { LynxViewElement } from '../ts/client/mainthread/LynxView.js';
import type { LynxViewInstance } from '../ts/client/mainthread/LynxViewInstance.js';
import { acquirePageWorker } from '../ts/client/mainthread/pageWorkerGroup.js';
import type { LynxGroupScope, WorkerStartMessage } from '../ts/types/index.js';

rstest.mock('../ts/client/mainthread/TemplateManager.js', () => ({
  templateManager: { fetchBundle: rstest.fn() },
}));

/** Record every worker a realm creates. */
function createWorkerClass() {
  const instances: FakeWorker[] = [];
  class FakeWorker {
    readonly ports: MessagePort[] = [];
    readonly terminate = rstest.fn();
    constructor(readonly url: string | URL, readonly options?: WorkerOptions) {
      instances.push(this);
    }
    postMessage(message: WorkerStartMessage) {
      this.ports.push(message.mainThreadMessagePort);
    }
  }
  return { FakeWorker, instances };
}

type Frame = ReturnType<typeof createFrame>;

const origin = 'https://app.example';

function createFrame(
  parent?: Frame,
  {
    origin: frameOrigin = origin,
    credentialless = false,
    inShadowRoot = false,
  } = {},
) {
  const { FakeWorker, instances } = createWorkerClass();
  const frame = Object.assign(new EventTarget(), {
    origin: frameOrigin,
    credentialless,
    Map,
    Object,
    Worker: FakeWorker,
    instances,
    length: 0,
    parent: undefined as unknown as Frame,
    top: undefined as unknown as Frame,
    /** What other origins can access. */
    crossOrigin: undefined as unknown as Frame,
    remove() {
      const index = Array.from(parent!).indexOf(frame.crossOrigin);
      Array.prototype.splice.call(parent, index, 1);
    },
  });
  frame.crossOrigin = new Proxy(frame, {
    get(target, key: keyof Frame) {
      const readable = key === 'parent' || key === 'top' || key === 'length'
        || (typeof key === 'string' && /^\d+$/.test(key));
      if (readable || target.origin === origin) return Reflect.get(target, key);
      throw new DOMException('Blocked', 'SecurityError');
    },
  });
  frame.parent = parent?.crossOrigin ?? frame.crossOrigin;
  frame.top = parent?.top ?? frame.crossOrigin;
  if (parent && !inShadowRoot) {
    Array.prototype.push.call(parent, frame.crossOrigin);
  }
  return frame;
}

const createOtherSite = (parent?: Frame) =>
  createFrame(parent, { origin: 'https://other.example' });

const createWorker = (url = 'https://app.example/worker.js') => () =>
  new Worker(new URL(url), { type: 'module', name: 'lynx-bg' });

describe('lynx-group-scope', () => {
  let frameWorkers: ReturnType<typeof createWorkerClass>['instances'];
  const openPorts: MessagePort[] = [];

  let sharedWorkers: {
    url: string;
    name: string;
    port: { postMessage: ReturnType<typeof rstest.fn>; close(): void };
  }[];

  const enterFrame = (frame: Frame) =>
    rstest.stubGlobal('window', frame.crossOrigin);
  const startCard = (groupId: number | undefined, scope?: LynxGroupScope) => {
    const thread = new BackgroundThread(
      groupId,
      {} as LynxViewInstance,
      scope,
    );
    thread.startWebWorker({}, {}, 'react', {}, {}, {});
    return thread;
  };

  beforeEach(() => {
    const { FakeWorker, instances } = createWorkerClass();
    frameWorkers = instances;
    rstest.stubGlobal('Worker', FakeWorker);
    sharedWorkers = [];
    rstest.stubGlobal(
      'SharedWorker',
      class {
        readonly port = {
          postMessage: rstest.fn((message: unknown) => {
            if (message !== closeSharedWorkerMessage) {
              openPorts.push(
                (message as WorkerStartMessage).mainThreadMessagePort,
              );
            }
          }),
          close: rstest.fn(),
        };
        constructor(url: URL, { name }: { name: string }) {
          sharedWorkers.push({ url: String(url), name, port: this.port });
        }
      },
    );
    rstest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    for (const worker of frameWorkers) openPorts.push(...worker.ports);
    for (const port of openPorts.splice(0)) port.close();
    BackgroundThread.contextIdToBackgroundWorker = [];
    rstest.restoreAllMocks();
    rstest.unstubAllGlobals();
  });

  test('reflects the attribute and defaults to the document', () => {
    const view = new LynxViewElement();
    expect(view.lynxGroupScope).toBe('document');
    view.lynxGroupScope = 'page';
    expect(view.getAttribute('lynx-group-scope')).toBe('page');
    view.lynxGroupScope = undefined;
    expect(view.hasAttribute('lynx-group-scope')).toBe(false);
  });

  describe('acquirePageWorker', () => {
    test('shares one worker, owned by the page, between frames', () => {
      const page = createFrame();
      const localWorker = globalThis.Worker;

      enterFrame(createFrame(page));
      const first = acquirePageWorker(1, createWorker())!;
      enterFrame(createFrame(createFrame(page)));
      const second = acquirePageWorker(1, createWorker())!;

      expect(second.port).toBe(first.port);
      expect(page.instances).toHaveLength(1);
      expect(String(page.instances[0]!.url)).toBe(
        'https://app.example/worker.js',
      );
      expect(page.instances[0]!.options).toStrictEqual({
        type: 'module',
        name: 'lynx-bg',
      });
      expect(frameWorkers).toHaveLength(0);
      expect(globalThis.Worker).toBe(localWorker);
    });

    test('terminates the worker after the last card leaves', () => {
      const page = createFrame();
      enterFrame(createFrame(page));
      const first = acquirePageWorker(1, createWorker())!;
      const second = acquirePageWorker(1, createWorker())!;

      first.release();
      first.release();
      expect(page.instances[0]!.terminate).not.toHaveBeenCalled();
      second.release();
      expect(page.instances[0]!.terminate).toHaveBeenCalledTimes(1);

      acquirePageWorker(1, createWorker());
      expect(page.instances).toHaveLength(2);
    });

    test('separates group ids and worker scripts', () => {
      const page = createFrame();
      enterFrame(createFrame(page));
      acquirePageWorker(1, createWorker());
      acquirePageWorker(2, createWorker());
      acquirePageWorker(1, createWorker('https://app.example/other.js'));
      expect(page.instances).toHaveLength(3);
    });

    test('restores the global constructor when creation throws', () => {
      const localWorker = globalThis.Worker;
      enterFrame(createFrame());
      expect(() =>
        acquirePageWorker(1, () => {
          throw new Error('failed');
        })
      ).toThrow('failed');
      expect(globalThis.Worker).toBe(localWorker);
    });

    describe('without a same-origin page that can own the worker', () => {
      const cards = (...frames: Frame[]) =>
        frames.map((frame) => {
          enterFrame(frame);
          return acquirePageWorker(1, createWorker());
        });
      const names = () => sharedWorkers.map(({ name }) => name);

      test('shares a worker between frames embedded by another site', () => {
        const page = createOtherSite();
        cards(
          createFrame(page),
          createFrame(page),
          createFrame(createOtherSite(page)),
        );
        expect(sharedWorkers).toHaveLength(3);
        expect(new Set(names()).size).toBe(1);
        expect(names()[0]).toMatch(/^lynx-bg-\d+(-\d+){3}$/);
        expect(sharedWorkers[0]!.url).toBe('https://app.example/worker.js');
        expect(frameWorkers).toHaveLength(0);
      });

      test('does not share a worker with other pages', () => {
        cards(
          createFrame(createOtherSite()),
          createFrame(createOtherSite()),
        );
        expect(new Set(names()).size).toBe(2);
      });

      test('separates group ids and worker scripts', () => {
        enterFrame(createFrame(createOtherSite()));
        acquirePageWorker(1, createWorker());
        acquirePageWorker(2, createWorker());
        acquirePageWorker(1, createWorker('https://app.example/other.js'));
        expect(new Set(names()).size).toBe(3);
      });

      test.each([
        // Both can reach the page, but use another storage partition.
        ['below another site', (page: Frame) => {
          const site = createOtherSite(page);
          return [createFrame(site), createFrame(site)];
        }],
        ['credentialless', (page: Frame) => [
          createFrame(page, { credentialless: true }),
          createFrame(page, { credentialless: true }),
        ]],
      ])('does not let a same-origin page own it: %s', (_, createFrames) => {
        const page = createFrame();
        cards(...createFrames(page));
        expect(page.instances).toHaveLength(0);
        expect(new Set(names()).size).toBe(1);
      });

      test('the last card closes the worker, and its name is not reused', () => {
        const page = createOtherSite();
        const frame = createFrame(page);
        const [first, second, third] = cards(frame, frame, createFrame(page));
        const closed = () =>
          sharedWorkers.filter(({ port }) =>
            port.postMessage.mock.calls.some(([message]) =>
              message === closeSharedWorkerMessage
            )
          ).length;

        first!.release();
        first!.release();
        third!.release();
        expect(closed()).toBe(0);
        cards(frame)[0]!.release();
        expect(new Set(names()).size).toBe(1);

        second!.release();
        expect(closed()).toBe(1);
        cards(frame);
        expect(new Set(names()).size).toBe(2);
      });

      test('ignores the cards of frames that are gone', () => {
        const page = createOtherSite();
        const removed = createFrame(page);
        cards(removed);
        removed.remove();
        cards(createFrame(page));
        expect(new Set(names()).size).toBe(2);
      });

      test('rejects a frame that its siblings cannot find', () => {
        const page = createOtherSite();
        expect(cards(createFrame(page, { inShadowRoot: true })))
          .toStrictEqual([undefined]);
        expect(sharedWorkers).toHaveLength(0);
      });

      test('rejects a frame that cannot create a shared worker', () => {
        rstest.stubGlobal('SharedWorker', undefined);
        expect(cards(createFrame(createOtherSite())))
          .toStrictEqual([undefined]);
      });
    });
  });

  describe('BackgroundThread', () => {
    test('keeps document groups out of the page by default', () => {
      const page = createFrame();
      enterFrame(createFrame(page));
      startCard(1);
      startCard(1, 'document');
      expect(frameWorkers).toHaveLength(1);
      expect(page.instances).toHaveLength(0);
      expect(console.warn).not.toHaveBeenCalled();
    });

    test('shares the worker of the page and leaves on dispose', async () => {
      const page = createFrame();
      enterFrame(createFrame(page));
      const first = startCard(1, 'page');
      enterFrame(createFrame(page));
      const second = startCard(1, 'page');
      openPorts.push(...page.instances[0]!.ports);

      expect(page.instances).toHaveLength(1);
      expect(page.instances[0]!.ports).toHaveLength(2);
      await first[Symbol.asyncDispose]();
      expect(page.instances[0]!.terminate).not.toHaveBeenCalled();
      await second[Symbol.asyncDispose]();
      expect(page.instances[0]!.terminate).toHaveBeenCalledTimes(1);
    });

    test('leaves when its frame unloads, but not for bfcache', async () => {
      const page = createFrame();
      const frame = createFrame(page);
      enterFrame(frame);
      const thread = startCard(1, 'page');
      openPorts.push(...page.instances[0]!.ports);
      const hide = (persisted: boolean) =>
        frame.dispatchEvent(
          Object.assign(new Event('pagehide'), { persisted }),
        );

      hide(true);
      expect(page.instances[0]!.terminate).not.toHaveBeenCalled();
      hide(false);
      expect(page.instances[0]!.terminate).toHaveBeenCalledTimes(1);
      hide(false);
      await thread[Symbol.asyncDispose]();
      expect(page.instances[0]!.terminate).toHaveBeenCalledTimes(1);
    });

    test('starts cards on the port of a shared worker', async () => {
      const page = createOtherSite();
      const frame = createFrame(page);
      enterFrame(frame);
      startCard(1, 'page');
      enterFrame(createFrame(page));
      const second = startCard(1, 'page');

      const [firstPort, secondPort] = sharedWorkers.map(({ port }) =>
        port.postMessage
      );
      expect(firstPort).toHaveBeenCalledTimes(1);
      expect(secondPort).toHaveBeenCalledTimes(1);
      expect(frameWorkers).toHaveLength(0);

      frame.dispatchEvent(
        Object.assign(new Event('pagehide'), { persisted: false }),
      );
      expect(firstPort).toHaveBeenCalledTimes(1);
      await second[Symbol.asyncDispose]();
      expect(secondPort).toHaveBeenLastCalledWith(closeSharedWorkerMessage);
    });

    test('falls back to the document if no worker can be shared', () => {
      rstest.stubGlobal('SharedWorker', undefined);
      enterFrame(createFrame(createOtherSite()));
      startCard(1, 'page');
      startCard(1);
      expect(frameWorkers).toHaveLength(1);
      expect(console.warn).toHaveBeenCalledTimes(1);
      expect(console.warn).toHaveBeenCalledWith(
        expect.stringContaining('using "document" instead'),
      );
    });

    test.each([
      [undefined, 'page', 'lynx-group-id'],
      [1, 'origin', 'Unknown lynx-group-scope "origin"'],
    ])('warns about group id %s with scope %s', (groupId, scope, message) => {
      const page = createFrame();
      enterFrame(page);
      startCard(groupId, scope as LynxGroupScope);
      expect(page.instances).toHaveLength(0);
      expect(frameWorkers).toHaveLength(1);
      expect(console.warn).toHaveBeenCalledWith(
        expect.stringContaining(message),
      );
    });

    test.each<LynxGroupScope>(['document', 'page'])(
      'a %s card disposed before it starts does not stop other cards',
      async (scope) => {
        enterFrame(createFrame());
        startCard(1);
        const neverStarted = new BackgroundThread(
          1,
          {} as LynxViewInstance,
          scope,
        );
        await neverStarted[Symbol.asyncDispose]();
        expect(frameWorkers[0]!.terminate).not.toHaveBeenCalled();
      },
    );
  });
});
