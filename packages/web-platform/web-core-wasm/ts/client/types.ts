// Copyright 2023 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Derived from `packages/web-platform/web-core`:
// `ts/types/Cloneable.ts`, `NativeModules.ts`, `NapiModules.ts`,
// `LynxGroupScope.ts`, `I18nTypes.ts`, and `BrowserConfig` from
// `ts/client/mainthread/LynxView.ts`.
//
// The public types of `LynxViewElement` keep web-core's names and shapes, so code
// typed against `@lynx-js/web-core/client` type-checks against this package.
// The `any` in `NativeModulesCall`, `NapiModulesCall` and `BrowserConfig` is
// web-core's: the base options forbid only an implicit `any`, and a narrower
// type would reject handlers written against web-core.

import type { LynxViewElement } from './lynx-view.ts';

export type Cloneable<T = string | number | null | boolean | undefined> =
  | T
  | Record<string, T>
  | T[]
  | Array<Record<string, Cloneable>>;

export type CloneableObject<T = string | number | null | boolean | undefined> =
  Record<string, T | T[]>;

export type NativeModulesMap = Record<string, string>;

/** Structured-cloneable value supported in `nativeModulesInitData`. */
export type NativeModuleInitData =
  | string
  | number
  | boolean
  | null
  | undefined
  | NativeModuleInitData[]
  | { [key: string]: NativeModuleInitData };

/** Per-module structured-cloneable initial data forwarded to background native module factories. */
export type NativeModulesInitData = Record<string, NativeModuleInitData>;

/** Handler registered by a background native module to receive host-dispatched events. */
export type NativeModuleEventHandler = (data: unknown) => void;

/** Context passed as the 3rd argument to a background native module factory. */
export interface NativeModuleContext {
  initData?: NativeModuleInitData;
  /** Set or clear the handler for events dispatched via `lynxView.sendNativeModuleEvent(moduleName, data)`. */
  setEventHandler: (handler: NativeModuleEventHandler | undefined) => void;
}

/** What a module of `mainThreadModules` has as its default export to be called as web-core's are: `lynx.module(name)` answers it to the main-thread script. */
export interface MainThreadModule {
  /** Invokes a method synchronously with the supplied arguments. */
  invoke(method: string, ...args: unknown[]): unknown;
}

export type NativeModulesCall = (
  name: string,
  data: any,
  moduleName: string,
) => Promise<any> | any;

export type NapiModulesMap = Record<string, string>;

export type NapiModulesCall = (
  name: string,
  data: any,
  moduleName: string,
  lynxView: LynxViewElement,
  dispatchNapiModules: (data: Cloneable) => void,
) =>
  | Promise<{ data: unknown; transfer?: Transferable[] } | undefined>
  | {
    data: unknown;
    transfer?: Transferable[];
  }
  | undefined
  | Promise<undefined>;

/**
 * How far views with the same `lynx-group-id` share a background worker.
 *
 * - `'document'`: between views in one document.
 * - `'page'`: also between the same-origin frames of one top-level page.
 */
export type LynxGroupScope = 'document' | 'page';

export interface I18nResourceTranslationOptions {
  locale: string;
  channel: string;
  fallback_url?: string;
  [key: string]: Cloneable;
}

export type InitI18nResources = Array<{
  options: I18nResourceTranslationOptions;
  resource: Record<string, unknown>;
}>;

/**
 * The scripts a card's text needs fallback fonts for at one weight, or the
 * emoji it needs a font for: what `LynxViewElement.fallbackFonts` is asked.
 * Not in web-core.
 */
export interface FallbackFontRequest {
  /** ISO 15924 codes (`Hani`, `Hira`, `Arab`, …), or `['Zsye']` alone for emoji. */
  scripts: readonly string[];
  /** For `Zsye`, the emoji characters missed since the last request; empty for other scripts. */
  characters: string;
  /** Increases with every load of a view in this document; the requests of one load share it. */
  load: number;
  /** The language the engine chooses fonts for; empty, since a view has none yet. */
  locale: string;
  /** `700` for text of weight 600 or more, `400` for the rest and for emoji. */
  weight: 400 | 700;
}

export interface BrowserConfig {
  pixelRatio?: number;
  pixelWidth?: number;
  pixelHeight?: number;
  [key: string]: any;
}
