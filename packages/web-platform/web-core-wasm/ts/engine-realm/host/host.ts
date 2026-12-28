// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// `web-core-wasm-internal:host` of the main-thread script realm: every member
// `ts/builtins/native.d.ts` declares, for the built-ins of the
// `core` and `main-thread` layers.
//
// A member that reads or changes the tree calls the wasm `Engine`'s export of
// the same name (`src/binding/members.rs`), which runs it over the engine's
// document and throws the member's own error text. The rest are written over
// browser APIs (timers, frames, the console, URLs), are messages to the page
// (the card's background thread) or are answered from what the engine holds (the startup
// values, the containers' function bodies and named style sheets). `docs/host-members.md`
// lists every member with its status.
//
// A member this delivery does not build throws an `Error` naming it; one
// whose answer is known without the feature behind it (a timing mark no
// observer reads) is inert.
//
// A container is fetched by the page and installed here (`installContainer`),
// whichever thread asked for it. Fetches of this realm that overlap under one
// name share one request, and a container that is installed answers `true` in
// the same call, which `lynx.fetchBundle` needs to run a callback inline
// (`bundle-fetch.ts`). A failure is not remembered.
//
// The engine owns event dispatch, and wasm never calls JavaScript, so a
// dispatch is driven here (`runDispatch`): the engine plans each call into
// the realm and this loop makes it, then hands the realm's answer back. The
// engine holds no borrow across a call, so a listener's host calls, and a
// nested `dispatchEvent`, find it free.
//
// Every entry the host makes into the realm (a timer, a frame, a call of
// the page's, a routed event) is followed by one commit; a commit that changed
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
  BundleLoadedMessage,
  BundleSections,
  ControlAnimationMessage,
  ElementRect,
  ElementRectResultMessage,
  EventMessage,
  ExposureRecord,
  IntersectionsMessage,
  MethodAnswer,
  MethodAnsweredMessage,
} from '../../runtime/protocol.ts';
import type { BackgroundCalls } from '../../shared/background-calls.ts';
import { fromMessageTime } from '../../shared/message-time.ts';
import { isMainThreadMethod } from '../../runtime/main-thread-methods.ts';
import { background as backgroundThread } from '../background.ts';
import { compileFunction } from '../compile.ts';
import { context, engine, engineTime, entries } from './context.ts';
import { namespaces } from './namespaces.ts';

const { natives } = cardHost;

/** The event `web-core-wasm:element` hears an element's exposure record by (`element-papi.ts`). */
const EXPOSURE_RECORD_EVENT = 'web-core-wasm:exposure';

/** Numbers per entry of `__WebCoreWasmIntersections`, the first of them the target and the fourth the time. */
const INTERSECTION_FIELDS = 16;
const INTERSECTION_TIME = 3;

function unsupported(member: string, feature: string): Error {
  return new Error(
    `web-core-wasm-internal:host.${member} is not supported by web-core-wasm in this delivery (${feature})`,
  );
}

