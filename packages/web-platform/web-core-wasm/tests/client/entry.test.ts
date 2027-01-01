// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The client entry with the package's own runtime where there is no `Worker`, as
// in a test runner of an application or while it is rendered on a server with a
// DOM: importing it defines the element and does nothing else.

import '../support/jsdom.ts';

import { expect, rstest, test } from '@rstest/core';

import { lynxViewTag } from '../../ts/shared/lynx-view-tag.ts';

test('the entry throws nothing and requests nothing without a Worker', async () => {
  const requests = rstest.fn();
  rstest.stubGlobal('fetch', requests);
  const unhandled: unknown[] = [];
  const note = (error: unknown): void => {
    unhandled.push(error);
  };
  process.on('unhandledRejection', note);
  expect(typeof Worker).toBe('undefined');

  await import('../../ts/client/index.ts');
  // What the entry imports without waiting for it.
  await import('../../ts/runtime/index.ts');
  await new Promise((resolve) => setTimeout(resolve));

  expect(customElements.get(lynxViewTag)).toBeDefined();
  expect(requests).not.toHaveBeenCalled();
  expect(unhandled).toEqual([]);
  process.off('unhandledRejection', note);
});
