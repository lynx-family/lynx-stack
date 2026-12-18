// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

// Inline scripts live in the same chunk maps as other cards. CSS stays raw
// only when it has to be interleaved with styles fetched by the view.
export type MarkupResource =
  | { kind: 'main' | 'background'; chunk: string }
  | { kind: 'style'; content: string }
  | { kind: 'main' | 'background' | 'style'; src: string; async: boolean };

export const MTS_CODE_WRAPPER_PREFIX =
  '//# allFunctionsCalledOnLoad\n(function(){ "use strict"; const navigator=void 0,postMessage=void 0; let window=void 0; ';
