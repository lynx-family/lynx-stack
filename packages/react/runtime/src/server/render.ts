// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import type { VNode } from 'preact';
import {
  renderToString as preactRenderToString,
  renderToStringAsync as preactRenderToStringAsync,
} from 'preact-render-to-string';

import { serializeLynxXML } from '@lynx-js/lynx-xml/serializer';
import type { SerializeLynxXMLOptions } from '@lynx-js/lynx-xml/serializer';

import { ensureServerGlobals, runWithServerContext } from './context.js';
import { runWithLynxVNodeNormalization } from './normalize.js';
import type { ListRenderMode, RenderPassState } from './normalize.js';

export type { LynxXMLScriptResource, LynxXMLStyleResource } from '@lynx-js/lynx-xml/serializer';

/**
 * Options for `renderToString` and `renderToStringAsync`.
 *
 * @public
 */
export interface RenderToStringOptions {
  /**
   * Emit compiled main-thread handlers and refs for interaction before background hydration.
   * Captured data is visible to the client. Compile the same source with the JS worklet
   * transform on the server and the main-thread transform in the client bundle.
   * @defaultValue false
   * @example
   * ```ts
   * renderToLynxXML(node, { enableMainThread: true });
   * ```
   */
  enableMainThread?: boolean | undefined;
  /** Request-scoped `initData` exposed via `useInitData()` and `lynx.__initData`. */
  initData?: Record<string, unknown> | undefined;
  /** Request-scoped `globalProps` exposed via `lynx.__globalProps`. */
  globalProps?: Record<string, unknown> | undefined;
  /**
   * How `<list>` / `<x-list>` elements are handled during static `<page>` rendering.
   *
   * @defaultValue `'fallback-view'`
   */
  listMode?: ListRenderMode | undefined;
}

/**
 * Options for `renderToLynxXML` and `renderToLynxXMLAsync`.
 *
 * @public
 */
export interface RenderLynxXMLOptions extends RenderToStringOptions, Omit<SerializeLynxXMLOptions, 'page'> {
  /**
   * Optional JSON-serializable state injected into a `<script thread="background">`
   * block as `globalThis.__SSR_DATA__=...;` for client hydration.
   */
  ssrData?: Record<string, unknown> | undefined;
}

function renderPage<T>(
  vnode: ServerElement,
  options: RenderLynxXMLOptions,
  renderer: (node: VNode<any>) => T,
) {
  ensureServerGlobals();
  const state: RenderPassState = {
    authoredPageAttrs: { ...options.pageAttributes },
    mainThreadIds: options.enableMainThread ? new Map() : undefined,
    listMode: options.listMode ?? 'fallback-view',
  };
  const node = vnode as VNode<any>;
  const markup = runWithLynxVNodeNormalization(node, state, () =>
    runWithServerContext(
      { initData: options.initData ?? {}, globalProps: options.globalProps ?? {} },
      () => renderer(node),
    ));
  return { markup, pageAttributes: state.authoredPageAttrs };
}

function serializePage(
  page: string,
  pageAttributes: RenderPassState['authoredPageAttrs'],
  options: RenderLynxXMLOptions,
): string {
  const { ssrData, backgroundScripts = [] } = options;
  if (ssrData === undefined) return serializeLynxXML({ ...options, page, pageAttributes });

  // Keep a single inline script for hosts that accept only one background section.
  const data = `globalThis.__SSR_DATA__=${JSON.stringify(ssrData)};`;
  const scripts = backgroundScripts.length === 1 && typeof backgroundScripts[0] === 'string'
    ? [`${data}\n${backgroundScripts[0].trim()}`]
    : [data, ...backgroundScripts];
  return serializeLynxXML({ ...options, page, pageAttributes, backgroundScripts: scripts });
}

/**
 * A ReactLynx / Preact element accepted by the server rendering APIs.
 *
 * Compatible with both `@lynx-js/react/jsx-runtime` (`React.JSX.Element`)
 * and `preact` (`VNode`).
 *
 * @public
 */
export type ServerElement =
  | VNode<any>
  | { readonly type: any; readonly props: any; readonly key?: any };

/**
 * Synchronously render a ReactLynx / Preact VNode tree into Lynx XML element markup.
 *
 * @param vnode - Root element to render.
 * @param options - Optional server context and Lynx XML rendering options.
 * @returns Serialized Lynx XML element markup (without the outer `<lynx>` / `<page>` envelope).
 * @public
 */
export function renderToString(
  vnode: ServerElement,
  options: RenderToStringOptions = {},
): string {
  return renderPage(vnode, options, preactRenderToString).markup;
}

/**
 * Alias of {@link renderToString} for compatibility with `react-dom/server` and `preact/compat/server`.
 *
 * @public
 */
export const renderToStaticMarkup: typeof renderToString = renderToString;

/**
 * Asynchronously render a ReactLynx / Preact VNode tree into Lynx XML element markup,
 * awaiting any suspended `<Suspense>` boundaries.
 *
 * @param vnode - Root element to render.
 * @param options - Optional server context and Lynx XML rendering options.
 * @returns Promise resolving to serialized Lynx XML element markup.
 * @public
 */
export async function renderToStringAsync(
  vnode: ServerElement,
  options: RenderToStringOptions = {},
): Promise<string> {
  return await renderPage(vnode, options, preactRenderToStringAsync).markup;
}

/**
 * Synchronously render a ReactLynx / Preact VNode tree into a complete `.lynxml` document.
 *
 * @param vnode - Root element to render.
 * @param options - Document metadata, styles, scripts, and server context options.
 * @returns A complete `<!doctype lynx><lynx ...>...</lynx>` document string.
 * @public
 */
export function renderToLynxXML(
  vnode: ServerElement,
  options: RenderLynxXMLOptions = {},
): string {
  const { markup, pageAttributes } = renderPage(vnode, options, preactRenderToString);
  return serializePage(markup, pageAttributes, options);
}

/**
 * Asynchronously render a ReactLynx / Preact VNode tree into a complete `.lynxml` document,
 * awaiting any suspended `<Suspense>` boundaries.
 *
 * @param vnode - Root element to render.
 * @param options - Document metadata, styles, scripts, and server context options.
 * @returns Promise resolving to a complete `<!doctype lynx><lynx ...>...</lynx>` document string.
 * @public
 */
export async function renderToLynxXMLAsync(
  vnode: ServerElement,
  options: RenderLynxXMLOptions = {},
): Promise<string> {
  const { markup, pageAttributes } = renderPage(vnode, options, preactRenderToStringAsync);
  return serializePage(await markup, pageAttributes, options);
}
