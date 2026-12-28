// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The messages between a `LynxViewElement`'s instance and its engine, defined once
// and imported as types by both, and what each gives the other to call.
//
// The two are on the page's thread and exchange the message objects themselves,
// each delivered in a microtask (`MainToEngine`, `EngineToMain`;
// `microtask-delivery.ts`). A value that must be answered in the call is a
// function instead (`EnginePage`). So is everything about the card's background
// thread, whose RPC the page ends (`background-thread.ts`): the realm calls the
// page's `BackgroundCalls`, and the page's handlers call the realm's
// `RealmCalls`.
//
// Every message is a small tagged object. No message carries a
// `SharedArrayBuffer`. Values the card consumes (init
// data, global props) are the ones the element received: the engine's side
// decides what to read from them.
//
// A bundle the main-thread script loads after boot is fetched by the instance,
// which dispatches the element's `fetch` event: `LoadBundleMessage` and `BundleLoadedMessage`, whose sections the instance has
// installed through `RealmCalls.installContainer` before it answers.
//
// The set is shaped for the engine and the script runtimes, which add
// members and message kinds here rather than a second channel; the engine
// ignores what it has no use for until the script runtime reads it.
//
// Below, the main thread is the page's side of a view, its instance and
// applier, and the engine is the realm in the hidden frame.
//
// The card's values are typed `unknown` here, which every `Cloneable` is.

import type { Engine, FontFile } from '../engine/web_core_wasm.js';
import type {
  BackgroundCalls,
  ContextMessage,
  IntersectionObserverCommand,
  NodeQueryRequest,
} from '../shared/background-calls.ts';

/**
 * One settled fact of a picture, `web_core_engine::link::ImageEvent`'s of the same
 * name. `loaded` has the natural size in CSS pixels.
 */
export type PictureEvent =
  | { kind: 'loaded'; source: string; width: number; height: number }
  | { kind: 'ready'; source: string }
  | { kind: 'failed'; source: string };

/**
 * The area the engine lays the page out in, in CSS pixels: the host's content
 * box, except the height of an `autoHeight` host without `transformVH`, which
 * is the browser viewport's height, the basis of `vh`.
 */
export interface Viewport {
  width: number;
  height: number;
  /** Device pixels per CSS pixel, as the browser snaps border widths (`snap-ratio.ts`). */
  snapRatio: number;
  /**
   * The host is `width="auto"`. The engine does not read it: web-core's host
   * then has `width: 100%` and inline-size containment, so its width never
   * comes from the page, and `width` is already that width.
   */
  autoWidth: boolean;
  /**
   * The host is `height="auto"` or `auto-height`: the page is laid out with
   * an indefinite height, and the host takes the page root's height.
   */
  autoHeight: boolean;
}

/**
 * One face the engine lays text out in, sent before `start`: the
 * bytes the main thread registered as a `FontFace` under the same alias.
 */
export interface FontMessage {
  type: 'font';
  alias: string;
  bytes: ArrayBuffer;
}

/**
 * The answer to one entry of a `fontLoads` message: the alias the main thread
 * registered the face under and its bytes,
 * or `null` when no source of the face could be used. It is sent once the
 * document has the `FontFace`, so a flush that names the alias finds it.
 */
export interface FontAnswerMessage {
  type: 'fontAnswer';
  key: number;
  face: { alias: string; bytes: ArrayBuffer } | null;
}

/**
 * What the page's `fallbackFonts` resolved with for the request `key`: each
 * font as in `fontAnswer`, none when the page had none or has no callback. Final for what was
 * asked.
 */
export interface FallbackAnswerMessage {
  type: 'fallbackAnswer';
  key: number;
  faces: { alias: string; bytes: ArrayBuffer }[];
}

/**
 * The screen `SystemInfo` reports: the members the element's
 * `browserConfig` names, and for the rest what the main thread measured
 * once, as web-core does: `devicePixelRatio`, and the available screen size
 * in physical pixels. The engine lays out in `Viewport`, not in this.
 */
export interface ScreenMetrics {
  pixelRatio: number;
  pixelWidth: number;
  pixelHeight: number;
}

/** What an i18n resource is found by: web-core compares these three members. */
export interface I18nResourceOptions {
  locale: string;
  channel: string;
  fallback_url?: string;
}

