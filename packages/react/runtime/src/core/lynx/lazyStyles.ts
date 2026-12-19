// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

// A bundle is evaluated once, but each document adopts its own styles.
// Capture the requesting lifetime before a background fetch yields.
export interface LazyPage {
  id: string;
  version: number;
}

interface LazyStyleHooks {
  request?: () => LazyPage | undefined;
  sync?: (source: string, sheet: StyleSheet) => boolean;
  adopt?: (page: LazyPage, source: string, sheet: StyleSheet) => void;
}

export const lazyStyleHooks: LazyStyleHooks = {};

export function installLazyStyleHooks(hooks: LazyStyleHooks): () => void {
  Object.assign(lazyStyleHooks, hooks);
  return () => {
    for (const key of Object.keys(hooks) as (keyof LazyStyleHooks)[]) {
      if (lazyStyleHooks[key] === hooks[key]) delete lazyStyleHooks[key];
    }
  };
}
