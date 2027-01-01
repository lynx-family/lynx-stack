// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Which elements the intersection observers of a card observe as its elements are
// made and replaced, and what they report (`ts/runtime/intersection-observers.ts`).
// jsdom has no layout and no `IntersectionObserver`, so the test's own records
// what it is told and reports what the test says.

import '../support/jsdom.ts';

import { beforeEach, expect, test } from '@rstest/core';

import { IntersectionObservers } from '../../ts/runtime/intersection-observers.ts';

const browser: BrowserObserver[] = [];

class BrowserObserver {
  readonly observed = new Set<Element>();
  connected = true;
  readonly options: IntersectionObserverInit;
  readonly #report: IntersectionObserverCallback;

  constructor(
    report: IntersectionObserverCallback,
    options: IntersectionObserverInit,
  ) {
    this.#report = report;
    this.options = options;
    browser.push(this);
  }
  observe(target: Element): void {
    this.observed.add(target);
  }
  unobserve(target: Element): void {
    this.observed.delete(target);
  }
  disconnect(): void {
    this.connected = false;
  }
  report(target: Element, rootBounds: object | null = null): void {
    const rect = { left: 110, right: 130, top: 60, bottom: 70 };
    this.#report([{
      target,
      isIntersecting: true,
      intersectionRatio: 0.5,
      rootBounds,
      boundingClientRect: rect,
      intersectionRect: rect,
    }] as IntersectionObserverEntry[], this as never);
  }
}
Object.assign(globalThis, { IntersectionObserver: BrowserObserver });

const view = document.createElement('div');
view.getBoundingClientRect = () => ({ left: 100, top: 50 }) as DOMRect;
const page = document.createElement('div');

const elements = new Map<number, HTMLElement>();
let reported: unknown[];
let observers: IntersectionObservers;

beforeEach(() => {
  browser.length = 0;
  elements.clear();
  reported = [];
  observers = new IntersectionObservers({
    view,
    page: () => page,
    elementOf: (id) => elements.get(id),
    onEntries: (observer, entries) => {
      reported.push([observer, entries]);
    },
  });
});

const create = (root: number | 'page' | 'screen', observer = 1): void => {
  observers.create({
    type: 'createIntersectionObserver',
    observer,
    root,
    margins: ['1px', '2%', '3px', '4px'],
    thresholds: [0, 0.5],
  });
};
const draw = (id: number): HTMLElement => {
  const element = document.createElement('div');
  elements.set(id, element);
  observers.elementChanged(id);
  return element;
};

test('an observer of the page reports rectangles from the corner of the view', () => {
  const element = draw(5);
  create('page');
  observers.observe(1, 5);
  expect(browser[0]!.options).toEqual({
    root: page,
    rootMargin: '1px 2% 3px 4px',
    threshold: [0, 0.5],
  });
  browser[0]!.report(element, { left: 100, right: 400, top: 50, bottom: 250 });
  const rect = { left: 10, right: 30, top: 10, bottom: 20 };
  expect(reported).toEqual([[1, [{
    target: 5,
    isIntersecting: true,
    intersectionRatio: 0.5,
    rootBounds: { left: 0, right: 300, top: 0, bottom: 200 },
    boundingClientRect: rect,
    intersectionRect: rect,
  }]]]);
});

test('an observer of the screen has the root and the corner of the browser\'s viewport', () => {
  const element = draw(5);
  create('screen');
  observers.observe(1, 5);
  expect(browser[0]!.options.root).toBe(null);
  browser[0]!.report(element);
  expect(reported).toMatchObject([[1, [{
    rootBounds: null,
    boundingClientRect: { left: 110, right: 130, top: 60, bottom: 70 },
  }]]]);
});

test('a target keeps being observed as its element is made, goes and is made again', () => {
  create('page');
  observers.observe(1, 5);
  const [empty] = browser[0]!.observed;
  const first = draw(5);
  observers.afterFlush();
  expect([...browser[0]!.observed]).toEqual([first]);
  expect(empty).not.toBe(first);

  elements.delete(5);
  observers.elementChanged(5);
  observers.afterFlush();
  expect([...browser[0]!.observed]).toEqual([first]);

  const second = draw(5);
  observers.afterFlush();
  expect([...browser[0]!.observed]).toEqual([second]);
  browser[0]!.report(first);
  expect(reported).toEqual([[1, []]]);
});

test('a new element of the root gets a browser observer of its own with every target', () => {
  const targets = [draw(5), draw(6)];
  const before = draw(7);
  create(7);
  observers.observe(1, 5);
  observers.observe(1, 6);
  observers.afterFlush();
  expect(browser).toHaveLength(1);
  expect(browser[0]!.options.root).toBe(before);

  const after = draw(7);
  observers.afterFlush();
  expect(browser.map(({ connected }) => connected)).toEqual([false, true]);
  expect(browser[1]!.options.root).toBe(after);
  expect([...browser[1]!.observed]).toEqual(targets);
  browser[0]!.report(targets[0]!);
  expect(reported).toEqual([]);
});

test('a dropped observer and those of a view that is over report nothing', () => {
  const element = draw(5);
  create('page', 1);
  create('page', 2);
  observers.observe(1, 5);
  observers.observe(2, 5);
  observers.drop(1);
  observers.dispose();
  for (const observer of browser) observer.report(element);
  expect(browser.map(({ connected }) => connected)).toEqual([false, false]);
  expect(reported).toEqual([]);
});
