// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// `web-core-wasm:frame-boot`: the half of a frame's card that runs in its
// `ShadowRealm` child, over stand-ins for every module it imports, so what
// is pinned here is its own order: what `boot` imports before the card's
// `root`, where it dispatches the frame's `load`, where it stops for a card
// let go of while it boots, and when `dispose` stops the card's exposure,
// disposes of the card's BTS and hands the frame back to its parent.
//
// What `boot` imports is Node's: each stand-in `root` and flagged module is
// a `data:` URL module that calls this suite back, a fresh URL per import so
// that Node's module map evaluates each one.
//
// The `load` goes through the real `web-core-wasm:element`, so the event's
// facts and a listener of the card's own are the runtime's.

import { beforeEach, describe, expect, it, rstest } from '@rstest/core';
import type * as elementPapiModule from '../../ts/builtins/element-papi.ts';
import * as eventTarget from '../../ts/builtins/event-target.ts';
import type * as frameBootModule from '../../ts/builtins/frame-boot.ts';
import * as record from '../../ts/builtins/record.ts';

/** Everything the stand-ins were asked, in order. */
const calls: unknown[][] = [];

/** What the stand-in `__WebCoreWasmSwitchExposure` answers for a stop. */
let queued = 0;

/** What the stand-in `__WebCoreWasmSwitchExposure` throws, if anything. */
let switchFails: string | undefined;

/** The callback `__WebCoreWasmAfterExposureRecords` was handed, if any. */
let afterRecords: (() => void) | undefined;

/** The callback `__WebCoreWasmCloseFrames` was handed, if any. */
let framesClosed: (() => void) | undefined;

/** Whether the stand-in `__WebCoreWasmCloseFrames` calls its callback at once. */
let framesCloseAtOnce = true;

/** What the stand-in `framePage` throws, if anything. */
let framePageFails: string | undefined;

/**
 * What the stand-in host `dispatchEvent` throws, if anything: the bridge's
 * clone refusing the `detail`, before any realm is called.
 */
let dispatchFails: string | undefined;

/**
 * The listeners of the other realms the stand-in host `dispatchEvent` calls
 * before this one: the page realm's, which the real host calls first.
 */
let otherRealms: () => void = () => undefined;

/**
 * Whether the stand-in host `dispatchEvent` calls this realm back once the
 * other realms ran: a card whose page the parent freed meanwhile has no
 * registration left on the path and is not invited.
 */
let invited = true;

/** The card's `root`, which the stand-in `__WebCoreWasmRunEntry` runs. */
let root: () => void = () => undefined;

/** How many `data:` modules were written, which keeps each URL fresh. */
let written = 0;

/** A `data:` URL module whose body is `body`, fresh for every call. */
function dataModule(body: string): string {
  written += 1;
  return `data:text/javascript,${encodeURIComponent(`${body}\n// ${written}`)}`;
}

/**
 * A flagged MTS ES module, as a specifier of the before-entry record: it
 * records its evaluation as `["flagged", name]`, and throws `throws` if set.
 */
function flagged(name: string, throws?: string): string {
  const raise = throws === undefined
    ? ''
    : `throw new Error(${JSON.stringify(throws)});`;
  return dataModule(
    `globalThis.__frameBootCalls.push(["flagged", ${
      JSON.stringify(name)
    }]); ${raise}`,
  );
}

/** The before-entry record of `specifiers`, as the host writes it. */
function beforeEntry(...specifiers: string[]): string {
  return specifiers.map(specifier => `${specifier.length}:${specifier}`).join(
    '',
  );
}

const hooks = globalThis as unknown as {
  __frameBootCalls: unknown[][];
  __frameBootWait: () => unknown;
};
hooks.__frameBootCalls = calls;
// What a stand-in module that waits awaits.
hooks.__frameBootWait = () => undefined;

/** `web-core-wasm:element`'s detail kind for a synthetic event this realm dispatched. */
const DETAIL_DISPATCHED = 9;

/** What the stand-in `timelineMilliseconds` answers. */
const TIMELINE = 1234.5;

/**
 * The real `web-core-wasm:element`, fresh for each test, to which the stand-in
 * delegates the members `boot`'s `load` and a card's listener use.
 */
let papi: typeof elementPapiModule;

// The reader of every record the host answers with, as the realm has it.
rstest.mockRequire('web-core-wasm:record', () => record);
rstest.mockRequire('web-core-wasm:event-target', () => eventTarget);

