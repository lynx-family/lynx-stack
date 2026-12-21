// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { beforeEach, describe, expect, it } from 'vitest';

import { resetGlobalCommitContext } from '../../../../src/core/commit-context.js';
import {
  BackgroundElementTemplateInstance,
  BackgroundElementTemplateRoot,
  BUILTIN_RAW_TEXT_TEMPLATE_KEY,
  collectElementTemplateSubtreeHandleIds,
  pageElementTemplateRoot,
} from '../../../../src/element-template/background/instance.js';
import { backgroundElementTemplateInstanceManager } from '../../../../src/element-template/background/manager.js';

describe('ElementTemplate commit context', () => {
  beforeEach(() => {
    backgroundElementTemplateInstanceManager.clear();
    backgroundElementTemplateInstanceManager.nextId = 0;
    pageElementTemplateRoot.reset();
    resetGlobalCommitContext();
  });

  it('rotates the page document command stream when taking ops', () => {
    const node = new BackgroundElementTemplateInstance('view');
    const doc = node.ownerDocument;
    node.emitCreate();
    const queued = doc.patch;
    expect(queued.length).toBeGreaterThan(0);
    expect(pageElementTemplateRoot.patch).toBe(queued);

    expect(doc.takePatch()).toBe(queued);
    expect(doc.patch).toEqual([]);
    expect(doc.patch).not.toBe(queued);
    expect(queued.length).toBeGreaterThan(0);
  });

  it('constructs standalone BackgroundElementTemplateRoot instances with isolated ownerDocument and state', () => {
    const rootA = new BackgroundElementTemplateRoot();
    const rootB = new BackgroundElementTemplateRoot();

    const parentA = rootA.createElement('view');
    const listA = rootA.createElementNS(null, 'list');
    const textA = rootA.createTextNode('hello');
    const nodeB = rootB.createElement('view');

    expect(parentA.ownerDocument).toBe(rootA);
    expect(listA.ownerDocument).toBe(rootA);
    expect(textA.ownerDocument).toBe(rootA);
    expect(nodeB.ownerDocument).toBe(rootB);
    expect(Object.keys(parentA)).not.toContain('ownerDocument');

    rootA.hydrated = true;
    parentA.markMaterializedByHydration();
    listA.markMaterializedByHydration();
    parentA.appendChild(listA);
    parentA.removeChild(listA);

    expect(rootA.patch.length).toBeGreaterThan(0);
    expect(rootB.patch).toEqual([]);
    expect(pageElementTemplateRoot.patch).toEqual([]);
    expect([...rootA.removals]).toEqual([listA]);
    expect([...rootB.removals]).toEqual([]);
    expect(rootB.hydrated).toBe(false);

    rootA.reset();
    expect(rootA.hydrated).toBe(false);
    expect(rootA.patch).toEqual([]);
    expect(rootA.takeRemovals()).toEqual([]);
  });

  it('takes removed subtree roots from the current commit once', () => {
    const root = new BackgroundElementTemplateInstance('view');
    pageElementTemplateRoot.removals.add(root);

    expect(pageElementTemplateRoot.takeRemovals()).toEqual([root]);
    expect(pageElementTemplateRoot.takeRemovals()).toEqual([]);
  });

  it('clears root-scoped state when the document resets', () => {
    const root = new BackgroundElementTemplateInstance('view');
    pageElementTemplateRoot.hydrated = true;
    pageElementTemplateRoot.removals.add(root);

    pageElementTemplateRoot.reset();

    expect(pageElementTemplateRoot.hydrated).toBe(false);
    expect(pageElementTemplateRoot.patch).toEqual([]);
    expect([...pageElementTemplateRoot.removals]).toEqual([]);
  });

  it('deduplicates a removal batch in first-seen order and keeps dispatched batches independent', () => {
    const roots = Array.from({ length: 512 }, () => new BackgroundElementTemplateInstance('view'));
    for (const root of roots) {
      pageElementTemplateRoot.removals.add(root);
    }
    for (let i = roots.length - 1; i >= 0; i -= 1) {
      pageElementTemplateRoot.removals.add(roots[i]!);
    }
    const dispatched = pageElementTemplateRoot.takeRemovals();
    expect(dispatched).toEqual(roots);

    pageElementTemplateRoot.removals.add(roots[0]!);
    pageElementTemplateRoot.reset();
    expect(pageElementTemplateRoot.takeRemovals()).toEqual([]);
    expect(dispatched).toEqual(roots);

    pageElementTemplateRoot.removals.add(roots[1]!);
    expect(pageElementTemplateRoot.takeRemovals()).toEqual([roots[1]]);
  });

  it('collects only handles that are registered in the main-thread registry', () => {
    const root = new BackgroundElementTemplateInstance('root');
    const child = new BackgroundElementTemplateInstance('child');
    const rawText = new BackgroundElementTemplateInstance(BUILTIN_RAW_TEXT_TEMPLATE_KEY, ['text']);
    child.appendChild(rawText);
    root.appendChild(child);

    expect(collectElementTemplateSubtreeHandleIds(root)).toEqual([
      root.instanceId,
      child.instanceId,
      rawText.instanceId,
    ]);
  });
});
