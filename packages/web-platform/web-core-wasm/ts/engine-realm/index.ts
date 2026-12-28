// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The engine's program: one per `LynxViewElement` instance, evaluated in the realm
// of the view's hidden frame (`ts/runtime/engine-realm.ts`). It holds the
// card's main-thread script realm (`realm.ts`) and drives one `Engine`, and
// answers the view's messages (`ts/runtime/protocol.ts`) with UI-op flushes.
// The view hands it an `EnginePage` once and gets the function its messages go
// to.
//
// The engine is asked of the page at `start`. It belongs to the page's one
// WebAssembly instance (`ts/runtime/engine-instance.ts`), so the program
// imports the glue as types alone, and the page frees it when the view ends.
//
// Messages are handled strictly in arrival order: those that arrive while the
// card boots wait in a queue, and any other is handled in its own microtask.
// The boot is over in the task that began it. After an engine error the program
// reports it once and ignores the rest.
//
// `start` carries the bundle's sections. The engine decodes them once and mounts
// its sheets; then the realm is evaluated and boots: the card's entry runs, the
// BTS is started and the first screen is flushed. The view's answers to a load,
// to `boundingClientRect` and to a UI method it runs arrive outside the queue,
// each an entry of its own. So does what the page calls for the BTS and at the
// card's end (`RealmCalls`), which are plain calls.
//
// The engine scrolls. The page calls it with each pointer and wheel event
// (`RealmCalls`), which writes nothing: what moved is flushed in the next
// frame, and each frame moves on what moves by itself. A `scroll` message has the
// offsets of the containers the browser itself moved. The components make the
// scrollers' events, which are dispatched in an entry of their own. The turns of an `autoplay` swiper are
// theirs too; the program waits for the next one with a timer.
// A layout may ask for `@font-face` files: after each flush the program passes
// the requests on (`fontLoads`), and each `fontAnswer` is followed by a flush
// that sends the texts the face changed. The page's own fallback fonts are
// asked for and answered the same way (`fallbackRequest`, `fallbackAnswer`).
// What the page says of a picture (`pictureEvent`) changes the document at
// once; one flush in the next frame lays out all that came by then, and the
// card's `load` and `error` events follow it.
//
// The page's browser runs the `opacity` and `transform` animations
// (`ts/runtime/exported-animations.ts`); the engine samples the rest and makes
// every event. While something needs its sample it is ticked in each animation
// frame, else in the frame after the instant it names (`nextTick`: an end or an
// event), for which one timer waits. The engine's clock is the page's
// `performance.now()` (`page-clock.ts`), moved (`syncClock`) before each
// message, entry and flush, so that a style change finds every animation where
// it is.

import './page-clock.ts';
import './page-errors.ts';
import type { Engine } from '../engine/web_core_wasm.js';
import type {
  BundleLoadedMessage,
  ConnectEngine,
  ElementRectResultMessage,
  EnginePage,
  FontLoad,
  FontMessage,
  MainToEngine,
  MethodAnsweredMessage,
  PictureEvent,
  RealmCalls,
  ScrollInputCalls,
  ScrollReport,
  StartMessage,
  UpdateDataMessage,
  Viewport,
} from '../runtime/protocol.ts';
import { describe, natives } from '../shared/realm-host.ts';
import { reportToField } from './text-field.ts';
import { context } from './host/context.ts';
import { installI18n, updateI18nResources } from './i18n.ts';
import {
  bundleLoaded,
  deliverIntersections,
  dispatchExposureRecords,
  dispatchRouted,
  elementRectAnswered,
  methodAnswered,
  scheduleEngineEvents,
} from './host/host.ts';

/** The longest wait `setTimeout` takes; a longer one would fire at once. */
const LONGEST_TIMER = 2 ** 31 - 1;

let page: EnginePage;
let engine: Engine | undefined;
let failed = false;
/** The card was disposed of: nothing that waits is handled any more. */
let ended = false;
let frameRequested = false;
let realm: typeof import('./realm.ts') | undefined;
const fonts: FontMessage[] = [];

function postFlush(bytes: Uint8Array | undefined): void {
  // The engine's flush is a copy of its own, whose buffer holds nothing else.
  if (bytes !== undefined) {
    page.post({ type: 'flush', buffer: bytes.buffer as ArrayBuffer });
  }
  requestFonts();
  scheduleEngineEvents();
  awaitTick();
  awaitAutoplay();
}

