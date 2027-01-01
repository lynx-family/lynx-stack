// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { beforeEach, describe, expect, it, rstest } from '@rstest/core';
import type {
  IntersectionObserverCommand,
  IntersectionObserverPayload,
} from '../../ts/builtins/background-calls.ts';
import type { ElementPapi } from '../../ts/builtins/element-papi.ts';
import { createIntersectionObservers } from '../../ts/builtins/intersection-observer.ts';
import type {
  IntersectionEntry,
  WebCoreWasmNative,
} from '../../ts/builtins/native.ts';

type Observe = WebCoreWasmNative['observeIntersections'];

/** An element stands for itself by its unique id. */
interface Element {
  uid: number;
  id: string;
}
const element = (uid: number, id: string): Element => ({ uid, id });
const page = element(1, 'page');
const component = element(2, 'component');
/** What `#…` finds under each scope. */
const found = new Map<Element, Record<string, Element[]>>([
  [page, {
    '#t': [element(11, 't')],
    '#root': [element(10, 'root')],
    '#many': [element(21, 'm1'), element(22, 'm2')],
  }],
  [component, { '#t': [element(12, 'own')] }],
]);

const calls: unknown[][] = [];
const sent = rstest.fn<
  (
    observerId: number,
    callbackId: number,
    payload: IntersectionObserverPayload,
  ) => void
>();
let report: Parameters<Observe>[3];
let run: (command: IntersectionObserverCommand) => void;

beforeEach(() => {
  calls.length = 0;
  sent.mockClear();
  run = createIntersectionObservers(
    {
      background: () => ({ dispatchIntersectionObserverEvent: sent }),
      observeIntersections(root, margins, thresholds, deliver) {
        calls.push(['create', root, margins.join(' '), thresholds]);
        report = deliver;
        return {
          observe: (target) => void calls.push(['observe', target]),
          disconnect: () => void calls.push(['disconnect']),
        };
      },
    } as Parameters<typeof createIntersectionObservers>[0],
    {
      __GetElementUniqueID: ({ uid }: Element) => uid,
      __GetID: ({ id }: Element) => id,
      __GetPageElement: () => page,
      __WebCoreWasmElementByComponentId: (id: string) =>
        id === 'c1' ? component : undefined,
      __WebCoreWasmElementByUniqueId: (uid: number) =>
        uid === 11 ? element(11, 't') : undefined,
      __WebCoreWasmQueryElements(scope: Element, selector: string) {
        if (selector === '#!') throw new Error('not a valid selector');
        return found.get(scope)![selector] ?? [];
      },
    } as unknown as ElementPapi,
  );
});

function create(options = {}, componentId = '') {
  run({ type: 'create', observerId: 1, componentId, options });
}

function observe(selector: string, callbackId = 0) {
  run({ type: 'observe', observerId: 1, selector, callbackId });
}

const rect = (width: number, height: number) => ({
  left: 0,
  right: width,
  top: 0,
  bottom: height,
});

function entry(
  intersectionRatio: number,
  rest: Partial<IntersectionEntry> = {},
): IntersectionEntry {
  return {
    target: 11,
    isIntersecting: true,
    intersectionRatio,
    rootBounds: rect(400, 300),
    boundingClientRect: rect(100, 80),
    intersectionRect: rect(100, 80),
    ...rest,
  };
}

/** The ratios of the entries the background script was sent for these reports. */
function notified(...entries: IntersectionEntry[]): number[] {
  sent.mockClear();
  for (const each of entries) report([each]);
  return sent.mock.calls.map(([, , payload]) => payload.intersectionRatio);
}

