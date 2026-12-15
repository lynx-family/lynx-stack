// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

// The page renderer is the sole consumer of native render and reload inputs.
// An optional host can attach queued roots and release them around a page reload.
interface PageHost {
  rendered(): void;
  beforeReload(): () => void;
}

export let pageHost: PageHost | undefined;

export function registerPageHost(host: PageHost): () => void {
  pageHost = host;
  return () => {
    if (pageHost === host) pageHost = undefined;
  };
}
