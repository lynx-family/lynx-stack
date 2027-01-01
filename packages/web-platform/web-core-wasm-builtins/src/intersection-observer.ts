// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The main thread's half of `lynx.createIntersectionObserver()`: each call of the
// background's `IntersectionObserverModule` arrives as a command, and an entry
// that the rules below let through goes back to it.
//
// Derived from web-core's `IntersectionObserverService`
// (`web-core/ts/client/mainthread/IntersectionObserverService.ts`), whose rules it
// keeps: which thresholds and margins count, the thresholds just above each given
// one (so that leaving an exact threshold upwards is reported), `initialRatio` for
// the first entry of a target and crossed thresholds for the later ones, and that
// an intersection without an area is none.
//
// The browser's `IntersectionObserver` is the host's, since the elements are on
// the page. It is made at the first `observe` that finds a target, because a root
// is looked up then, and made again when the root changes afterwards. The state of
// an observer is filed by the element's handle, which keeps the element while it is
// observed, as a browser's observer does.

import type {
  IntersectionObserverCommand,
  IntersectionObserverMargins,
} from './background-calls.js';
import type { ElementPapi } from './element-papi.js';
import type {
  IntersectionEntry,
  ObservedIntersections,
  WebCoreWasmNative,
} from './native.js';

interface Target {
  element: object;
  callbackId: number;
  isIntersecting: boolean;
  /** Of the last entry, `undefined` before the first. */
  ratio: number | undefined;
}

interface Observer {
  observed: ObservedIntersections | undefined;
  componentId: string;
  /** The root margin's top, right, bottom and left. */
  margins: string[];
  thresholds: number[];
  initialRatio: number;
  observeAll: boolean;
  root: 'element' | 'page' | 'screen';
  rootSelector: string;
  /** By unique id, in the order each was first observed. */
  targets: Map<number, Target>;
}

const THRESHOLD_STEP = 1e-7;
const EMPTY_RECT = { left: 0, right: 0, top: 0, bottom: 0 };

/** The thresholds in `[0, 1]`, sorted, once each, and `[0]` for none. */
function normalizeThresholds(thresholds: unknown): number[] {
  const valid = (Array.isArray(thresholds) ? thresholds as number[] : [])
    .filter((threshold) => threshold >= 0 && threshold <= 1)
    .sort((left, right) => left - right);
  return valid.length > 0 ? [...new Set(valid)] : [0];
}

/** Each threshold and, below 1, the one just above it. */
function browserThresholds(thresholds: number[]): number[] {
  return thresholds.flatMap((threshold) =>
    threshold < 1
      ? [threshold, Math.min(1, threshold + THRESHOLD_STEP)]
      : [threshold]
  );
}

/** One side of a root margin: a number of pixels or a text in `px` or `%`, and `0px` for any other, `rpx` among them. */
function marginLength(value: number | string | undefined): string {
  const text = String(value).trim();
  const [, number, unit] = /^(-?(?:\d+(?:\.\d+)?|\.\d+))(px|%)?$/.exec(text)
    ?? [];
  return number === undefined ? '0px' : `${number}${unit ?? 'px'}`;
}

/** Whether a ratio moved onto, off or across a threshold; -1 stands for no intersection. */
function crossed(thresholds: number[], before: number, now: number): boolean {
  return before !== now
    && thresholds.some((threshold) =>
      threshold === before || threshold === now
      || (threshold < before) !== (threshold < now)
    );
}