describe('createIntersectionObservers', () => {
  it('makes the browser\'s observer at the first target, with the thresholds just above each', () => {
    create({ thresholds: [0.5, 2, -1, Number.NaN, 0.5, 0, 1] });
    observe('#absent');
    expect(calls).toEqual([]);
    observe('#t');
    expect(calls).toEqual([
      ['create', 'page', '0px 0px 0px 0px', [
        0,
        1e-7,
        0.5,
        0.5 + 1e-7,
        1,
      ]],
      ['observe', 11],
    ]);
  });

  it('takes margins in pixels and percent, and any other as none', () => {
    create({ thresholds: [] });
    run({
      type: 'relativeToViewport',
      observerId: 1,
      margins: { top: 10, right: ' -.5% ', bottom: '12', left: '10rpx' },
    });
    observe('#t');
    expect(calls[0]).toEqual(
      ['create', 'page', '10px -.5% 12px 0px', [0, 1e-7]],
    );
  });

  it('sends the entry with the callback and the id of its target', () => {
    create();
    observe('#t', 4);
    report([entry(0.6)]);
    expect(sent).toHaveBeenCalledExactlyOnceWith(1, 4, {
      relativeRect: rect(400, 300),
      boundingClientRect: rect(100, 80),
      intersectionRect: rect(100, 80),
      intersectionRatio: 0.6,
      isIntersecting: true,
      time: 0,
      observerId: 't',
    });
  });

  it('notifies of a ratio over initialRatio, then of crossed thresholds', () => {
    create({ thresholds: [0.5], initialRatio: 0.2 });
    observe('#t');
    expect(notified(entry(0.2))).toEqual([]);
    expect(notified(entry(0.4), entry(0.5), entry(0.6), entry(0.7), entry(0.1)))
      .toEqual([0.5, 0.6, 0.1]);
  });

  it('counts an intersection without an area as none', () => {
    create({ thresholds: [0], initialRatio: -1 });
    observe('#t');
    const flat = entry(1, { intersectionRect: rect(0, 80) });
    expect(notified(flat, entry(1), flat)).toEqual([0, 1, 0]);
    expect(sent.mock.lastCall![2]).toMatchObject({
      isIntersecting: false,
      intersectionRect: rect(0, 0),
    });
  });

  it('moves the targets to the observer of another root, with their ratios', () => {
    create();
    observe('#t');
    notified(entry(1));
    calls.length = 0;
    const margins = {};
    run({ type: 'relativeTo', observerId: 1, selector: '#root', margins });
    run({ type: 'relativeTo', observerId: 1, selector: '#absent', margins });
    run({ type: 'relativeToScreen', observerId: 1, margins });
    expect(calls.map(([name, root]) => [name, root])).toEqual([
      ['disconnect', undefined],
      ['create', 10],
      ['observe', 11],
      ['disconnect', undefined],
      ['create', 'page'],
      ['observe', 11],
      ['disconnect', undefined],
      ['create', 'screen'],
      ['observe', 11],
    ]);
    expect(notified(entry(1))).toEqual([]);
  });

  it('observes every match with observeAll, and each target once', () => {
    create({ observeAll: true });
    observe('#many');
    observe('#many', 1);
    observe('11', 2);
    for (const selector of ['abc', '.class', '-1', '99', '#!']) {
      observe(selector, 3);
    }
    expect(calls.slice(1)).toEqual([
      ['observe', 21],
      ['observe', 22],
      ['observe', 11],
    ]);
    notified(entry(1, { target: 22 }), entry(1));
    expect(sent.mock.calls.map(([, callback]) => callback)).toEqual([0, 2]);
  });

  it('looks in the component first, then in the page', () => {
    create({}, 'c1');
    observe('#t');
    observe('#many');
    expect(calls.slice(1)).toEqual([['observe', 12], ['observe', 21]]);
  });

  it('lets go of an observer at disconnect', () => {
    create();
    observe('#t');
    run({ type: 'disconnect', observerId: 1 });
    observe('#many');
    run({ type: 'relativeToScreen', observerId: 1, margins: {} });
    expect(calls.slice(2)).toEqual([['disconnect']]);
  });
});
