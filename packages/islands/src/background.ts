// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { fetchIslandBundle } from './bundle.js';

const initialized = new Set<string>();

/**
 * Initialize the logical entry on the background thread and resolve with its bundle name.
 * Concurrent callers share the bundle fetch. Each entry runs once per resolved bundle.
 * A failed fetch or script evaluation can be retried.
 * @public
 */
export async function initializeIslandBackground(
  entry: string | undefined,
  name: string,
): Promise<string> {
  'background only';
  const bundleName = await new Promise<string>((resolve, reject) => {
    fetchIslandBundle(entry, { resolve, reject });
  });
  const key = JSON.stringify([bundleName, name]);
  if (!initialized.has(key)) {
    const host = lynx as typeof lynx & {
      getCustomSectionSync?(
        key: string,
        url: string,
      ): Record<string, string> | undefined;
    };
    const sections = host.getCustomSectionSync?.('__sectionMap', bundleName);
    const section =
      sections && Object.prototype.hasOwnProperty.call(sections, name)
        ? sections[name]!
        : name;
    lynx.loadScript(section, { bundleName });
    initialized.add(key);
  }
  return bundleName;
}
