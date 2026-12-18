// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  type MarkupResource,
  MTS_CODE_WRAPPER_PREFIX,
} from '../../common/markupResource.js';
import type { JSRealm } from '../../types/index.js';
import { templateManager } from './TemplateManager.js';

export async function runMarkupResources(
  resources: MarkupResource[],
  target: EventTarget,
  realm: JSRealm,
  chunks: Record<string, string>,
  signal: AbortSignal,
  runBackground: (source: string, async: boolean) => void,
): Promise<(Blob | string)[]> {
  const styles: Promise<Blob | string>[] = [];
  const report = (error: unknown) => {
    if (!signal.aborted) {
      console.error('[lynx-web] Failed to load Lynx XML resource', error);
    }
  };
  const runExternal = async (src: string) => {
    const code = await templateManager.fetchMarkupSource(target, src, signal);
    if (signal.aborted) return;
    const url = URL.createObjectURL(
      new Blob([
        MTS_CODE_WRAPPER_PREFIX,
        code,
        '\n})()\n//# sourceURL=',
        src,
        '\n',
      ], { type: 'text/javascript; charset=utf-8' }),
    );
    try {
      await realm.loadScript(url);
    } finally {
      URL.revokeObjectURL(url);
    }
  };

  // Discover resources in order. Only a default main script holds up
  // discovery. Styles can load concurrently but cascade in declaration order.
  for (const resource of resources) {
    if (signal.aborted) return [];
    if (resource.kind === 'style') {
      styles.push(
        'src' in resource
          ? templateManager.fetchMarkupSource(target, resource.src, signal)
            .catch(error => {
              report(error);
              return '';
            })
          : Promise.resolve(resource.content),
      );
    } else if (resource.kind === 'background') {
      if ('src' in resource) runBackground(resource.src, resource.async);
      else runBackground(resource.chunk, false);
    } else if ('src' in resource) {
      const task = runExternal(resource.src).catch(report);
      if (!resource.async) await task;
    } else {
      await realm.loadScript(chunks[resource.chunk]!).catch(report);
    }
  }
  return Promise.all(styles);
}
