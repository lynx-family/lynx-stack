// Copyright 2021-2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Derived from `packages/web-platform/web-core`,
// `ts/client/mainthread/ExposureServices.ts` and
// `ts/client/mainthread/utils/convertLengthToPx.ts`.
//
// Exposure (`uiappear`, `uidisappear`, the global `exposure` and
// `disexposure` events) is observed here, on the drawn elements, with the
// browser's `IntersectionObserver`, so native
// scrolling and the browser's transforms count. web-core's rules
// are kept, those a card can observe and that look accidental included: an
// `exposure-id` change records a `disexposure` of an element that was never
// exposed, and `stopExposure` does not hold back later records.
//
// What differs from upstream is the seam. The engine owns the nodes, so a
// change is reported by node number, and the engine makes the event and the
// record's `target` and `dataset`; the changes of one UI-op flush stand for
// those of one `__FlushElementTree`. A node is observed while it has an
// `exposure-id` or a listener of either name; upstream stops when either one
// goes, even while the other remains.
//
// The engine destroys the element of a node that loses its box, where
// web-core's element stays and its observer reports it. So a destroyed
// element that was exposed is reported here, and one destroyed and created
// again in the same flush keeps its state.
//
// The nearest scroll container is the applier's to name. With none the root is
// the browser's viewport: upstream asks for the shadow root's `parentElement`,
// which is always null.
//
// An `exposure-area` or a margin `IntersectionObserver` would throw on
// is clamped or read as 0: upstream's throw reaches the card from
// `__FlushElementTree`, and here it would end the view.

import type { ExposureRecord } from './protocol.ts';

const EXPOSURE_ID = 'exposure-id';
const EXPOSURE_SCENE = 'exposure-scene';
const BATCH_MS = 1000 / 20;

type AppearEvent = 'uiappear' | 'uidisappear';

export interface ExposureServicesOptions {
  /** The element that draws node `id`, while it has one. */
  elementOf: (id: number) => HTMLElement | undefined;
  /** The nearest scroll container `element` lies in. */
  scrollerAbove: (element: HTMLElement) => HTMLElement | null;
  /** Node `id` appeared or disappeared: its own event, which does not bubble. */
  onAppear: (id: number, name: AppearEvent) => void;
  /** The records of one batch, for the global events. */
  onRecords: (records: ExposureRecord[]) => void;
}

interface Observed {
  element: HTMLElement;
  observer: IntersectionObserver;
  exposureId: string | null;
}

function lengthToPx(target: HTMLElement, name: string): number {
  const value = target.getAttribute(name)?.trim() ?? '';
  let length = 0;
  if (value.endsWith('px')) length = Number(value.slice(0, -2));
  else if (value.endsWith('%')) {
    length =
      (target.getBoundingClientRect().height * Number(value.slice(0, -1)))
      / 100;
  }
  return Number.isFinite(length) ? length : 0;
}

function rootMargin(target: HTMLElement): string {
  const side = (screenSide: string, uiSide: string): string => {
    const screen = lengthToPx(target, `exposure-screen-margin-${screenSide}`);
    const ui = lengthToPx(target, `exposure-ui-margin-${uiSide}`);
    return `${String((ui ? -1 : 1) * (screen - ui))}px`;
  };
  return [
    side('top', 'bottom'),
    side('right', 'left'),
    side('bottom', 'top'),
    side('left', 'right'),
  ].join(' ');
}

function threshold(target: HTMLElement): number {
  const ratio = Number.parseFloat(target.getAttribute('exposure-area') ?? '0')
    / 100;
  return Number.isNaN(ratio) ? 0 : Math.min(1, Math.max(0, ratio));
}

/** The exposure of one view's nodes. */
export class ExposureServices {
  readonly #options: ExposureServicesOptions;
  readonly #observed = new Map<number, Observed>();
  readonly #exposed = new Set<number>();
  readonly #listeners = new Map<number, number>();
  readonly #changed = new Set<number>();
  #records: ExposureRecord[] = [];
  #batchTimer: ReturnType<typeof setTimeout> | undefined;
  #isExposureServiceOn = true;

