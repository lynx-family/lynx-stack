// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The main-thread half of one rendered card: the `LynxViewInstance` the
// `LynxViewElement` element creates through `ts/client/instance.ts`.
//
// It owns the card's place in the engine's Worker (the main-thread script, the
// document, layout; `engine-worker.ts`), its place in a BTS Worker (the card's
// app code, `background-worker.ts`), and the applier that draws the engine's
// flushes into the element's shadow root, each as it arrives. The card's two
// scripts have a channel of their own between the two Workers
// (`background-thread.ts`): here passes only what they ask of the page
// (`page-requests.ts`) and what the element sends them, which goes to the
// engine's Worker in one order.
//
// Every resource a card's scripts load is fetched for the element
// (`resource-loader.ts`). The bundle is requested while the engine loads
// and its sections go with `start`, so every synchronous load a realm
// makes later is answered from memory.
//
// A card script's error is web-core's `error` event and the card goes on; an
// error of the engine or the applier is the same event and ends the card,
// since later flushes assume a tree that may not exist.
//
// Sizing differs from web-core's, which lays the page out in the browser and
// shows the host after the first flush. Here the engine needs the viewport
// first, so the host is shown at once and its content box is what the engine
// lays out in. The box is read without transforms (the `ResizeObserver`
// entry, or the computed size), never from `getBoundingClientRect`, which a
// transformed ancestor scales. An `auto` height comes from the page: the
// host takes the page root's height from the flush, and that height never
// goes back to the engine, so the host growing to the page does not lay the
// page out again; with `transformVH` the host has size containment and its
// own height is sent (`docs/lynx-view-compat.md`).
//
// Input: the engine owns event dispatch, so this side only reports the
// engine node a DOM event was at, whether it bubbles and its facts, through
// one capturing, passive listener per DOM name, attached while some node
// listens for its Lynx name. Positions are relative to the host's border
// box, read at the event, as web-core's `lynxViewClientLeft`/`Top`.
//
// Scrolling is this side's (`ts/scroll/driver.ts`, `scroll-input.ts`). The
// engine hears where the containers are before any other message, so that a later
// event finds what the user saw.
//
// The components are the engine's. What stays here is what only the browser
// has: pictures, web views, sounds, the animations a card starts, exposure and
// intersections, long presses, and where an element is on the screen.

import { ENGINE_ROOT_ATTRIBUTE, engineLayoutSheet } from '../engine-layout.ts';
import { UiOpApplier, type UiOpFlushInfo } from '../applier.ts';
import { lynxViewDocumentSheet } from '../client/document-style.ts';
import type { LynxViewElement } from '../client/lynx-view.ts';
import type {
  LynxViewInstance,
  LynxViewInstanceInit,
} from '../client/instance.ts';
import type {
  BrowserConfig,
  Cloneable,
  I18nResourceTranslationOptions,
  InitI18nResources,
} from '../client/types.ts';
import { messageOf } from '../shared/describe.ts';
import type { InspectedCard } from '../shared/inspected-card.ts';
import { lynxViewTag } from '../shared/lynx-view-tag.ts';
import { BackgroundThread } from './background-thread.ts';
import { joinBackgroundWorker } from './background-worker.ts';
import { EngineCard } from './engine-worker.ts';
import {
  ACTIVE_STATE,
  DOCUMENT_LEVEL_EVENTS,
  domEventName,
  HOVER_STATE,
  LONG_PRESS_EVENT,
  lynxEventName,
  RELEASE_EVENTS,
  SCROLL_INPUT,
  STATE_EVENTS,
} from './events.ts';
import { eventFacts, pressFacts } from './cross-thread-event.ts';
import { ElementAnimations } from './element-animations.ts';
import { elementRect } from './element-rect.ts';
import {
  ExportedAnimations,
  onPageClock,
  progressTimelines,
} from './exported-animations.ts';
import { ExposureServices } from './exposure-services.ts';
import { IntersectionObservers } from './intersection-observers.ts';
import { ownFrame, reportFrameHeight } from './frame-height.ts';
import { LongPress, madeByPointer } from './long-press.ts';
import { ScrollDriver } from '../scroll/driver.ts';
import { lastPress, ScrollInput } from './scroll-input.ts';
import { MediaElements } from './media-elements.ts';
import { PictureLoader } from './picture-loader.ts';
import { TextFields } from './text-fields.ts';
import { SelectionSync } from './selection-sync.ts';
import { borderSnapRatio } from './snap-ratio.ts';
import { Kind } from '../ops.ts';
import {
  cardFont,
  engineFonts,
  fallbackFonts,
  missingFontMessage,
} from './fonts.ts';
import { buffersOf, pageRequests } from './page-requests.ts';
import { loadBundle } from './resource-loader.ts';
import type {
  ElementRectMessage,
  EngineToMain,
  EventMessage,
  FallbackAnsweredMessage,
  FallbackRequestMessage,
  FontLoad,
  LoadedBundle,
  MainToEngine,
  ModuleUrls,
  PageRequestMessage,
  ScreenMetrics,
  SendToBackgroundMessage,
  Viewport,
} from './protocol.ts';