/** One entry of the element's `initI18nResources`. */
export interface I18nResource {
  options: I18nResourceOptions;
  resource: unknown;
}

/**
 * What the engine reads of a bundle, each part absent when the bundle has no
 * such section: the page configuration as JSON text, and the other sections as
 * the bytes the bundle has (`resource-loader.ts`).
 */
export interface BundleSections {
  config?: string;
  styleInfo?: Uint8Array;
  customSectionsStyleInfo?: Uint8Array;
  lepusCode?: Uint8Array;
  customSections?: Uint8Array;
}

/** Starts the card, after every `font` message. */
export interface StartMessage {
  type: 'start';
  /** The element's `url`, as it was given. */
  url: string;
  /** `url` resolved against `baseUrl`: the card's container URL. */
  cardUrl: string;
  /**
   * The document's base URL (`document.baseURI`): what a relative URL a card
   * loads, or one in its styles, resolves against, as in web-core, whose card
   * styles are a `<style>` in the page.
   */
  baseUrl: string;
  /** The card's bundle. */
  bundle: BundleSections;
  screen: ScreenMetrics;
  initData: unknown;
  /** The data processor `initData` goes through, given by an `updateData` made before the card started. */
  processorName: string | undefined;
  globalProps: unknown;
  /** The element's `initI18nResources`, which the main-thread script reads in a synchronous call. */
  i18nResources: I18nResource[];
  viewport: Viewport;
  /** The progress timelines the browser has, whose animations the engine leaves to it (`exported-animations.ts`). */
  timelines: { scroll: boolean; view: boolean };
  transformVW: boolean;
  transformVH: boolean;
  transformREM: boolean;
  transformSP: boolean;
  isProfiling: boolean;
  ssr: boolean;
  /** What the engine decides of `injectStyleRules`, as style sheet text (`injected-style.ts`). */
  injectedStyle: string;
}

export interface ResizeMessage {
  type: 'resize';
  viewport: Viewport;
}

/** The page height of the nested view of `<frame>` `frame` whose own height is automatic: the frame's content height. */
export interface FrameHeightMessage {
  type: 'frameHeight';
  frame: number;
  height: number;
}

/** How the load of a picture the engine asked for goes on (`picture-loader.ts`). */
export type PictureEventMessage = { type: 'pictureEvent' } & PictureEvent;

/**
 * What the engine needs of one DOM event to build the Lynx event,
 * one shape per kind of payload (the engine's
 * `EventDetail` shapes). Coordinates are CSS pixels relative to
 * the `LynxViewElement`'s border box, as web-core's `createCrossThreadEvent`
 * makes `x` and `y`.
 *
 * - `press`: a `click`, reported as `tap`, or a `longpress` at the point its
 *   pointer went down at. `clientX` to `pageY` are the DOM event's, from the
 *   browser's viewport and document.
 * - `pointer`: a mouse or pointer event; `button`, `buttons`, `pointerId`
 *   and `pointerType` are the DOM event's.
 * - `wheel`: a wheel event's position and its delta in pixels.
 * - `touch`: the first touch's position and every touch point, flattened
 *   as `identifier, x, y, flags` (flags: 1 in `touches`, 2 in
 *   `targetTouches`, 4 in `changedTouches`).
 * - `key`: `keydown` or `keyup`, the `KeyboardEvent` members.
 * - `cloned`: `load` or `error` of the `LynxViewElement` that draws a frame, or
 *   an event of a web view or a sound. `detail` is the event's own, which becomes the Lynx event's `detail`
 *   unchanged: the engine carries it and never reads it.
 * - `exposure`: `uiappear` or `uidisappear` of the target. No value crosses:
 *   the built-ins make the detail from the target's own exposure attributes.
 */
export type EventFacts =
  | PressFacts
  | {
    kind: 'pointer';
    x: number;
    y: number;
    button: number;
    buttons: number;
    pointerId: number;
    pointerType: string;
  }
  | { kind: 'wheel'; x: number; y: number; deltaX: number; deltaY: number }
  | { kind: 'touch'; x: number; y: number; points: number[] }
  | {
    kind: 'key';
    key: string;
    code: string;
    repeat: boolean;
    altKey: boolean;
    ctrlKey: boolean;
    metaKey: boolean;
    shiftKey: boolean;
  }
  | { kind: 'cloned'; detail: unknown }
  | { kind: 'exposure' };

