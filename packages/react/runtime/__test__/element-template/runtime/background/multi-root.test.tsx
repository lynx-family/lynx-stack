// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { Component, createRef, process, render } from 'preact';
import type { ContainerNode } from 'preact';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { MainThreadRef } from '../../../../src/core/main-thread-ref.js';
import { getReloadVersion } from '../../../../src/core/reload-version.js';
import { installElementTemplateCommitHook } from '../../../../src/element-template/background/commit-hook.js';
import {
  BUILTIN_RAW_TEXT_TEMPLATE_KEY,
  pageElementTemplateRoot,
} from '../../../../src/element-template/background/instance.js';
import { backgroundElementTemplateInstanceManager as manager } from '../../../../src/element-template/background/manager.js';
import {
  createBackgroundElementTemplateRoot,
  destroyBackgroundElementTemplateRoot,
  hydrateBackgroundElementTemplateRoot,
} from '../../../../src/element-template/background/root.js';
import { ElementTemplateLifecycleConstant } from '../../../../src/element-template/protocol/lifecycle-constant.js';
import type { ElementTemplateUpdateEvent } from '../../../../src/element-template/protocol/update-event.js';
import { parseElementTemplateType } from '../../../../src/element-template/protocol/template-type.js';
import { parseElementTemplateUpdateEventPayload } from '../../../../src/element-template/protocol/update-event.js';
import { applyElementTemplateUpdateCommands } from '../../../../src/element-template/runtime/patch.js';
import { elementTemplateRegistry } from '../../../../src/element-template/runtime/template/registry.js';
import { ElementTemplateEnvManager } from '../../test-utils/debug/envManager.js';
import { registerBuiltinRawTextTemplate } from '../../test-utils/debug/registry.js';
import { serializeToJSX } from '../../test-utils/debug/serializer.js';

const env = new ElementTemplateEnvManager();
const roots = new Set<ReturnType<typeof createBackgroundElementTemplateRoot>>();

beforeEach(() => {
  env.resetEnv('background');
  installElementTemplateCommitHook();
  registerBuiltinRawTextTemplate();
});

