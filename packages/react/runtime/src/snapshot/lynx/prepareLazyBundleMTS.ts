// Copyright 2025 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { SECTION_CSS, SECTION_MAIN_THREAD } from './lazyBundleConstants.js';
import { LifecycleConstant } from '../lifecycle/constant.js';

type ProcessEvalResult = (result: (schema: string) => unknown, schema: string) => unknown;
type BundleResponse = ReturnType<ReturnType<typeof lynx.fetchBundle>['wait']>;
type PrepareResult = { code: 0 } | { code: -1; errorMsg: string };

interface EvaluatedBundle {
  exports: unknown;
  bundleName: string;
  installedHandlers: WeakSet<ProcessEvalResult>;
  installingHandlers: WeakSet<ProcessEvalResult>;
  stylesAdopted: boolean;
}

const cache = new Map<string, EvaluatedBundle>();

function installBundle(bundle: EvaluatedBundle, url: string, host: string | undefined): void {
  const processEvalResult = host == null
    ? undefined
    : (
      globalThis as unknown as {
        processEvalResultByHost?: Record<string, ProcessEvalResult>;
      }
    ).processEvalResultByHost?.[host];
  // The evaluated chunk can be shared, but each host owns its module registry.
  // Use handler identity so a late or replaced registry can still install it.
  if (
    typeof processEvalResult === 'function'
    && !bundle.installedHandlers.has(processEvalResult)
    && !bundle.installingHandlers.has(processEvalResult)
  ) {
    bundle.installingHandlers.add(processEvalResult);
    try {
      processEvalResult(() => bundle.exports, url);
      bundle.installedHandlers.add(processEvalResult);
    } finally {
      bundle.installingHandlers.delete(processEvalResult);
    }
  }
  if (
    !bundle.stylesAdopted
    && typeof __LoadStyleSheet === 'function'
    && typeof __AdoptStyleSheet === 'function'
  ) {
    const styleSheet = __LoadStyleSheet(SECTION_CSS, bundle.bundleName);
    if (styleSheet !== null) __AdoptStyleSheet(styleSheet);
    bundle.stylesAdopted = true;
  }
}

function prepareResponse(response: BundleResponse, url: string, host: string | undefined): void {
  if (!response || response.code !== 0) {
    throw new Error(`Lazy bundle preparation failed, schema: ${url}`);
  }
  // Web may complete two pending fetches together. Reuse the first successful
  // evaluation while still installing into both requesting hosts.
  let bundle = cache.get(url);
  if (!bundle) {
    let evaluate: (entry: string) => unknown;
    try {
      evaluate = lynx.loadScript<typeof evaluate>(
        SECTION_MAIN_THREAD,
        { bundleName: response.url },
      );
    } catch {
      // A background-only bundle has no main-thread section.
      return;
    }
    if (typeof evaluate !== 'function') return;
    // Evaluation errors must remain retryable. Installation errors below
    // must retain the already evaluated artifact for the next host attempt.
    bundle = {
      exports: evaluate(url),
      bundleName: response.url,
      installedHandlers: new WeakSet(),
      installingHandlers: new WeakSet(),
      stylesAdopted: false,
    };
    cache.set(url, bundle);
  }
  installBundle(bundle, url, host);
}

function failedPreparation(error: unknown): PrepareResult {
  return { code: -1, errorMsg: error instanceof Error ? error.message : String(error) };
}

function prepareLazyBundleMTS(payload: { url: string; host?: string }): PrepareResult | PromiseLike<PrepareResult> {
  const { url, host } = payload;
  try {
    const cached = cache.get(url);
    if (cached) {
      installBundle(cached, url, host);
      return { code: 0 };
    }
    let completed: PrepareResult | undefined;
    let resolveResult: ((result: PrepareResult) => void) | undefined;
    const pending: unknown = lynx.fetchBundle(url, { isLazyBundle: true }).then(response => {
      try {
        prepareResponse(response, url, host);
        completed = { code: 0 };
      } catch (error) {
        completed = failedPreparation(error);
      }
      resolveResult?.(completed);
      return completed;
    });
    // Native's cached ResponseHandler calls back synchronously and returns
    // void. Web returns a Promise. Keep both contracts while acknowledging
    // only completed installation, including a cloneable failure result.
    if (completed) return completed;
    const promise = pending as PromiseLike<PrepareResult> | undefined;
    if (promise && typeof promise.then === 'function') {
      return promise.then(undefined, failedPreparation);
    }
    return new Promise(resolve => {
      resolveResult = resolve;
    });
  } catch (error) {
    return failedPreparation(error);
  }
}

/** @internal */
export function injectPrepareLazyBundleMTS(): void {
  Object.assign(globalThis, {
    [LifecycleConstant.prepareLazyBundleMTS]: prepareLazyBundleMTS,
  });
}