export interface PressFacts {
  kind: 'press';
  x: number;
  y: number;
  clientX: number;
  clientY: number;
  pageX: number;
  pageY: number;
}

/** A DOM event the card listens for, reported with the node the main thread found it at. */
export interface EventMessage {
  type: 'event';
  /** The Lynx event name (`tap`, `touchstart`), from `ts/runtime/events.ts`, or `longpress` (`long-press.ts`). */
  name: string;
  /**
   * The engine node id of the event target, or `null` for a `keydown` or
   * `keyup` whose target is outside the view: the engine aims it at the
   * page element, so only `global-bindEvent` listeners and the page's own
   * hear it, as web-core's empty path does. Also `null` for the `pointerup`
   * or `pointercancel` outside the view of a press that began in it, which
   * ends the card's `:active` and is dispatched to nobody.
   */
  target: number | null;
  /** The DOM event's `bubbles`: a non-bubbling event runs no bubble or global pass past its target. */
  bubbles: boolean;
  facts: EventFacts;
  /**
   * The node the pointer is over after a `pointerover` or a `pointerout`, or
   * `null` when it left the view: the card's `:hover`. Present while the
   * engine follows `:hover`.
   */
  over?: number | null;
  /** The `click` of the press a `longpress` was posted for: no `tap` when a listener heard that `longpress`. */
  afterLongPress?: true;
  /** The `click` or the `longpress` of a press that scrolled something or stopped it, which makes no `tap` and no `longpress`. */
  afterScroll?: true;
}

/** One scroll container the browser moved, in CSS px: the arguments of `Components::adopt_scroll`. */
export interface ScrollReport {
  id: number;
  left: number;
  top: number;
  atRest: boolean;
}

/**
 * Where the scroll containers are that the browser itself moved: at most one
 * message per animation frame for the view (`ts/scroll/scrollers.ts`).
 */
export interface ScrollMessage {
  type: 'scroll';
  reports: ScrollReport[];
}

/** The element's `mouseDragScroll`: whether a drag of the mouse scrolls as a finger's does. */
export interface MouseDragScrollMessage {
  type: 'mouseDragScroll';
  scrolls: boolean;
}

/** What the user did in a text field's control (`docs/text-field.md`), from node `field`. Offsets are UTF-16 units. */
export interface FieldMessage {
  type: 'field';
  field: number;
  report: FieldReport;
}

export type FieldReport =
  | {
    type: 'edit';
    /** The script write the value follows. */
    version: number;
    seq: number;
    value: string;
    start: number;
    end: number;
    /** Enter: in an `<input>` the value is the one before. */
    lineBreak: boolean;
    /** The value is a composition's intermediate one. */
    composing: boolean;
  }
  | { type: 'select'; version: number; seq: number; start: number; end: number }
  | { type: 'focus' }
  | { type: 'blur' };
/** A place in the drawn text of a text host: the place in document order of the run, or of the piece of a loose text, and UTF-16 units of its text. */
export interface TextPosition {
  run: number;
  offset: number;
}

/** What the user selected in one text of the page, or that nothing is; the engine makes `selectionchange` from it. */
export interface SelectionMessage {
  type: 'selection';
  /** The engine node id of the text host; `anchor` and `focus` are left out without one. */
  selected?: { target: number; anchor: TextPosition; focus: TextPosition };
}

/** One entry of an `exposure` or `disexposure` global event, as the main thread observed it. */
export interface ExposureRecord {
  /** The engine node id: the engine makes the entry's `dataset`, `target` and `unique-id` from the node. */
  target: number;
  /**
   * The `exposure-id` it was exposed under, which the attribute may no
   * longer hold; `null` for a node observed for its listener alone.
   */
  exposureID: string | null;
  exposureScene: string;
  /** True for the `exposure` list, false for the `disexposure` list. */
  appeared: boolean;
}

/**
 * The exposure records of one 50 ms batch, in the order they were made. The
 * engine hands them to the realm in one entry, whose built-ins send one
 * `exposure` list and then one `disexposure` list to the BTS.
 */
export interface ExposureRecordsMessage {
  type: 'exposureRecords';
  records: ExposureRecord[];
}

