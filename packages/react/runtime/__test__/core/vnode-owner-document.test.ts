// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { Fragment } from 'preact';
import type { VNode } from 'preact';
import { expect, it } from 'vitest';

import { getVNodeOwnerDocument } from '../../src/core/vnode-owner-document.js';
import { COMPONENT, DOM, PARENT, PARENT_DOM } from '../../src/shared/render-constants.js';

it('uses the host node for elements and the container for components', () => {
  const host = { ownerDocument: {} };
  const container = { ownerDocument: {} };
  const element = { type: 'view', [DOM]: host };
  const component = { type: Fragment, [DOM]: host, [COMPONENT]: { [PARENT_DOM]: container } };
  expect(getVNodeOwnerDocument(element as unknown as VNode)).toBe(host.ownerDocument);
  expect(getVNodeOwnerDocument(component as unknown as VNode)).toBe(container.ownerDocument);
});

it('walks up to the nearest container when a component is detached', () => {
  const container = { ownerDocument: {} };
  const parent = { type: Fragment, [COMPONENT]: { [PARENT_DOM]: container } };
  const detached = {
    type: Fragment,
    [COMPONENT]: { [PARENT_DOM]: null },
    [PARENT]: { type: 'view', [PARENT]: parent },
  };
  expect(getVNodeOwnerDocument(detached as unknown as VNode)).toBe(container.ownerDocument);
});

it('does not treat an unmounted component or a missing host node as Suspense detach', () => {
  const parent = { type: Fragment, [COMPONENT]: { [PARENT_DOM]: { ownerDocument: {} } } };
  const unmounted = { type: Fragment, [COMPONENT]: {}, [PARENT]: parent };
  const element = { type: 'view', [DOM]: null, [PARENT]: parent };
  for (const vnode of [unmounted, element]) {
    expect(() => getVNodeOwnerDocument(vnode as unknown as VNode)).toThrow('Cannot resolve ownerDocument for VNode');
  }
});

it('rejects a detached component without an ancestor or a DOM without a document', () => {
  const detached = { type: Fragment, [COMPONENT]: { [PARENT_DOM]: null } };
  const element = { type: 'view', [DOM]: {} };
  for (const vnode of [detached, element]) {
    expect(() => getVNodeOwnerDocument(vnode as unknown as VNode)).toThrow('Cannot resolve ownerDocument for VNode');
  }
});
