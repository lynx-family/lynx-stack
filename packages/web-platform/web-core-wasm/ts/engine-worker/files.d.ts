// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The two files `scripts/build-programs.ts` puts into the program for the sample (`warm-up.ts`).

declare module '*.ttf' {
  const bytes: Uint8Array<ArrayBuffer>;
  export default bytes;
}

declare module '*.xml' {
  /** The sections of the `.web.bundle` the file was encoded as. */
  const bundle: import('../runtime/protocol.ts').BundleSections;
  export default bundle;
}
