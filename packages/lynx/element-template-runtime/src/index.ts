// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

/**
 * Element Template support for ReactLynx on hosts with Element PAPI.
 * @packageDocumentation
 */

import type { ElementPAPI } from './papi.js';
import { createRuntime } from './runtime.js';

/**
 * Install ReactLynx's Element Template operations before the main thread renders.
 *
 * @param templates - The elementTemplate JSON table or its JSON string. Prefix lazy bundle keys with the bundle URL and a colon.
 * @param target - Host with Element PAPI, defaulting to globalThis.
 * @example
 * ```ts
 * installElementTemplatePolyfill({ card: { kind: 'element', type: 'view' } });
 * ```
 * @public
 */
export function installElementTemplatePolyfill(
  templates: string | Readonly<Record<string, unknown>>,
  target: object = globalThis,
): void {
  if ('__CreateElementTemplate' in target) {
    throw new Error('Element Template is already installed');
  }
  const table = typeof templates === 'string'
    ? JSON.parse(templates) as Record<string, unknown>
    : templates;
  if (Object.prototype.toString.call(table) !== '[object Object]') {
    throw new Error('Expected an Element Template JSON table');
  }
  Object.assign(target, createRuntime(table, target as ElementPAPI));
}
