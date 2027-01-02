// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The host of the main-thread script realm: every member that
// `web-core-wasm-builtins/src/native.ts` declares, for the built-ins, and the
// entries the program makes into the realm.
//
// A member that reads or changes the tree calls the wasm `Engine`'s export of
// the same name (`src/binding/members.rs`), which runs it over the engine's
// document and throws the member's own error text. The rest are written over
// browser APIs (timers, frames, the console, URLs), are the Worker's (the card's
// background thread, its containers) or are answered from what the engine holds (the
// containers' function bodies and named style sheets). `docs/host-members.md`
// lists every member with its status.
//
// A container is fetched by the page and installed here (`installContainer`),
// whichever thread asked for it, once per name
// (`ts/engine-worker/containers.ts`). A container that is installed answers
// `true` in the same call, which `wait` of `lynx.fetchBundle` needs. A failure is not remembered.
//
// The engine owns event dispatch, and wasm never calls JavaScript, so a
// dispatch is driven here (`runDispatch`): the engine plans each call into
// the realm and this loop makes it, then hands the realm's answer back. The
// engine holds no borrow across a call, so a listener's host calls find it free.
//
// Every entry the host makes into the realm (a timer, a frame, a call of
// `CardCalls`, a routed event) is followed by one commit; a commit that changed
// nothing sends nothing. It runs in a later task (`Natives.queueTask`).

import type {
  BackgroundCalls,
  IntersectionEntry,
  WebCoreWasmNative,
} from '@lynx-js/web-core-wasm-builtins';
import type {
  BundleSections,
  CardRequests,
  ControlAnimationMessage,
  ElementRect,
  ElementRectResultMessage,
  EventMessage,
  ExposureRecord,
  IntersectionsMessage,
  MethodAnswer,
  MethodAnsweredMessage,
} from '../../runtime/protocol.js';
import { isMainThreadMethod } from '../../runtime/main-thread-methods.js';
import type { CardHost } from '../card-host.js';
import { createCompileFunction } from '../compile.js';
import {
  decodeCustomSections,
  decodeLepusCode,
  parsePageConfig,
  placeContainerSources,
} from '../container-sources.js';
import { engineTime, type RealmContext } from './context.js';

/** Reusable scratch buffer avoiding per-call `Float64Array` allocations for node ID lists. */
const SCRATCH_IDS = new Float64Array(128);
const SCRATCH_IDS_BYTES = new Uint8Array(SCRATCH_IDS.buffer);

/** Node ids as the engine takes and answers them: the bytes of packed `f64`s. */
function packIds(ids: number[]): Uint8Array {
  const len = ids.length;
  if (len <= SCRATCH_IDS.length) {
    for (let i = 0; i < len; i += 1) {
      SCRATCH_IDS[i] = ids[i]!;
    }
    return SCRATCH_IDS_BYTES.subarray(0, len * 8);
  }
  return new Uint8Array(Float64Array.from(ids).buffer);
}

function unpackIds(packed: Uint8Array): number[] {
  const floats = new Float64Array(
    packed.buffer,
    packed.byteOffset,
    packed.byteLength >>> 3,
  );
  const out = new Array<number>(floats.length);
  for (let i = 0; i < floats.length; i += 1) {
    out[i] = floats[i]!;
  }
  return out;
}

/** web-core's `ErrorCode.SUCCESS` and `ErrorCode.NODE_NOT_FOUND`. */
const SUCCESS = 0;
const NODE_NOT_FOUND = 2;

