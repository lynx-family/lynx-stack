// Copyright 2023 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type {
  NativeApp,
  BTSChunkEntry,
  BundleInitReturnObj,
} from '../../../types/index.js';
import { getExecutionSourceURL } from '../../executionSourceURL.js';

/**
 * @param fetchResource fetches a script for `loadScriptAsync`; the background
 * thread passes one that fires the view's `fetch` event first.
 */
export function createChunkLoading(
  entryTemplateUrl: string,
  cardType: string,
  fetchResource: (url: string) => Promise<Response> = (url) => fetch(url),
): {
  readScript: NativeApp['readScript'];
  loadScript: NativeApp['loadScript'];
  loadScriptAsync: NativeApp['loadScriptAsync'];
  registerBundle: (
    url: string,
    scripts: Record<string, string>,
    isExternalBundle?: boolean,
    sourceURL?: string,
  ) => void;
} {
  const templateCache = new Map<string, {
    scripts: Record<string, string>;
    isExternalBundle: boolean;
    sourceURL: string;
  }>();
  const resolveTemplateURL = (templateURL?: string) =>
    !templateURL || templateURL === '__Card__'
      ? entryTemplateUrl
      : templateURL;
  const resolveExecutionSourceURL = (
    sourceURL: string,
    templateURL?: string,
  ) => {
    const resolvedTemplateURL = resolveTemplateURL(templateURL);
    const bundle = templateCache.get(resolvedTemplateURL);
    if (bundle?.isExternalBundle) {
      return bundle.sourceURL;
    }
    return bundle?.scripts[`/${sourceURL}`]
      ? getExecutionSourceURL(bundle.sourceURL, sourceURL)
      : sourceURL;
  };
  const readScript: NativeApp['readScript'] = (
    sourceURL,
    templateUrl,
  ) => {
    const resolvedTemplateURL = resolveTemplateURL(templateUrl);
    const finalSourceURL = templateCache.get(resolvedTemplateURL)
      ?.scripts[`/${sourceURL}`] ?? sourceURL;
    const xhr = new XMLHttpRequest();
    xhr.open('GET', finalSourceURL, false);
    xhr.send(null);
    if (xhr.status === 200) {
      return xhr.responseText;
    }
    throw new Error(`Failed to load ${sourceURL}, status: ${xhr.status}`);
  };

  const readScriptAsync: (
    sourceURL: string,
    templateUrl: string,
  ) => Promise<string> = async (sourceURL, templateUrl) => {
    const resolvedTemplateURL = resolveTemplateURL(templateUrl);
    const finalSourceURL = templateCache.get(resolvedTemplateURL)
      ?.scripts[`/${sourceURL}`] ?? sourceURL;
    const response = await fetchResource(finalSourceURL);
    if (!response.ok) {
      throw new Error(
        `Failed to load ${sourceURL}, status: ${response.status}`,
      );
    }
    return response.text();
  };
  const createBundleInitReturnObj = (
    jsContent: string,
    executionSourceURL: string,
  ): BundleInitReturnObj => {
    const paramNames: string[] = [
      'postMessage',
      'module',
      'exports',
      'lynxCoreInject',
      ...(cardType !== 'react' ? ['Card'] : []),
      'setTimeout',
      'setInterval',
      'clearInterval',
      'clearTimeout',
      'NativeModules',
      'console',
      ...(cardType !== 'react' ? ['Component'] : []),
      'ReactLynx',
      'nativeAppId',
      'Behavior',
      'LynxJSBI',
      'lynx',
      // BOM API
      'window',
      'document',
      'frames',
      'location',
      'navigator',
      'localStorage',
      'history',
      'Caches',
      'screen',
      'alert',
      'confirm',
      'prompt',
      // 'fetch',
      // 'XMLHttpRequest',
      'webkit',
      'Reporter',
      'print',
      'global',
      // Lynx API
      'requestAnimationFrame',
      'cancelAnimationFrame',
      '__lynxExecutionURL',
    ];
    const foo = new Function(
      ...paramNames,
      jsContent,
    ) as BTSChunkEntry;
    return {
      init(lynxCoreInject) {
        const module = { exports: {} };
        const tt = lynxCoreInject.tt as any;
        const args: unknown[] = [
          undefined,
          module,
          module.exports,
          lynxCoreInject,
          ...(cardType !== 'react' ? [tt.Card.bind(tt)] : []),
          tt.setTimeout,
          tt.setInterval,
          tt.clearInterval,
          tt.clearTimeout,
          tt.NativeModules,
          tt.NativeModules?.LynxConsoleModule
            ?? tt.sharedConsole
            ?? globalThis.console,
          ...(cardType !== 'react' ? [tt.Component.bind(tt)] : []),
          tt.ReactLynx,
          tt.nativeAppId,
          tt.Behavior,
          tt.LynxJSBI,
          tt.lynx,
          // BOM API
          tt.window,
          tt.document,
          tt.frames,
          tt.location,
          tt.navigator,
          tt.localStorage,
          tt.history,
          tt.Caches,
          tt.screen,
          tt.alert,
          tt.confirm,
          tt.prompt,
          // tt.fetch,
          // tt.XMLHttpRequest,
          tt.webkit,
          tt.Reporter,
          tt.print,
          tt.global,
          tt.requestAnimationFrame,
          tt.cancelAnimationFrame,
          executionSourceURL,
        ];
        (foo as Function).apply(undefined, args);
        return module.exports;
      },
    };
  };
  return {
    readScript,
    loadScript: (sourceURL, templateUrl) => {
      const jsContent = readScript(sourceURL, templateUrl);
      return createBundleInitReturnObj(
        jsContent,
        resolveExecutionSourceURL(sourceURL, templateUrl),
      );
    },
    loadScriptAsync: (sourceURL, callback, templateUrl: string) => {
      const executionSourceURL = resolveExecutionSourceURL(
        sourceURL,
        templateUrl,
      );
      void readScriptAsync(sourceURL, templateUrl)
        .then((jsContent) =>
          createBundleInitReturnObj(
            jsContent,
            executionSourceURL,
          )
        )
        .then(
          bundle => callback(null, bundle),
          error =>
            callback(error instanceof Error ? error.message : String(error)),
        );
    },
    registerBundle: (
      url,
      scripts,
      isExternalBundle = false,
      sourceURL = url,
    ) => {
      // Keep the logical bundle key and CSS scope, but execute beside the
      // page-resolved fetch URL rather than the Worker's own location.
      templateCache.set(url, { scripts, isExternalBundle, sourceURL });
    },
  };
}