/** Reports what a card's main-thread script threw, as web-core reports it. */
export function reportThrown(error: unknown): void {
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
export function scheduleCommit(): void {
  if (context.commitScheduled) return;
  context.commitScheduled = true;
  natives.queueTask(commit);
}

/** Runs one entry into the realm, whose exception is the caller's, and schedules the commit. */
export function call<T>(run: () => T): T {
  engine().syncClock(engineTime());
  try {
    return run();
  } finally {
    scheduleCommit();
  }
}

/** Runs one entry into the realm and reports what it threw. */
export function enter<T>(run: () => T): T | undefined {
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
export function runDispatch(): void {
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
        false,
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
export function dispatchRouted(message: EventMessage): void {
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
export function dispatchExposureRecords(records: ExposureRecord[]): void {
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
export function scheduleEngineEvents(): void {
  if (context.engineEventsScheduled) return;
  if (!engine().collectDocumentEvents()) return;
  context.engineEventsScheduled = true;
  natives.queueTask(dispatchEngineEvents);
}

const timers = createTimers((id) => {
  enter(() => {
    entries().runTimer(id);
  });
});

const futures = createFutures((id, rejected, value) => {
  enter(() => {
    entries().settleFuture(id, rejected, value);
  });
});

const sources: ModuleSources = {
  compile: compileFunction,
  namespaces,
  base: () => context.baseUrl,
  body: (url) => engine().mainThreadBody(url),
};

/** The fetches still waiting for a container, by its URL as the script wrote it. */
const fetching = new Map<string, ((error: string | undefined) => void)[]>();

/** Has the page fetch and install the container `url` names, then calls `done` with a failure's text or `undefined`. */
function requestContainer(
  url: string,
  done: (error: string | undefined) => void,
): void {
  const joined = fetching.get(url);
  if (joined !== undefined) {
    joined.push(done);
    return;
  }
  fetching.set(url, [done]);
  cardHost.post({ type: 'loadBundle', url });
}

/** The page's answer to `requestContainer`, for all that wait for it. */
export function bundleLoaded({ url, error }: BundleLoadedMessage): void {
  const waiting = fetching.get(url) ?? [];
  fetching.delete(url);
  for (const each of waiting) each(error);
}

/** `CardRequests.installContainer`: a container with a style sheet of its own changes the page without a flush of the card's. */
export function installContainer(url: string, bundle: BundleSections): void {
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

/** `CardRequests.replaceEntrySheet`: the page changes without a flush of the card's. */
export function replaceEntrySheet(styleInfo: Uint8Array): void {
  engine().replaceEntrySheet(styleInfo);
  flushNow();
}

/** `CardRequests.createInspectorSheet`. */
export function createInspectorSheet(css: string): number {
  const sheet = engine().createInspectorSheet(css);
  flushNow();
  return sheet;
}

/** `CardRequests.replaceInspectorSheet`. */
export function replaceInspectorSheet(sheet: number, css: string): void {
  engine().replaceInspectorSheet(sheet, css);
  flushNow();
}

/** `CardRequests.removeInspectorSheet`. */
export function removeInspectorSheet(sheet: number): void {
  engine().removeInspectorSheet(sheet);
  flushNow();
}

/** `CardRequests.setInlineStyleText`: by the attribute, whose text the engine keeps as written; a blank text removes it. */
export function setInlineStyleText(node: number, css: string): void {
  if (css.trim() === '') engine().removeAttribute(node, 'style');
  else engine().setAttribute(node, 'style', css);
  flushNow();
}

const frameDemand = createFrameDemand((milliseconds) => {
  enter(() => {
    entries().beginFrame(milliseconds);
  });
});

function bytes(buffer: ArrayBuffer): Uint8Array {
  return new Uint8Array(buffer);
}

function buffer(view: Uint8Array): ArrayBuffer {
  return view.buffer as ArrayBuffer;
}

function takeOnce<K extends keyof typeof context.startup>(
  key: K,
): (typeof context.startup)[K] | undefined {
  const value = context.startup[key];
  context.startup[key] = undefined;
  return value;
}

export function initialProcessor(): string | undefined {
  return takeOnce('initialProcessor');
}

export function requestScriptFrame(pending: boolean): void {
  frameDemand(pending);
}

export function hasStyleSheet(url: string): boolean {
  return engine().hasStyleSheet(resolveAgainst(url, context.baseUrl));
}

export function preloadStyleSheet(_url: string): void {}

export function adoptStyleSheet(url: string, shadowRoot?: number): void {
  if (shadowRoot !== undefined) {
    throw unsupported('adoptStyleSheet', 'a frame\'s shadow root');
  }
  engine().adoptStyleSheet(resolveAgainst(url, context.baseUrl));
}

/** What this task asked to replace. */
let replaced: { bundle: string; entry: string | undefined } | undefined;

/** The hot update runtime calls it once per CSS id of one update, each time with the same bundle, which is one message to the page. */
export function replaceStyleSheet(
  bundle: string,
  entry: string | undefined,
): void {
  if (replaced?.bundle === bundle && replaced.entry === entry) return;
  if (replaced === undefined) {
    natives.queueTask(() => {
      replaced = undefined;
    });
  }
  replaced = { bundle, entry };
  cardHost.post({ type: 'replaceStyleSheet', bundle, entry });
}

export function reportScriptError(level: string, error: unknown): void {
  if (level === 'warn') natives.console.warn(error);
  else reportThrown(error);
}

export function setSourceMapRelease(release: string | undefined): void {
  cardHost.post({ type: 'sourceMapRelease', release });
}

export function logScriptMessage(level: string, message: string): void {
  const method = (natives.console as unknown as Record<string, unknown>)[level];
  if (typeof method === 'function') {
    Reflect.apply(method, natives.console, [message]);
  } else natives.console.log(message);
}

export function createDocument(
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

export function createPage(): number {
  return engine().createPage();
}

export function createElement(tag: string): number {
  return engine().createElement(tag);
}

export function createRawText(text: string): number {
  return engine().createRawText(text);
}

export function setAttribute(
  nodeId: number,
  name: string,
  value: string,
): void {
  engine().setAttribute(nodeId, name, value);
}

export function setCssIds(idsBuffer: ArrayBuffer, cssId: number): void {
  engine().setCssIds(bytes(idsBuffer), cssId);
}

export function setInlineStyles(
  nodeId: number,
  ...declarations: string[]
): void {
  engine().setInlineStyles(nodeId, declarations);
}

export function queryElementIds(
  root: number,
  selector: string,
  firstOnly: 0 | 1,
  includeRoot: 0 | 1,
): ArrayBuffer {
  return buffer(
    engine().queryElementIds(root, selector, firstOnly, includeRoot),
  );
}

export function supportsStyleProperty(name: string): boolean {
  return engine().supportsStyleProperty(name);
}

export function setInlineStyleProperty(
  nodeId: number,
  name: string,
  value: string,
): void {
  engine().setInlineStyleProperty(nodeId, name, value);
}

export function removeAttribute(nodeId: number, name: string): void {
  engine().removeAttribute(nodeId, name);
}

export function getAttribute(nodeId: number, name: string): string | null {
  return engine().getAttribute(nodeId, name) ?? null;
}

export function tagName(nodeId: number): string {
  return engine().tagName(nodeId);
}

export function attributeNames(nodeId: number): string {
  return engine().attributeNames(nodeId);
}

/** web-core's `ErrorCode.SUCCESS` and `ErrorCode.NODE_NOT_FOUND`. */
const SUCCESS = 0;
const NODE_NOT_FOUND = 2;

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
export function callElementMethod(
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
export function elementRectAnswered(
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
export function methodAnswered({ id, answer }: MethodAnsweredMessage): void {
  const resolve = methodCalls.get(id);
  methodCalls.delete(id);
  if (resolve !== undefined) {
    enter(() => {
      resolve(answer);
    });
  }
}

/** The timing `finishAnimation` answers from, of every animation the realm holds, by the id it was given. */
const animations = new Map<number, { duration: number; iterations: number }>();
let nextAnimation = 1;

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

/**
 * The browser animates the element the main thread draws. The engine checks
 * the call first, so a refusal is answered here with the engine's text,
 * and what the realm changed before the call is flushed, so the element
 * exists. A node that is drawn nowhere gets an id that names nothing there.
 */
export function animateElement(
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
  if (operation === 'cancel' || operation === 'release') animations.delete(id);
  cardHost.post({ type: 'controlAnimation', id, operation });
}

export function playAnimation(id: number): void {
  controlAnimation(id, 'play');
}

export function pauseAnimation(id: number): void {
  controlAnimation(id, 'pause');
}

export function cancelAnimation(id: number): void {
  controlAnimation(id, 'cancel');
}

export function finishAnimation(id: number): string | undefined {
  const timing = animations.get(id);
  if (timing === undefined) return undefined;
  const refusal = cardHost.checkFinish(timing.duration, timing.iterations);
  if (refusal === undefined) controlAnimation(id, 'finish');
  return refusal;
}

export function releaseAnimation(id: number): void {
  controlAnimation(id, 'release');
}

export function getComputedStyleMap(
  nodeId: number,
  properties: string,
  resolved: 0 | 1,
): string {
  return engine().getComputedStyleMap(nodeId, properties, resolved);
}

export function childElementIds(nodeId: number): ArrayBuffer {
  return buffer(engine().childElementIds(nodeId));
}

export function parentNode(nodeId: number): number | null {
  return engine().parentNode(nodeId) ?? null;
}

export function childIndex(nodeId: number): number {
  return engine().childIndex(nodeId);
}

export function scrollRelevanceSpan(
  scrollerId: number,
  childId: number,
): string {
  return engine().scrollRelevanceSpan(scrollerId, childId);
}

export function insertBefore(
  parent: number,
  child: number,
  reference: number | null,
): void {
  engine().insertBefore(parent, child, reference ?? undefined);
}

export function removeElement(child: number): void {
  engine().removeElement(child);
}

export function replaceElement(newElement: number, oldElement: number): void {
  engine().replaceElement(newElement, oldElement);
}

export function replaceElements(
  parent: number,
  newIds: ArrayBuffer,
  oldIds: ArrayBuffer,
): number | null {
  return engine().replaceElements(parent, bytes(newIds), bytes(oldIds)) ?? null;
}

export function swapElement(childA: number, childB: number): void {
  engine().swapElement(childA, childB);
}

export function createPlaceholders(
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

export function releaseElement(nodeId: number): void {
  engine().releaseElement(nodeId);
}

export function dropElement(nodeId: number, placeholders?: ArrayBuffer): void {
  engine().dropElement(
    nodeId,
    placeholders === undefined ? undefined : bytes(placeholders),
  );
}

export function flushElementTree(
  _pipelineId: number,
  _timingFlag: string,
): void {
  flushNow();
}

let pipelines = 0;

export function generatePipelineId(): number {
  pipelines += 1;
  return pipelines;
}

export function onPipelineStart(
  _id: number,
  _origin: string,
  _dsl: string,
  _stage: string,
  _needTimestamps: 0 | 1,
): void {}

export function markPipelineTiming(_id: number, _key: string): void {}

export function bindPipelineTimingFlag(_id: number, _flag: string): void {}

export function markLoadTiming(
  _key: string,
  _url?: string,
): boolean | undefined {
  return false;
}

export function openNativePipeline(_origin: string, _flag: string): void {}

export function background(): BackgroundCalls {
  return backgroundThread;
}

export function framePage(_frame: number): number {
  throw unsupported('framePage', '<frame>');
}

export function resetFrame(_frame: number): void {
  throw unsupported('resetFrame', '<frame>');
}

export function closeRealm(): void {
  throw new Error('the page realm cannot close itself');
}

export function listenerOpened(
  nodeId: number,
  eventName: string,
  kinds: number,
): void {
  engine().listenerOpened(nodeId, eventName, kinds);
}

export function listenerClosed(nodeId: number, eventName: string): void {
  engine().listenerClosed(nodeId, eventName);
}

export function listenerErrorStop(immediate: boolean): void {
  engine().listenerErrorStop(immediate);
}

export function timelineMilliseconds(): number {
  return performance.now() - context.timeOrigin;
}

export function dispatchEvent(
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
export function switchExposure(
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

/**
 * The realm's intersection observers, by number: the node of each target,
 * under the node id the UI ops name it with. The main thread observes
 * them (`ts/runtime/intersection-observers.ts`).
 */
const intersections = new Map<number, Map<number, number>>();
let nextIntersection = 1;

function intersectionTargets(
  member: string,
  observer: number,
): Map<number, number> {
  const targets = intersections.get(observer);
  if (targets === undefined) {
    throw new Error(
      `web-core-wasm-internal:host.${member}: ${
        String(observer)
      } names no intersection observer`,
    );
  }
  return targets;
}

/** The contract's margins, a length and a unit for each side, as CSS lengths. */
function marginLengths(margins: ArrayBuffer): string[] {
  const fields = margins.byteLength === 64
    ? [...new Float64Array(margins)]
    : [];
  const sides = [0, 2, 4, 6].map((at): string | undefined => {
    const [length, unit] = [fields[at], fields[at + 1]];
    return Number.isFinite(length) && (unit === 0 || unit === 1)
      ? `${String(length)}${unit === 0 ? 'px' : '%'}`
      : undefined;
  });
  if (sides.includes(undefined)) {
    throw new Error(
      'web-core-wasm-internal:host.createIntersectionObserver expects its margins as an ArrayBuffer of 8 numbers, a length and a unit for each of top, right, bottom and left',
    );
  }
  return sides as string[];
}

export function createIntersectionObserver(
  root: number,
  margins: ArrayBuffer,
  thresholds: ArrayBuffer,
): number {
  const ratios = thresholds.byteLength % 8 === 0
    ? [...new Float64Array(thresholds)]
    : [Number.NaN];
  if (!ratios.every((ratio) => ratio >= 0 && ratio <= 1)) {
    throw new Error(
      'web-core-wasm-internal:host.createIntersectionObserver expects its thresholds as an ArrayBuffer of numbers from 0 to 1',
    );
  }
  const message = {
    root: root === -1
      ? null
      : engine().numberElement('createIntersectionObserver', root),
    margins: marginLengths(margins),
    thresholds: ratios,
  };
  const observer = nextIntersection;
  nextIntersection += 1;
  intersections.set(observer, new Map());
  cardHost.post({ type: 'createIntersectionObserver', observer, ...message });
  return observer;
}

export function observeIntersection(observer: number, nodeId: number): void {
  const targets = intersectionTargets('observeIntersection', observer);
  const target = engine().numberElement('observeIntersection', nodeId);
  targets.set(target, nodeId);
  cardHost.post({ type: 'observeIntersection', observer, target });
}

export function dropIntersectionObserver(observer: number): void {
  intersectionTargets('dropIntersectionObserver', observer);
  intersections.delete(observer);
  cardHost.post({ type: 'dropIntersectionObserver', observer });
}

/** What the browser reported of one observer, unless it was dropped meanwhile. */
export function deliverIntersections(
  { observer, entries: reported }: IntersectionsMessage,
): void {
  const targets = intersections.get(observer);
  if (targets === undefined) return;
  const fields = reported.map((field, at) => {
    switch (at % INTERSECTION_FIELDS) {
      case 0:
        return targets.get(field)!;
      case INTERSECTION_TIME:
        return fromMessageTime(field);
      default:
        return field;
    }
  });
  enter(() => {
    entries().intersections(observer, fields.buffer as ArrayBuffer);
  });
}

export function setTimer(delayMilliseconds: number, repeats: boolean): number {
  return timers.setTimer(delayMilliseconds, repeats);
}

export function clearTimer(id: number): void {
  timers.clearTimer(id);
}

export function initData(): unknown {
  return takeOnce('initData');
}

export function globalProps(): unknown {
  return takeOnce('globalProps');
}

export function nativeModuleEsmsBeforeEntry(): string | undefined {
  return undefined;
}

export function fetchResource(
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
  requestContainer(url, (error) => {
    futures.settle(id, error === undefined ? { value: undefined } : { error });
  });
  return id;
}

export function resolveUrl(url: string): string {
  return resolveAgainst(url, context.baseUrl);
}

export function loadModuleSync(
  url: string,
  parameters: string,
): LoadedModuleSource {
  return loadFrom(url, parameters, sources);
}

export function waitFuture(id: number, timeoutMs: number): boolean {
  return futures.waitFuture(id, timeoutMs);
}

export function takeFuture(id: number): unknown {
  return futures.takeFuture(id);
}

export function settleFuture(id: number): void {
  futures.settleFuture(id);
}

export function canvasDetach(_target: number): number {
  throw unsupported('canvasDetach', 'canvas');
}

export function canvasTransferControl(_nodeId: number): ArrayBuffer | string {
  throw unsupported('canvasTransferControl', 'canvas');
}