/** Makes the intersection observers of one card, which run the commands of its background script. */
export function createIntersectionObservers(
  { background, observeIntersections }: Pick<
    WebCoreWasmNative,
    'background' | 'observeIntersections'
  >,
  {
    __GetElementUniqueID,
    __GetID,
    __GetPageElement,
    __WebCoreWasmElementByComponentId: elementByComponentId,
    __WebCoreWasmElementByUniqueId: elementByUniqueId,
    __WebCoreWasmQueryElements: queryElements,
  }: ElementPapi,
) {
  const observers = new Map<number, Observer>();

  /** `#id` is looked up in the component and, when that has none, in the page; any other selector is a unique id. */
  function resolve(componentId: string, selector: string): object[] {
    if (!selector.startsWith('#')) {
      const element = /^\d+$/.test(selector)
        ? elementByUniqueId(Number(selector))
        : undefined;
      return element === undefined ? [] : [element];
    }
    const component = componentId === '' || componentId === 'card'
      ? undefined
      : elementByComponentId(componentId);
    for (const scope of [component, __GetPageElement()]) {
      if (scope === undefined) continue;
      try {
        const found = queryElements(scope, selector, 0, 1);
        if (found.length > 0) return found;
      } catch {
        // No selector, which web-core answers as one that matches nothing.
        return [];
      }
    }
    return [];
  }

  function report(observerId: number, entries: IntersectionEntry[]): void {
    const observer = observers.get(observerId)!;
    for (const entry of entries) {
      const target = observer.targets.get(entry.target)!;
      const { left, right, top, bottom } = entry.intersectionRect;
      const isIntersecting = entry.isIntersecting && right > left
        && bottom > top;
      const intersectionRatio = isIntersecting ? entry.intersectionRatio : 0;
      const notify = target.ratio === undefined
        ? observer.initialRatio < intersectionRatio
        : crossed(
          observer.thresholds,
          target.isIntersecting ? target.ratio : -1,
          isIntersecting ? intersectionRatio : -1,
        );
      target.ratio = intersectionRatio;
      target.isIntersecting = isIntersecting;
      if (!notify) continue;
      background().dispatchIntersectionObserverEvent(
        observerId,
        target.callbackId,
        {
          relativeRect: entry.rootBounds ?? EMPTY_RECT,
          boundingClientRect: entry.boundingClientRect,
          intersectionRect: isIntersecting
            ? entry.intersectionRect
            : EMPTY_RECT,
          intersectionRatio,
          isIntersecting,
          time: 0,
          observerId: __GetID(target.element) ?? '',
        },
      );
    }
  }

  function observe(observerId: number, observer: Observer): void {
    const { componentId, root, rootSelector, margins, thresholds } = observer;
    const element = root === 'element'
      ? resolve(componentId, rootSelector)[0]
      : undefined;
    observer.observed = observeIntersections(
      element === undefined
        ? (root === 'screen' ? 'screen' : 'page')
        : __GetElementUniqueID(element),
      margins,
      browserThresholds(thresholds),
      (entries) => {
        report(observerId, entries);
      },
    );
  }

  function setRoot(
    observerId: number,
    root: Observer['root'],
    { top, right, bottom, left }: IntersectionObserverMargins,
    rootSelector = '',
  ): void {
    const observer = observers.get(observerId);
    if (observer === undefined) return;
    observer.root = root;
    observer.rootSelector = rootSelector;
    observer.margins = [top, right, bottom, left].map(marginLength);
    if (observer.observed === undefined) return;
    observer.observed.disconnect();
    observe(observerId, observer);
    for (const target of observer.targets.keys()) {
      observer.observed.observe(target);
    }
  }

  function disconnect(observerId: number): void {
    observers.get(observerId)?.observed?.disconnect();
    observers.delete(observerId);
  }

  return function runIntersectionObserverCommand(
    command: IntersectionObserverCommand,
  ): void {
    const { observerId } = command;
    switch (command.type) {
      case 'create': {
        const { thresholds, initialRatio, observeAll } = command.options;
        observers.set(observerId, {
          observed: undefined,
          componentId: command.componentId,
          margins: ['0px', '0px', '0px', '0px'],
          thresholds: normalizeThresholds(thresholds),
          initialRatio: Number.isFinite(initialRatio) ? initialRatio! : 0,
          observeAll: Boolean(observeAll),
          root: 'page',
          rootSelector: '',
          targets: new Map(),
        });
        return;
      }
      case 'relativeTo':
        setRoot(observerId, 'element', command.margins, command.selector);
        return;
      case 'relativeToViewport':
        setRoot(observerId, 'page', command.margins);
        return;
      case 'relativeToScreen':
        setRoot(observerId, 'screen', command.margins);
        return;
      case 'observe': {
        const { selector, callbackId } = command;
        const observer = observers.get(observerId);
        if (observer === undefined) return;
        const found = resolve(observer.componentId, selector);
        for (const element of observer.observeAll ? found : found.slice(0, 1)) {
          const target = __GetElementUniqueID(element);
          if (observer.targets.has(target)) continue;
          observer.targets.set(target, {
            element,
            callbackId,
            isIntersecting: false,
            ratio: undefined,
          });
          if (observer.observed === undefined) observe(observerId, observer);
          observer.observed!.observe(target);
        }
        return;
      }
      case 'disconnect':
        disconnect(observerId);
        return;
    }
  };
}
