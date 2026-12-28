// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The page's i18n resources in the main-thread realm: web-core's
// `I18nManager` (`I18n.ts` upstream), which lives beside the script there too.
// The resources come with `start`, so `_I18nResourceTranslation`, which answers
// in the call, finds them from the first line of the card; what
// `updateI18nResources` adds is found once its message has been handled.
//
// Each look-up and each update also hands the BTS the resource that matched,
// or `undefined`. A look-up that
// matches nothing answers `undefined` and asks the element for the resource
// with an `i18nResourceMissed` event.

import type { I18nResource, I18nResourceOptions } from '../runtime/protocol.ts';
import { context } from './host/context.ts';

let resources: I18nResource[] = [];

function keyOf(options: I18nResourceOptions): string {
  return `${options.locale}_${options.channel}_${String(options.fallback_url)}`;
}

function matching(
  among: I18nResource[],
  options: I18nResourceOptions,
): unknown {
  const key = keyOf(options);
  const resource = among.find((each) => keyOf(each.options) === key)?.resource;
  context.background?.dispatchI18nResource(resource);
  return resource;
}

/** Keeps the page's resources and defines the global the card calls. */
export function installI18n(initial: I18nResource[]): void {
  resources = initial;
  Object.assign(globalThis, {
    _I18nResourceTranslation(options: I18nResourceOptions): unknown {
      const resource = matching(resources, options);
      if (resource === undefined) {
        context.post({ type: 'i18nResourceMissed', options });
      }
      return resource;
    },
  });
}

/** `updateI18nResources` of the element: `options` is looked up in what was added. */
export function updateI18nResources(
  added: I18nResource[],
  options: I18nResourceOptions,
): void {
  resources = resources.concat(added);
  matching(added, options);
}