rstest.mockRequire('web-core-wasm:runtime', () => ({
  _ReportError(error: unknown) {
    calls.push([
      'reportError',
      error instanceof Error ? error.message : String(error),
    ]);
  },
  __WebCoreWasmConnectBackground() {
    calls.push(['connectBackground']);
  },
  __WebCoreWasmDispose() {
    calls.push(['disposeBackground']);
  },
  __WebCoreWasmInitEntry(url: string) {
    calls.push(['initEntry', url]);
  },
  __WebCoreWasmInitializeMTS(
    options: { nativeModuleEsmsBeforeEntry?: string },
  ) {
    calls.push(['initializeMTS', options.nativeModuleEsmsBeforeEntry]);
  },
  __WebCoreWasmRunEntry(url: string) {
    calls.push(['root', url]);
    root();
  },
  __WebCoreWasmProcessInitData(data: unknown) {
    return data;
  },
  __WebCoreWasmRenderPage() {
    calls.push(['renderPage']);
  },
  __WebCoreWasmUpdateData() {},
  __WebCoreWasmUpdateGlobalProps() {},
  lynx: { __initData: {} },
}));

rstest.mockRequire('web-core-wasm:element', () => ({
  __WebCoreWasmAfterExposureRecords(callback: () => void) {
    calls.push(['afterExposureRecords']);
    afterRecords = callback;
  },
  // The realm's own switch, over the elements it registered.
  __WebCoreWasmSwitchExposure(on: boolean, sendEvent: boolean): number {
    calls.push(['switchExposure', on, sendEvent]);
    if (switchFails !== undefined) throw new Error(switchFails);
    return on ? 0 : queued;
  },
  __WebCoreWasmUsePageRoot(page: number) {
    calls.push(['usePageRoot', page]);
    return papi.__WebCoreWasmUsePageRoot(page);
  },
  __CreateEvent: (...args: Parameters<typeof papi.__CreateEvent>) =>
    papi.__CreateEvent(...args),
  __DispatchEvent: (...args: Parameters<typeof papi.__DispatchEvent>) =>
    papi.__DispatchEvent(...args),
  __FlushElementTree() {},
  __GetPageElement: () => papi.__GetPageElement(),
}));

rstest.mockRequire('web-core-wasm:frame', () => ({
  __WebCoreWasmCloseFrames(onClosed: () => void) {
    calls.push(['closeFrames']);
    if (framesCloseAtOnce) onClosed();
    else framesClosed = onClosed;
  },
}));

rstest.mockRequire('web-core-wasm-internal:host', () => ({
  adoptStyleSheet() {},
  closeRealm() {
    calls.push(['closeRealm']);
  },
  // The frame's nested page: one past the frame's id.
  framePage(frame: number): number {
    if (framePageFails !== undefined) throw new Error(framePageFails);
    return frame + 1;
  },
  hasStyleSheet: () => false,
  markLoadTiming() {},
  parentNode: (node: number) => node - 1,
  // What the real `web-core-wasm:element` asks for the `load` and a listener.
  // The host computes the path and calls every realm the listener table
  // invites, the page realm first, which frame_tests.rs runs; this runs the
  // other realms' stand-in and then calls this realm back over the nested
  // page alone, the one step of the path it holds, with `DETAIL_DISPATCHED`,
  // as `element-papi.test.ts`'s `callsBack` does. What this realm's walk
  // throws is the host's to report, as a listener failure.
  dispatchEvent(
    node: number,
    name: string,
    bubbles: boolean,
    composed: boolean,
    timestamp: number,
    detail: unknown,
  ): undefined {
    // `structuredClone` stands in for the bridge's clone of `detail`.
    calls.push([
      'dispatchEvent',
      node,
      name,
      bubbles,
      composed,
      timestamp,
      structuredClone(detail),
    ]);
    if (dispatchFails !== undefined) throw new TypeError(dispatchFails);
    otherRealms();
    if (!invited) return undefined;
    try {
      papi.__WebCoreWasmDispatchEvent(
        7,
        name,
        bubbles,
        timestamp,
        1,
        node,
        0,
        2,
        node,
        node,
        1,
        node,
        node,
        2,
        0,
        DETAIL_DISPATCHED,
      );
    } catch (error) {
      calls.push([
        'listenerFailed',
        error instanceof Error ? error.message : String(error),
      ]);
    }
    return undefined;
  },
  getAttribute: () => null,
  listenerClosed() {},
  listenerErrorStop() {},
  listenerOpened() {},
  timelineMilliseconds: () => TIMELINE,
}));