afterEach(() => {
  env.switchToBackground();
  for (const container of roots) destroyBackgroundElementTemplateRoot(container);
  roots.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function createHost(dispatchPatch = vi.fn<(event: ElementTemplateUpdateEvent) => void>()) {
  const container = createBackgroundElementTemplateRoot({ dispatchPatch });
  roots.add(container);
  return { container, target: container as unknown as ContainerNode, dispatchPatch };
}

it('hydrates B and applies a setState insertion to B while A waits for its first screen', () => {
  const page = manager.get(0);
  env.switchToMainThread();
  const nativeA = __CreateTypedElementTemplate('view', {}, null, -1, null);
  const nativeB = __CreateTypedElementTemplate('view', {}, null, -2, null);
  elementTemplateRegistry.set(-1, nativeA);
  elementTemplateRegistry.set(-2, nativeB);
  env.switchToBackground();

  class Counter extends Component<object, { show: boolean }> {
    override state = { show: false };
    override render() {
      return this.state.show ? 'inserted' : null;
    }
  }
  const a = createHost();
  const b = createHost();
  const counter = createRef<Counter>();
  render('waiting', a.target);
  render(<Counter ref={counter} />, b.target);
  expect(hydrateBackgroundElementTemplateRoot(b.container, { uid: -2 })).toBe(true);
  expect(hydrateBackgroundElementTemplateRoot(b.container, { uid: -2 })).toBe(false);
  counter.current!.setState({ show: true });
  process();
  expect(b.dispatchPatch).toHaveBeenCalledTimes(2);
  expect(a.dispatchPatch).not.toHaveBeenCalled();
  expect(manager.get(0)).toBe(page);
  expect(pageElementTemplateRoot.hydrated).toBe(false);
  const version = getReloadVersion();
  env.switchToMainThread();
  for (const [index, [event]] of b.dispatchPatch.mock.calls.entries()) {
    const { ops, isHydration, isRootHydration } = parseElementTemplateUpdateEventPayload(event.data);
    expect(event.data.patchOptions.reloadVersion).toBe(version);
    expect(isHydration).toBeUndefined();
    expect(isRootHydration).toBe(index === 0 ? true : undefined);
    applyElementTemplateUpdateCommands(ops, isRootHydration);
  }
  expect(serializeToJSX(nativeB)).toContain('inserted');
  expect(serializeToJSX(nativeA)).not.toContain('inserted');
  env.switchToBackground();
  expect(hydrateBackgroundElementTemplateRoot(a.container, { uid: -1 })).toBe(true);
  expect(a.dispatchPatch).toHaveBeenCalledOnce();
  destroyBackgroundElementTemplateRoot(a.container);
  expect(manager.get(-1)).toBeUndefined();
  expect(manager.get(-2)).toBe(b.container);
  const removedId = b.container.firstChild!.instanceId;
  counter.current!.setState({ show: false });
  process();
  expect(b.dispatchPatch).toHaveBeenCalledTimes(3);
  expect(manager.get(removedId)).toBeDefined();
  destroyBackgroundElementTemplateRoot(b.container);
  expect(manager.get(removedId)).toBeUndefined();
  expect(manager.get(0)).toBe(page);
});

it('keeps pending page metadata and reentrant work out of the current dispatch', () => {
  const { container, target, dispatchPatch } = createHost();
  const page = pageElementTemplateRoot.commit;
  page.flushOptions.triggerDataUpdated = true;
  page.flowIds = [42];
  const own = container.ownerDocument.commit;
  hydrateBackgroundElementTemplateRoot(container, { uid: -2 });
  dispatchPatch.mockClear();
  dispatchPatch.mockImplementationOnce(() => {
    own.flushOptions.nativeUpdateDataOrder = 9;
    own.flowIds = [7];
  });
  own.flushOptions.nativeUpdateDataOrder = 8;
  own.flowIds = [6];
  render('first', target);
  render('second', target);
  const payloads = dispatchPatch.mock.calls.map(([event]) => parseElementTemplateUpdateEventPayload(event.data));
  expect(payloads).toMatchObject([
    { flushOptions: { nativeUpdateDataOrder: 8 }, flowIds: [6] },
    { flushOptions: { nativeUpdateDataOrder: 9 }, flowIds: [7] },
  ]);
  expect(own.flushOptions).toEqual({});
  expect(own.flowIds).toBeUndefined();
  expect(page.flushOptions).toEqual({ triggerDataUpdated: true });
  expect(page.flowIds).toEqual([42]);
});

it('releases only the hydrated root’s pending ref operations after dispatch', () => {
  const a = createHost();
  const b = createHost();
  const order: string[] = [];
  b.dispatchPatch.mockImplementation(() => order.push('dispatch'));
  const select = vi.fn((selector: string) => ({
    setNativeProps: () => ({ exec: () => order.push(selector) }),
  }));
  vi.stubGlobal('lynx', { ...lynx, createSelectorQuery: () => ({ select }) });
  const ref = (node: any) => node?.setNativeProps({ opacity: 1 }).exec();
  render(<view ref={ref} />, a.target);
  render(<view ref={ref} />, b.target);
  expect(order).toEqual([]);
  const child = b.container.firstChild!;
  hydrateBackgroundElementTemplateRoot(b.container, {
    uid: -2,
    childSlots: [[{ uid: -3, templateKey: parseElementTemplateType(child.type).templateKey, attributeSlots: [null] }]],
  });
  expect(order).toEqual(['dispatch', '[ref=-3-0]']);
  destroyBackgroundElementTemplateRoot(a.container);
  expect(hydrateBackgroundElementTemplateRoot(a.container, { uid: -1 })).toBe(false);
  expect(select).toHaveBeenCalledOnce();
});

it('initializes main-thread refs before dispatching the independent update', () => {
  const host = createHost();
  hydrateBackgroundElementTemplateRoot(host.container, { uid: -1 });
  host.dispatchPatch.mockClear();
  const dispatch = vi.spyOn(lynx.getCoreContext(), 'dispatchEvent');
  const ref = new MainThreadRef(null);
  render(<view main-thread:ref={ref} />, host.target);
  expect(dispatch).toHaveBeenCalledWith({
    type: ElementTemplateLifecycleConstant.updateMTRefInitValue,
    data: JSON.stringify([[ref.toJSON()._wvid, null]]),
  });
  expect(dispatch).toHaveBeenCalledBefore(host.dispatchPatch);
});

it('does not release ref operations if dispatch destroys the root', () => {
  const host = createHost();
  host.dispatchPatch.mockImplementation(() => destroyBackgroundElementTemplateRoot(host.container));
  expect(hydrateBackgroundElementTemplateRoot(host.container, { uid: -1 })).toBe(false);
  expect(host.container.ownerDocument.refs.ready).toBe(false);
});

it('discards an invalid first screen without losing a sibling’s registered handle', () => {
  const a = createHost();
  const b = createHost();
  hydrateBackgroundElementTemplateRoot(a.container, { uid: -1 });
  render('hello', b.target);
  const report = vi.spyOn(lynx, 'reportError').mockImplementation(() => {});
  expect(hydrateBackgroundElementTemplateRoot(b.container, {
    uid: -2,
    childSlots: [[{ uid: -1, templateKey: BUILTIN_RAW_TEXT_TEMPLATE_KEY, attributeSlots: ['hello'] }]],
  })).toBe(false);
  expect(report).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('already bound') }));
  report.mockClear();
  expect(b.dispatchPatch).not.toHaveBeenCalled();
  expect(manager.get(-1)).toBe(a.container);
  destroyBackgroundElementTemplateRoot(b.container);
  expect(manager.get(-2)).toBeUndefined();
});

it('propagates a dispatch failure without flushing delayed ref work', () => {
  const host = createHost(vi.fn(() => {
    throw new Error('send failed');
  }));
  const pending = vi.fn();
  host.container.ownerDocument.refs.delayedUiOps.push(pending);
  expect(() => hydrateBackgroundElementTemplateRoot(host.container, { uid: -4 })).toThrow('send failed');
  expect(pending).not.toHaveBeenCalled();
  destroyBackgroundElementTemplateRoot(host.container);
  expect(manager.get(-4)).toBeUndefined();
  expect(host.container.ownerDocument.refs.delayedUiOps).toEqual([]);
});
