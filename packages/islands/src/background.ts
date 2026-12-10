// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { fetchIslandBundle } from './bundle.js';
import { loadInlineIsland } from './inline.js';

/** A JSON value that can travel in an Island event. @public */
export type IslandEventValue =
  | string
  | number
  | boolean
  | null
  | readonly IslandEventValue[]
  | { readonly [key: string]: IslandEventValue };

/** A named notification from one Island instance. Producers must keep all event fields JSON-serializable. @public */
export interface IslandEvent {
  /** The business action reported by the producer. */
  readonly type: string;
}

const initializedBundles = new Map<string, Set<string>>();

/**
 * Initialize the logical entry on the background thread and resolve with its bundle name.
 * Concurrent callers share the bundle fetch. Each entry runs once per resolved bundle.
 * The runtime caches download failures by URL.
 * An undefined URL or `'default'` evaluates a resource registered with this runtime
 * without fetching.
 * @public
 */
export function initializeIslandBackground(
  url: string | undefined,
  name: string,
): Promise<string>;
/**
 * Initialize the background entry if the caller still needs it after the shared download.
 * @param isActive - Checked when the bundle is available, before evaluating the entry.
 * @returns The resolved bundle name, or `undefined` if the caller is inactive.
 * @public
 */
export function initializeIslandBackground(
  url: string | undefined,
  name: string,
  isActive: () => boolean,
): Promise<string | undefined>;
export async function initializeIslandBackground(
  url: string | undefined,
  name: string,
  isActive?: () => boolean,
): Promise<string | undefined> {
  'background only';
  const bundleName = await new Promise<string>((resolve, reject) => {
    fetchIslandBundle(url ?? 'default', { resolve, reject });
  });
  if (isActive && !isActive()) return undefined;
  if (bundleName === 'default') {
    loadInlineIsland(name);
    return bundleName;
  }

  let initialized = initializedBundles.get(bundleName);
  if (!initialized) {
    initialized = new Set();
    initializedBundles.set(bundleName, initialized);
  }
  if (!initialized.has(name)) {
    const host = lynx as typeof lynx & {
      getCustomSectionSync?(
        key: string,
        url: string,
      ): Record<string, string> | undefined;
    };
    // Web bundles keep their logical names. Web's sync getter reads the host page.
    const platform: string | undefined = typeof SystemInfo === 'undefined'
      ? undefined
      : SystemInfo.platform;
    const sections = platform === 'web'
      ? undefined
      : host.getCustomSectionSync?.('__sectionMap', bundleName);
    const section =
      sections && Object.prototype.hasOwnProperty.call(sections, name)
        ? sections[name]!
        : name;
    lynx.loadScript(section, { bundleName });
    initialized.add(name);
  }
  return bundleName;
}