/**
 * What the browser reported of one intersection observer in one call:
 * `__WebCoreWasmIntersections`' sixteen numbers per entry, the target by its engine
 * node id.
 */
export interface IntersectionsMessage {
  type: 'intersections';
  observer: number;
  entries: Float64Array;
}

export interface UpdateDataMessage {
  type: 'updateData';
  /** Matches a later acknowledgement to the call that sent it. */
  id: number;
  data: unknown;
  processorName: string | undefined;
}

export interface UpdateGlobalPropsMessage {
  type: 'updateGlobalProps';
  id: number;
  data: unknown;
}

/** `updateI18nResources` of the element: `resources` are added, and `options` names the one the BTS hears of. */
export interface UpdateI18nResourcesMessage {
  type: 'updateI18nResources';
  resources: I18nResource[];
  options: I18nResourceOptions;
}

/** Asks the main thread for the bundle at `url`, as the script wrote it, which no other request is waiting for. */
export interface LoadBundleMessage {
  type: 'loadBundle';
  url: string;
}

/** The answer to the `loadBundle` of `url`: it is installed, or `error` is the failure's text. */
export interface BundleLoadedMessage {
  type: 'bundleLoaded';
  url: string;
  error: string | undefined;
}

/** The answer to `elementRect` number `id`. */
export interface ElementRectResultMessage {
  type: 'elementRectResult';
  id: number;
  rect: ElementRect;
}

/** What a UI method answers: web-core's code and the method's `data`. */
export interface MethodAnswer {
  code: number;
  data: unknown;
}

/** The answer to `callMethod` number `id`. */
export interface MethodAnsweredMessage {
  type: 'methodAnswered';
  id: number;
  answer: MethodAnswer;
}

/** The `data` of `boundingClientRect`: CSS pixels relative to the `LynxViewElement`'s border box. */
export interface ElementRect {
  id: string;
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}

export type MainToEngine =
  | FontMessage
  | FontAnswerMessage
  | FallbackAnswerMessage
  | StartMessage
  | ResizeMessage
  | FrameHeightMessage
  | PictureEventMessage
  | EventMessage
  | ScrollMessage
  | MouseDragScrollMessage
  | FieldMessage
  | SelectionMessage
  | ExposureRecordsMessage
  | IntersectionsMessage
  | UpdateDataMessage
  | UpdateGlobalPropsMessage
  | UpdateI18nResourcesMessage
  | BundleLoadedMessage
  | ElementRectResultMessage
  | MethodAnsweredMessage;

/** One UI-op flush (`docs/ui-ops.md`). */
export interface FlushMessage {
  type: 'flush';
  buffer: ArrayBuffer;
}

/** One `@font-face` face the card's text uses; its `src` URLs, absolute, in order. */
export interface FontLoad {
  key: number;
  urls: string[];
}

/** The faces the last flush's text asked for, each once per card. */
export interface FontLoadsMessage {
  type: 'fontLoads';
  loads: FontLoad[];
}

/**
 * The scripts the page's text has characters of that no face covers, at one
 * weight, or the emoji (`scripts` is then `['Zsye']`). `locale` is empty when
 * the engine was given none.
 */
export interface FallbackRequestMessage {
  type: 'fallbackRequest';
  key: number;
  scripts: string[];
  characters: string;
  locale: string;
  bold: boolean;
}

/** The reply to a `fallbackAnswer`: the scripts of the request that text still has no font for. */
export interface FallbackAnsweredMessage {
  type: 'fallbackAnswered';
  key: number;
  missing: string[];
}

/** The engine failed; the instance reports it and stops applying. */
export interface ErrorMessage {
  type: 'error';
  message: string;
  stack: string | undefined;
}

/**
 * The main-thread script reported an error, or threw one nothing caught:
 * `error` is the value itself. The card goes on; the instance reports it with
 * web-core's `error` event.
 */
export interface ScriptErrorMessage {
  type: 'scriptError';
  error: unknown;
}

/** `_SetSourceMapRelease`: the `release` of the main-thread script's later `error` events. */
export interface SourceMapReleaseMessage {
  type: 'sourceMapRelease';
  release: string | undefined;
}