/** The screen `SystemInfo` reports, as web-core's instance measures it (`LynxViewInstance.ts:59-73`), with `browserConfig` over it. Layout reads the viewport, never this. */
function screenMetrics(config: BrowserConfig | undefined): ScreenMetrics {
  const pixelRatio = globalThis.devicePixelRatio;
  return {
    pixelRatio: config?.pixelRatio ?? pixelRatio,
    pixelWidth: config?.pixelWidth ?? screen.availWidth * pixelRatio,
    pixelHeight: config?.pixelHeight ?? screen.availHeight * pixelRatio,
  };
}

/** The custom sections as values: the section is JSON text in UTF-16LE. */
function customSections(
  bytes: Uint8Array | undefined,
): Record<string, Cloneable> {
  return bytes === undefined
    ? {}
    : JSON.parse(new TextDecoder('utf-16le').decode(bytes)) as Record<
      string,
      Cloneable
    >;
}

interface Size {
  width: number;
  height: number;
}

function contentBox(host: HTMLElement): Size {
  const style = getComputedStyle(host);
  const length = (value: string): number => Number.parseFloat(value) || 0;
  let width = length(style.width);
  let height = length(style.height);
  if (style.boxSizing === 'border-box') {
    width -= length(style.borderLeftWidth) + length(style.borderRightWidth)
      + length(style.paddingLeft) + length(style.paddingRight);
    height -= length(style.borderTopWidth) + length(style.borderBottomWidth)
      + length(style.paddingTop) + length(style.paddingBottom);
  }
  return { width: Math.max(0, width), height: Math.max(0, height) };
}

function observedContentBox(entry: ResizeObserverEntry): Size {
  const box = entry.contentBoxSize[0];
  if (box === undefined) {
    return { width: entry.contentRect.width, height: entry.contentRect.height };
  }
  return { width: box.inlineSize, height: box.blockSize };
}

let loadCount = 0;