/** The host of one card: what the built-ins call, and the entries the card's program makes into the realm. */
export interface RealmHost extends WebCoreWasmNative {
  /** Runs one entry into the realm, reports what it threw and schedules the commit. */
  enter<T>(run: () => T): T | undefined;
  /** An entry whose answer, or what it threw, is for who asked (`CardProgram.request`, which has moved the clock). */
  call<T>(run: () => T): T;
  scheduleEngineEvents(): void;
  reportThrown(error: unknown): void;
  dispatchRouted(message: EventMessage): void;
  deliverIntersections(message: IntersectionsMessage): void;
  dispatchExposureRecords(records: ExposureRecord[]): void;
  elementRectAnswered(message: ElementRectResultMessage): void;
  methodAnswered(message: MethodAnsweredMessage): void;
  installContainer(url: string, bundle: BundleSections): void;
  replaceEntrySheet(styleInfo: Uint8Array): void;
  inspect: CardRequests['inspect'];
}

/** Makes the host of one card. */
export function createHost(
  scope: object,
  cardHost: CardHost,
  { context, engine }: RealmContext,
): RealmHost {
  const { natives } = cardHost;

  /** Reports what a card's main-thread script threw, as web-core reports it. */
  function reportThrown(error: unknown): void {
    cardHost.post({ type: 'scriptError', error });
  }

  /**
   * Coalesces ReactLynx's consecutive `__RemoveElement(parent, child)` followed
   * immediately by `__InsertElementBefore(parent, child, ref)` into a single
   * `insertBefore`, preserving the subtree's computed styles and layout caches.
   */
  let pendingRemove: number | undefined;

  function flushPendingRemove(): void {
    if (pendingRemove !== undefined) {
      const id = pendingRemove;
      pendingRemove = undefined;
      engine().removeElement(id);
    }
  }

  /** One flush, whose restyle finds every animation where it is by now. */
  function flushNow(): void {
    flushPendingRemove();
    engine().syncClock(engineTime());
    context.postFlush(engine().flush());
  }

  function commit(): void {
    context.commitScheduled = false;
    if (context.engine !== undefined) flushNow();
  }

  /** Commits once after the entry and the promise jobs it queued. */
  function scheduleCommit(): void {
    if (context.commitScheduled) return;
    context.commitScheduled = true;
    natives.queueTask(commit);
  }

  function call<T>(run: () => T): T {
    try {
      return run();
    } finally {
      scheduleCommit();
    }
  }

  /** Runs one entry into the realm, reports what it threw and schedules the commit. */
  function enter<T>(run: () => T): T | undefined {
    engine().syncClock(engineTime());
    try {
      return call(run);
    } catch (error) {
      reportThrown(error);
      return undefined;
    }
  }

  /** Makes every call of the dispatch the engine has open, then closes it. */
  function runDispatch(): void {
    const wasm = engine();
    try {
      for (;;) {
        const call = wasm.nextDispatchCall();
        if (call === undefined) break;
        wasm.answerDispatchCall(context.dispatchEvent(...(call as unknown[])));
      }
    } finally {
      wasm.endDispatch();
    }
  }

  /** Opens the dispatch of one event the main thread reported, by the shape of its facts. */
  function beginRouted(message: EventMessage, timestamp: number): boolean {
    flushPendingRemove();
    const wasm = engine();
    const { name, target, bubbles, facts } = message;
    if (facts.kind === 'key') {
      return wasm.beginKeyEvent(
        name,
        target ?? undefined,
        facts.key,
        facts.code,
        facts.repeat,
        facts.altKey,
        facts.ctrlKey,
        facts.metaKey,
        facts.shiftKey,
        timestamp,
      );
    }
    if (target === null) return false;
    switch (facts.kind) {
      case 'press':
        return wasm.beginPressEvent(
          name,
          target,
          bubbles,
          facts.x,
          facts.y,
          facts.clientX,
          facts.clientY,
          facts.pageX,
          facts.pageY,
          message.afterLongPress === true,
          message.press === cardHost.scrolledPress(),
          timestamp,
        );
      case 'pointer':
        return wasm.beginPointerEvent(
          name,
          target,
          bubbles,
          facts.x,
          facts.y,
          facts.button,
          facts.buttons,
          facts.pointerId,
          facts.pointerType,
          timestamp,
        );
      case 'wheel':
        return wasm.beginWheelEvent(
          name,
          target,
          bubbles,
          facts.x,
          facts.y,
          facts.deltaX,
          facts.deltaY,
          timestamp,
        );
      case 'touch':
        return wasm.beginTouchEvent(
          name,
          target,
          bubbles,
          facts.x,
          facts.y,
          new Float64Array(facts.points),
          timestamp,
        );
      case 'cloned':
        return wasm.beginClonedEvent(
          name,
          target,
          bubbles,
          facts.detail,
          timestamp,
        );
      case 'exposure':
        return wasm.beginExposureEvent(name, target, timestamp);
    }
  }

  /**
   * An event the main thread reported on a drawn node (or, for a key, outside
   * the view), with the pointer state it moves: `:hover` before the dispatch
   * and `:active` after it, in one entry and so in one flush. A release outside the view has no target and is dispatched
   * to nobody.
   */
  function dispatchRouted(message: EventMessage): void {
    const { name, target, facts, over } = message;
    enter(() => {
      flushPendingRemove();
      if (over !== undefined) engine().followHover(over ?? undefined);
      if (beginRouted(message, timelineMilliseconds())) runDispatch();
      if (facts.kind === 'pointer') {
        engine().followPress(
          name,
          facts.pointerId,
          facts.button,
          target ?? undefined,
        );
      }
    });
  }

  /** One batch of exposure records, without those of the nodes the engine has freed by now. */
  function dispatchExposureRecords(records: ExposureRecord[]): void {
    enter(() => {
      context.sendExposureRecords(records.flatMap((record) => {
        const target = engine().nodeOf(record.target);
        return target === undefined ? [] : [{ ...record, target }];
      }));
    });
  }

  /** Whether a listener of the document's own events runs, where a list measures its cells for its next run. */
  let inDocumentEvent = false;

  function dispatchEngineEvents(): void {
    context.engineEventsScheduled = false;
    enter(() => {
      inDocumentEvent = true;
      try {
        for (;;) {
          const begun = engine().beginDocumentEvent(timelineMilliseconds());
          if (begun === undefined) return;
          if (begun) runDispatch();
        }
      } finally {
        inDocumentEvent = false;
      }
    });
  }

  /**
   * The events the flush, the tick or a scroll just made (the components',
   * animations, transitions, contents that began or stopped being skipped), in
   * an entry of their own afterwards: a flush can run inside a listener.
   */
  function scheduleEngineEvents(): void {
    if (context.engineEventsScheduled) return;
    if (!engine().collectDocumentEvents()) return;
    context.engineEventsScheduled = true;
    natives.queueTask(dispatchEngineEvents);
  }

  const compile = createCompileFunction(scope);

  /** `url` resolved against the page's base URL, as web-core resolves what a card fetches. */
  function absolute(url: string): string {
    return new URL(url, context.baseUrl).href;
  }

  /** `CardCalls.installContainer`: a container with a style sheet of its own changes the page without a flush of the card's. */
  function installContainer(url: string, bundle: BundleSections): void {
    const config = parsePageConfig(bundle.config);
    const lepusCode = decodeLepusCode(bundle.lepusCode);
    const parsedCustom = decodeCustomSections(bundle.customSections);
    const styled = engine().installContainer(
      url,
      bundle.styleInfo,
      bundle.customSectionsStyleInfo,
    );
    placeContainerSources(
      context.sources,
      url,
      config.isLazy,
      lepusCode,
      parsedCustom,
    );
    context.fetched.add(url);
    if (styled) flushNow();
  }

  /** `CardCalls.replaceEntrySheet`: the page changes without a flush of the card's. */
  function replaceEntrySheet(styleInfo: Uint8Array): void {
    engine().replaceEntrySheet(styleInfo);
    flushNow();
  }

  /** `CardRequests.inspect`. */
  const inspect: CardRequests['inspect'] = (call, args) => {
    flushPendingRemove();
    return cardHost.inspect({ engine: engine(), flush: flushNow }, call, args);
  };

  function requestAnimationFrame(callback: (time: number) => void): number {
    // At the call, as the browser's.
    if (typeof callback !== 'function') {
      throw new TypeError('requestAnimationFrame requires a function');
    }
    return natives.requestAnimationFrame((time) => {
      enter(() => {
        callback(time);
      });
    });
  }

  function cancelAnimationFrame(id: number): void {
    natives.cancelAnimationFrame(id);
  }

  function hasStyleSheet(url: string): boolean {
    return engine().hasStyleSheet(absolute(url));
  }

  function adoptStyleSheet(url: string): void {
    engine().adoptStyleSheet(absolute(url));
  }

  /** The hot update runtime calls it once per CSS id of one update, each time with the same bundle. */
  function replaceStyleSheet(
    bundle: string,
    entry: string | undefined,
  ): void {
    cardHost.replaceStyleSheet(bundle, entry);
  }

  function reportScriptError(level: string, error: unknown): void {
    if (level === 'warn') natives.console.warn(error);
    else reportThrown(error);
  }

  function setSourceMapRelease(release: string | undefined): void {
    cardHost.post({ type: 'sourceMapRelease', release });
  }

  function createPage(): number {
    return engine().createPage();
  }

  function createElement(tag: string): number {
    return engine().createElement(tag);
  }

  function createRawText(text: string): number {
    return engine().createRawText(text);
  }

  function setAttribute(
    nodeId: number,
    name: string,
    value: string,
  ): void {
    engine().setAttribute(nodeId, name, value);
  }

  function setCssIds(nodeIds: number[], cssId: number): void {
    engine().setCssIds(packIds(nodeIds), cssId);
  }

  function setInlineStyles(
    nodeId: number,
    declarations: string[],
  ): void {
    engine().setInlineStyles(nodeId, declarations);
  }

  function queryElementIds(
    root: number,
    selector: string,
    firstOnly: 0 | 1,
    inclusive: 0 | 1,
  ): number[] {
    flushPendingRemove();
    return unpackIds(
      engine().queryElementIds(root, selector, firstOnly, inclusive),
    );
  }

  function supportsStyleProperty(name: string): boolean {
    return engine().supportsStyleProperty(name);
  }

  function setInlineStyleProperty(
    nodeId: number,
    name: string,
    value: string,
  ): void {
    engine().setInlineStyleProperty(nodeId, name, value);
  }

  function removeAttribute(nodeId: number, name: string): void {
    engine().removeAttribute(nodeId, name);
  }

  function getAttribute(nodeId: number, name: string): string | null {
    return engine().getAttribute(nodeId, name) ?? null;
  }

  function tagName(nodeId: number): string {
    return engine().tagName(nodeId);
  }

  function attributeNames(nodeId: number): string {
    return engine().attributeNames(nodeId);
  }

  /** What the main thread has not answered yet, by the number it was asked under. */
  const rectCalls = new Map<number, (rect: ElementRect) => void>();
  const methodCalls = new Map<number, (answer: MethodAnswer) => void>();
  let nextCall = 1;

  /**
   * A UI method is the engine's, answered in the same call, except those of an
   * element the main thread runs (a web view, a sound) and
   * `boundingClientRect`: the main thread reads it from the element it draws, so
   * what the realm changed before the call is flushed first. A node in the
   * document that is not drawn has web-core's empty rectangle, relative to the
   * view, whose origin only the main thread knows.
   *
   * Inside a listener of the document's own events the rectangle is the
   * engine's of the last layout, answered at once: the list builds its cells
   * there and reads a built one's size in the same call.
   */
  function callElementMethod(
    nodeId: number,
    method: string,
    params: string,
  ): string | number | Promise<MethodAnswer> {
    flushPendingRemove();
    const runsThere = isMainThreadMethod(engine().elementKind(nodeId), method);
    if (method !== 'boundingClientRect' && !runsThere) {
      return engine().invokeElementMethod(nodeId, method, params) as
        | string
        | number;
    }
    if (inDocumentEvent && !runsThere) return engine().laidOutRect(nodeId);
    flushNow();
    const elementId = engine().connectedElementId(nodeId);
    if (elementId === undefined) {
      return Promise.resolve({ code: NODE_NOT_FOUND, data: undefined });
    }
    const target = engine().wireId(nodeId) ?? null;
    const id = nextCall;
    nextCall += 1;
    return new Promise((resolve) => {
      if (runsThere) {
        methodCalls.set(id, resolve);
        cardHost.post({ type: 'callMethod', id, target, method, params });
        return;
      }
      rectCalls.set(id, (rect) => {
        resolve({ code: SUCCESS, data: rect });
      });
      cardHost.post({ type: 'elementRect', id, target, elementId });
    });
  }

  /** The main thread's answer to `boundingClientRect`, an entry of its own: the card's callback runs in the promise jobs after it. */
  function elementRectAnswered(
    { id, rect }: ElementRectResultMessage,
  ): void {
    const resolve = rectCalls.get(id);
    rectCalls.delete(id);
    if (resolve !== undefined) {
      enter(() => {
        resolve(rect);
      });
    }
  }

  /** The main thread's answer to a UI method it ran, an entry of its own as above. */
  function methodAnswered({ id, answer }: MethodAnsweredMessage): void {
    const resolve = methodCalls.get(id);
    methodCalls.delete(id);
    if (resolve !== undefined) {
      enter(() => {
        resolve(answer);
      });
    }
  }

  let nextAnimation = 1;

  /**
   * The browser animates the element the main thread draws. The engine checks
   * the call first, so a refusal is thrown here with the engine's text, and what
   * the realm changed before the call is flushed, so the element exists. For a
   * node that is drawn nowhere the later messages name nothing there.
   */
  const animateElement: WebCoreWasmNative['animateElement'] = (
    nodeId,
    keyframes,
    timing,
  ) => {
    const {
      duration,
      delay,
      endDelay = 0,
      iterationStart = 0,
      iterations,
      direction,
      fill,
      easing,
    } = timing;
    if (!Number.isFinite(endDelay)) {
      throw new TypeError('the endDelay of an animation must be finite');
    }
    if (!(iterationStart >= 0 && Number.isFinite(iterationStart))) {
      throw new TypeError(
        'the iterationStart of an animation must be finite and not negative',
      );
    }
    const refusal = engine().checkAnimation([
      nodeId,
      duration,
      delay,
      iterations,
      direction,
      fill,
      easing,
      // Per keyframe: offset, easing, the number of its properties and those.
      ...keyframes.flatMap(({ offset = null, easing = null, ...rest }) => [
        offset,
        easing,
        Object.keys(rest).length,
        ...Object.entries(rest).flat(),
      ]),
    ]);
    if (refusal !== undefined) throw new TypeError(refusal);
    flushNow();
    const target = engine().wireId(nodeId);
    const id = nextAnimation;
    nextAnimation += 1;
    if (target !== undefined) {
      cardHost.post({ type: 'animate', id, target, keyframes, timing });
    }
    const control = (operation: ControlAnimationMessage['operation']) => {
      cardHost.post({ type: 'controlAnimation', id, operation });
    };
    return {
      play: () => control('play'),
      pause: () => control('pause'),
      cancel: () => control('cancel'),
      finish() {
        const endless = cardHost.checkFinish(duration, iterations);
        if (endless !== undefined) {
          throw new DOMException(endless, 'InvalidStateError');
        }
        control('finish');
        control('release');
      },
    };
  };

  function getComputedStyleMap(
    nodeId: number,
    properties: string,
  ): string {
    flushPendingRemove();
    return engine().getComputedStyleMap(nodeId, properties, 1);
  }

  function childElementIds(nodeId: number): number[] {
    flushPendingRemove();
    return unpackIds(engine().childElementIds(nodeId));
  }

  function parentNode(nodeId: number): number | null {
    flushPendingRemove();
    return engine().parentNode(nodeId) ?? null;
  }

  function childIndex(nodeId: number): number {
    flushPendingRemove();
    return engine().childIndex(nodeId);
  }

  function scrollRelevanceSpan(
    scrollerId: number,
    childId: number,
  ): string {
    flushPendingRemove();
    return engine().scrollRelevanceSpan(scrollerId, childId);
  }

  function insertBefore(
    parent: number,
    child: number,
    reference: number | null,
  ): void {
    if (pendingRemove === child) {
      pendingRemove = undefined;
    } else {
      flushPendingRemove();
    }
    engine().insertBefore(parent, child, reference ?? undefined);
  }

  function removeElement(child: number): void {
    if (pendingRemove !== undefined && pendingRemove !== child) {
      flushPendingRemove();
    }
    pendingRemove = child;
  }

  function replaceElement(newElement: number, oldElement: number): void {
    flushPendingRemove();
    engine().replaceElement(newElement, oldElement);
  }

  function replaceElements(
    parent: number,
    newIds: number[],
    oldIds: number[],
  ): void {
    flushPendingRemove();
    engine().replaceElements(parent, packIds(newIds), packIds(oldIds));
  }

  function swapElement(childA: number, childB: number): void {
    flushPendingRemove();
    engine().swapElement(childA, childB);
  }

  function createPlaceholders(
    list: number,
    positions: number[],
    itemKeys: (string | null)[],
  ): number[] {
    flushPendingRemove();
    return unpackIds(
      engine().createPlaceholders(list, Float64Array.from(positions), itemKeys),
    );
  }

  function releaseElement(nodeId: number): void {
    flushPendingRemove();
    engine().releaseElement(nodeId);
  }

  function dropElement(nodeId: number, placeholders?: number[]): void {
    if (pendingRemove === nodeId) {
      pendingRemove = undefined;
    } else {
      flushPendingRemove();
    }
    engine().dropElement(
      nodeId,
      placeholders === undefined ? undefined : packIds(placeholders),
    );
  }

  function flushElementTree(): void {
    flushNow();
  }

  function background(): BackgroundCalls {
    return cardHost.background();
  }

  function listenerOpened(
    nodeId: number,
    eventName: string,
    kinds: number,
  ): void {
    engine().listenerOpened(nodeId, eventName, kinds);
  }

  function listenerClosed(nodeId: number, eventName: string): void {
    engine().listenerClosed(nodeId, eventName);
  }

  function timelineMilliseconds(): number {
    return performance.now() - context.timeOrigin;
  }

  /**
   * The main thread observes exposure and keeps one switch for the view, as
   * web-core does.
   */
  function switchExposure(on: boolean, sendEvent: boolean): void {
    cardHost.post({ type: 'switchExposure', on, sendEvent });
  }

  /** By number, what the card does with the entries of an observer. */
  const intersections = new Map<
    number,
    (entries: IntersectionEntry[]) => void
  >();
  let nextObserver = 1;

  /** The main thread observes the elements it draws (`ts/runtime/intersection-observers.ts`). */
  const observeIntersections: WebCoreWasmNative['observeIntersections'] = (
    root,
    margins,
    thresholds,
    report,
  ) => {
    const numbered = (nodeId: number): number =>
      engine().numberElement('observeIntersections', nodeId);
    const observer = nextObserver;
    nextObserver += 1;
    intersections.set(observer, report);
    cardHost.post({
      type: 'createIntersectionObserver',
      observer,
      root: typeof root === 'number' ? numbered(root) : root,
      margins,
      thresholds,
    });
    return {
      observe(nodeId) {
        cardHost.post({
          type: 'observeIntersection',
          observer,
          target: numbered(nodeId),
        });
      },
      disconnect() {
        intersections.delete(observer);
        cardHost.post({ type: 'dropIntersectionObserver', observer });
      },
    };
  };

  /** What the browser reported of one observer, unless it was disconnected meanwhile. */
  function deliverIntersections(
    { observer, entries }: IntersectionsMessage,
  ): void {
    const report = intersections.get(observer);
    if (report === undefined) return;
    enter(() => {
      report(entries.map((entry) => ({
        ...entry,
        target: engine().nodeOf(entry.target)!,
      })));
    });
  }

  function dispatchCustomEvent(
    nodeId: number,
    name: string,
    bubbles: boolean,
    detail: unknown,
  ): void {
    flushPendingRemove();
    const begun = engine().beginClonedEvent(
      name,
      engine().numberElement('dispatchCustomEvent', nodeId),
      bubbles,
      detail,
      timelineMilliseconds(),
    );
    if (begun) runDispatch();
  }

  function setTimeout(
    handler: (...args: unknown[]) => void,
    delay?: number,
    ...args: unknown[]
  ): number {
    return natives.setTimeout(() => {
      enter(() => {
        handler.apply(scope, args);
      });
    }, delay);
  }

  function setInterval(
    handler: (...args: unknown[]) => void,
    delay?: number,
    ...args: unknown[]
  ): number {
    return natives.setInterval(() => {
      enter(() => {
        handler.apply(scope, args);
      });
    }, delay);
  }

  function clearTimeout(id?: number): void {
    natives.clearTimeout(Number(id));
  }

  function clearInterval(id?: number): void {
    natives.clearTimeout(Number(id));
  }

  function customSections(): ReturnType<WebCoreWasmNative['customSections']> {
    return context.customSections;
  }

  function fetchResource(url: string): true | Promise<void> {
    if (
      URL.canParse(url, context.baseUrl)
      && context.fetched.has(absolute(url))
    ) return true;
    return new Promise((resolve, reject) => {
      /** The answer is an entry of its own: the card's reactions are the promise jobs after it. */
      const settle = (run: () => void): void => {
        if (!context.failed && !context.ended) enter(run);
      };
      cardHost.registerContainer(url).then(
        () => {
          settle(resolve);
        },
        (error: unknown) => {
          settle(() => {
            reject(error);
          });
        },
      );
    });
  }

  function loadModuleSync(
    url: string,
    parameters: string,
  ): ((...values: unknown[]) => unknown) | undefined {
    const resolved = absolute(url);
    const body = context.sources.get(resolved);
    if (body === undefined) return undefined;
    return compile(parameters, `${body}\n//# sourceURL=${resolved}`);
  }

  return {
    adoptStyleSheet,
    animateElement,
    attributeNames,
    background,
    call,
    callElementMethod,
    cancelAnimationFrame,
    childElementIds,
    childIndex,
    clearInterval,
    clearTimeout,
    createElement,
    createPage,
    createPlaceholders,
    createRawText,
    customSections,
    deliverIntersections,
    dispatchCustomEvent,
    dispatchExposureRecords,
    dispatchRouted,
    dropElement,
    elementRectAnswered,
    enter,
    fetchResource,
    flushElementTree,
    getAttribute,
    getComputedStyleMap,
    hasStyleSheet,
    insertBefore,
    inspect,
    installContainer,
    listenerClosed,
    listenerOpened,
    loadModuleSync,
    methodAnswered,
    observeIntersections,
    parentNode,
    queryElementIds,
    releaseElement,
    removeAttribute,
    removeElement,
    replaceElement,
    replaceElements,
    replaceEntrySheet,
    replaceStyleSheet,
    reportScriptError,
    reportThrown,
    requestAnimationFrame,
    scheduleEngineEvents,
    scrollRelevanceSpan,
    setAttribute,
    setCssIds,
    setInlineStyleProperty,
    setInlineStyles,
    setSourceMapRelease,
    setInterval,
    setTimeout,
    supportsStyleProperty,
    swapElement,
    switchExposure,
    tagName,
  };
}
