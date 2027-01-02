// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The program of one card in the engine's Worker (`ts/engine-worker/card.ts`):
// it holds the card's main-thread script realm (`realm.ts`), drives one
// `Engine`, and answers the page's messages (`ts/runtime/protocol.ts`) with
// UI-op flushes. Each card calls `createCard` once, which makes everything that
// is the card's own: no module of the program keeps state of a card.
//
// Messages are handled strictly in arrival order: those that arrive while the
// card boots wait in a queue. After an engine error the program reports it once
// and ignores the rest.
//
// `start` carries the bundle's sections. The engine decodes them once and mounts
// its sheets; then the realm is made and boots: the card's entry runs, the
// BTS is started and the first screen is flushed. The page's answers to
// `boundingClientRect` and to a UI method it runs, a container that is loaded
// and what the BTS answers arrive outside the queue, each an entry of its own,
// because what waits in the queue may wait for them. What the BTS or the page
// asks of the script (`request`) takes its turn.
//
// The page scrolls (`ts/scroll/driver.ts`): a flush gives its scroll machine the
// containers and the document's commands, and a `scroll` message says where the
// machine moved them. The document lays out again only for what depends on an
// offset. The components make the scrollers' events, which are dispatched in an
// entry of their own. The turns of an `autoplay` swiper are theirs too; the
// program waits for the next one with a timer.
// The engine measures text with the Worker's canvas and declares the faces of
// the card's `@font-face` rules there (`ts/engine-worker/fonts.ts`). When a font
// has changed (`fontsChanged`) the document is told at once, and the next frame
// lays the texts that name it out again.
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
  MethodAnsweredMessage,
  PictureEvent,
  RequestMessage,
  StartMessage,
  UpdateDataMessage,
  Viewport,
} from '../runtime/protocol.js';
import { describe } from '../shared/describe.js';
import { toMessageTime } from '../shared/message-time.js';
import type {
  CardCalls,
  CardProgram,
  CreateCard,
  ProgramMessage,
} from './card-host.js';
import {
  decodeCustomSections,
  decodeLepusCode,
  parsePageConfig,
  placeContainerSources,
} from './container-sources.js';
import { reportToField } from './text-field.js';
import { createContext, engineTime } from './host/context.js';
import { createI18n } from './i18n.js';
import { createHost } from './host/host.js';
import { createRealm, type Realm } from './realm.js';

/** The longest wait `setTimeout` takes; a longer one would fire at once. */
const LONGEST_TIMER = 2 ** 31 - 1;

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

type Queued = Exclude<
  ProgramMessage,
  ElementRectResultMessage | MethodAnsweredMessage | RequestMessage
>;

/** Makes the program of one card, whose global object is `scope`. */
export const createCard: CreateCard = (scope, cardHost) => {
  const { natives, post } = cardHost;
  const realmContext = createContext(cardHost);
  const { context } = realmContext;
  const { installI18n, updateI18nResources } = createI18n(scope, cardHost);
  const host = createHost(scope, cardHost, realmContext);
  const {
    deliverIntersections,
    dispatchExposureRecords,
    dispatchRouted,
    elementRectAnswered,
    methodAnswered,
    reportThrown,
    scheduleEngineEvents,
  } = host;

  let engine: Engine | undefined;
  let failed = false;
  /** The card was disposed of: nothing that waits is handled any more. */
  let ended = false;
  let frameRequested = false;
  let realm: Realm | undefined;

  function postFlush(bytes: Uint8Array | undefined): void {
    // The engine's flush is a copy of its own, whose buffer holds nothing else.
    if (bytes !== undefined) {
      post({ type: 'flush', buffer: bytes.buffer as ArrayBuffer });
    }
    scheduleEngineEvents();
    awaitTick();
    awaitAutoplay();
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

  function liveRealm(): Realm {
    if (realm === undefined) {
      throw new Error('the realm received a message before start');
    }
    return realm;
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
        postFlush(engine?.tick(toMessageTime(now)));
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

  function adoptScrollReports(live: Engine, reports: Float64Array[]): void {
    let moved = false;
    for (const taken of reports) {
      if (live.adoptScrollReports(taken)) moved = true;
    }
    if (moved) postFlush(live.flush());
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

  async function create(
    viewport: Viewport,
    hostFontFamily: string,
    config: ReturnType<typeof parsePageConfig>,
  ): Promise<Engine> {
    const created = await cardHost.createEngine(
      ...viewportArguments(viewport),
      hostFontFamily,
      config.defaultDisplayLinear,
      config.defaultOverflowVisible,
      config.enableCSSSelector,
      config.enableCSSInheritance,
    );
    engine = created;
    context.engine = created;
    context.postFlush = postFlush;
    return created;
  }

  async function start(message: StartMessage): Promise<void> {
    const { bundle } = message;
    const config = parsePageConfig(bundle.config);
    const pendingEngine = create(
      message.viewport,
      message.hostFontFamily,
      config,
    );
    const pendingFonts = cardHost.pageFontsSettled();
    const pendingModules = cardHost.modulesLoaded();
    const lepusCode = decodeLepusCode(bundle.lepusCode);
    const parsedCustom = decodeCustomSections(bundle.customSections);
    const [created] = await Promise.all([pendingEngine, pendingFonts]);
    if (ended) return;
    created.setProgressTimelines(
      message.timelines.scroll,
      message.timelines.view,
    );
    created.setBaseUrl(message.baseUrl);
    created.loadBundle(
      message.cardUrl,
      config.defaultDisplayLinear,
      config.defaultOverflowVisible,
      config.enableCSSSelector,
      config.enableCSSInheritance,
      bundle.styleInfo,
      bundle.customSectionsStyleInfo,
    );
    placeContainerSources(
      context.sources,
      message.cardUrl,
      config.isLazy,
      lepusCode,
      parsedCustom,
    );
    context.fetched.add(message.cardUrl);
    context.baseUrl = message.baseUrl;
    context.customSections = parsedCustom;
    installI18n(message.i18nResources);
    const made = createRealm(scope, cardHost, realmContext, host, {
      cardUrl: message.cardUrl,
      initData: message.initData ?? {},
      globalProps: (message.globalProps ?? {}) as Record<string, unknown>,
      initialProcessor: message.processorName ?? '',
      screen: message.screen,
      enableJSDataProcessor: config.enableJSDataProcessor,
    });
    await pendingModules;
    if (ended) return;
    realm = made;
    await realm.boot();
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
        adoptScrollReports(live(), message.reports);
        return;
      case 'pressScrolled':
        cardHost.pressScrolled(message.press);
        live().pressScrolled(message.pointer);
        requestFrame();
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
      case 'intersections':
        deliverIntersections(message);
        return;
      case 'exposureRecords':
        dispatchExposureRecords(message.records);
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

  return {
    receive,
    request,
    fontsChanged(family) {
      inTurn(() => {
        engine?.fontsChanged(family);
        requestFrame();
      });
    },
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
};
