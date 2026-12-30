// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The host of the main-thread script realm: every member `ts/builtins/native.ts`
// declares, for the built-ins, and the entries the program makes into the
// realm.
//
// A member that reads or changes the tree calls the wasm `Engine`'s export of
// the same name (`src/binding/members.rs`), which runs it over the engine's
// document and throws the member's own error text. The rest are written over
// browser APIs (timers, frames, the console, URLs), are the Worker's (the card's
// background thread, its containers) or are answered from what the engine holds (the startup
// values, the containers' function bodies and named style sheets). `docs/host-members.md`
// lists every member with its status.
//
// A member this delivery does not build throws an `Error` naming it; one
// whose answer is known without the feature behind it (a timing mark no
// observer reads) is inert.
//
// A container is fetched by the page and installed here (`installContainer`),
// whichever thread asked for it, once per name
// (`ts/engine-worker/containers.ts`). A container that is installed answers
// `true` in the same call, which `lynx.fetchBundle` needs to run a callback inline
// (`bundle-fetch.ts`). A failure is not remembered.
//
// The engine owns event dispatch, and wasm never calls JavaScript, so a
// dispatch is driven here (`runDispatch`): the engine plans each call into
// the realm and this loop makes it, then hands the realm's answer back. The
// engine holds no borrow across a call, so a listener's host calls, and a
// nested `dispatchEvent`, find it free.
//
// Every entry the host makes into the realm (a timer, a frame, a call of
// `CardCalls`, a routed event) is followed by one commit; a commit that changed
// nothing sends nothing. It runs in a later task (`Natives.queueTask`).

import {
  createFrameDemand,
  createFutures,
  createTimers,
  type ModuleSources,
  loadModuleSync as loadFrom,
  resolveUrl as resolveAgainst,
} from '../../shared/realm-host.ts';
import type {
  AnimationKeyframe,
  BundleSections,
  CardRequests,
  ControlAnimationMessage,
  ElementRect,
  ElementRectResultMessage,
  EventMessage,
  ExposureRecord,
  MethodAnswer,
  MethodAnsweredMessage,
} from '../../runtime/protocol.ts';
import type { BackgroundCalls } from '../../shared/background-calls.ts';
import { messageOf } from '../../shared/describe.ts';
import { isMainThreadMethod } from '../../runtime/main-thread-methods.ts';
import type {
  LoadedModuleSource,
  WebCoreWasmNative,
} from '../../builtins/native.ts';
import type { CardHost } from '../card-host.ts';
import { createCompileFunction } from '../compile.ts';
import { engineTime, type RealmContext } from './context.ts';

/** The event `element-papi.ts` hears an element's exposure record by (`element-papi.ts`). */
const EXPOSURE_RECORD_EVENT = 'web-core-wasm:exposure';

function unsupported(member: string, feature: string): Error {
  return new Error(
    `web-core-wasm-internal:host.${member} is not supported by web-core-wasm in this delivery (${feature})`,
  );
}

function bytes(buffer: ArrayBuffer): Uint8Array {
  return new Uint8Array(buffer);
}

function buffer(view: Uint8Array): ArrayBuffer {
  return view.buffer as ArrayBuffer;
}

/** web-core's `ErrorCode.SUCCESS` and `ErrorCode.NODE_NOT_FOUND`. */
const SUCCESS = 0;
const NODE_NOT_FOUND = 2;

/** The contract's flat keyframe list (offset, easing, pair count, pairs) as the Web Animations API takes it. */
function keyframeObjects(
  flat: (number | string | null)[],
): AnimationKeyframe[] {
  const keyframes: AnimationKeyframe[] = [];
  for (let at = 0; at < flat.length;) {
    const [offset, easing, pairs] = flat.slice(at, at + 3);
    at += 3;
    const keyframe: AnimationKeyframe = {};
    if (offset !== null && offset !== undefined) keyframe['offset'] = offset;
    if (easing !== null && easing !== undefined) keyframe['easing'] = easing;
    for (const end = at + Number(pairs) * 2; at < end; at += 2) {
      keyframe[String(flat[at])] = String(flat[at + 1]);
    }
    keyframes.push(keyframe);
  }
  return keyframes;
}

