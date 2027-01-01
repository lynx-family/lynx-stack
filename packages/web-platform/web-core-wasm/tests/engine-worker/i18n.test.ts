// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Which i18n resource the main-thread realm finds
// (`ts/engine-realm/i18n.ts`), over a card host that records what it is told.

import { expect, test } from '@rstest/core';

import { createI18n } from '../../ts/engine-realm/i18n.ts';
import type {
  EngineToMain,
  I18nResourceOptions,
} from '../../ts/runtime/protocol.ts';

test('an updated translation is found before the one it replaces', () => {
  const posted: EngineToMain[] = [];
  const dispatched: unknown[] = [];
  const scope = {} as {
    _I18nResourceTranslation(options: I18nResourceOptions): unknown;
  };
  const { installI18n, updateI18nResources } = createI18n(scope, {
    background: () =>
      ({
        dispatchI18nResource: (resource: unknown) => {
          dispatched.push(resource);
        },
      }) as never,
    post: (message) => {
      posted.push(message);
    },
  });
  const en = { locale: 'en', channel: 'c' };
  const fr = { locale: 'fr', channel: 'c' };
  installI18n([
    { options: en, resource: 'old' },
    { options: fr, resource: 'kept' },
  ]);
  updateI18nResources([{ options: en, resource: 'new' }], en);
  expect(scope._I18nResourceTranslation(en)).toBe('new');
  expect(scope._I18nResourceTranslation(fr)).toBe('kept');
  expect(dispatched).toEqual(['new', 'new', 'kept']);
  expect(posted).toEqual([]);
});
