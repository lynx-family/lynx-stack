// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { useEffect, useState } from '@lynx-js/react';

import { initializeIslandBackground } from '../background.js';
import { requestIslandBundle } from '../bundle.js';
import type { IslandEntry } from '../entry.js';

export interface IslandResource {
  url: string;
  name: string;
  bundleName: string | undefined;
  backgroundReady: boolean;
  report: (message: string) => void;
}

function reportIslandError(message: string): void {
  'background only';
  lynx.reportError(message);
}

export function useIsland(
  url: string,
  name: string,
  report: (message: string) => void = reportIslandError,
  mode: IslandEntry['mode'] = 'async',
): IslandResource {
  const bundleName = requestIslandBundle(url, mode);
  const [result, setResult] = useState<{
    url: string;
    name: string;
    error?: string;
  }>();

  // Initialize the background entry on mount and whenever its URL or name changes.
  useEffect(() => {
    let active = true;
    void initializeIslandBackground(url, name, () => active).then(() => {
      if (active) {
        setResult({ url, name });
      }
    }, error => {
      if (active) {
        setResult({ url, name, error: String(error) });
      }
    });
    return () => {
      active = false;
    };
  }, [url, name]);

  const matchesEntry = result?.url === url && result.name === name;
  const error = matchesEntry ? result.error : undefined;
  // Report each failure once to the latest handler without restarting initialization.
  useEffect(() => {
    if (error !== undefined) {
      setResult(undefined);
      report(error);
    }
  }, [error, report]);

  return {
    url,
    name,
    bundleName,
    backgroundReady: matchesEntry && error === undefined,
    report,
  };
}
