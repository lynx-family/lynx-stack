// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { useCallback, useEffect, useState } from '@lynx-js/react';

import { initializeIslandBackground } from '../background.js';
import { requestIslandBundle } from '../bundle.js';

export interface IslandResource {
  entry: string;
  name: string;
  bundleName: string | undefined;
  backgroundReady: boolean;
  report: (message: string) => void;
}

export function useIsland(
  entry: string,
  name: string,
  onError?: (message: string) => void,
): IslandResource {
  const bundleName = requestIslandBundle(entry);
  const [initialized, setInitialized] = useState<
    { entry: string; name: string }
  >();

  const report = useCallback((message: string) => {
    'background only';
    if (onError) onError(message);
    else lynx.reportError(message);
  }, [onError]);

  useEffect(() => {
    let active = true;
    void initializeIslandBackground(entry, name).then(
      () => {
        if (active) setInitialized({ entry, name });
      },
      error => {
        if (active) report(String(error));
      },
    );
    return () => {
      active = false;
    };
  }, [entry, name, report]);

  return {
    entry,
    name,
    bundleName,
    backgroundReady: initialized?.entry === entry && initialized.name === name,
    report,
  };
}