function requestFonts(): void {
  if (failed || engine === undefined) return;
  const loads: FontLoad[] = [];
  const flat = engine.takeFontLoads() as (number | string)[];
  for (let at = 0; at < flat.length; at += 2) {
    const key = flat[at] as number;
    const url = flat[at + 1] as string;
    const last = loads.at(-1);
    if (last?.key === key) last.urls.push(url);
    else loads.push({ key, urls: [url] });
  }
  if (loads.length !== 0) page.post({ type: 'fontLoads', loads });
  const asked = engine.takeFallbackRequests() as (number | string | boolean)[];
  for (let at = 0; at < asked.length; at += 5) {
    const [key, scripts, characters, locale, bold] = asked.slice(
      at,
      at + 5,
    ) as [number, string, string, string, boolean];
    page.post({
      type: 'fallbackRequest',
      key,
      scripts: scripts.split(' '),
      characters,
      locale,
      bold,
    });
  }
}

function fail(error: unknown): void {
  failed = true;
  const { message, stack } = describe(error);
  page.post({ type: 'error', message, stack });
}

function live(): Engine {
  if (engine === undefined) {
    throw new Error('the engine received a message before start');
  }
  return engine;
}

function liveRealm(): typeof import('./realm.ts') {
  if (realm === undefined) {
    throw new Error('the realm received a message before start');
  }
  return realm;
}

function viewportArguments(
  viewport: Viewport,
): [number, number, number, boolean] {
  return [
    viewport.width,
    viewport.height,
    viewport.snapRatio,
    viewport.autoHeight,
  ];
}

/** What waits for its turn, in arrival order. */
const waiting: (() => void | Promise<void>)[] = [];
let handling = false;

function handleNext(): void {
  while (!handling) {
    const run = waiting.shift();
    if (run === undefined) return;
    if (failed || ended) continue;
    try {
      const unfinished = run();
      if (unfinished === undefined) continue;
      handling = true;
      unfinished.catch(fail).then(() => {
        handling = false;
        handleNext();
      });
    } catch (error) {
      fail(error);
    }
  }
}

/** Runs `run` once everything that came before it is handled: now, unless that waits. */
function inTurn(run: () => void | Promise<void>): void {
  waiting.push(run);
  handleNext();
}

function requestFrame(): void {
  if (frameRequested || failed || engine === undefined) return;
  frameRequested = true;
  natives.requestAnimationFrame((now) => {
    inTurn(() => {
      frameRequested = false;
      postFlush(engine?.tick(now, performance.now()));
    });
  });
}

let tickTimer: number | undefined;

/** Asks for the engine's next tick: in the next frame, or in the frame after the instant it names. */
function awaitTick(): void {
  if (tickTimer !== undefined) natives.clearTimeout(tickTimer);
  tickTimer = undefined;
  if (failed || engine === undefined) return;
  if (engine.wantsFrame()) {
    requestFrame();
    return;
  }
  const at = engine.nextTick();
  if (at === undefined) return;
  tickTimer = natives.setTimeout(() => {
    tickTimer = undefined;
    requestFrame();
  }, Math.min(Math.ceil(at - performance.now()), LONGEST_TIMER));
}

function adoptScrolls(live: Engine, reports: ScrollReport[]): void {
  const flat = reports.flatMap((report) => [
    report.id,
    report.left,
    report.top,
    report.atRest ? 1 : 0,
  ]);
  if (live.adoptScrolls(new Float64Array(flat))) postFlush(live.flush());
  else scheduleEngineEvents();
}

let autoplay: number | undefined;

/** Waits for the next turn of an `autoplay` swiper. */
function awaitAutoplay(): void {
  if (autoplay !== undefined) natives.clearTimeout(autoplay);
  autoplay = undefined;
  const wait = failed ? undefined : engine?.nextAutoplay();
  if (wait === undefined) return;
  autoplay = natives.setTimeout(() => {
    autoplay = undefined;
    inTurn(() => {
      live().syncClock(performance.now());
      live().runAutoplays();
      postFlush(live().flush());
    });
  }, Math.ceil(wait));
}

