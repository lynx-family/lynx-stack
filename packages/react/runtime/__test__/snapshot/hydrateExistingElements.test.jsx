// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { render } from 'preact';
import { useState } from 'preact/hooks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { __root } from '../../src/root';
import { DynamicPartType } from '../../src/snapshot/snapshot/dynamicPartType';
import { createSnapshot, snapshotManager } from '../../src/snapshot/snapshot/definition';
import { SnapshotInstance } from '../../src/snapshot/snapshot/snapshot';
import { removeCommitHookForTesting, replaceCommitHook } from '../../src/snapshot/lifecycle/patch/commit';
import {
  applyHydrationPatchIntoMemory,
  hydrateSnapshotTreeWithExistingPage,
  isPendingBtsElementHydration,
} from '../../src/snapshot/lifecycle/patch/hydrateExistingElements';
import { SnapshotOperation } from '../../src/snapshot/lifecycle/patch/snapshotPatch';
import { globalEnvManager } from './utils/envManager';
import { elementTree, parentMap } from './utils/nativeMethod';

function buildEl(tag, attrs = {}, children = []) {
  const el = tag === 'raw-text'
    ? __CreateRawText(attrs.text ?? '')
    : __CreateElement(tag, 0);
  for (const [k, v] of Object.entries(attrs)) {
    if (tag === 'raw-text' && k === 'text') continue;
    if (k === 'class') {
      __SetClasses(el, v);
    } else if (k === 'id') {
      __SetID(el, v);
    } else {
      __SetAttribute(el, k, v);
    }
  }
  for (const child of children) {
    __AppendElement(el, child);
  }
  return el;
}

const templateParts = new WeakMap();

function markSnapshot(root, type, ...parts) {
  root.props['data-lynx-snapshot'] = type;
  templateParts.set(root, Object.fromEntries(parts.map((part, index) => [index + 1, part])));
}

function runBtsToMtsHydration(existingPage, Component, markParts) {
  globalEnvManager.switchToMainThread();
  vi.stubGlobal('__GetPageElement', () => existingPage);
  globalThis.__LYNX_SSR_HYDRATE__ = true;

  // MTS receives empty __jsx (as with <background-only><App /></background-only>)
  __root.__jsx = null;
  renderPage({});
  expect(isPendingBtsElementHydration()).toBe(true);

  const firstScreenCall = globalThis.__OnLifecycleEvent.mock.calls[0];
  expect(firstScreenCall).toBeDefined();

  // BTS renders the full component tree and diffs against the empty MTS root.
  globalEnvManager.switchToBackground();
  render(<Component />, __root);
  markParts?.(__root.childNodes[0]);
  lynx.getApp().OnLifecycleEvent(...firstScreenCall);

  const rLynxCall = lynx.getNativeApp().callLepusMethod.mock.calls.find(
    ([method]) => method === 'rLynxChange',
  );
  expect(rLynxCall).toBeDefined();

  // MTS applies the hydration patch in-place onto existingPage.
  globalEnvManager.switchToMainThread();
  globalThis.rLynxChange(rLynxCall[1]);
  expect(isPendingBtsElementHydration()).toBe(false);
}

beforeEach(() => {
  globalEnvManager.resetEnv();
  replaceCommitHook();
  elementTree.clear();
  vi.stubGlobal('__GetTemplateParts', vi.fn(root => templateParts.get(root)));
  vi.stubGlobal('__NextElement', (el) => {
    const parent = parentMap.get(el);
    if (!parent) return undefined;
    const idx = parent.children.indexOf(el);
    return idx >= 0 ? parent.children[idx + 1] : undefined;
  });
});

afterEach(() => {
  removeCommitHookForTesting();
  delete globalThis.__LYNX_SSR_HYDRATE__;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  elementTree.clear();
});

