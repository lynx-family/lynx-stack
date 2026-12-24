// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

/**
 * Server-side `@lynx-js/react` runtime using ReactLynx main-thread hooks.
 *
 * Re-exports standard Preact / `preact/compat` APIs and directly reuses
 * `@lynx-js/react`'s core Lynx API factories (`initData`, `globalProps`,
 * `MainThreadRef`, `MainThreadObject`) backed by request-scoped server globals.
 */
// Install minimal server globals (`lynx`, thread flags) before core modules evaluate.
import './init-globals.js';

import { Component, Fragment, createContext, createRef, h, hydrate, options, render, toChildArray } from 'preact';
import {
  Children,
  PureComponent,
  Suspense,
  cloneElement,
  createElement,
  createPortal,
  forwardRef,
  isValidElement,
  lazy,
  memo,
  startTransition,
  use,
  useDeferredValue,
  useTransition,
} from 'preact/compat';
import type { Consumer, FC, ReactNode } from 'react';

import {
  useCallback,
  useContext,
  useDebugValue,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from './hooks.js';
import type { GlobalProps } from '../core/globalProps.js';
import { factory, withInitDataInState } from '../core/initData.js';
import type { DataProcessorDefinition, DataProcessors, InitData, InitDataRaw } from '../core/lynx-data-processors.js';
import {
  MainThreadObjectHandle,
  createMainThreadObjectHandle,
  defineMainThreadObjectType,
} from '../core/main-thread-object.js';
import type { MainThreadObjectType, MainThreadObjectTypeDefinition } from '../core/main-thread-object.js';
import { MainThreadRef } from '../core/main-thread-ref.js';
import type { Lynx, Root } from '../lynx-api.js';

export * from './hooks.js';
export {
  Children,
  Component,
  Fragment,
  PureComponent,
  Suspense,
  cloneElement,
  createContext,
  createElement,
  createPortal,
  createRef,
  forwardRef,
  h,
  hydrate,
  isValidElement,
  lazy,
  memo,
  options,
  render,
  startTransition,
  toChildArray,
  use,
  useDeferredValue,
  useTransition,
};

/**
 * Server no-op for `useLynxGlobalEventListener`.
 *
 * @public
 */
export function useLynxGlobalEventListener<T extends (...args: any[]) => void>(
  _eventName: string,
  _listener: T,
): void {
  // No-op during server rendering.
}

const _InitData = /* @__PURE__ */ factory<InitData>(
  {
    createContext,
    useState,
    createElement,
    useLynxGlobalEventListener,
  },
  '__initData',
  'onDataChanged',
);

// @ts-expect-error make preact and react types work
export const InitDataProvider: FC<{ children?: ReactNode | undefined }> = /* @__PURE__ */ _InitData.Provider();
// @ts-expect-error make preact and react types work
export const InitDataConsumer: Consumer<InitData> = /* @__PURE__ */ _InitData.Consumer();
export const useInitData: () => InitData = /* @__PURE__ */ _InitData.use();
export const useInitDataChanged: (callback: (data: InitData) => void) => void = /* @__PURE__ */ _InitData
  .useChanged();

const _GlobalProps = /* @__PURE__ */ factory<GlobalProps>(
  {
    createContext,
    useState,
    createElement,
    useLynxGlobalEventListener,
  },
  '__globalProps',
  'onGlobalPropsChanged',
);

// @ts-expect-error make preact and react types work
export const GlobalPropsProvider: FC<{ children?: ReactNode | undefined }> = /* @__PURE__ */ _GlobalProps.Provider();
// @ts-expect-error make preact and react types work
export const GlobalPropsConsumer: Consumer<GlobalProps> = /* @__PURE__ */ _GlobalProps.Consumer();
export const useGlobalProps: () => GlobalProps = /* @__PURE__ */ _GlobalProps.use();
export const useGlobalPropsChanged: (callback: (data: GlobalProps) => void) => void = /* @__PURE__ */ _GlobalProps
  .useChanged();

// Keep these hooks on the same hook index as useState and the data providers,
// including when importing the server runtime without the lynx-server condition.
const useMainThreadRef: typeof import('../core/main-thread-ref.js').useMainThreadRef = <T>(initValue?: T) =>
  useMemo(() => new MainThreadRef(initValue), []);

const useMainThreadObject: typeof import('../core/main-thread-object.js').useMainThreadObject = (
  objectType,
  initialValue,
) => useMemo(() => createMainThreadObjectHandle(objectType, initialValue), []);

export {
  MainThreadObjectHandle,
  MainThreadRef,
  defineMainThreadObjectType,
  useMainThreadObject,
  useMainThreadRef,
  withInitDataInState,
};

export type {
  DataProcessorDefinition,
  DataProcessors,
  GlobalProps,
  InitData,
  InitDataRaw,
  Lynx,
  MainThreadObjectType,
  MainThreadObjectTypeDefinition,
  Root,
};

/**
 * Server no-op for `runOnMainThread`.
 *
 * @public
 */
export function runOnMainThread<Args extends unknown[], R>(
  _fn: (...args: Args) => R,
): (...args: Args) => Promise<Awaited<R> | undefined> {
  return async () => undefined;
}

/**
 * Server no-op for `runOnBackground`.
 *
 * @public
 */
export function runOnBackground<Args extends unknown[], R>(
  _fn: (...args: Args) => R,
): (...args: Args) => Promise<Awaited<R> | undefined> {
  return async () => undefined;
}

/**
 * Server no-op for `markFirstScreenSyncReady`.
 *
 * @public
 */
export function markFirstScreenSyncReady(): void {
  // No-op during server rendering.
}

/**
 * Server no-op for `root`.
 *
 * @public
 */
export const root: Root = {
  render(_jsx: ReactNode): void {
    // Server rendering is driven explicitly by `renderToLynxXML` / `renderToString`.
  },
  registerDataProcessors(_dataProcessorDefinition: DataProcessorDefinition): void {
    // No-op during server rendering.
  },
};

export interface ReactLynxServerRuntime {
  useState: typeof useState;
  useReducer: typeof useReducer;
  useEffect: typeof useEffect;
  useLayoutEffect: typeof useLayoutEffect;
  useRef: typeof useRef;
  useImperativeHandle: typeof useImperativeHandle;
  useMemo: typeof useMemo;
  useCallback: typeof useCallback;
  useContext: typeof useContext;
  useDebugValue: typeof useDebugValue;
  useSyncExternalStore: typeof useSyncExternalStore;
  useId: typeof useId;
  use: typeof use;
  startTransition: typeof startTransition;
  useTransition: typeof useTransition;
  useDeferredValue: typeof useDeferredValue;
  createContext: typeof createContext;
  createRef: typeof createRef;
  Fragment: typeof Fragment;
  isValidElement: typeof isValidElement;
  Children: typeof Children;
  Component: typeof Component;
  PureComponent: typeof PureComponent;
  memo: typeof memo;
  forwardRef: typeof forwardRef;
  Suspense: typeof Suspense;
  lazy: typeof lazy;
  createElement: typeof createElement;
  cloneElement: typeof cloneElement;
  createPortal: typeof createPortal;
  root: typeof root;
  InitDataProvider: typeof InitDataProvider;
  InitDataConsumer: typeof InitDataConsumer;
  useInitData: typeof useInitData;
  useInitDataChanged: typeof useInitDataChanged;
  withInitDataInState: typeof withInitDataInState;
  GlobalPropsProvider: typeof GlobalPropsProvider;
  GlobalPropsConsumer: typeof GlobalPropsConsumer;
  useGlobalProps: typeof useGlobalProps;
  useGlobalPropsChanged: typeof useGlobalPropsChanged;
  useMainThreadRef: typeof useMainThreadRef;
  MainThreadRef: typeof MainThreadRef;
  defineMainThreadObjectType: typeof defineMainThreadObjectType;
  useMainThreadObject: typeof useMainThreadObject;
  MainThreadObjectHandle: typeof MainThreadObjectHandle;
  runOnMainThread: typeof runOnMainThread;
  runOnBackground: typeof runOnBackground;
  useLynxGlobalEventListener: typeof useLynxGlobalEventListener;
  markFirstScreenSyncReady: typeof markFirstScreenSyncReady;
}

const defaultExport: ReactLynxServerRuntime = {
  useState,
  useReducer,
  useEffect,
  useLayoutEffect,
  useRef,
  useImperativeHandle,
  useMemo,
  useCallback,
  useContext,
  useDebugValue,
  useSyncExternalStore,
  useId,
  use,
  startTransition,
  useTransition,
  useDeferredValue,
  createContext,
  createRef,
  Fragment,
  isValidElement,
  Children,
  Component,
  PureComponent,
  memo,
  forwardRef,
  Suspense,
  lazy,
  createElement,
  cloneElement,
  createPortal,
  root,
  InitDataProvider,
  InitDataConsumer,
  useInitData,
  useInitDataChanged,
  withInitDataInState,
  GlobalPropsProvider,
  GlobalPropsConsumer,
  useGlobalProps,
  useGlobalPropsChanged,
  useMainThreadRef,
  MainThreadRef,
  defineMainThreadObjectType,
  useMainThreadObject,
  MainThreadObjectHandle,
  runOnMainThread,
  runOnBackground,
  useLynxGlobalEventListener,
  markFirstScreenSyncReady,
};

export default defaultExport;