/** Tells the document at once and flushes in the next frame, or at once in a hidden page, which has no frames. */
function answerPicture(event: PictureEvent): void {
  const engine = live();
  if (event.kind === 'loaded') {
    engine.pictureLoaded(event.source, event.width, event.height);
  } else if (event.kind === 'ready') engine.pictureReady(event.source);
  else engine.pictureFailed(event.source);
  if (document.hidden) postFlush(engine.flush());
  else requestFrame();
}

function create(viewport: Viewport): Engine {
  if (engine !== undefined) throw new Error('the engine was started twice');
  const created = page.createEngine(...viewportArguments(viewport));
  engine = created;
  context.engine = created;
  for (const font of fonts.splice(0)) {
    created.registerFont(font.alias, page.fontFile(font.bytes));
  }
  return created;
}

async function start(message: StartMessage): Promise<void> {
  const created = create(message.viewport);
  created.setProgressTimelines(
    message.timelines.scroll,
    message.timelines.view,
  );
  created.setBaseUrl(message.baseUrl);
  const { bundle } = message;
  created.loadBundle(
    message.cardUrl,
    bundle.config,
    bundle.styleInfo,
    bundle.customSectionsStyleInfo,
    bundle.lepusCode,
    bundle.customSections,
  );
  if (message.injectedStyle !== '') {
    created.adoptInjectedStyle(message.injectedStyle);
  }
  context.cardUrl = message.cardUrl;
  context.fetched.add(message.cardUrl);
  context.baseUrl = message.baseUrl;
  context.startup = {
    // Copies made here are objects of this realm.
    initData: structuredClone(message.initData ?? {}),
    globalProps: structuredClone(message.globalProps ?? {}),
    initialProcessor: message.processorName ?? '',
  };
  installI18n(message.i18nResources);
  const text = created.bootText(
    message.screen.pixelRatio,
    message.screen.pixelWidth,
    message.screen.pixelHeight,
  );
  const evaluated = await import('./realm.ts');
  if (ended) return;
  realm = evaluated;
  await realm.boot(text);
}

type Queued = Exclude<
  MainToEngine,
  | BundleLoadedMessage
  | ElementRectResultMessage
  | MethodAnsweredMessage
>;

/** Answers once the BTS has taken the data, which what comes after this message does not wait for. */
function updateData({ id, data, processorName }: UpdateDataMessage): void {
  const answer = (failed: boolean) => (): void => {
    page.post({ type: 'updated', id, failed });
  };
  const taken = liveRealm().updateData(data, processorName);
  if (taken === undefined) answer(false)();
  else void taken.then(answer(false), answer(true));
}

function handle(message: Queued): void | Promise<void> {
  switch (message.type) {
    case 'font':
      if (engine !== undefined) {
        engine.registerFont(message.alias, page.fontFile(message.bytes));
      } else {
        fonts.push(message);
      }
      return;
    case 'fontAnswer':
      if (message.face === null) live().failFontLoad(message.key);
      else {live().answerFontLoad(
          message.key,
          message.face.alias,
          page.fontFile(message.face.bytes),
        );}
      postFlush(live().flush());
      return;
    case 'fallbackAnswer':
      for (const { alias, bytes } of message.faces) {
        live().addFallbackFont(message.key, alias, page.fontFile(bytes));
      }
      page.post({
        type: 'fallbackAnswered',
        key: message.key,
        missing: live().answerFallback(message.key),
      });
      postFlush(live().flush());
      return;
    case 'start':
      return start(message);
    case 'resize':
      postFlush(live().resize(...viewportArguments(message.viewport)));
      return;
    case 'frameHeight':
      postFlush(live().setFrameHeight(message.frame, message.height));
      return;
    case 'pictureEvent':
      answerPicture(message);
      return;
    case 'event':
      dispatchRouted(message);
      return;
    case 'scroll':
      adoptScrolls(live(), message.reports);
      return;
    case 'mouseDragScroll':
      live().setMouseDragScrolls(message.scrolls);
      return;
    case 'field':
      postFlush(reportToField(live(), message));
      return;
    case 'selection': {
      const { target, anchor, focus } = message.selected ?? {};
      live().adoptSelection(
        target,
        anchor?.run ?? 0,
        anchor?.offset ?? 0,
        focus?.run ?? 0,
        focus?.offset ?? 0,
      );
      scheduleEngineEvents();
      return;
    }
    case 'exposureRecords':
      dispatchExposureRecords(message.records);
      return;
    case 'intersections':
      deliverIntersections(message);
      return;
    case 'updateData':
      updateData(message);
      return;
    case 'updateGlobalProps':
      liveRealm().updateGlobalProps(message.data);
      page.post({ type: 'updated', id: message.id, failed: false });
      return;
    case 'updateI18nResources':
      updateI18nResources(message.resources, message.options);
      return;
  }
}