rstest.mockRequire('web-core-wasm:section-url', () => ({
  bundleStyleSheetURL: (url: string) => `${url}/style-info.css`,
  sectionURL: (name: string, url: string) => `${url}/${name}.js`,
}));

const CARD = 'app:///child.web.bundle';

/** The URL of the card's `root`. */
const ROOT = `${CARD}/root.js`;

/** The frame's `src` as written, which resolved to [`CARD`]. */
const SRC = 'child.web.bundle';

/** The nested page of frame 7, as the stand-in `framePage` answers it. */
const PAGE = 8;

/** The `detail` of the frame's `load`. */
const LOADED = { statusCode: 0, statusMessage: 'success', url: SRC };

let frameBoot: typeof frameBootModule;

beforeEach(async () => {
  calls.length = 0;
  queued = 0;
  switchFails = undefined;
  afterRecords = undefined;
  framesClosed = undefined;
  framesCloseAtOnce = true;
  framePageFails = undefined;
  dispatchFails = undefined;
  otherRealms = () => undefined;
  invited = true;
  root = () => undefined;
  hooks.__frameBootWait = () => undefined;
  rstest.restoreAllMocks();
  // Each test gets fresh modules: one realm's page root is chosen once.
  rstest.resetModules();
  papi = await import('../../ts/builtins/element-papi.ts');
  frameBoot = await import('../../ts/builtins/frame-boot.ts');
});

/**
 * Boots the card in frame 7, as `web-core-wasm:frame` would, with `before` as the
 * before-entry record, and answers what its `done` was told. `done` also
 * records its call, as `["booted", ok]`.
 */
function booting(before = ''): Promise<boolean> {
  return new Promise(resolve => {
    frameBoot.boot(
      7,
      CARD,
      SRC,
      '{}',
      '{}',
      '{}',
      before,
      (ok: boolean) => {
        calls.push(['booted', ok]);
        resolve(ok);
      },
    );
  });
}

/** Boots the card in frame 7 through, and forgets what that called. */
async function boot(): Promise<void> {
  expect(await booting()).toBe(true);
  calls.length = 0;
}

/**
 * Records, as `["raised", message]`, what boot raises again as a rejection
 * nothing handles, which the realm's checkpoint reports, and handles it here
 * so that Node does not report it too.
 */
function catchRaised(): void {
  const reject = Promise.reject.bind(Promise);
  rstest.spyOn(Promise, 'reject').mockImplementation(
    ((reason?: unknown) => {
      calls.push([
        'raised',
        reason instanceof Error ? reason.message : String(reason),
      ]);
      const rejected = reject(reason);
      rejected.catch(() => undefined);
      return rejected;
    }) as typeof Promise.reject,
  );
}

/** Lets every queued promise job run, the imports Node settles included. */
function settle(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0));
}

