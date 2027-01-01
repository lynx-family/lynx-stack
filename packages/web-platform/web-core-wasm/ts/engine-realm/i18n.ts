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
// Each look-up and each update also hands the BTS the resource that matched. A
// look-up that matches nothing answers `undefined` and asks the element for the
// resource with an `i18nResourceMissed` event.

import type { I18nResource, I18nResourceOptions } from '../runtime/protocol.js';
import type { CardHost } from './card-host.js';

function keyOf(options: I18nResourceOptions): string {
  return `${options.locale}_${options.channel}_${String(options.fallback_url)}`;
}

export interface I18n {
  /** Keeps the page's resources and defines the global the card calls. */
  installI18n(initial: I18nResource[]): void;
  /** `updateI18nResources` of the element: `options` is looked up in what was added. */
  updateI18nResources(
    added: I18nResource[],
    options: I18nResourceOptions,
  ): void;
}

/** Makes the i18n resources of one card, whose global is defined on `scope`. */
export function createI18n(
  scope: object,
  cardHost: Pick<CardHost, 'background' | 'post'>,
): I18n {
  let resources: I18nResource[] = [];

  function matching(
    among: I18nResource[],
    options: I18nResourceOptions,
  ): I18nResource | undefined {
    const key = keyOf(options);
    const found = among.find((each) => keyOf(each.options) === key);
    if (found !== undefined) {
      cardHost.background().dispatchI18nResource(found.resource);
    }
    return found;
  }

  function installI18n(initial: I18nResource[]): void {
    resources = initial;
    Object.assign(scope, {
      _I18nResourceTranslation(options: I18nResourceOptions): unknown {
        const found = matching(resources, options);
        if (found === undefined) {
          cardHost.post({ type: 'i18nResourceMissed', options });
        }
        return found?.resource;
      },
    });
  }

  function updateI18nResources(
    added: I18nResource[],
    options: I18nResourceOptions,
  ): void {
    resources = added.concat(resources);
    matching(added, options);
  }

  return { installI18n, updateI18nResources };
}