/** Runs `run` over the realm unless the card is over. */
function whileLive<T>(
  run: (calls: Omit<RealmCalls, keyof ScrollInputCalls>) => T,
): T | undefined {
  return failed || ended ? undefined : run(liveRealm().calls);
}

/** Hands one input event to the engine, which scrolls at once and is drawn in the next frame, unless it had no use for the event. */
function input<T>(run: (engine: Engine) => T): T | undefined {
  if (failed || ended || engine === undefined) return undefined;
  try {
    engine.syncClock(performance.now());
    const answer = run(engine);
    if (answer !== 0 && answer !== false) requestFrame();
    return answer;
  } catch (error) {
    fail(error);
    return undefined;
  }
}

const calls: RealmCalls = {
  pointerDown: (...press) => input((engine) => engine.pointerDown(...press)),
  pointerMove: (...move) => input((engine) => engine.pointerMove(...move)),
  pointerEnd: (...end) => {
    input((engine) => {
      engine.pointerEnd(...end);
    });
  },
  wheel: (...turn) => input((engine) => engine.wheel(...turn)),
  callLepusMethod: (name, data) =>
    whileLive((realm) => realm.callLepusMethod(name, data)),
  receiveContextEvent: (event) =>
    whileLive((realm) => {
      realm.receiveContextEvent(event);
    }),
  queryNodes: (request) => whileLive((realm) => realm.queryNodes(request)),
  switchExposure: (on, sendEvent) =>
    whileLive((realm) => {
      realm.switchExposure(on, sendEvent);
    }),
  intersectionObserverCommand: (command) =>
    whileLive((realm) => {
      realm.intersectionObserverCommand(command);
    }),
  installContainer: (url, bundle) =>
    whileLive((realm) => {
      realm.installContainer(url, bundle);
    }),
  replaceEntrySheet: (styleInfo) =>
    whileLive((realm) => {
      realm.replaceEntrySheet(styleInfo);
    }),
  createInspectorSheet: (css) =>
    whileLive((realm) => realm.createInspectorSheet(css)),
  replaceInspectorSheet: (sheet, css) =>
    whileLive((realm) => {
      realm.replaceInspectorSheet(sheet, css);
    }),
  removeInspectorSheet: (sheet) =>
    whileLive((realm) => {
      realm.removeInspectorSheet(sheet);
    }),
  setInlineStyleText: (node, css) =>
    whileLive((realm) => {
      realm.setInlineStyleText(node, css);
    }),
  evaluateComponent: (url, name) =>
    whileLive((realm) => {
      realm.evaluateComponent(url, name);
    }),
  dispose() {
    if (ended) return;
    ended = true;
    if (!failed) realm?.calls.dispose();
  },
};

function receive(message: MainToEngine): void {
  switch (message.type) {
    case 'bundleLoaded':
      if (!failed) bundleLoaded(message);
      return;
    case 'elementRectResult':
      if (!failed) elementRectAnswered(message);
      return;
    case 'methodAnswered':
      if (!failed) methodAnswered(message);
      return;
    default:
      inTurn(() => {
        engine?.syncClock(performance.now());
        return handle(message);
      });
  }
}

addEventListener('unhandledrejection', (event) => {
  event.preventDefault();
  page.post({ type: 'scriptError', error: event.reason });
});

// What a task of this realm threw and no entry caught: an engine error.
addEventListener('error', (event) => {
  event.preventDefault();
  fail(event.error ?? event.message);
});

const connectEngine: ConnectEngine = (given) => {
  page = given;
  context.post = page.post;
  context.postFlush = postFlush;
  context.mainThreadModule = page.mainThreadModule;
  context.replaceStyleSheet = page.replaceStyleSheet;
  context.checkFinish = page.checkFinish;
  context.background = page.background;
  return { receive, calls };
};

Object.assign(globalThis, { connectEngine });