  constructor(options: ExposureServicesOptions) {
    this.#options = options;
  }

  listenerChanged(id: number, name: string, enabled: boolean): void {
    if (name !== 'uiappear' && name !== 'uidisappear') return;
    const count = (this.#listeners.get(id) ?? 0) + (enabled ? 1 : -1);
    if (count > 0) this.#listeners.set(id, count);
    else this.#listeners.delete(id);
    this.#changed.add(id);
  }

  attributeChanged(id: number, name: string): void {
    if (name === EXPOSURE_ID) this.#changed.add(id);
  }

  elementChanged(id: number): void {
    if (this.#observed.has(id) || this.#listeners.has(id)) {
      this.#changed.add(id);
    }
  }

  /** Starts, restarts and stops the observers of the nodes the flush changed. */
  afterFlush(): void {
    for (const id of this.#changed) this.#update(id);
    this.#changed.clear();
  }

  switchExposureService(toEnable: boolean, sendEvent: boolean): void {
    if (toEnable !== this.#isExposureServiceOn && (toEnable || sendEvent)) {
      for (const id of this.#exposed) {
        const observed = this.#observed.get(id);
        if (observed !== undefined) {
          this.#record(id, observed.element, toEnable);
        }
      }
    }
    this.#isExposureServiceOn = toEnable;
  }

  dispose(): void {
    for (const { observer } of this.#observed.values()) observer.disconnect();
    this.#observed.clear();
    this.#exposed.clear();
    this.#listeners.clear();
    this.#changed.clear();
    clearTimeout(this.#batchTimer);
    this.#batchTimer = undefined;
    this.#records = [];
  }

  #update(id: number): void {
    const element = this.#options.elementOf(id);
    const observed = this.#observed.get(id);
    if (observed !== undefined) {
      observed.observer.disconnect();
      this.#observed.delete(id);
    }
    if (element === undefined) {
      if (observed !== undefined) {
        this.#intersected(id, observed.element, false);
      }
      return;
    }
    const exposureId = element.getAttribute(EXPOSURE_ID);
    if (
      observed !== undefined
      && (observed.element === element || observed.exposureId !== exposureId)
    ) {
      if (observed.exposureId !== null && observed.exposureId !== exposureId) {
        this.#record(id, element, false, observed.exposureId);
      }
      this.#exposed.delete(id);
    }
    if (exposureId !== null || this.#listeners.has(id)) {
      this.#observe(id, element, exposureId);
    } else this.#exposed.delete(id);
  }

  #observe(id: number, element: HTMLElement, exposureId: string | null): void {
    const observer = new IntersectionObserver(
      (entries) => {
        for (const { isIntersecting } of entries) {
          this.#intersected(id, element, isIntersecting);
        }
      },
      {
        root: this.#options.scrollerAbove(element),
        rootMargin: rootMargin(element),
        threshold: threshold(element),
      },
    );
    observer.observe(element);
    this.#observed.set(id, { element, observer, exposureId });
  }

  #intersected(
    id: number,
    element: HTMLElement,
    isIntersecting: boolean,
  ): void {
    if (isIntersecting === this.#exposed.has(id)) return;
    if (isIntersecting) this.#exposed.add(id);
    else this.#exposed.delete(id);
    this.#options.onAppear(id, isIntersecting ? 'uiappear' : 'uidisappear');
    this.#record(id, element, isIntersecting);
  }

  #record(
    target: number,
    element: HTMLElement,
    appeared: boolean,
    exposureID = element.getAttribute(EXPOSURE_ID),
  ): void {
    this.#records.push({
      target,
      exposureID,
      exposureScene: element.getAttribute(EXPOSURE_SCENE) ?? '',
      appeared,
    });
    this.#batchTimer ??= setTimeout(() => {
      this.#batchTimer = undefined;
      const records = this.#records;
      this.#records = [];
      this.#options.onRecords(records);
    }, BATCH_MS);
  }
}