describe('boot', () => {
  it('dispatches the frame\'s load at the nested page once the root has loaded, before the card renders', async () => {
    expect(await booting()).toBe(true);
    expect(calls).toEqual([
      ['usePageRoot', PAGE],
      ['initializeMTS', ''],
      ['initEntry', CARD],
      ['root', ROOT],
      // Bubbling and composed, stamped at `__CreateEvent`, with web-core's
      // success detail naming `src` as written.
      ['dispatchEvent', PAGE, 'load', true, true, TIMELINE, LOADED],
      ['connectBackground'],
      ['renderPage'],
      ['booted', true],
    ]);
  });

  it('imports the flagged modules one after another before the root, and hands the record on', async () => {
    const record = beforeEntry(flagged('First'), flagged('Second'));
    expect(await booting(record)).toBe(true);
    expect(calls.slice(1, 6)).toEqual([
      ['initializeMTS', record],
      ['initEntry', CARD],
      ['flagged', 'First'],
      ['flagged', 'Second'],
      ['root', ROOT],
    ]);
    expect(calls.at(-1)).toEqual(['booted', true]);
  });

  it('raises a flagged module\'s throw as the root\'s, runs no root, and still renders', async () => {
    catchRaised();
    expect(
      await booting(
        beforeEntry(flagged('First', 'the module threw'), flagged('Second')),
      ),
    ).toBe(true);
    expect(calls.slice(3)).toEqual([
      ['flagged', 'First'],
      ['raised', 'the module threw'],
      ['dispatchEvent', PAGE, 'load', true, true, TIMELINE, LOADED],
      ['connectBackground'],
      ['renderPage'],
      ['booted', true],
    ]);
  });

  it('dispatches it for a root that threw, after raising the throw again for the realm to report', async () => {
    catchRaised();
    root = () => {
      throw new Error('the root threw');
    };
    expect(await booting()).toBe(true);
    expect(calls.slice(3, 6)).toEqual([
      ['root', ROOT],
      ['raised', 'the root threw'],
      ['dispatchEvent', PAGE, 'load', true, true, TIMELINE, LOADED],
    ]);
    expect(calls.at(-2)).toEqual(['renderPage']);
  });

  it('dispatches nothing for a boot that fails before the root loaded', async () => {
    framePageFails = 'frames nest eight deep at most';
    expect(await booting()).toBe(false);
    expect(calls).toEqual([['reportError', 'frames nest eight deep at most'], [
      'booted',
      false,
    ]]);
  });

  it('reports a dispatch that throws and goes on to render', async () => {
    dispatchFails = 'the detail does not clone';
    expect(await booting()).toBe(true);
    expect(calls.slice(4)).toEqual([
      ['dispatchEvent', PAGE, 'load', true, true, TIMELINE, LOADED],
      ['reportError', 'the detail does not clone'],
      ['connectBackground'],
      ['renderPage'],
      ['booted', true],
    ]);
  });

  it('stops, reporting nothing, when a listener of the parent\'s lets go of the card during the dispatch', async () => {
    // The parent's listener, called first, gives the frame a new `src`,
    // which disposes of this card at once, and the parent's reset frees
    // its page, with its registrations, so the host does not call it.
    otherRealms = () => {
      frameBoot.dispose(done);
      invited = false;
    };
    expect(await booting()).toBe(false);
    expect(calls.slice(4)).toEqual([
      ['dispatchEvent', PAGE, 'load', true, true, TIMELINE, LOADED],
      ['switchExposure', false, true],
      ['closeFrames'],
      ['disposeBackground'],
      ['closeRealm'],
      ['done'],
      ['booted', false],
    ]);
  });

  it('stops when the card is let go of while its root runs: no load, no BTS, no render', async () => {
    root = () => {
      frameBoot.dispose(done);
    };
    expect(await booting()).toBe(false);
    expect(calls.slice(3)).toEqual([
      ['root', ROOT],
      ['switchExposure', false, true],
      ['closeFrames'],
      ['disposeBackground'],
      ['closeRealm'],
      ['done'],
      ['booted', false],
    ]);
  });

  it('runs no root for a card let go of while a flagged module loads', async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    hooks.__frameBootWait = () => promise;
    const record = beforeEntry(
      dataModule(
        `globalThis.__frameBootCalls.push(["flagged", "First"]); await globalThis.__frameBootWait();`,
      ),
    );
    const booted = booting(record);
    await settle();
    expect(calls.at(-1)).toEqual(['flagged', 'First']);
    frameBoot.dispose(done);
    resolve();
    expect(await booted).toBe(false);
    expect(
      calls.filter(call =>
        call[0] === 'root' || call[0] === 'dispatchEvent'
        || call[0] === 'connectBackground'
      ),
    ).toEqual([]);
    expect(calls.at(-1)).toEqual(['booted', false]);
  });

  it('is heard by a listener the card\'s root filed on its page, at the target, inside the host\'s dispatch', async () => {
    root = () => {
      papi.__AddEventListener(papi.__GetPageElement(), 'load', (event: {
        type: string;
        eventPhase: number;
        target: { uid: number };
        detail: unknown;
      }) => {
        calls.push([
          'heard',
          event.type,
          event.eventPhase,
          event.target.uid,
          event.detail,
        ]);
      }, {});
    };
    expect(await booting()).toBe(true);
    expect(calls.slice(4, 6)).toEqual([
      ['dispatchEvent', PAGE, 'load', true, true, TIMELINE, LOADED],
      // `AT_TARGET`, the nested page itself.
      ['heard', 'load', 2, PAGE, LOADED],
    ]);
  });

  it('goes on to render when the card\'s own listener throws, which the host reports', async () => {
    root = () => {
      papi.__AddEventListener(papi.__GetPageElement(), 'load', () => {
        throw new Error('the card\'s listener threw');
      }, {});
    };
    expect(await booting()).toBe(true);
    expect(calls.slice(4)).toEqual([
      ['dispatchEvent', PAGE, 'load', true, true, TIMELINE, LOADED],
      ['listenerFailed', 'the card\'s listener threw'],
      ['connectBackground'],
      ['renderPage'],
      ['booted', true],
    ]);
  });

  it('reports a done of its own that throws across the boundary', async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    frameBoot.boot(7, CARD, SRC, '{}', '{}', '{}', '', () => {
      resolve();
      throw new TypeError('the parent is gone');
    });
    await promise;
    await settle();
    expect(calls.at(-1)).toEqual(['reportError', 'the parent is gone']);
  });
});