/** `updateData` or `updateGlobalProps` number `id` is over; `failed` when the background script threw at it. */
export interface UpdatedMessage {
  type: 'updated';
  id: number;
  failed: boolean;
}

/**
 * `lynx.stopExposure({sendEvent})` (`on` false) or `lynx.resumeExposure()`
 * (`on` true) of either script thread, for the exposure the main thread
 * observes. `sendEvent` is read when `on` is false.
 */
export interface SwitchExposureMessage {
  type: 'switchExposure';
  on: boolean;
  sendEvent: boolean;
}

/**
 * Creates the realm's intersection observer number `observer`
 * (`intersection-observers.ts`), which observes nothing yet.
 */
export interface CreateIntersectionObserverMessage {
  type: 'createIntersectionObserver';
  observer: number;
  /** The engine node id of the root, `null` for the view. */
  root: number | null;
  /** The root margin's top, right, bottom and left, as CSS lengths. */
  margins: string[];
  thresholds: number[];
}

/** Adds the node `target` to intersection observer `observer`, whether or not it is drawn. */
export interface ObserveIntersectionMessage {
  type: 'observeIntersection';
  observer: number;
  target: number;
}

export interface DropIntersectionObserverMessage {
  type: 'dropIntersectionObserver';
  observer: number;
}

/** The card looked up an i18n resource the page has not given: the `detail` of the element's `i18nResourceMissed`. */
export interface I18nResourceMissedMessage {
  type: 'i18nResourceMissed';
  options: unknown;
}

/**
 * `boundingClientRect` of a node, called in either realm: the main thread reads
 * it from the element, after the flushes sent before it, and answers
 * `elementRectResult`. A method of an element the main thread runs is
 * `callMethod`; every other UI method is the engine's.
 */
export interface ElementRectMessage {
  type: 'elementRect';
  /** Matches the answer to the call; the engine's realm numbers them. */
  id: number;
  /** The engine node id, `null` for a node no flush ever named: a node that is not drawn has an empty rectangle. */
  target: number | null;
  /** The node's `id` attribute, which goes into the answer. */
  elementId: string;
}

/** A UI method of a web view or a sound (`main-thread-methods.ts`), answered `methodAnswered`; `params` is JSON text. */
export interface CallMethodMessage {
  type: 'callMethod';
  id: number;
  /** The engine node id, `null` for a node no flush ever named. */
  target: number | null;
  method: string;
  params: string;
}

/** One keyframe of an `animate`: its offset and easing when the card gave them, and its properties by IDL attribute name. */
export type AnimationKeyframe = Record<string, string | number>;

/**
 * `Element.animate(keyframes, timing)` on a node, for the browser's Web
 * Animations API. The engine has checked the call and chosen the id.
 */
export interface AnimateMessage {
  type: 'animate';
  /** What later `controlAnimation` messages name the animation by. */
  id: number;
  /** The engine node id. */
  target: number;
  keyframes: AnimationKeyframe[];
  timing: {
    duration: number;
    delay: number;
    iterations: number;
    direction: string;
    fill: string;
    easing: string;
  };
}

/** An operation on the animation `id`. `cancel` and `release` are the last it hears; `release` leaves the animation running. */
export interface ControlAnimationMessage {
  type: 'controlAnimation';
  id: number;
  operation: 'play' | 'pause' | 'finish' | 'cancel' | 'release';
}

export type EngineToMain =
  | FlushMessage
  | FontLoadsMessage
  | FallbackRequestMessage
  | FallbackAnsweredMessage
  | ElementRectMessage
  | CallMethodMessage
  | AnimateMessage
  | ControlAnimationMessage
  | ErrorMessage
  | ScriptErrorMessage
  | SourceMapReleaseMessage
  | UpdatedMessage
  | LoadBundleMessage
  | SwitchExposureMessage
  | CreateIntersectionObserverMessage
  | ObserveIntersectionMessage
  | DropIntersectionObserverMessage
  | I18nResourceMissedMessage;

/**
 * What the view gives the engine's program. All are functions of the page: a
 * browser calls no function of the program's realm once the view has left the
 * document (`engine-realm.ts`).
 */
