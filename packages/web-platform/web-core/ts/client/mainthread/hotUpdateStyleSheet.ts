/*
 * Copyright 2026 The Lynx Authors. All rights reserved.
 * Licensed under the Apache License Version 2.0 that can be found in the
 * LICENSE file in the root directory of this source tree.
 */

import type { StyleSheetResource } from '../../../binary/client/client.js';
import {
  MagicHeader0,
  MagicHeader1,
  TemplateSectionLabel,
} from '../../constants.js';
import { wasmInstance } from '../wasm.js';

/**
 * Returns the content of the first section labelled `label` in an encoded web
 * bundle, or `undefined` when the bundle has no such section.
 *
 * The layout is the one `decode.worker.ts` streams: the two magic header
 * words, a version word, then `[label, length, content]` sections, all little
 * endian.
 */
export function readBundleSection(
  bundle: Uint8Array,
  label: number,
): Uint8Array | undefined {
  const view = new DataView(
    bundle.buffer,
    bundle.byteOffset,
    bundle.byteLength,
  );
  if (
    bundle.byteLength < 12
    || view.getUint32(0, true) !== MagicHeader0
    || view.getUint32(4, true) !== MagicHeader1
  ) {
    throw new Error('Not an encoded web bundle');
  }
  const version = view.getUint32(8, true);
  if (version > 1) {
    throw new Error(`Unsupported version: ${version}`);
  }
  let offset = 12;
  while (offset + 8 <= bundle.byteLength) {
    const sectionLabel = view.getUint32(offset, true);
    const length = view.getUint32(offset + 4, true);
    offset += 8;
    if (offset + length > bundle.byteLength) {
      throw new Error(
        `Unexpected EOF reading section content. Expected ${length} bytes.`,
      );
    }
    if (sectionLabel === label) {
      return bundle.subarray(offset, offset + length);
    }
    offset += length;
  }
  return undefined;
}

/**
 * Whether an encoded web bundle is the bundle of a lazy bundle rather than of
 * a card: `isLazy` in its Configurations section, a JSON string in UTF-16.
 */
export function isLazyBundle(bundle: Uint8Array): boolean {
  const configurations = readBundleSection(
    bundle,
    TemplateSectionLabel.Configurations,
  );
  if (!configurations) {
    return false;
  }
  const config = JSON.parse(
    new TextDecoder('utf-16le').decode(configurations),
  ) as Record<string, string>;
  return config['isLazy'] === 'true';
}

/**
 * Decodes the StyleInfo of a base64 encoded web bundle into a style sheet, the
 * way the decode worker does for a template that is loaded. Returns
 * `undefined` when the bundle has no StyleInfo, or is not for this entry.
 *
 * Used for CSS hot updates: `@lynx-js/css-extract-webpack-plugin` encodes all
 * the CSS of a template into such a bundle.
 *
 * @param entryName - The lazy bundle url, whose selectors are scoped to it, or
 * `undefined` for the card.
 * @param isLazy - Whether the entry is a lazy bundle. On web the hot update
 * runtime does not know the entry of a chunk and sends every update for the
 * card, so the update of a lazy bundle is told apart by its own
 * configuration and left out.
 */
export function createStyleSheetResourceFromBundle(
  base64Bundle: string,
  entryName: string | undefined,
  isLazy: boolean,
  enableCSSSelector: boolean,
  transformVW: boolean,
  transformVH: boolean,
  transformREM: boolean,
  transformSP: boolean,
): StyleSheetResource | undefined {
  const bundle = Uint8Array.from(
    atob(base64Bundle),
    (char) => char.charCodeAt(0),
  );
  if (isLazyBundle(bundle) !== isLazy) {
    return undefined;
  }
  const styleInfo = readBundleSection(bundle, TemplateSectionLabel.StyleInfo);
  if (!styleInfo) {
    return undefined;
  }
  const styleSheet = wasmInstance.decode_style_sheet(
    styleInfo,
    entryName,
    enableCSSSelector,
    transformVW,
    transformVH,
    transformREM,
    transformSP,
  );
  return wasmInstance.StyleSheetResource.fromDecodedStyleSheet(
    styleSheet.styleContent,
    styleSheet.fontFaceContent,
    styleSheet.cssOgMap,
    document,
  );
}
