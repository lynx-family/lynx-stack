/*
 * Copyright 2025 The Lynx Authors. All rights reserved.
 * Licensed under the Apache License Version 2.0 that can be found in the
 * LICENSE file in the root directory of this source tree.
 */

import type { MainThreadLynx } from '../types/MainThreadLynx.js';
import type { Cloneable, LynxContextEventTarget } from '../types/index.js';
import { LynxEngineContextImpl } from '../client/mainthread/LynxEngineContext.js';

export function createServerLynx(
  globalProps: Cloneable,
  customSections: Record<string, Cloneable>,
  engineContext = new LynxEngineContextImpl(),
): MainThreadLynx {
  const nativeContext = new LynxEngineContextImpl('NATIVECONTEXT');
  let pipelineIdInc = 0;
  return {
    // SSR has no host view from which to resolve main-thread modules.
    module: () => undefined,
    performance: {
      _generatePipelineOptions: () => ({
        pipelineID: `_pipeline_ssr_` + (pipelineIdInc++),
        needTimestamps: false,
      }),
      _onPipelineStart: () => {},
      _bindPipelineIdWithTimingFlag: () => {},
      _markTiming: () => {},
      profileStart: () => {},
      profileEnd: () => {},
      profileMark: () => {},
      profileFlowId: () => 0,
      isProfileRecording: () => false,
    },
    getJSContext() {
      // Return a basic mock for SSR
      return {} as any;
    },
    getCoreContext() {
      return {} as LynxContextEventTarget;
    },
    getDevtool() {
      // SSR renders once, so there are no CSS hot updates to apply.
      return {
        replaceStyleSheetByIdWithBase64: () => {},
      };
    },
    getEngine() {
      return engineContext.source;
    },
    getNative() {
      return nativeContext.source;
    },
    requestAnimationFrame(cb: () => void) {
      // Invoke immediately or ignore in SSR
      // Since it's often used for animations, we might just ignore or run once.
      // Running using setImmediate or setTimeout(0) is closest to behavior if we want async execution.
      // But for simple SSR generation effectively being synchronous, calling immediately might be dangerous if recursive.
      // Let's rely on standard timer mocks or just return a dummy id.
      const id = setTimeout(cb, 0);
      return id as unknown as number;
    },
    cancelAnimationFrame(handler: number) {
      clearTimeout(handler);
    },
    __globalProps: globalProps ?? {},
    getCustomSectionSync(key: string) {
      return customSections?.[key];
    },
    markPipelineTiming(_pipelineId: string, _timingKey: string) {
      // skip
    },
    SystemInfo: {
      platform: 'web-ssr',
    },
    setTimeout: setTimeout,
    clearTimeout: clearTimeout,
    setInterval: setInterval,
    clearInterval: clearInterval,
    fetchBundle(url: string) {
      // External bundle fetching is not supported during server-side rendering.
      return Promise.resolve({
        url,
        code: -1,
        errorMsg:
          'lynx.fetchBundle is not supported during server-side rendering',
      });
    },
    loadLazyBundle(_source: string) {
      return Promise.reject(
        new Error(
          'lynx.loadLazyBundle is not supported during server-side rendering',
        ),
      );
    },
    loadScript(_sectionPath: string, _options: { bundleName: string }) {
      throw new Error(
        'lynx.loadScript is not supported during server-side rendering',
      );
    },
  };
}
