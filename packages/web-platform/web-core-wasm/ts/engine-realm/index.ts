// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The program of one card in the engine's Worker (`ts/engine-worker/card.ts`):
// it holds the card's main-thread script realm (`realm.ts`), drives one
// `Engine`, and answers the page's messages (`ts/runtime/protocol.ts`) with
// UI-op flushes. The build makes a function of it that each card calls
// (`card-host.ts`), so the state of every module here is one card's.
//
// Messages are handled strictly in arrival order: those that arrive while the
// card boots wait in a queue. After an engine error the program reports it once
// and ignores the rest.
//
// `start` carries the bundle's sections. The engine decodes them once and mounts
// its sheets; then the realm is evaluated and boots: the card's entry runs, the
// BTS is started and the first screen is flushed. The page's answers to
// `boundingClientRect` and to a UI method it runs, a container that is loaded
// and what the BTS answers arrive outside the queue, each an entry of its own,
// because what waits in the queue may wait for them. What the BTS or the page
// asks of the script (`request`) takes its turn.
//
// The engine scrolls. The page sends each pointer and wheel event, which writes
// nothing: what moved is flushed in the next frame, and each frame moves on
// what moves by itself. A `scroll` message has the offsets of the containers the
// browser itself moved. The components make the scrollers' events, which are
// dispatched in an entry of their own. The turns of an `autoplay` swiper are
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
// event), for which one timer waits. The engine's clock (`engineTime`) is moved
// (`syncClock`) before each message, entry and flush, so that a style change
// finds every animation where it is.

import type { Engine } from '../engine/web_core_wasm.js';
import type {
  ElementRectResultMessage,
  FontLoad,
  MethodAnsweredMessage,
  PictureEvent,
  RequestMessage,
  ScrollReport,
  StartMessage,
  UpdateDataMessage,
  Viewport,
} from '../runtime/protocol.ts';
import { describe } from '../shared/describe.ts';
import { toMessageTime } from '../shared/message-time.ts';
import type { CardCalls, CardProgram, ProgramMessage } from './card-host.ts';
import { reportToField } from './text-field.ts';
import { context, engineTime } from './host/context.ts';
import { installI18n, updateI18nResources } from './i18n.ts';
import {
  deliverIntersections,
  dispatchExposureRecords,
  dispatchRouted,
  elementRectAnswered,
  methodAnswered,
  reportThrown,
  scheduleEngineEvents,
} from './host/host.ts';

/** The longest wait `setTimeout` takes; a longer one would fire at once. */
const LONGEST_TIMER = 2 ** 31 - 1;

/** The bit of the engine's answer to a press that scrolled something or stopped it (`src/binding/scroll.rs`). */
const SCROLLED = 2;

const { natives, post } = cardHost;

let engine: Engine | undefined;
let failed = false;
/** The card was disposed of: nothing that waits is handled any more. */
let ended = false;
let frameRequested = false;
let realm: typeof import('./realm.ts') | undefined;

function postFlush(bytes: Uint8Array | undefined): void {
  // The engine's flush is a copy of its own, whose buffer holds nothing else.
  if (bytes !== undefined) {
    post({ type: 'flush', buffer: bytes.buffer as ArrayBuffer });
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
  if (loads.length !== 0) post({ type: 'fontLoads', loads });
  const asked = engine.takeFallbackRequests() as (number | string | boolean)[];
  for (let at = 0; at < asked.length; at += 5) {
    const [key, scripts, characters, locale, bold] = asked.slice(
      at,
      at + 5,
    ) as [number, string, string, string, boolean];
    post({
      type: 'fallbackRequest',
      key,
      scripts: scripts.split(' '),
      characters,
      locale,
      bold,
    });
  }
}

/** What ends each request that has no answer yet, without a value. */
const unanswered = new Set<() => void>();

function endRequests(): void {
  for (const end of unanswered) end();
  unanswered.clear();
}

function fail(error: unknown): void {
  if (failed || ended) return;
  failed = true;
  context.failed = true;
  endRequests();
  const { message, stack } = describe(error);
  post({ type: 'error', message, stack });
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
      postFlush(engine?.tick(toMessageTime(now), engineTime()));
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
  }, Math.min(Math.ceil(at - engineTime()), LONGEST_TIMER));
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
      live().syncClock(engineTime());
      live().runAutoplays();
      postFlush(live().flush());
    });
  }, Math.ceil(wait));
}

/** Tells the document at once and flushes in the next frame. */
function answerPicture(event: PictureEvent): void {
  const engine = live();
  if (event.kind === 'loaded') {
    engine.pictureLoaded(event.source, event.width, event.height);
  } else if (event.kind === 'ready') engine.pictureReady(event.source);
  else engine.pictureFailed(event.source);
  requestFrame();
}

async function create(viewport: Viewport): Promise<Engine> {
  const created = await cardHost.createEngine(...viewportArguments(viewport));
  engine = created;
  context.engine = created;
  context.postFlush = postFlush;
  return created;
}

