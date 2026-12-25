// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

/**
 * @packageDocumentation
 *
 * Transform declarative Lynx XML pages into standalone documents or main-thread scripts.
 * All transforms run synchronously without executing the document's scripts.
 */

export {
  compileLynxXMLPage,
  type CompileLynxXMLPageOptions,
  type CompileLynxXMLPageResult,
} from './compileLynxXMLPage.js';
export {
  lowerLynxXMLPage,
  type LowerLynxXMLPageResult,
  lowerLynxXMLView,
} from './lowerLynxXMLPage.js';
export {
  type TransformLynxXMLResourcesOptions,
  groupLynxXMLResources,
  mergeLynxXMLScripts,
  transformLynxXMLResources,
} from './resources.js';
