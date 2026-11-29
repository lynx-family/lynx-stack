// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

const bundles = new Map<string, Promise<string>>();
const initialized = new Set<string>();

/**
 * Fetch an external resource and initialize its background entry for a host adapter.
 * Call on the background thread and pass the returned bundle identity to the main thread.
 * Concurrent calls share loading and failed loads can be retried.
 * @public
 */
export async function prepareIsland(
  entry: string,
  name: string,
): Promise<string> {
  'background only';
  let pending = bundles.get(entry);
  if (!pending) {
    pending = new Promise<string>((resolve, reject) => {
      lynx.fetchBundle(entry, {}).then(info => {
        if (info.code === 0 && info.url) {
          resolve(info.url);
        } else {
          reject(
            new Error(
              `Failed to fetch ${entry} (${info.code}): ${info.error_msg}`,
            ),
          );
        }
      });
    }).catch((error: unknown) => {
      bundles.delete(entry);
      throw error;
    });
    bundles.set(entry, pending);
  }
  const bundleName = await pending;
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
