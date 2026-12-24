// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
// eslint-disable-next-line n/no-unsupported-features/node-builtins -- Node 22+ is required by lynx-stack.
import { AsyncLocalStorage } from 'node:async_hooks';

import { Fragment, createElement, options, toChildArray } from 'preact';
import type { VNode } from 'preact';

import { collectMainThreadBindings } from './mainThread.js';
import { SSR_MTS_ATTRIBUTE } from '../shared/ssrMainThread.js';

/**
 * Policy for `<list>` / `<x-list>` during static `.lynxml` `<page>` rendering.
 *
 * @public
 */
export type ListRenderMode = 'fallback-view' | 'strict';

export interface RenderPassState {
  authoredPageAttrs: Record<string, string | boolean>;
  listMode: ListRenderMode;
  mainThreadIds: Map<number, number> | undefined;
}

const REQUIRED_VALUE_ATTRS = new Set(['id', 'class', 'classname', 'style']);
const EVENT_ATTR_RE = /^(?:[a-z-]+:)?(?:bind|catch|capture-bind|capture-catch|global-bind|on)[a-z]/i;
const WORKLET_OR_REF_RE = /^(?:main-thread:|.*:(?:ref|gesture)$)/i;

const UNITLESS_CSS = new Set([
  'animation-iteration-count',
  'border-image-outset',
  'border-image-slice',
  'border-image-width',
  'box-flex',
  'box-flex-group',
  'box-ordinal-group',
  'column-count',
  'fill-opacity',
  'flex',
  'flex-grow',
  'flex-negative',
  'flex-order',
  'flex-positive',
  'flex-shrink',
  'flood-opacity',
  'font-weight',
  'grid-column',
  'grid-row',
  'line-clamp',
  'line-height',
  'opacity',
  'order',
  'orphans',
  'stop-opacity',
  'stroke-dasharray',
  'stroke-dashoffset',
  'stroke-miterlimit',
  'stroke-opacity',
  'stroke-width',
  'tab-size',
  'widows',
  'z-index',
  'zoom',
]);

const RENDER_PASS_KEY = Symbol.for('@lynx-js/react:server-render-pass');
const VNODE_HOOK_INSTALLED_KEY = Symbol.for('@lynx-js/react:server-vnode-hook-installed');

function getRenderPassStorage(): AsyncLocalStorage<RenderPassState> {
  const g = globalThis as Record<symbol, unknown>;
  let storage = g[RENDER_PASS_KEY] as AsyncLocalStorage<RenderPassState> | undefined;
  if (!storage) {
    storage = new AsyncLocalStorage<RenderPassState>();
    g[RENDER_PASS_KEY] = storage;
  }
  return storage;
}

function isPreactSignal(value: unknown): value is { value: unknown; peek: () => unknown } {
  return (
    value !== null
    && typeof value === 'object'
    && typeof (value as { peek?: unknown }).peek === 'function'
    && 'value' in value
  );
}

/**
 * Format a camelCase style object to an inline CSS string matching Preact's
 * unitless CSS property rules.
 *
 * @internal
 */
export function formatStyleObject(style: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const [key, raw] of Object.entries(style)) {
    const val = isPreactSignal(raw) ? raw.value : raw;
    if ((typeof val !== 'string' && typeof val !== 'number') || val === '') {
      continue;
    }
    const prop = key.startsWith('--')
      ? key
      : key.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
    const formatted = typeof val === 'number' && !prop.startsWith('--') && !UNITLESS_CSS.has(prop)
      ? `${val}px`
      : String(val);
    parts.push(`${prop}:${formatted}`);
  }
  return parts.join(';');
}

