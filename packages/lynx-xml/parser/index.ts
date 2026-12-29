// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

/**
 * @packageDocumentation
 *
 * A parser for the single file Lynx XML markup format.
 *
 * It runs without `DOMParser` so that it can execute inside a Web Worker.
 * The top-level document envelope is scanned directly; `<page>` subtrees are
 * tokenized with `htmlparser2` in XML mode and decoded with `entities/decode`.
 *
 * The grammar accepted here is intentionally small:
 *
 * ```xml
 * <!doctype lynx>
 * <lynx engine-version="4.2">
 * <style> ... </style>
 * <page> ... </page>
 * <script thread="main"> ... </script>
 * <script thread="background"> ... </script>
 * </lynx>
 * ```
 */

export { parseLynxXML, parseLynxXMLResources } from './parseLynxXML.js';
export type {
  LynxXMLAttribute,
  LynxXMLChildNode,
  LynxXMLElementNode,
  LynxXMLParseError,
  LynxXMLParseFailure,
  LynxXMLParseResult,
  LynxXMLParseSuccess,
  LynxXMLParseSuccessBase,
  LynxXMLResource,
  LynxXMLResourceDocument,
  LynxXMLResourceLocation,
  LynxXMLTextNode,
} from './parseLynxXML.js';
export { validateLynxXMLPage } from './validateLynxXMLPage.js';
export type { ValidateLynxXMLPageResult } from './validateLynxXMLPage.js';
