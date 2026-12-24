// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

/**
 * Server-side rendering entry point (`@lynx-js/react/server`) powered by
 * `preact-render-to-string`, producing `.lynxml` documents for Lynx engines
 * and Lynx for Web.
 *
 * @packageDocumentation
 */
export { runWithServerContext } from './context.js';
export type { ServerContext } from './context.js';
export type { ListRenderMode } from './normalize.js';
export {
  renderToLynxXML,
  renderToLynxXMLAsync,
  renderToStaticMarkup,
  renderToString,
  renderToStringAsync,
} from './render.js';
export type {
  LynxXMLScriptResource,
  LynxXMLStyleResource,
  RenderLynxXMLOptions,
  RenderToStringOptions,
  ServerElement,
} from './render.js';

// Compiler helpers for the JS-target worklet transform.
export { transformToWorklet } from './mainThread.js';
export { captureMainThreadObject } from '../core/capture-main-thread-object.js';