export interface EnginePage {
  post(message: EngineToMain): void;
  /** The card's background thread. */
  background: BackgroundCalls;
  /**
   * `lynx.module(name)` of the main-thread script: the entry of the element's
   * `mainThreadModules` at the time of the call. A read whose
   * value the call returns, so it is a function and not a message.
   */
  mainThreadModule(name: string): unknown;
  /** The CSS hot update of the bundle `entry` names, the card's when there is none (`entry-style.ts`): `bundle` is a whole bundle in base64. */
  replaceStyleSheet(bundle: string, entry: string | undefined): void;
  /**
   * The card's engine, asked for once, at `start`. It is an object of the page's
   * realm (`engine-instance.ts`), and so are the arrays its calls return and the
   * errors they throw (`ts/engine-realm/page-errors.ts`). The page frees it.
   */
  createEngine(
    width: number,
    height: number,
    snapRatio: number,
    autoHeight: boolean,
  ): Engine;
  /** The page's instance's copy of a font's bytes, for the engine to register. */
  fontFile(bytes: ArrayBuffer): FontFile;
  /** `Engine.checkFinish`, the one function of the glue that needs no engine. */
  checkFinish(duration: number, iterations: number): string | undefined;
}

/** The input the engine scrolls by, called in the listener of the event with its members (`scroll-input.ts`). */
export interface ScrollInputCalls {
  /**
   * A press the engine may scroll by. The answer's bits: 1, the engine follows the press and
   * hears its moves and its end; 2, it scrolled something or stopped it.
   */
  pointerDown(
    target: number,
    pointerId: number,
    pointerType: string,
    x: number,
    y: number,
    timestamp: number,
    prevented: boolean,
  ): number | undefined;
  /** Answers as `pointerDown`. */
  pointerMove(
    pointerId: number,
    x: number,
    y: number,
    timestamp: number,
    prevented: boolean,
  ): number | undefined;
  pointerEnd(pointerId: number, timestamp: number, cancelled: boolean): void;
  /** Whether the engine takes the event, scrolled or not: then the browser does not scroll by it. */
  wheel(
    target: number,
    deltaX: number,
    deltaY: number,
    deltaMode: number,
    timestamp: number,
    prevented: boolean,
  ): boolean | undefined;
}

/**
 * What the page calls of the main-thread script realm, each an entry of its
 * own. Once the card has failed or been disposed of they do nothing.
 */
export interface RealmCalls extends ScrollInputCalls {
  /** Calls the global function `name`, and throws what it throws; a message on the console when there is none. */
  callLepusMethod(name: string, data: unknown): unknown;
  receiveContextEvent(event: ContextMessage): void;
  /** Runs a query of `__WebCoreWasmQueryNodes`, whose answer may be a promise. */
  queryNodes(request: NodeQueryRequest): unknown;
  switchExposure(on: boolean, sendEvent: boolean): void;
  intersectionObserverCommand(command: IntersectionObserverCommand): void;
  /** Installs the container fetched from the absolute `url`, mounts its `StyleInfo` for the whole page after the sheets already there, and flushes; throws when it cannot be. */
  installContainer(url: string, bundle: BundleSections): void;
  /** Puts the sheet of a `StyleInfo` section at the place of the card's own and flushes; throws when the bytes are none, and then changes nothing. */
  replaceEntrySheet(styleInfo: Uint8Array): void;
  /** Mounts a style sheet an inspector wrote after the card's own, flushes, and answers its number; nothing once the card is over. */
  createInspectorSheet(css: string): number | undefined;
  /** Replaces the text of an inspector sheet at its place and flushes; throws for a number that names none. */
  replaceInspectorSheet(sheet: number, css: string): void;
  /** Removes an inspector sheet and flushes; throws for a number that names none. */
  removeInspectorSheet(sheet: number): void;
  /** Replaces the whole inline style of an element, named by its node number, and flushes; a blank text removes the attribute; throws for a number that names none. */
  setInlineStyleText(node: number, css: string): void;
  /** Runs the main-thread root of the installed container at `url`, the component a script named by `name`; throws what it throws. */
  evaluateComponent(url: string, name: string): void;
  /** The realm's disposal, over when it returns. */
  dispose(): void;
}

/** What the engine's program leaves on its realm's global: takes the view's side and gives its own, the function its messages go to and the calls. */
export type ConnectEngine = (page: EnginePage) => {
  receive: (message: MainToEngine) => void;
  calls: RealmCalls;
};