async function start(message: StartMessage): Promise<void> {
  const created = await create(message.viewport);
  await cardHost.loadFonts(message.fonts);
  if (ended) return;
  for (const alias of message.fonts) {
    created.registerFont(alias, cardHost.fontFile(alias));
  }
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
  context.cardUrl = message.cardUrl;
  context.fetched.add(message.cardUrl);
  context.baseUrl = message.baseUrl;
  context.startup = {
    initData: message.initData ?? {},
    globalProps: message.globalProps ?? {},
    initialProcessor: message.processorName ?? '',
  };
  installI18n(message.i18nResources);
  const text = created.bootText(
    message.screen.pixelRatio,
    message.screen.pixelWidth,
    message.screen.pixelHeight,
  );
  const evaluated = await import('./realm.ts');
  await cardHost.modulesLoaded();
  if (ended) return;
  realm = evaluated;
  await realm.boot(text);
}

type Queued = Exclude<
  ProgramMessage,
  ElementRectResultMessage | MethodAnsweredMessage | RequestMessage
>;

/** Runs `run` with the fonts of `aliases` in the engine's memory: now, when they are there. */
function withFonts(
  aliases: readonly string[],
  run: () => void,
): void | Promise<void> {
  const loading = cardHost.loadFonts(aliases);
  if (loading === undefined) run();
  else {
    return loading.then(() => {
      if (!ended) run();
    });
  }
}

/** Answers once the BTS has taken the data, which what comes after this message does not wait for. */
function updateData({ id, data, processorName }: UpdateDataMessage): void {
  const answer = (failed: boolean) => (): void => {
    post({ type: 'updated', id, failed });
  };
  const taken = liveRealm().updateData(data, processorName);
  if (taken === undefined) answer(false)();
  else void taken.then(answer(false), answer(true));
}

function handle(message: Queued): void | Promise<void> {
  switch (message.type) {
    case 'fontAnswer': {
      const { key, alias } = message;
      return withFonts(alias === null ? [] : [alias], () => {
        if (alias === null) live().failFontLoad(key);
        else live().answerFontLoad(key, alias, cardHost.fontFile(alias));
        postFlush(live().flush());
      });
    }
    case 'fallbackAnswer': {
      const { key, aliases } = message;
      return withFonts(aliases, () => {
        for (const alias of aliases) {
          live().addFallbackFont(key, alias, cardHost.fontFile(alias));
        }
        post({
          type: 'fallbackAnswered',
          key,
          missing: live().answerFallback(key),
        });
        postFlush(live().flush());
      });
    }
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
    case 'pointerDown':
      pressBy(
        message.press,
        live().pointerDown(
          message.target,
          message.pointer,
          message.pointerType,
          message.x,
          message.y,
          message.time,
          message.prevented,
        ),
      );
      return;
    case 'pointerMove':
      pressBy(
        message.press,
        live().pointerMove(
          message.pointer,
          message.x,
          message.y,
          message.time,
          message.prevented,
        ),
      );
      return;
    case 'pointerEnd':
      live().pointerEnd(message.pointer, message.time, message.cancelled);
      requestFrame();
      return;
    case 'wheel':
      scrollBy(
        live().wheel(
          message.target,
          message.deltaX,
          message.deltaY,
          message.deltaMode,
          message.time,
          false,
        ),
      );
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
      post({ type: 'updated', id: message.id, failed: false });
      return;
    case 'updateI18nResources':
      updateI18nResources(message.resources, message.options);
      return;
    case 'sendToBackground':
      cardHost.background()[message.call](message.name, message.data);
      return;
  }
}

/** What an input event moved is drawn in the next frame; one the engine had no use for draws nothing. */
function scrollBy(used: boolean): void {
  if (used) requestFrame();
}

/** Takes the engine's answer to a pointer of the page's press number `press`. */
function pressBy(press: number, answer: number): void {
  if ((answer & SCROLLED) !== 0) cardHost.pressScrolled(press);
  scrollBy(answer !== 0);
}

const request: CardProgram['request'] = (call, ...args) => {
  if (failed || ended) return Promise.resolve(undefined);
  return new Promise((resolve, reject) => {
    const end = (): void => {
      resolve(undefined);
    };
    unanswered.add(end);
    inTurn(() => {
      engine?.syncClock(engineTime());
      const run = async (): Promise<unknown> => {
        const calls = liveRealm().requests as unknown as Record<
          string,
          (...given: unknown[]) => unknown
        >;
        return calls[call]!(...args);
      };
      run().then(resolve as (value: unknown) => void, reject).finally(() => {
        unanswered.delete(end);
      });
    });
  });
};

/** Answers a request of the page. */
async function answer({ id, call, args }: RequestMessage): Promise<void> {
  let failed = false;
  let value: unknown;
  try {
    value = await (request as (
      call: keyof CardCalls,
      ...given: unknown[]
    ) => Promise<unknown>)(call, ...args);
  } catch (error) {
    failed = true;
    value = error;
  }
  post({ type: 'answer', id, failed, value });
}

function receive(message: ProgramMessage): void {
  switch (message.type) {
    case 'elementRectResult':
      if (!failed) elementRectAnswered(message);
      return;
    case 'methodAnswered':
      if (!failed) methodAnswered(message);
      return;
    case 'request':
      void answer(message);
      return;
    default:
      inTurn(() => {
        engine?.syncClock(engineTime());
        return handle(message);
      });
  }
}

export const card: CardProgram = {
  receive,
  request,
  scriptError: reportThrown,
  fail,
  dispose() {
    ended = true;
    endRequests();
    try {
      if (!failed) realm?.dispose();
    } finally {
      context.ended = true;
    }
  },
};
