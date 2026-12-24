// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type * as PreactHooks from 'preact/hooks';

import {
  useDebugValue as mainThreadDebugValue,
  useReducer as mainThreadReducer,
  useRef as mainThreadRef,
} from '../core/hooks/mainThread.js';

export type { Dispatch, Reducer, StateUpdater } from 'preact/hooks';
export {
  useCallback,
  useContext,
  useEffect,
  useErrorBoundary,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from '../core/hooks/mainThread.js';

// Preserve the public Preact signatures for hooks with narrower internal types.
export const useDebugValue: typeof PreactHooks.useDebugValue = mainThreadDebugValue;
export const useReducer: typeof PreactHooks.useReducer = mainThreadReducer;
export const useRef: typeof PreactHooks.useRef = mainThreadRef;
