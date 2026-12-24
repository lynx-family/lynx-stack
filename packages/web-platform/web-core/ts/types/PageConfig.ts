// Copyright 2023 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
export interface PageConfig {
  enableCSSSelector: 'true' | 'false';
  enableRemoveCSSScope: 'true' | 'false';
  defaultDisplayLinear: 'true' | 'false';
  enableCSSInheritance?: 'true' | 'false';
  defaultOverflowVisible: 'true' | 'false';
  enableJSDataProcessor: 'true' | 'false';
  isLazy: 'true' | 'false';
  /** FetchBundle components render without a per-bundle CSS entry scope. */
  lazyBundleFetcher?: 'FetchBundle' | 'QueryComponent';
  appType?: string;
  cardType: string;
  /** Ordered Lynx XML scripts and styles, serialized by the markup encoder. */
  lynxXMLResources?: string;
  /**
   * Internal flag encoded by external bundle producers, with a runtime fallback
   * for older bundles loaded via `lynx.fetchBundle`. It tells the decode worker
   * to wrap the bundle's mts (`lepusCode`) chunks with a CommonJS
   * `module`/`exports` env.
   */
  isExternalBundle?: 'true' | 'false';
}
