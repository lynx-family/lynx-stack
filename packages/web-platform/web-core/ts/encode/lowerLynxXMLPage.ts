// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { LynxXMLElementNode } from '@lynx-js/lynx-xml/parser';
import { lowerLynxXMLPage as lowerPage } from '@lynx-js/lynx-xml/transform';
import type { LowerLynxXMLPageResult } from '@lynx-js/lynx-xml/transform';

import {
  cssIdAttribute,
  lynxDefaultDisplayLinearAttribute,
  lynxDefaultOverflowVisibleAttribute,
  lynxDisposedAttribute,
  lynxElementTemplateMarkerAttribute,
  lynxEnableCSSInheritanceAttribute,
  lynxEntryNameAttribute,
  lynxPartIdAttribute,
  lynxUniqueIdAttribute,
} from '../constants.js';

export type { LowerLynxXMLPageResult } from '@lynx-js/lynx-xml/transform';

// Host-owned internal attributes used by Web Core for element identity,
// scoping, disposal, list diffing, and template tracking. Letting declarative
// markup write them can break flushing, list wiring, or SSR page replacement.
const reservedElementAttributes = new Set([
  lynxUniqueIdAttribute.toLowerCase(),
  cssIdAttribute.toLowerCase(),
  lynxEntryNameAttribute.toLowerCase(),
  lynxDisposedAttribute.toLowerCase(),
  lynxElementTemplateMarkerAttribute.toLowerCase(),
  lynxPartIdAttribute.toLowerCase(),
  'update-list-info',
]);

const reservedPageAttributes = new Set([
  'part',
  lynxDefaultDisplayLinearAttribute.toLowerCase(),
  lynxEnableCSSInheritanceAttribute.toLowerCase(),
  lynxDefaultOverflowVisibleAttribute.toLowerCase(),
]);

function jsString(value: string): string {
  return JSON.stringify(value)
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function validateWebAttribute(
  name: string,
  isPage: boolean,
): string | undefined {
  const lowerName = name.toLowerCase();
  if (
    reservedElementAttributes.has(lowerName)
    || (isPage && reservedPageAttributes.has(lowerName))
  ) {
    return `attribute '${name}' is reserved by the Web runtime`;
  }
  return undefined;
}

/**
 * Lowers a parsed `<page>` element tree into the card's `root` main-thread
 * Element PAPI script.
 *
 * The generated script registers a `{ once: true, capture: true }`
 * `__RenderPage` listener on `lynx.getEngine()`, so tree construction runs in
 * the capture phase of the engine's render cycle — after `processData` and SSR
 * handover cleanup, and ahead of any `__RenderPage` listener (including capture
 * listeners) registered by `<script thread="main">`.
 *
 * @param page - The `<page>` tree returned by `parseLynxXML`.
 * @param nextChunkName - Optional name of a main-thread script chunk to load
 * synchronously via `__LoadLepusChunk` after registering the render listener.
 * Omit this argument to generate a standalone script.
 * @returns The generated script or a validation error with a source offset.
 */
export function lowerLynxXMLPage(
  page: LynxXMLElementNode,
  nextChunkName?: string,
): LowerLynxXMLPageResult {
  const result = lowerPage(page, validateWebAttribute);
  if (!result.success || nextChunkName === undefined) return result;
  const lines = [result.script];
  lines.push(
    `if (!__LoadLepusChunk(${jsString(nextChunkName)})) {`,
    `  throw new Error(${
      jsString(`Failed to load main-thread script chunk: ${nextChunkName}`)
    });`,
    '}',
  );
  return { success: true, script: lines.join('\n') };
}