/** A card rendered into a `LynxViewElement`'s shadow root. */
export class EngineLynxViewInstance implements LynxViewInstance {
  readonly #host: LynxViewElement;
  readonly #shadowRoot: ShadowRoot;
  readonly #engine: EngineCard;
  readonly #background: BackgroundThread;
  readonly #answerRequest: (message: PageRequestMessage) => void;
  readonly #applier: UiOpApplier;
  readonly #resizeObserver: ResizeObserver;
  /** The card's `@font-face` files being loaded. */
  readonly #cardFonts = new Set<Promise<void>>();
  /** The fallback requests answered, until the engine says what is still missing. */
  readonly #fallbacks = new Map<
    number,
    { request: FallbackRequestMessage; failure: { error: unknown } | undefined }
  >();
  readonly #attributeObserver: MutationObserver;
  readonly #frames = new Map<number, LynxViewElement>();
  readonly #listening = new Map<string, number>();
  readonly #attached = new Map<string, EventTarget>();
  /** The pointers pressed in the view, while the engine follows `:active`. */
  readonly #pressed = new Set<number>();
  readonly #longPress: LongPress<EventMessage>;
  readonly #scroll: ScrollDriver;
  readonly #scrollInput: ScrollInput;
  readonly #selectionSync: SelectionSync;
  readonly #exposure: ExposureServices;
  readonly #intersections: IntersectionObservers;
  readonly #pictures: PictureLoader;
  readonly #media: MediaElements;
  readonly #textFields: TextFields;
  /** What the main-thread script last gave `_SetSourceMapRelease`. */
  #release: string | undefined = '';
  readonly #transformVH: boolean;
  readonly #animations = new ElementAnimations();
  readonly #exported: ExportedAnimations;
  #root: HTMLElement | null = null;
  #reportedHeight = '';
  #viewport: Viewport;
  readonly #remeasure = (): void => {
    this.#resized(contentBox(this.#host));
  };
  /** The number of this load in the document, which a fallback request names. */
  readonly #loadNumber = (loadCount += 1);
  #loaded = false;
  #started = false;
  /** `updateData` before the card started: its data is the card's initial data, as in web-core. */
  #earlyData:
    | { initData: Cloneable; processorName: string | undefined }
    | undefined;
  /** What else the page sent before `start`, which the engine reads first. */
  readonly #beforeStart: MainToEngine[] = [];
  #stopped = false;
  #nextRequest = 1;
  readonly #requests = new Map<
    number,
    { resolve: () => void; reject: () => void }
  >();

  constructor(init: LynxViewInstanceInit) {
    this.#host = init.host;
    this.#shadowRoot = init.shadowRoot;
    const sheets = this.#shadowRoot.adoptedStyleSheets;
    const own = [lynxViewDocumentSheet(), engineLayoutSheet()].filter((sheet) =>
      !sheets.includes(sheet)
    );
    if (own.length !== 0) {
      this.#shadowRoot.adoptedStyleSheets = [...own, ...sheets];
    }

    this.#longPress = new LongPress<EventMessage>(
      this.#shadowRoot,
      (down) => {
        const target = this.#targetOf(down);
        return target === null
          ? undefined
          : {
            type: 'event',
            name: LONG_PRESS_EVENT,
            target,
            bubbles: true,
            facts: pressFacts(down, this.#host.getBoundingClientRect()),
          };
      },
      (message) => {
        this.#post({ ...message, press: lastPress() });
      },
    );
    this.#transformVH = init.transformVH;
    this.#host.style.display = 'flex';
    this.#viewport = this.#measure(contentBox(this.#host));
    this.#scroll = new ScrollDriver(
      this.#shadowRoot,
      this.#viewport.snapRatio,
      (reports) => {
        this.#engine.post({ type: 'scroll', reports });
      },
    );
    this.#scrollInput = new ScrollInput(
      this.#host,
      init.mouseDragScroll,
      (event) => {
        const target = this.#targetOf(event);
        return target === null ? undefined : this.#applier.elementOf(target);
      },
      this.#scroll,
      (press, pointer) => {
        this.#post({ type: 'pressScrolled', press, pointer });
      },
    );
    this.#selectionSync = new SelectionSync(
      this.#shadowRoot,
      (host) => this.#applier.idOf(host),
      (selected) => {
        if (!this.#stopped) {
          this.#post(
            selected === undefined
              ? { type: 'selection' }
              : { type: 'selection', selected },
          );
        }
      },
    );
    this.#exposure = new ExposureServices({
      elementOf: (id) => this.#applier.elementOf(id),
      scrollerAbove: (element) => this.#applier.scrollerAbove(element),
      onAppear: (target, name) => {
        if (this.#stopped || (this.#listening.get(name) ?? 0) <= 0) return;
        this.#post({
          type: 'event',
          name,
          target,
          bubbles: false,
          facts: { kind: 'exposure' },
        });
      },
      onRecords: (records) => {
        if (!this.#stopped) this.#post({ type: 'exposureRecords', records });
      },
    });
    this.#intersections = new IntersectionObservers({
      view: this.#host,
      page: () => this.#pageRoot() ?? undefined,
      elementOf: (id) => this.#applier.elementOf(id),
      onEntries: (observer, entries) => {
        if (!this.#stopped) {
          this.#post({ type: 'intersections', observer, entries });
        }
      },
    });
    this.#pictures = new PictureLoader(this.#resolvePicture, (event) => {
      if (!this.#stopped) this.#post({ type: 'pictureEvent', ...event });
    });
    this.#media = new MediaElements((target, name, detail, bubbles) => {
      if (this.#stopped || (this.#listening.get(name) ?? 0) <= 0) return;
      this.#post({
        type: 'event',
        name,
        target,
        bubbles,
        facts: { kind: 'cloned', detail },
      });
    });
    this.#textFields = new TextFields((field, report) => {
      if (!this.#stopped) this.#post({ type: 'field', field, report });
    });
    this.#exported = new ExportedAnimations(
      (id) => this.#applier.elementOf(id),
      (element) => {
        this.#animations.raise(element);
      },
    );
    this.#applier = new UiOpApplier(this.#shadowRoot, {
      animations: {
        replace: (animations) => {
          this.#exported.replace(onPageClock(animations));
        },
        afterFlush: () => {
          this.#exported.afterFlush();
        },
      },
      fields: this.#textFields,
      onListen: (id, name, enabled) => {
        this.#listening.set(
          name,
          (this.#listening.get(name) ?? 0) + (enabled ? 1 : -1),
        );
        this.#exposure.listenerChanged(id, name, enabled);
        if (name === ACTIVE_STATE && !enabled) this.#pressed.clear();
      },
      onElement: (id, kind) => {
        const element = this.#applier.elementOf(id);
        if (kind === Kind.Frame) this.#ownFrame(id, element as LynxViewElement);
        else this.#frames.delete(id);
        if (kind === undefined) this.#media.remove(id);
        else this.#media.add(id, kind, element!);
        this.#textFields.elementChanged(id, element, kind);
        this.#exposure.elementChanged(id);
        this.#intersections.elementChanged(id);
      },
      onAttribute: (id, name) => {
        this.#exposure.attributeChanged(id, name);
      },
      onParameter: (id, name, value) => {
        this.#media.parameterChanged(id, name, value);
        this.#textFields.parameterChanged(id, name, value);
      },
      pictures: this.#pictures,
      onFlush: (info) => {
        this.#afterFlush(info);
      },
      scroll: this.#scroll,
    });
    this.#engine = new EngineCard(
      (message) => {
        this.#receive(message);
      },
      (error) => {
        this.#fail(error);
      },
    );
    const cardUrl = new URL(init.url, document.baseURI).href;
    this.#answerRequest = pageRequests({
      element: this.#host,
      cardUrl,
      post: (message, transfer) => {
        this.#scroll.postReports();
        this.#engine.postToBackground(message, transfer);
      },
      reportError: (error, release) => {
        this.#reportError(error, release, 'app-service.js');
      },
      own: (manifest) => {
        this.#background.own(manifest);
      },
    });
    this.#background = new BackgroundThread(
      joinBackgroundWorker(
        init.lynxGroupId,
        init.lynxGroupScope,
        (error) => {
          this.#fail(error);
        },
        () => {
          this.#background.hide();
        },
      ),
      {
        entryTemplateUrl: init.url,
        globalProps: init.globalProps,
        nativeModulesMap: init.nativeModulesMap ?? {},
        nativeModulesInitData: init.nativeModulesInitData,
        napiModulesMap: init.napiModulesMap ?? {},
        isProfiling: init.isProfiling,
      },
    );
    const start = {
      type: 'start',
      url: init.url,
      cardUrl,
      baseUrl: document.baseURI,
      screen: screenMetrics(init.browserConfig),
      initData: init.initData,
      processorName: undefined,
      globalProps: init.globalProps,
      i18nResources: init.initI18nResources,
      viewport: this.#viewport,
      timelines: progressTimelines(),
      transformVW: init.transformVW,
      transformVH: init.transformVH,
      transformREM: init.transformREM,
      transformSP: init.transformSP,
      isProfiling: init.isProfiling,
      ssr: init.ssr,
    } as const;
    Promise.all([
      engineFonts(),
      loadBundle(this.#host, cardUrl).then((bundle) => {
        this.#prepareBackground(bundle);
        return bundle;
      }),
    ])
      .then(([fonts, bundle]) => {
        if (this.#stopped) return;
        this.#started = true;
        const { sections, manifest } = bundle;
        const { port } = this.#background;
        this.#engine.post({
          ...start,
          ...this.#earlyData,
          bundle: sections,
          manifest,
          background: port,
          mainThreadModules: this.#moduleUrls(),
          fonts: this.#engine.fontAliases(fonts),
          viewport: this.#viewport,
        }, [port, ...buffersOf(sections)]);
        for (const waiting of this.#beforeStart.splice(0)) this.#post(waiting);
      })
      .catch((error: unknown) => {
        this.#fail(error);
      });
    this.#resizeObserver = new ResizeObserver((entries) => {
      const entry = entries.at(-1);
      if (entry !== undefined) this.#resized(observedContentBox(entry));
    });
    this.#resizeObserver.observe(this.#host);
    this.#attributeObserver = new MutationObserver(this.#remeasure);
    this.#attributeObserver.observe(this.#host, {
      attributes: true,
      attributeFilter: ['width', 'height', 'auto-height'],
    });
    globalThis.addEventListener('resize', this.#remeasure);
  }

  updateData(data: Cloneable, processorName?: string): Promise<void> {
    if (!this.#started) {
      this.#earlyData = { initData: data, processorName };
      return Promise.resolve();
    }
    return this.#request((id) => ({
      type: 'updateData',
      id,
      data,
      processorName,
    }));
  }

  updateGlobalProps(data: Cloneable): Promise<void> {
    return this.#request((id) => ({ type: 'updateGlobalProps', id, data }));
  }

  sendGlobalEvent(eventName: string, params: Cloneable[]): void {
    this.#sendToBackground('sendGlobalEvent', eventName, params);
  }

  sendDevtoolEvent(type: string, data: string): void {
    this.#sendToBackground('sendDevtoolEvent', type, data);
  }

  sendNativeModuleEvent(moduleName: string, data: unknown): void {
    this.#sendToBackground('sendNativeModuleEvent', moduleName, data);
  }

  setMainThreadModules(): void {
    // `start` reads the map itself.
    if (this.#stopped || !this.#started) return;
    this.#post({ type: 'mainThreadModules', modules: this.#moduleUrls() });
  }

  setMouseDragScroll(scrolls: boolean): void {
    if (this.#stopped) return;
    this.#scrollInput.mouseDragScroll = scrolls;
    // A page cannot reach a frame's view to set it.
    for (const frame of this.#frames.values()) frame.mouseDragScroll = scrolls;
  }

  updateI18nResources(
    data: InitI18nResources,
    options: I18nResourceTranslationOptions,
  ): void {
    if (!this.#stopped) {
      this.#post({ type: 'updateI18nResources', resources: data, options });
    }
  }

  get inspectedCard(): InspectedCard | undefined {
    if (!this.#loaded || this.#stopped) return undefined;
    return {
      ask: (call, ...args) => {
        this.#scroll.postReports();
        return this.#engine.request('inspect', call, args) as ReturnType<
          InspectedCard['ask']
        > as Promise<never>;
      },
      idOf: (target) => this.#applier.idOf(target),
      elementOf: (id) => this.#applier.elementOf(id),
    };
  }

  /** Ends the card: the engine's Worker ends the main-thread script first and the background script after it, as in web-core. */
  async dispose(): Promise<void> {
    this.#stopped = true;
    this.#resizeObserver.disconnect();
    this.#attributeObserver.disconnect();
    globalThis.removeEventListener('resize', this.#remeasure);
    this.#detachAll();
    this.#textFields.dispose();
    this.#selectionSync.dispose();
    this.#exposure.dispose();
    this.#intersections.dispose();
    this.#animations.dispose();
    this.#exported.dispose();
    this.#pictures.dispose();
    this.#media.dispose();
    this.#scroll.dispose();
    this.#applier.dispose();
    this.#settleRequests();
    const { started } = this.#background;
    const closed = this.#engine.close(started);
    if (started) await closed;
    this.#background.leave();
  }

  /** Gives the background thread what it needs of the card's bundle. */
  #prepareBackground({ sections, manifest }: LoadedBundle): void {
    const { cardType, longPressDuration } = JSON.parse(
      sections.config ?? '{}',
    ) as {
      cardType?: string;
      longPressDuration?: string;
    };
    this.#longPress.configure(longPressDuration);
    // Before what can throw: the URLs of the scripts are the view's from here.
    this.#background.own(manifest);
    this.#background.prepare({
      cardType: cardType ?? '',
      customSections: customSections(sections.customSections),
    });
  }

  /** The element's `mainThreadModules` with absolute URLs, as they are now; one that is no URL is an `error` event. */
  #moduleUrls(): ModuleUrls {
    const urls: ModuleUrls = {};
    for (
      const [name, url] of Object.entries(this.#host.mainThreadModules ?? {})
    ) {
      try {
        urls[name] = new URL(url, document.baseURI).href;
      } catch (error) {
        this.#reportModuleError(name, String(url), error);
      }
    }
    return urls;
  }

  #reportModuleError(name: string, url: string, cause: unknown): void {
    this.#reportError(
      new Error(
        `the main-thread module ${name} at ${url} failed to load: ${
          messageOf(cause)
        }`,
        { cause },
      ),
      '',
      url,
    );
  }

  #sendToBackground(
    call: SendToBackgroundMessage['call'],
    name: string,
    data: unknown,
  ): void {
    if (this.#stopped) return;
    const message: MainToEngine = {
      type: 'sendToBackground',
      call,
      name,
      data,
    };
    // What waits for the start has the value it had in the call, and one that
    // cannot be cloned throws in it.
    this.#post(this.#started ? message : structuredClone(message));
  }

  #post(message: MainToEngine): void {
    if (this.#started) {
      this.#scroll.postReports();
      this.#engine.post(message);
    } else this.#beforeStart.push(message);
  }

  #request(message: (id: number) => MainToEngine): Promise<void> {
    if (this.#stopped) return Promise.resolve();
    const id = this.#nextRequest;
    this.#nextRequest += 1;
    return new Promise((resolve, reject) => {
      this.#requests.set(id, { resolve, reject });
      this.#post(message(id));
    });
  }

  /** Settles what no answer will come for. */
  #settleRequests(): void {
    for (const { resolve } of this.#requests.values()) resolve();
    this.#requests.clear();
  }

  #reportScriptError(error: unknown): void {
    this.#reportError(error, this.#release, 'lepus.js');
  }

  /** web-core's `error` event. */
  #reportError(
    error: unknown,
    release: string | undefined,
    fileName: string,
  ): void {
    this.#shadowRoot.dispatchEvent(
      new CustomEvent('error', {
        detail: {
          sourceMap: { offset: { line: 2, col: 0 } },
          error,
          release,
          fileName,
        },
        bubbles: true,
        cancelable: true,
        composed: true,
      }),
    );
  }

  #ownFrame(id: number, view: LynxViewElement): void {
    this.#frames.set(id, view);
    view.mouseDragScroll = this.#host.mouseDragScroll;
    ownFrame(view, (height) => {
      if (!this.#stopped && this.#applier.elementOf(id) === view) {
        this.#post({ type: 'frameHeight', frame: id, height });
      }
    });
    // A page cannot reach a frame's view to give it a callback.
    if (typeof this.#host.fallbackFonts === 'function') {
      view.fallbackFonts = (request) =>
        this.#host.fallbackFonts?.(request) ?? Promise.resolve([]);
    }
  }

  /** The page's `resolveResource`, which a picture's URL goes through as in web-core; one that throws leaves the URL. */
  readonly #resolvePicture = (source: string): string => {
    try {
      return this.#host.resolveResource?.(source) ?? source;
    } catch (error) {
      console.error(error);
      return source;
    }
  };

  #measureElement({ id, target, elementId }: ElementRectMessage): void {
    const element = target === null
      ? undefined
      : this.#applier.elementOf(target);
    this.#post({
      type: 'elementRectResult',
      id,
      rect: elementRect(element, elementId, this.#host),
    });
  }

  #measure(box: Size): Viewport {
    const autoHeight = this.#host.getAttribute('height') === 'auto'
      || this.#host.hasAttribute('auto-height');
    return {
      width: box.width,
      height: autoHeight && !this.#transformVH
        ? globalThis.innerHeight
        : box.height,
      snapRatio: borderSnapRatio(this.#host),
      autoWidth: this.#host.getAttribute('width') === 'auto',
      autoHeight,
    };
  }

  #resized(box: Size): void {
    if (this.#stopped) return;
    const next = this.#measure(box);
    const last = this.#viewport;
    if (
      next.width === last.width
      && next.height === last.height
      && next.snapRatio === last.snapRatio
      && next.autoWidth === last.autoWidth
      && next.autoHeight === last.autoHeight
    ) {
      return;
    }
    this.#viewport = next;
    this.#scroll.setDevicePixelRatio(next.snapRatio);
    if (this.#started) this.#post({ type: 'resize', viewport: next });
  }

  #receive(message: EngineToMain): void {
    if (message.type === 'pageRequest') {
      this.#answerRequest(message);
      return;
    }
    if (this.#stopped) return;
    switch (message.type) {
      case 'flush':
        try {
          this.#applier.apply(message.buffer);
        } catch (error) {
          this.#fail(error);
        }
        return;
      case 'fontLoads':
        for (const load of message.loads) {
          const loading: Promise<void> = this.#loadFont(load).finally(() =>
            this.#cardFonts.delete(loading)
          );
          this.#cardFonts.add(loading);
        }
        return;
      case 'fallbackRequest':
        void this.#answerFallback(message);
        return;
      case 'fallbackAnswered':
        this.#fallbackAnswered(message);
        return;
      case 'error': {
        const error = new Error(message.message);
        if (message.stack !== undefined) error.stack = message.stack;
        this.#fail(error);
        return;
      }
      case 'scriptError':
        this.#reportScriptError(message.error);
        return;
      case 'sourceMapRelease':
        this.#release = message.release;
        return;
      case 'animate':
      case 'controlAnimation':
        try {
          if (message.type === 'animate') {
            this.#animations.animate(
              this.#applier.elementOf(message.target),
              message,
            );
          } else this.#animations.control(message);
        } catch (error) {
          this.#reportScriptError(error);
        }
        return;
      case 'startBackground':
        this.#background.start(message);
        return;
      case 'moduleFailed':
        this.#reportModuleError(message.name, message.url, message.error);
        return;
      case 'elementRect':
        this.#measureElement(message);
        return;
      case 'callMethod':
        this.#post({
          type: 'methodAnswered',
          id: message.id,
          answer: this.#media.call(
            message.target,
            message.method,
            message.params,
          ),
        });
        return;
      case 'updated': {
        const request = this.#requests.get(message.id);
        this.#requests.delete(message.id);
        if (message.failed) request?.reject();
        else request?.resolve();
        return;
      }
      case 'i18nResourceMissed':
        this.#shadowRoot.dispatchEvent(
          new CustomEvent('i18nResourceMissed', {
            detail: message.options,
            bubbles: true,
            composed: true,
          }),
        );
        return;
      case 'switchExposure':
        this.#exposure.switchExposureService(message.on, message.sendEvent);
        return;
      case 'createIntersectionObserver':
        this.#intersections.create(message);
        return;
      case 'observeIntersection':
        this.#intersections.observe(message.observer, message.target);
        return;
      case 'dropIntersectionObserver':
        this.#intersections.drop(message.observer);
        return;
    }
  }

  async #loadFont(load: FontLoad): Promise<void> {
    const font = await cardFont(load.urls);
    if (this.#stopped) return;
    this.#post({
      type: 'fontAnswer',
      key: load.key,
      alias: font === undefined ? null : this.#engine.fontAliases([font])[0]!,
    });
  }

  async #answerFallback(request: FallbackRequestMessage): Promise<void> {
    const { key, scripts, characters, locale, bold } = request;
    let files: readonly Uint8Array[] = [];
    let failure: { error: unknown } | undefined;
    if (typeof this.#host.fallbackFonts === 'function') {
      try {
        const answer: unknown = await this.#host.fallbackFonts({
          scripts,
          characters,
          load: this.#loadNumber,
          locale,
          weight: bold ? 700 : 400,
        });
        if (
          !Array.isArray(answer)
          || !answer.every((font) => font instanceof Uint8Array)
        ) {
          throw new TypeError(
            'fallbackFonts must resolve with an array of Uint8Array',
          );
        }
        files = answer;
      } catch (error) {
        failure = { error };
      }
    }
    const faces = await fallbackFonts(files);
    // A face of the card that is still loading may cover the text.
    if (faces.length === 0) await Promise.allSettled(this.#cardFonts);
    if (this.#stopped) return;
    this.#fallbacks.set(key, { request, failure });
    this.#post({
      type: 'fallbackAnswer',
      key,
      aliases: this.#engine.fontAliases(faces),
    });
  }

  #fallbackAnswered({ key, missing }: FallbackAnsweredMessage): void {
    const answered = this.#fallbacks.get(key);
    this.#fallbacks.delete(key);
    if (answered === undefined) return;
    const { request, failure } = answered;
    const cause = failure === undefined ? [] : [failure.error];
    if (missing.length !== 0) {
      console.error(
        missingFontMessage(missing, request.characters, request.bold),
        ...cause,
      );
    } else if (failure !== undefined) {
      console.error(
        `<${lynxViewTag}> fallbackFonts failed for ${
          request.scripts.join(', ')
        }`,
        failure.error,
      );
    }
  }

  #afterFlush(info: UiOpFlushInfo): void {
    this.#syncListeners();
    this.#exposure.afterFlush();
    this.#intersections.afterFlush();
    this.#animations.afterFlush();
    this.#reportHeight();
    if (info.firstScreen && !this.#loaded) {
      this.#loaded = true;
      this.#host.dispatchEvent(
        new CustomEvent('load', {
          detail: {
            statusCode: 0,
            statusMessage: 'success',
            url: this.#host.url ?? '',
          },
          bubbles: true,
          cancelable: true,
          composed: true,
        }),
      );
    }
    this.#host.inspector?.flushed?.();
  }

  #reportHeight(): void {
    const root = this.#viewport.autoHeight ? this.#root : null;
    if (root === null || root.style.height === this.#reportedHeight) return;
    this.#reportedHeight = root.style.height;
    reportFrameHeight(this.#host, Number.parseFloat(root.style.height));
  }

  #pageRoot(): HTMLElement | null {
    for (const child of this.#shadowRoot.children) {
      if (child.hasAttribute(ENGINE_ROOT_ATTRIBUTE)) {
        return child as HTMLElement;
      }
    }
    return null;
  }

  #syncListeners(): void {
    const root = this.#pageRoot();
    if (root !== this.#root) {
      this.#detachAll();
      this.#root = root;
    }
    if (root === null) return;
    const wanted = new Set<string>();
    for (const [lynxName, count] of this.#listening) {
      if (count <= 0) continue;
      const domName = domEventName(lynxName);
      for (
        const name of domName === undefined
          ? (STATE_EVENTS.get(lynxName) ?? [])
          : [domName]
      ) wanted.add(name);
    }
    for (const [domName, on] of this.#attached) {
      if (wanted.has(domName)) continue;
      on.removeEventListener(domName, this.#report, { capture: true });
      this.#attached.delete(domName);
    }
    for (const domName of wanted) {
      if (this.#attached.has(domName)) continue;
      const on: EventTarget = DOCUMENT_LEVEL_EVENTS.has(domName)
        ? document
        : this.#shadowRoot;
      on.addEventListener(domName, this.#report, {
        capture: true,
        passive: true,
      });
      this.#attached.set(domName, on);
    }
    this.#longPress.listen(this.#hears(LONG_PRESS_EVENT));
    this.#scrollInput.listen(this.#hears(SCROLL_INPUT));
    if (this.#hears(ACTIVE_STATE)) {
      for (const name of RELEASE_EVENTS) {
        document.addEventListener(name, this.#releasedOutside, {
          capture: true,
          passive: true,
        });
      }
    } else {
      this.#detachReleases();
    }
  }

  #detachReleases(): void {
    for (const name of RELEASE_EVENTS) {
      document.removeEventListener(name, this.#releasedOutside, {
        capture: true,
      });
    }
  }

  /** Whether some node, or the engine itself, listens for `name`. */
  #hears(name: string): boolean {
    return (this.#listening.get(name) ?? 0) > 0;
  }

  #detachAll(): void {
    for (const [name, on] of this.#attached) {
      on.removeEventListener(name, this.#report, { capture: true });
    }
    this.#attached.clear();
    this.#longPress.dispose();
    this.#scrollInput.dispose();
    this.#detachReleases();
  }

  /** The engine node `event` is at: the first node of its composed path the applier holds. */
  #targetOf(event: Event): number | null {
    for (const node of event.composedPath()) {
      if (node === this.#shadowRoot) return null;
      if (!(node instanceof Node)) continue;
      const id = this.#applier.idOf(node);
      if (id !== null) return id;
    }
    return null;
  }

  readonly #report = (event: Event): void => {
    if (this.#stopped || this.#root === null) return;
    const name = lynxEventName(event.type);
    const target = this.#targetOf(event);
    const facts = eventFacts(event, this.#host.getBoundingClientRect());
    if (facts === null) return;
    const heard = this.#hears(name)
      && (target !== null || facts.kind === 'key');
    const over = this.#overAfter(event, target);
    // The `pointerover` that follows a move within the view names the node.
    const moves = event.type === 'pointerout'
      ? over === null
      : over !== undefined;
    if (!this.#movesPress(event, target) && !moves && !heard) return;
    this.#post({
      type: 'event',
      name,
      target,
      bubbles: event.bubbles,
      facts,
      ...(over === undefined ? {} : { over }),
      ...(event.type === 'click' && this.#longPress.endsWith(event)
        ? { afterLongPress: true }
        : {}),
      ...(event.type === 'click' && madeByPointer(event)
        ? { press: lastPress() }
        : {}),
    });
  };

  /** The end of a press outside the view, which no listener of the shadow root hears. */
  readonly #releasedOutside = (event: PointerEvent): void => {
    if (
      this.#stopped || event.composedPath().includes(this.#shadowRoot)
      || !this.#pressed.delete(event.pointerId)
    ) return;
    const facts = eventFacts(event, this.#host.getBoundingClientRect());
    if (facts !== null) {
      this.#post({
        type: 'event',
        name: event.type,
        target: null,
        bubbles: event.bubbles,
        facts,
      });
    }
  };

  /** The node the pointer is over after `event`; `undefined` when `event` does not say, or nothing follows `:hover`. */
  #overAfter(event: Event, target: number | null): number | null | undefined {
    if (!this.#hears(HOVER_STATE)) return undefined;
    if (event.type === 'pointerover') return target;
    if (event.type !== 'pointerout') return undefined;
    const { relatedTarget } = event as PointerEvent;
    return relatedTarget instanceof Node
      ? this.#applier.idOf(relatedTarget)
      : null;
  }

  /** Whether `event` presses in the view, or ends such a press, while the engine follows `:active`. */
  #movesPress(event: Event, target: number | null): boolean {
    if (!this.#hears(ACTIVE_STATE)) return false;
    const { pointerId } = event as PointerEvent;
    if (event.type === 'pointerup' || event.type === 'pointercancel') {
      return this.#pressed.delete(pointerId);
    }
    if (event.type !== 'pointerdown' || target === null) return false;
    this.#pressed.add(pointerId);
    return true;
  }

  #fail(error: unknown): void {
    if (this.#stopped) return;
    this.#stopped = true;
    this.#settleRequests();
    this.#detachAll();
    this.#media.dispose();
    this.#exposure.dispose();
    this.#intersections.dispose();
    this.#scroll.dispose();
    this.#resizeObserver.disconnect();
    this.#attributeObserver.disconnect();
    globalThis.removeEventListener('resize', this.#remeasure);
    this.#reportError(
      error instanceof Error ? error : new Error(messageOf(error)),
      '',
      '',
    );
  }
}