/** The host of one card: what the built-ins call, and the entries the card's program makes into the realm. */
export interface RealmHost extends WebCoreWasmNative {
  /** Runs one entry into the realm, whose exception is the caller's, and schedules the commit. */
  call<T>(run: () => T): T;
  /** Runs one entry into the realm and reports what it threw. */
  enter<T>(run: () => T): T | undefined;
  runDispatch(): void;
  scheduleCommit(): void;
  scheduleEngineEvents(): void;
  reportThrown(error: unknown): void;
  dispatchRouted(message: EventMessage): void;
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
  { context, engine, entries }: RealmContext,
): RealmHost {
  const { natives } = cardHost;

  /** Reports what a card's main-thread script threw, as web-core reports it. */
  function reportThrown(error: unknown): void {
    cardHost.post({ type: 'scriptError', error });
  }

  /** One flush, whose restyle finds every animation where it is by now. */
  function flushNow(): void {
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

  /** Runs one entry into the realm, whose exception is the caller's, and schedules the commit. */
  function call<T>(run: () => T): T {
    engine().syncClock(engineTime());
    try {
      return run();
    } finally {
      scheduleCommit();
    }
  }

  /** Runs one entry into the realm and reports what it threw. */
  function enter<T>(run: () => T): T | undefined {
    return call(() => {
      try {
        return run();
      } catch (error) {
        reportThrown(error);
        return undefined;
      }
    });
  }

  /** Makes every call of the dispatch the engine has open on top, then closes it. */
  function runDispatch(): void {
    const wasm = engine();
    try {
      for (;;) {
        const call = wasm.nextDispatchCall();
        if (call === undefined) break;
        let outcome: number | undefined;
        try {
          const answer = entries().dispatchEvent(...(call as unknown[]));
          outcome = typeof answer === 'number' ? answer : undefined;
        } catch (error) {
          reportThrown(error);
        }
        wasm.answerDispatchCall(outcome);
      }
    } finally {
      wasm.endDispatch();
    }
  }

  /** Opens the dispatch of one event the main thread reported, by the shape of its facts. */
  function beginRouted(message: EventMessage, timestamp: number): boolean {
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

  /**
   * One batch of exposure records, each the record event of its element, in
   * one entry: the built-ins send the lists from a promise job, which runs
   * once every record is queued.
   */
  function dispatchExposureRecords(records: ExposureRecord[]): void {
    enter(() => {
      const timestamp = timelineMilliseconds();
      for (const { target, exposureID, exposureScene, appeared } of records) {
        const detail = { exposureID, exposureScene, appeared };
        if (
          engine().beginClonedEvent(
            EXPOSURE_RECORD_EVENT,
            target,
            false,
            detail,
            timestamp,
          )
        ) runDispatch();
      }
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

  const timers = createTimers(natives, (id) => {
    enter(() => {
      entries().runTimer(id);
    });
  });

  const futures = createFutures(natives, (id, rejected, value) => {
    enter(() => {
      entries().settleFuture(id, rejected, value);
    });
  });

  const sources: ModuleSources = {
    compile: createCompileFunction(scope),
    base: () => context.baseUrl,
    body: (url) => engine().mainThreadBody(url),
  };

  /** `CardCalls.installContainer`: a container with a style sheet of its own changes the page without a flush of the card's. */
  function installContainer(url: string, bundle: BundleSections): void {
    const styled = engine().installContainer(
      url,
      bundle.config,
      bundle.styleInfo,
      bundle.customSectionsStyleInfo,
      bundle.lepusCode,
      bundle.customSections,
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
  const inspect: CardRequests['inspect'] = (call, args) =>
    cardHost.inspect({ engine: engine(), flush: flushNow }, call, args);

  const frameDemand = createFrameDemand(natives, (milliseconds) => {
    enter(() => {
      entries().beginFrame(milliseconds);
    });
  });

  function takeOnce<K extends keyof typeof context.startup>(
    key: K,
  ): (typeof context.startup)[K] | undefined {
    const value = context.startup[key];
    context.startup[key] = undefined;
    return value;
  }

  function initialProcessor(): string | undefined {
    return takeOnce('initialProcessor');
  }

  function requestScriptFrame(pending: boolean): void {
    frameDemand(pending);
  }

  function hasStyleSheet(url: string): boolean {
    return engine().hasStyleSheet(resolveAgainst(url, context.baseUrl));
  }

  function preloadStyleSheet(_url: string): void {}

  function adoptStyleSheet(url: string, shadowRoot?: number): void {
    if (shadowRoot !== undefined) {
      throw unsupported('adoptStyleSheet', 'a frame\'s shadow root');
    }
    engine().adoptStyleSheet(resolveAgainst(url, context.baseUrl));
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

  function logScriptMessage(level: string, message: string): void {
    const method =
      (natives.console as unknown as Record<string, unknown>)[level];
    if (typeof method === 'function') {
      Reflect.apply(method, natives.console, [message]);
    } else natives.console.log(message);
  }

  function createDocument(
    defaultDisplayLinear: boolean,
    defaultOverflowVisible: boolean,
    enableCssSelector: boolean,
    enableJSDataProcessor: boolean,
    enableCssInheritance: boolean,
  ): number {
    const switches = [
      defaultDisplayLinear,
      defaultOverflowVisible,
      enableCssSelector,
      enableJSDataProcessor,
      enableCssInheritance,
    ];
    const index = switches.findIndex((value) => typeof value !== 'boolean');
    if (index !== -1) {
      throw new Error(
        `web-core-wasm-internal:host.createDocument expects a boolean for argument ${
          String(index)
        }`,
      );
    }
    return engine().createDocument(
      defaultDisplayLinear,
      defaultOverflowVisible,
      enableCssSelector,
      enableJSDataProcessor,
      enableCssInheritance,
    );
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

  function setCssIds(idsBuffer: ArrayBuffer, cssId: number): void {
    engine().setCssIds(bytes(idsBuffer), cssId);
  }

  function setInlineStyles(
    nodeId: number,
    ...declarations: string[]
  ): void {
    engine().setInlineStyles(nodeId, declarations);
  }

  function queryElementIds(
    root: number,
    selector: string,
    firstOnly: 0 | 1,
    includeRoot: 0 | 1,
  ): ArrayBuffer {
    return buffer(
      engine().queryElementIds(root, selector, firstOnly, includeRoot),
    );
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

  /** The timing `finishAnimation` answers from, of every animation the realm holds, by the id it was given. */
  const animations = new Map<
    number,
    { duration: number; iterations: number }
  >();
  let nextAnimation = 1;

  /**
   * The browser animates the element the main thread draws. The engine checks
   * the call first, so a refusal is answered here with the engine's text,
   * and what the realm changed before the call is flushed, so the element
   * exists. A node that is drawn nowhere gets an id that names nothing there.
   */
  function animateElement(
    nodeId: number,
    duration: number,
    delay: number,
    iterations: number,
    direction: string,
    fill: string,
    easing: string,
    ...keyframes: (number | string | null)[]
  ): number | string {
    const refusal = engine().checkAnimation([
      nodeId,
      duration,
      delay,
      iterations,
      direction,
      fill,
      easing,
      ...keyframes,
    ]);
    if (refusal !== undefined) return refusal;
    flushNow();
    const target = engine().wireId(nodeId);
    const id = nextAnimation;
    nextAnimation += 1;
    animations.set(id, { duration, iterations });
    if (target !== undefined) {
      const timing = { duration, delay, iterations, direction, fill, easing };
      cardHost.post({
        type: 'animate',
        id,
        target,
        keyframes: keyframeObjects(keyframes),
        timing,
      });
    }
    return id;
  }

  function controlAnimation(
    id: number,
    operation: ControlAnimationMessage['operation'],
  ): void {
    if (!animations.has(id)) return;
    if (operation === 'cancel' || operation === 'release') {
      animations.delete(id);
    }
    cardHost.post({ type: 'controlAnimation', id, operation });
  }

  function playAnimation(id: number): void {
    controlAnimation(id, 'play');
  }

  function pauseAnimation(id: number): void {
    controlAnimation(id, 'pause');
  }

  function cancelAnimation(id: number): void {
    controlAnimation(id, 'cancel');
  }

  function finishAnimation(id: number): string | undefined {
    const timing = animations.get(id);
    if (timing === undefined) return undefined;
    const refusal = cardHost.checkFinish(timing.duration, timing.iterations);
    if (refusal === undefined) controlAnimation(id, 'finish');
    return refusal;
  }

  function releaseAnimation(id: number): void {
    controlAnimation(id, 'release');
  }

  function getComputedStyleMap(
    nodeId: number,
    properties: string,
    resolved: 0 | 1,
  ): string {
    return engine().getComputedStyleMap(nodeId, properties, resolved);
  }

  function childElementIds(nodeId: number): ArrayBuffer {
    return buffer(engine().childElementIds(nodeId));
  }

  function parentNode(nodeId: number): number | null {
    return engine().parentNode(nodeId) ?? null;
  }

  function childIndex(nodeId: number): number {
    return engine().childIndex(nodeId);
  }

  function scrollRelevanceSpan(
    scrollerId: number,
    childId: number,
  ): string {
    return engine().scrollRelevanceSpan(scrollerId, childId);
  }

  function insertBefore(
    parent: number,
    child: number,
    reference: number | null,
  ): void {
    engine().insertBefore(parent, child, reference ?? undefined);
  }

  function removeElement(child: number): void {
    engine().removeElement(child);
  }

  function replaceElement(newElement: number, oldElement: number): void {
    engine().replaceElement(newElement, oldElement);
  }

  function replaceElements(
    parent: number,
    newIds: ArrayBuffer,
    oldIds: ArrayBuffer,
  ): number | null {
    return engine().replaceElements(parent, bytes(newIds), bytes(oldIds))
      ?? null;
  }

  function swapElement(childA: number, childB: number): void {
    engine().swapElement(childA, childB);
  }

  function createPlaceholders(
    list: number,
    positions: ArrayBuffer,
    ...itemKeys: (string | null | undefined)[]
  ): ArrayBuffer {
    if (positions.byteLength % 8 !== 0) {
      throw new Error(
        'web-core-wasm-internal:host.createPlaceholders expects an ArrayBuffer of 8-byte positions',
      );
    }
    return buffer(
      engine().createPlaceholders(list, new Float64Array(positions), itemKeys),
    );
  }

  function releaseElement(nodeId: number): void {
    engine().releaseElement(nodeId);
  }

  function dropElement(nodeId: number, placeholders?: ArrayBuffer): void {
    engine().dropElement(
      nodeId,
      placeholders === undefined ? undefined : bytes(placeholders),
    );
  }

  function flushElementTree(
    _pipelineId: number,
    _timingFlag: string,
  ): void {
    flushNow();
  }

  let pipelines = 0;

  function generatePipelineId(): number {
    pipelines += 1;
    return pipelines;
  }

  function onPipelineStart(
    _id: number,
    _origin: string,
    _dsl: string,
    _stage: string,
    _needTimestamps: 0 | 1,
  ): void {}

  function markPipelineTiming(_id: number, _key: string): void {}

  function bindPipelineTimingFlag(_id: number, _flag: string): void {}

  function markLoadTiming(
    _key: string,
    _url?: string,
  ): boolean | undefined {
    return false;
  }

  function openNativePipeline(_origin: string, _flag: string): void {}

  function background(): BackgroundCalls {
    return cardHost.background();
  }

  function framePage(_frame: number): number {
    throw unsupported('framePage', '<frame>');
  }

  function resetFrame(_frame: number): void {
    throw unsupported('resetFrame', '<frame>');
  }

  function closeRealm(): void {
    throw new Error('the page realm cannot close itself');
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

  function listenerErrorStop(immediate: boolean): void {
    engine().listenerErrorStop(immediate);
  }

  function timelineMilliseconds(): number {
    return performance.now() - context.timeOrigin;
  }

  function dispatchEvent(
    nodeId: number,
    eventName: string,
    bubbles: boolean,
    composed: boolean,
    timestamp: number,
    _detail: unknown,
  ): undefined {
    if (
      engine().beginSyntheticEvent(
        nodeId,
        eventName,
        bubbles,
        composed,
        timestamp,
      )
    ) runDispatch();
    return undefined;
  }

  /**
   * The main thread observes exposure and keeps one switch for the view, as
   * web-core does. This realm registered every element of the view, so `ids`
   * adds nothing, and the stop the built-ins send for an element registered
   * while stopped changes nothing there.
   */
  function switchExposure(
    on: 0 | 1,
    sendEvent: 0 | 1,
    _ids: ArrayBuffer,
  ): number {
    cardHost.post({
      type: 'switchExposure',
      on: on === 1,
      sendEvent: sendEvent === 1,
    });
    return 0;
  }

  function setTimer(delayMilliseconds: number, repeats: boolean): number {
    return timers.setTimer(delayMilliseconds, repeats);
  }

  function clearTimer(id: number): void {
    timers.clearTimer(id);
  }

  function initData(): unknown {
    return takeOnce('initData');
  }

  function globalProps(): unknown {
    return takeOnce('globalProps');
  }

  function nativeModuleEsmsBeforeEntry(): string | undefined {
    return undefined;
  }

  function fetchResource(
    url: string,
    _lazyBundle?: boolean,
  ): number | true {
    if (!URL.canParse(url, context.baseUrl)) {
      return futures.settled({
        error: `\`${url}\` does not resolve against \`${context.baseUrl}\``,
      });
    }
    const resolved = resolveAgainst(url, context.baseUrl);
    if (context.fetched.has(resolved)) return true;
    const id = futures.pending();
    const settle = (outcome: Parameters<typeof futures.settle>[1]): void => {
      if (!context.failed && !context.ended) futures.settle(id, outcome);
    };
    cardHost.registerContainer(url).then(
      () => {
        settle({ value: undefined });
      },
      (error: unknown) => {
        settle({ error: messageOf(error) });
      },
    );
    return id;
  }

  function resolveUrl(url: string): string {
    return resolveAgainst(url, context.baseUrl);
  }

  function loadModuleSync(
    url: string,
    parameters: string,
  ): LoadedModuleSource {
    return loadFrom(url, parameters, sources);
  }

  function waitFuture(id: number, timeoutMs: number): boolean {
    return futures.waitFuture(id, timeoutMs);
  }

  function takeFuture(id: number): unknown {
    return futures.takeFuture(id);
  }

  function settleFuture(id: number): void {
    futures.settleFuture(id);
  }

  function canvasDetach(_target: number): number {
    throw unsupported('canvasDetach', 'canvas');
  }

  function canvasTransferControl(_nodeId: number): ArrayBuffer | string {
    throw unsupported('canvasTransferControl', 'canvas');
  }

  return {
    adoptStyleSheet,
    animateElement,
    attributeNames,
    background,
    bindPipelineTimingFlag,
    call,
    callElementMethod,
    cancelAnimation,
    canvasDetach,
    canvasTransferControl,
    childElementIds,
    childIndex,
    clearTimer,
    closeRealm,
    createDocument,
    createElement,
    createPage,
    createPlaceholders,
    createRawText,
    dispatchEvent,
    dispatchExposureRecords,
    dispatchRouted,
    dropElement,
    elementRectAnswered,
    enter,
    fetchResource,
    finishAnimation,
    flushElementTree,
    framePage,
    generatePipelineId,
    getAttribute,
    getComputedStyleMap,
    globalProps,
    hasStyleSheet,
    initData,
    initialProcessor,
    insertBefore,
    inspect,
    installContainer,
    listenerClosed,
    listenerErrorStop,
    listenerOpened,
    loadModuleSync,
    logScriptMessage,
    markLoadTiming,
    markPipelineTiming,
    methodAnswered,
    nativeModuleEsmsBeforeEntry,
    onPipelineStart,
    openNativePipeline,
    parentNode,
    pauseAnimation,
    playAnimation,
    preloadStyleSheet,
    queryElementIds,
    releaseAnimation,
    releaseElement,
    removeAttribute,
    removeElement,
    replaceElement,
    replaceElements,
    replaceEntrySheet,
    replaceStyleSheet,
    reportScriptError,
    reportThrown,
    requestScriptFrame,
    resetFrame,
    resolveUrl,
    runDispatch,
    scheduleCommit,
    scheduleEngineEvents,
    scrollRelevanceSpan,
    setAttribute,
    setCssIds,
    setInlineStyleProperty,
    setInlineStyles,
    setSourceMapRelease,
    setTimer,
    settleFuture,
    swapElement,
    switchExposure,
    tagName,
    takeFuture,
    timelineMilliseconds,
    waitFuture,
  };
}