describe('BTS -> MTS snapshot hydration onto existing .lynxml element tree', () => {
  it('reuses exact DOM nodes in-place, attaches events, and applies subsequent setState updates', async () => {
    globalEnvManager.switchToMainThread();
    const rawCount = buildEl('raw-text', { text: 'Count: 5' });
    const countText = buildEl('text', { id: 'counter' }, [rawCount]);
    const btnText = buildEl('text', {}, [buildEl('raw-text', { text: '+1' })]);
    const btn = buildEl('view', { id: 'btn' }, [btnText]);
    const shell = buildEl('view', { class: 'shell' }, [countText, btn]);
    const page = buildEl('page', { id: 'ssr-page', class: 'ssr-page' }, [shell]);

    let triggerIncrement;
    function App() {
      const [count, setCount] = useState(5);
      triggerIncrement = () => setCount((c) => c + 1);
      return (
        <view className='shell'>
          <text id='counter'>{`Count: ${count}`}</text>
          <view id='btn' bindtap={() => setCount((c) => c + 1)}>
            <text>+1</text>
          </view>
        </view>
      );
    }

    runBtsToMtsHydration(page, App, si => markSnapshot(shell, si.type, countText, btn, btnText, btnText.children[0]));

    // Every single SSR element instance is preserved in-place (`===`).
    expect(page.children[0]).toBe(shell);
    expect(shell.children[0]).toBe(countText);
    expect(countText.children[0]).toBe(rawCount);
    expect(shell.children[1]).toBe(btn);
    expect(btn.children[0]).toBe(btnText);

    // Event handler is bound directly to the reused button element.
    const tapHandlerId = btn.props.event?.['bindEvent:tap'];
    expect(typeof tapHandlerId).toBe('string');

    // Triggering the event in BTS updates the exact same <raw-text> node in-place.
    globalEnvManager.switchToBackground();
    lynx.getNativeApp().callLepusMethod.mockClear();
    lynx.getApp().publishEvent(tapHandlerId, {});
    triggerIncrement();
    await new Promise((resolve) => setTimeout(resolve, 0));

    const updateCalls = lynx.getNativeApp().callLepusMethod.mock.calls.filter(
      ([method]) => method === 'rLynxChange',
    );
    expect(updateCalls.length).toBeGreaterThan(0);

    globalEnvManager.switchToMainThread();
    for (const [, payload] of updateCalls) {
      globalThis.rLynxChange(payload);
    }

    expect(countText.children[0]).toBe(rawCount);
    expect(rawCount.props.text).toBe('Count: 7');
  });

  it('reconciles text drift and dynamic child count additions/removals while reusing matching nodes', () => {
    globalEnvManager.switchToMainThread();
    const rawTitle = buildEl('raw-text', { text: 'Stale SSR Title' });
    const titleEl = buildEl('text', { id: 'title' }, [rawTitle]);
    const card1Raw = buildEl('raw-text', { text: 'Card 1' });
    const card1 = buildEl('view', { class: 'card' }, [buildEl('text', {}, [card1Raw])]);
    const listEl = buildEl('view', { id: 'list' }, [card1]);
    const shell = buildEl('view', { class: 'shell' }, [titleEl, listEl]);
    const page = buildEl('page', {}, [shell]);

    function App() {
      return (
        <view className='shell'>
          <text id='title'>{'Fresh Client Title'}</text>
          <view id='list'>
            {['Card 1', 'Card 2'].map((label) => (
              <view key={label} className='card'>
                <text>{label}</text>
              </view>
            ))}
          </view>
        </view>
      );
    }

    runBtsToMtsHydration(page, App, si => {
      markSnapshot(shell, si.type, titleEl, listEl);
      markSnapshot(card1, si.childNodes[1].type, card1.children[0]);
    });

    // Text drift updated in-place on the exact same <raw-text> node.
    expect(titleEl.children[0]).toBe(rawTitle);
    expect(rawTitle.props.text).toBe('Fresh Client Title');

    // Card 1 reused in-place; Card 2 appended cleanly.
    expect(listEl.children).toHaveLength(2);
    expect(listEl.children[0]).toBe(card1);
    expect(listEl.children[0].children[0].children[0]).toBe(card1Raw);
    expect(listEl.children[1].children[0].children[0].props.text).toBe('Card 2');
  });

  it('removes trailing stale SSR children when client renders fewer items', () => {
    globalEnvManager.switchToMainThread();
    const card1 = buildEl('view', { class: 'card' }, [
      buildEl('text', {}, [buildEl('raw-text', { text: 'Keep' })]),
    ]);
    const card2 = buildEl('view', { class: 'card' }, [
      buildEl('text', {}, [buildEl('raw-text', { text: 'Drop' })]),
    ]);
    const listEl = buildEl('view', { id: 'list' }, [card1, card2]);
    const page = buildEl('page', {}, [listEl]);

    function App() {
      return (
        <view id='list'>
          {['Keep'].map((label) => (
            <view key={label} className='card'>
              <text>{label}</text>
            </view>
          ))}
        </view>
      );
    }

    runBtsToMtsHydration(page, App, si => {
      markSnapshot(listEl, si.type);
      markSnapshot(card1, si.childNodes[0].type, card1.children[0]);
    });

    expect(listEl.children).toHaveLength(1);
    expect(listEl.children[0]).toBe(card1);
  });

  it('performs local subtree bailout on snapshot ID mismatch while preserving unaffected siblings', () => {
    globalEnvManager.switchToMainThread();
    const keptText = buildEl('text', { id: 'kept' }, [buildEl('raw-text', { text: 'Stay' })]);
    const staleChild = buildEl('view', { id: 'mismatched' });
    const shell = buildEl('view', { class: 'shell' }, [keptText, staleChild]);
    const page = buildEl('page', {}, [shell]);

    function ChildA() {
      return <text id='kept'>{'Stay'}</text>;
    }
    function ChildB() {
      return (
        <view id='mismatched'>
          <text>Replaced</text>
        </view>
      );
    }
    function App() {
      return (
        <view className='shell'>
          <ChildA />
          <ChildB />
        </view>
      );
    }

    runBtsToMtsHydration(page, App, si => {
      markSnapshot(shell, si.type);
      markSnapshot(keptText, si.childNodes[0].type);
      markSnapshot(staleChild, '__snapshot_old');
    });

    // Outer shell and unaffected sibling ChildA are reused in-place.
    expect(page.children[0]).toBe(shell);
    expect(shell.children[0]).toBe(keptText);

    // Only the snapshot with the stale ID is replaced.
    expect(shell.children[1]).not.toBe(staleChild);
    expect(shell.children[1].type).toBe('view');
    expect(shell.children[1].props.id).toBe('mismatched');
  });

  it('clears a now empty slot without replacing its container', () => {
    globalEnvManager.switchToMainThread();
    const list = buildEl('view', {}, [buildEl('view')]);
    const page = buildEl('page', {}, [list]);
    function App() {
      return <view>{[].map(label => <text>{label}</text>)}</view>;
    }

    runBtsToMtsHydration(page, App, si => markSnapshot(list, si.type));
    expect(page.children[0]).toBe(list);
    expect(list.children).toHaveLength(0);
  });

  it.each([
    'unmarked',
    'legacy marker',
    'wrong snapshot',
    'missing slot part',
    'sparse parts',
    'missing parts table',
    'no API',
  ])(
    'recreates a snapshot on invalid bindings (%s) before attaching events',
    (reason) => {
      globalEnvManager.switchToMainThread();
      const button = buildEl('view');
      const shell = buildEl('view', {}, [button]);
      const page = buildEl('page', {}, [shell]);
      function App() {
        const label = 'Tap';
        return (
          <view>
            <view bindtap={() => {}}>{label}</view>
          </view>
        );
      }

      runBtsToMtsHydration(page, App, si => {
        if (reason === 'unmarked') return;
        markSnapshot(shell, reason === 'wrong snapshot' ? 'old' : si.type, button);
        if (reason === 'legacy marker') shell.props['data-lynx-snapshot'] = '1:' + si.type + ':old';
        if (reason === 'missing slot part') delete templateParts.get(shell)[1];
        if (reason === 'sparse parts') templateParts.set(shell, { 2: button });
        if (reason === 'missing parts table') templateParts.delete(shell);
        if (reason === 'no API') vi.stubGlobal('__GetTemplateParts', undefined);
      });
      expect(page.children[0]).not.toBe(shell);
      expect(button.props.event).toBeUndefined();
      expect(page.children[0].children[0].props.event['bindEvent:tap']).toBeTypeOf('string');
    },
  );

  it('defers page attributes, text and node operations until the final tree is bound', () => {
    globalEnvManager.switchToMainThread();
    const stale = buildEl('view');
    const page = buildEl('page', { id: 'server' }, [stale]);
    const root = new SnapshotInstance('root', -1);
    const op = SnapshotOperation;
    applyHydrationPatchIntoMemory([{
      id: 1,
      snapshotPatch: [
        op.SetAttribute,
        -1,
        'values',
        [{ id: 'client' }],
        op.CreateElement,
        null,
        10,
        op.SetAttribute,
        10,
        0,
        'updated',
        op.InsertBefore,
        -1,
        10,
        undefined,
        0,
        op.CreateElement,
        null,
        11,
        op.InsertBefore,
        -1,
        11,
        undefined,
        0,
        op.nodesRefInsertBefore,
        '#portal',
        11,
        undefined,
        op.nodesRefRemoveChild,
        '#portal',
        11,
        op.RemoveChild,
        -1,
        11,
      ],
    }]);
    expect(page.props.id).toBe('server');
    expect(page.children).toEqual([stale]);
    expect(root.childNodes).toHaveLength(1);
    hydrateSnapshotTreeWithExistingPage(root, page);
    expect(page.props.id).toBe('client');
    expect(page.children[0].type).toBe('raw-text');
    expect(page.children[0].props.text).toBe('updated');
  });

  it('recreates a list and restores an empty legacy slot without replacing their parent', () => {
    globalEnvManager.switchToMainThread();
    const outer = createSnapshot(
      '__test_two_slots',
      null,
      null,
      [
        [DynamicPartType.Slot, 1],
        [DynamicPartType.Slot, 2],
      ],
      undefined,
      undefined,
      null,
    );
    const list = createSnapshot(
      '__test_list',
      () => [buildEl('list')],
      null,
      [
        [DynamicPartType.ListChildren, 0],
      ],
      undefined,
      undefined,
      null,
    );
    const fallback = buildEl('view');
    const stale = buildEl('view');
    const shell = buildEl('view', {}, [fallback, stale]);
    const page = buildEl('page', {}, [shell]);
    markSnapshot(shell, outer, fallback, stale);
    const root = new SnapshotInstance('root', -1);
    const parent = new SnapshotInstance(outer, 10);
    root.__insertBefore(parent, undefined);
    parent.__insertBefore(new SnapshotInstance(list, 11), undefined);
    hydrateSnapshotTreeWithExistingPage(root, page);
    expect(page.children[0]).toBe(shell);
    expect(shell.children.map(child => child.type)).toEqual(['list', 'wrapper']);
    expect(parent.__elements.slice(1)).toEqual(shell.children);
  });

  it('hydrates legacy DynamicPartType.Slot wrapper placeholders against flat .lynxml siblings', () => {
    globalEnvManager.switchToMainThread();
    const sOuter = createSnapshot(
      '__test_legacy_slot_outer',
      () => {
        const rootView = __CreateView(0);
        const beforeText = __CreateText(0);
        __AppendElement(rootView, beforeText);
        const slotWrapper = __CreateWrapperElement(0);
        __AppendElement(rootView, slotWrapper);
        const afterText = __CreateText(0);
        __AppendElement(rootView, afterText);
        return [rootView, beforeText, slotWrapper, afterText];
      },
      null,
      [[DynamicPartType.Slot, 2]],
      undefined,
      undefined,
      null,
    );
    const sInner = createSnapshot(
      '__test_legacy_slot_inner',
      () => {
        const innerView = __CreateView(0);
        return [innerView];
      },
      null,
      [],
      undefined,
      undefined,
      null,
    );

    // Pure .lynxml flat DOM has NO <wrapper>: [beforeText, innerView, afterText]
    const beforeEl = buildEl('text', { id: 'before' });
    const innerEl = buildEl('view', { id: 'inner' });
    const afterEl = buildEl('text', { id: 'after' });
    const outerEl = buildEl('view', { id: 'outer' }, [beforeEl, innerEl, afterEl]);
    const page = buildEl('page', {}, [outerEl]);

    markSnapshot(outerEl, sOuter, beforeEl, innerEl, afterEl);
    markSnapshot(innerEl, sInner);
    const rootSi = new SnapshotInstance('root', -1);
    applyHydrationPatchIntoMemory([
      {
        id: 1,
        snapshotPatch: [
          SnapshotOperation.CreateElement,
          sOuter,
          10,
          SnapshotOperation.CreateElement,
          sInner,
          11,
          SnapshotOperation.InsertBefore,
          10,
          11,
          undefined,
          0,
          SnapshotOperation.InsertBefore,
          -1,
          10,
          undefined,
          0,
        ],
      },
    ]);

    hydrateSnapshotTreeWithExistingPage(rootSi, page);

    expect(page.children[0]).toBe(outerEl);
    expect(outerEl.children).toEqual([beforeEl, innerEl, afterEl]);
    const outerSi = rootSi.childNodes[0];
    expect(outerSi.__elements[0]).toBe(outerEl);
    expect(outerSi.__elements[1]).toBe(beforeEl);
    expect(outerSi.__elements[2]).toBe(innerEl);
    expect(outerSi.__elements[3]).toBe(afterEl);
    expect(snapshotManager.values.get('root').update[0]).toBeTypeOf('function');
  });
});