/** The parent's `done`, recording its call. */
function done(): void {
  calls.push(['done']);
}

describe('dispose', () => {
  it('does everything at once when the stop queued nothing', async () => {
    await boot();
    frameBoot.dispose(done);
    // In this call: the card's exposure stopped, its own frames closed, its
    // BTS disposed of, its realm closed, and the frame handed back — nothing awaited.
    expect(calls).toEqual([
      ['switchExposure', false, true],
      ['closeFrames'],
      ['disposeBackground'],
      ['closeRealm'],
      ['done'],
    ]);
  });

  it('waits for the flush of its last records before disposing of the BTS and handing the frame back', async () => {
    await boot();
    queued = 2;
    frameBoot.dispose(done);
    expect(calls).toEqual([
      ['switchExposure', false, true],
      ['closeFrames'],
      ['afterExposureRecords'],
    ]);

    // The host's next delivery dispatched the records, and the flush posted
    // the last list to the BTS.
    afterRecords!();
    expect(calls.slice(3)).toEqual([
      ['disposeBackground'],
      ['closeRealm'],
      ['done'],
    ]);
  });

  it('waits for its own frames\' cards to post their last lists too', async () => {
    await boot();
    queued = 1;
    framesCloseAtOnce = false;
    frameBoot.dispose(done);
    afterRecords!();
    expect(calls.filter(call => call[0] === 'disposeBackground')).toEqual([]);
    framesClosed!();
    expect(calls.slice(-3)).toEqual([
      ['disposeBackground'],
      ['closeRealm'],
      ['done'],
    ]);
  });

  it('lets go at once of a card that never booted, whose switch lists nothing', () => {
    frameBoot.dispose(done);
    expect(calls).toEqual([
      ['switchExposure', false, true],
      ['closeFrames'],
      ['disposeBackground'],
      ['closeRealm'],
      ['done'],
    ]);
  });

  it('reports a switch that throws and goes on as if it queued nothing', async () => {
    await boot();
    queued = 2;
    switchFails = 'the document is gone';
    frameBoot.dispose(done);
    expect(calls).toEqual([
      ['switchExposure', false, true],
      ['reportError', 'the document is gone'],
      ['closeFrames'],
      ['disposeBackground'],
      ['closeRealm'],
      ['done'],
    ]);
  });

  it('reports a done that throws across the boundary', async () => {
    await boot();
    frameBoot.dispose(() => {
      throw new TypeError('the parent is gone');
    });
    expect(calls.slice(-3)).toEqual([
      ['disposeBackground'],
      ['closeRealm'],
      ['reportError', 'the parent is gone'],
    ]);
  });
});

describe('__WebCoreWasmLoadMetrics', () => {
  /** A card's load entry, as the host writes it. */
  const ENTRY = {
    entryType: 'pipeline',
    name: 'loadBundle',
    loadBundleStart: 1.5,
  };

  it('dispatches the frame\'s loadmetrics at the nested page, with native\'s detail', async () => {
    await boot();
    frameBoot.__WebCoreWasmLoadMetrics(JSON.stringify(ENTRY));
    expect(calls).toEqual([
      // Bubbling and composed, as `load` is, naming `src` as written.
      [
        'dispatchEvent',
        PAGE,
        'loadmetrics',
        true,
        true,
        TIMELINE,
        { url: SRC, mode: 'standard', entry: ENTRY },
      ],
    ]);
  });

  it('dispatches nothing for a card the frame let go of', async () => {
    await boot();
    frameBoot.dispose(done);
    calls.length = 0;
    frameBoot.__WebCoreWasmLoadMetrics(JSON.stringify(ENTRY));
    expect(calls).toEqual([]);
  });
});
