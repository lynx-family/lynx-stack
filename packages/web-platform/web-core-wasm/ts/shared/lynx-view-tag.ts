// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The tag of the package's element, which every module that names the element
// reads from here. It is not `@lynx-js/web-core`'s `lynx-view`, so one page can
// load both.

export const lynxViewTag = 'lynx-view-exp' as const;
