// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// What the engine's Worker gives the program of one card, and what the program
// gives back. Types alone.
//
// The build wraps the program (`ts/engine-realm/index.ts`) in one function,
// `createCard`, whose parameters are the names `globalThis` and `cardHost`
// (`scripts/build-programs.ts`). A call evaluates the whole program anew, so
// what its modules keep is one card's, and what they write on `globalThis` is
// written on the card's scope (`ts/engine-worker/scope.ts`).
//
// The program's own bare names, `performance` or `structuredClone`, are the
// Worker's. What must end with the card comes from `cardHost` instead: the
// timers, the frames, the queued tasks, the engine, the channel to the page and
// that to the card's background thread. So does what the Worker keeps for the
// card outside its program: its containers, the hot update of its styles and the
// page's modules.

import type { Engine, FontFile } from '../engine/web_core_wasm.js';
import type {
  BundleSections,
  CardRequests,
  EngineToMain,
  MainToEngine,
  MainThreadModulesMessage,
  NapiDispatchMessage,
  PageAnswerMessage,
} from '../runtime/protocol.ts';
import type {
  BackgroundCalls,
  ContextMessage,
  IntersectionObserverCommand,
  NodeQueryRequest,
} from '../shared/background-calls.ts';

/** The functions of the Worker a card's program schedules with; none of what they were given runs once the card is closed. */
export interface Natives {
  setTimeout(handler: () => void, delay: number): number;
  setInterval(handler: () => void, delay: number): number;
  /** Clears a timer of either kind. */
  clearTimeout(id: number): void;
  requestAnimationFrame(callback: (time: number) => void): number;
  cancelAnimationFrame(id: number): void;
  /** Runs `task` in a later task, with no timer clamp. */
  queueTask(task: () => void): void;
  console: Console;
}

/** What reaches the card's background thread: what the main-thread script tells it, and what the element sends it. */
export interface BackgroundThreadCalls extends BackgroundCalls {
  sendGlobalEvent(name: string, params: unknown): void;
  sendDevtoolEvent(type: string, data: unknown): void;
  sendNativeModuleEvent(module: string, data: unknown): void;
}

/** What the inspector has of the card: its engine, and a flush of what an edit changed. */
export interface InspectorHost {
  engine: Pick<
    Engine,
    | 'attributeNames'
    | 'boxModel'
    | 'childNodeIds'
    | 'createInspectorSheet'
    | 'createPage'
    | 'getAttribute'
    | 'getComputedStyleMap'
    | 'inspectorSheetRule'
    | 'matchedStyles'
    | 'nodeOf'
    | 'nodeText'
    | 'nodeType'
    | 'parentNode'
    | 'removeAttribute'
    | 'removeInspectorSheet'
    | 'replaceInspectorSheet'
    | 'setAttribute'
    | 'shadowHost'
    | 'shadowRoot'
    | 'tagName'
    | 'wireId'
  >;
  flush(): void;
}

export interface CardHost {
  natives: Natives;
  /** Sends the page a message of this card. */
  post(message: EngineToMain): void;
  /** The card's engine, asked for once, at `start`. The Worker frees it. */
  createEngine(
    width: number,
    height: number,
    snapRatio: number,
    autoHeight: boolean,
  ): Promise<Engine>;
  /** Has the fonts the page sent under `aliases` in the memory of the card's engine: nothing when they are there, else what settles once they are. */
  loadFonts(aliases: readonly string[]): Promise<void> | undefined;
  /** The font of that alias, after `loadFonts`. Every card is given the same one. */
  fontFile(alias: string): FontFile;
  /** The card's background thread, from `start` on. */
  background(): BackgroundThreadCalls;
  /** Has the container a script names by `url` in both threads; rejects with the failure. */
  registerContainer(url: string): Promise<void>;
  /** The CSS hot update of the bundle `entry` names, the card's when there is none: `bundle` is a whole bundle in base64. */
  replaceStyleSheet(bundle: string, entry: string | undefined): void;
  /** Settles once each of the page's `mainThreadModules` the card started with is imported or has failed. */
  modulesLoaded(): Promise<void>;
  /** The page's main-thread module `name`, `undefined` when there is none. */
  mainThreadModule(name: string): unknown;
  /** Notes that the press of that number scrolled something or stopped it, for every card. */
  pressScrolled(press: number): void;
  /** The last press that did, in whichever card. */
  scrolledPress(): number;
  /** `Engine.checkFinish`, the one function of the glue that needs no engine. */
  checkFinish(duration: number, iterations: number): string | undefined;
  /** Answers a call of an inspector; the Worker has imported what does before it hands the program such a request. */
  inspect(
    host: InspectorHost,
    ...request: Parameters<CardRequests['inspect']>
  ): ReturnType<CardRequests['inspect']>;
  /** What a call of the engine throws once the card is closed, which nobody reports. */
  closed: Error;
}

/** The calls into the main-thread script realm, each an entry of its own: those of the page, and those the Worker makes for the card. */
export interface CardCalls extends CardRequests {
  /** Calls the global function `name`, and throws what it throws; a message on the console when there is none. */
  callLepusMethod(name: string, data: unknown): unknown;
  /** Runs a query of `__WebCoreWasmQueryNodes`, whose answer may be a promise. */
  queryNodes(request: NodeQueryRequest): unknown;
  /** Installs the container fetched from the absolute `url`, mounts its `StyleInfo` for the whole page after the sheets already there, and flushes; throws when it cannot be. */
  installContainer(url: string, bundle: BundleSections): void;
  /** Puts the sheet of a `StyleInfo` section at the place of the card's own and flushes; throws when the bytes are none, and then changes nothing. */
  replaceEntrySheet(styleInfo: Uint8Array): void;
  /** Runs the main-thread root of the installed container at `url`, the component a script named by `name`; throws what it throws. */
  evaluateComponent(url: string, name: string): void;
  /** An event of the background script's `lynx.getCoreContext()`. */
  receiveContextEvent(event: ContextMessage): void;
  /** `lynx.stopExposure` or `lynx.resumeExposure` of the background script. */
  switchExposure(on: boolean, sendEvent: boolean): void;
  intersectionObserverCommand(command: IntersectionObserverCommand): void;
}

/** What the page sends the program; the rest is for the card around it. */
export type ProgramMessage = Exclude<
  MainToEngine,
  MainThreadModulesMessage | NapiDispatchMessage | PageAnswerMessage
>;

export interface CardProgram {
  receive(message: ProgramMessage): void;
  /** Makes a call once all that came before it is handled, and answers its settled value or rejects with what it threw. A call the card's end comes before has no value. */
  request<Call extends keyof CardCalls>(
    call: Call,
    ...args: Parameters<CardCalls[Call]>
  ): Promise<Awaited<ReturnType<CardCalls[Call]>> | undefined>;
  /** Reports what the card's script threw and nothing caught; the card goes on. */
  scriptError(error: unknown): void;
  /** Ends the card with an error of the engine. */
  fail(error: unknown): void;
  /** Runs the script's own disposal and stops the program. */
  dispose(): void;
}

export type CreateCard = (
  globalThis: object,
  cardHost: CardHost,
) => CardProgram;
