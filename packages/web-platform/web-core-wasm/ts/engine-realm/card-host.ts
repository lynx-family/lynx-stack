// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// What the engine's Worker gives the program of one card, and what the program
// gives back. Types alone.
//
// The cards of a page share the Worker, so the program (`createCard` of
// `ts/engine-realm/index.ts`) keeps nothing of a card in a module: a call makes
// all that is the card's own and hands each part what it needs of the others.
// The names of the card are written on its `scope` and read from it
// (`ts/engine-worker/scope.ts`), which stands for the card's global object.
//
// The program's own bare names, `performance` or `structuredClone`, are the
// Worker's. What must end with the card comes from `cardHost` instead: the
// timers, the frames, the queued tasks, the engine, the channel to the page and
// that to the card's background thread. So does what the Worker keeps for the
// card outside its program: its containers, the hot update of its styles and the
// page's modules.

import type {
  BackgroundCalls,
  BackgroundRequests,
} from '@lynx-js/web-core-wasm-builtins';
import type { Engine } from '../engine/web_core_wasm.js';
import type {
  BundleSections,
  CardRequests,
  EngineToMain,
  MainToEngine,
  MainThreadModulesMessage,
  NapiDispatchMessage,
  PageAnswerMessage,
} from '../runtime/protocol.js';

/** The functions of the Worker a card's program schedules with; none of what they were given runs once the card is closed. */
export interface Natives {
  setTimeout(handler: () => void, delay?: number): number;
  setInterval(handler: () => void, delay?: number): number;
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
    hostFontFamily?: string,
    defaultDisplayLinear?: boolean,
    defaultOverflowVisible?: boolean,
    enableCssSelector?: boolean,
    enableCssInheritance?: boolean,
  ): Promise<Engine>;
  /** Settles once each font the page has registered has loaded or failed. */
  pageFontsSettled(): Promise<void>;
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

/** The calls into the main-thread script realm, each an entry of its own: those of the page, those of the card's background script, and those the Worker makes for the card. */
export interface CardCalls extends CardRequests, BackgroundRequests {
  /** Installs the container fetched from the absolute `url`, mounts its `StyleInfo` for the whole page after the sheets already there, and flushes; throws when it cannot be. */
  installContainer(url: string, bundle: BundleSections): void;
  /** Puts the sheet of a `StyleInfo` section at the place of the card's own and flushes; throws when the bytes are none, and then changes nothing. */
  replaceEntrySheet(styleInfo: Uint8Array): void;
  /** `lynx.stopExposure` or `lynx.resumeExposure` of the background script. */
  switchExposure(on: boolean, sendEvent: boolean): void;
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
  /** What was measured in the font `family` may be another width now. */
  fontsChanged(family: string): void;
  /** Reports what the card's script threw and nothing caught; the card goes on. */
  scriptError(error: unknown): void;
  /** Ends the card with an error of the engine. */
  fail(error: unknown): void;
  /** Runs the script's own disposal and stops the program. */
  dispose(): void;
}

export type CreateCard = (
  scope: object,
  cardHost: CardHost,
) => CardProgram;