function normalizeHostVNode(vnode: VNode<Record<string, unknown>>, state: RenderPassState): void {
  if (typeof vnode.type !== 'string') return;
  let tag = vnode.type;
  const props = vnode.props;
  delete props[SSR_MTS_ATTRIBUTE];
  if (state.mainThreadIds) collectMainThreadBindings(props, state.mainThreadIds);

  // 1. Lift authored `<page>` attributes to the single root `<page>` so nested
  //    `<page>` elements are never emitted.
  if (tag === 'page') {
    for (const [key, raw] of Object.entries(props)) {
      if (key === 'children' || key === 'key' || key === 'ref') continue;
      const value = isPreactSignal(raw) ? raw.value : raw;
      const attrName = key === 'className' ? 'class' : key;
      const lower = attrName.toLowerCase();
      if (
        value == null
        || value === false
        || typeof value === 'function'
        || EVENT_ATTR_RE.test(key)
        || WORKLET_OR_REF_RE.test(key)
      ) {
        continue;
      }
      if (lower === 'style' && typeof value === 'object') {
        const cssText = formatStyleObject(value as Record<string, unknown>);
        if (cssText) state.authoredPageAttrs['style'] = cssText;
        continue;
      }
      if (REQUIRED_VALUE_ATTRS.has(lower) && (value === '' || value === true)) {
        continue;
      }
      if (typeof value === 'string' || typeof value === 'number') {
        state.authoredPageAttrs[attrName] = String(value);
      } else if (value === true) {
        state.authoredPageAttrs[attrName] = true;
      }
    }
    vnode.type = Fragment as unknown as string;
    vnode.props = { children: props.children };
    return;
  }

  // 2. Downgrade `<list>` / `<x-list>` / `<list-item>` in fallback mode because
  //    static `<page>` markup in `@lynx-js/lynx-xml` rejects `<list>` & `<x-list>`.
  if (state.listMode === 'fallback-view' && (tag === 'list' || tag === 'x-list' || tag === 'list-item')) {
    const originalTag = tag;
    vnode.type = 'view';
    tag = 'view';
    props['data-ssr-tag'] = originalTag;
    delete props['update-list-info'];
    delete props['list-type'];
    delete props['span-count'];
    delete props['item-key'];
  }

  // The snapshot text transform folds static text into a host property.
  // Restore XML text content for the first paint before Web components upgrade.
  if (
    tag === 'text' && typeof props['text'] === 'string' && props.children == null
    && ('data-lynx-part' in props || 'data-lynx-snapshot' in props)
  ) {
    props.children = props['text'];
    delete props['text'];
  }

  // Mixed text such as <text>A{value}B</text> gets a SlotV2 wrapper.
  // LynXML only accepts literal text under <text>. BTS will adopt the wrapper
  // and replace these temporary text containers with raw-text children.
  if (tag === 'wrapper' && 'data-lynx-part' in props) {
    props.children = toChildArray(props.children).map(child =>
      typeof child === 'string' || typeof child === 'number' ? createElement('text', null, child) : child
    );
  }

  // 3. Normalize host attributes to satisfy `validateLynxXMLPage`.
  for (const key of Object.keys(props)) {
    if (key === 'children' || key === 'key') continue;
    const raw = props[key];
    const value = isPreactSignal(raw) ? raw.value : raw;
    const lower = key.toLowerCase();

    if (
      key === 'ref'
      || key === '__lynx_timing_flag'
      || WORKLET_OR_REF_RE.test(key)
      || EVENT_ATTR_RE.test(key)
      || typeof value === 'function'
    ) {
      delete props[key];
      continue;
    }

    // `preact-render-to-string` emits valueless attributes for `""`, which
    // `validateLynxXMLPage` rejects on `id`, `class`, `style`, and `<raw-text text>`.
    if (
      (REQUIRED_VALUE_ATTRS.has(lower) || (tag === 'raw-text' && lower === 'text'))
      && (value === '' || value === true || value == null || value === false)
    ) {
      delete props[key];
      continue;
    }

    if (lower !== 'style' && value !== null && typeof value === 'object') {
      delete props[key];
      continue;
    }

    if (lower === 'style' && value !== null && typeof value === 'object') {
      const serialized = formatStyleObject(value as Record<string, unknown>);
      if (serialized) {
        props[key] = serialized;
      } else {
        delete props[key];
      }
    }
  }
}

function ensureVNodeHook(): void {
  const g = globalThis as Record<symbol, unknown>;
  if (g[VNODE_HOOK_INSTALLED_KEY]) return;
  g[VNODE_HOOK_INSTALLED_KEY] = true;

  // eslint-disable-next-line @typescript-eslint/unbound-method
  const prevVNodeHook = options.vnode;
  options.vnode = (node: VNode<Record<string, unknown>>) => {
    prevVNodeHook?.(node);
    const state = getRenderPassStorage().getStore();
    if (state) {
      normalizeHostVNode(node, state);
    }
  };
}

function normalizeExistingVNodeTree(node: unknown, state: RenderPassState): void {
  if (node == null || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const child of node) {
      normalizeExistingVNodeTree(child, state);
    }
    return;
  }
  const vnode = node as VNode<Record<string, unknown>>;
  if ('type' in vnode && 'props' in vnode && vnode.props) {
    normalizeHostVNode(vnode, state);
    if ('children' in vnode.props) {
      normalizeExistingVNodeTree(vnode.props.children, state);
    }
  }
}

/**
 * Execute a server render pass with concurrency-safe Lynx XML VNode normalization.
 *
 * @internal
 */
export function runWithLynxVNodeNormalization<T>(
  vnode: VNode<any>,
  state: RenderPassState,
  fn: () => T,
): T {
  ensureVNodeHook();
  return getRenderPassStorage().run(state, () => {
    normalizeExistingVNodeTree(vnode, state);
    return fn();
  });
}
