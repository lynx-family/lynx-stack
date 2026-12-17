// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

declare module '*.md?raw' {
  const content: string;
  export default content;
}

declare module '@lynx-js/lynx-runtime/iife/bts?raw' {
  const content: string;
  export default content;
}

declare module '@lynx-js/lynx-runtime/iife/mts?raw' {
  const content: string;
  export default content;
}
