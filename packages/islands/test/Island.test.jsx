// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { beforeEach, expect, rstest, test } from '@rstest/core';

import { emitIslandEvent } from '@lynx-js/islands';
import { Island } from '@lynx-js/islands/react';
import { runOnMainThread, useEffect, useMainThreadRef } from '@lynx-js/react';
import {
  fireEvent,
  render,
  waitSchedule,
} from '@lynx-js/react/testing-library';

const bundleModules = rstest.hoisted(() => ({
  main: undefined,
  background: undefined,
}));
const inlineModules = rstest.hoisted(() => ({
  main: undefined,
  background: undefined,
}));

rstest.mock('../lib/inline.js', () => ({
  loadInlineIsland(id) {
    return (globalThis.__MAIN_THREAD__
      ? inlineModules.main
      : inlineModules.background)
      .loadInlineIsland(id);
  },
}));

// The testing environment switches threads in one Node module registry.
// Evaluate a separate bundle module for each thread, as the host does.
rstest.mock('../lib/bundle.js', () => ({
  requestIslandBundle(url, mode) {
    const bundle = globalThis.__MAIN_THREAD__
      ? bundleModules.main
      : bundleModules.background;
    return bundle.requestIslandBundle(url, mode);
  },
  clearFailedIslandBundle(url) {
    const bundle = globalThis.__MAIN_THREAD__
      ? bundleModules.main
      : bundleModules.background;
    bundle.clearFailedIslandBundle(url);
  },
  hasResolvedIslandBundle(url) {
    const bundle = globalThis.__MAIN_THREAD__
      ? bundleModules.main
      : bundleModules.background;
    return bundle.hasResolvedIslandBundle(url);
  },
  fetchIslandBundle(url, listener) {
    return bundleModules.background.fetchIslandBundle(url, listener);
  },
}));

beforeEach(async () => {
  rstest.resetModules();
  [bundleModules.main, bundleModules.background] = await Promise.all([
    import('../lib/bundle.js?main-thread'),
    import('../lib/bundle.js?background-thread'),
  ]);
  [inlineModules.main, inlineModules.background] = await Promise.all([
    import('../lib/inline.js?main-thread'),
    import('../lib/inline.js?background-thread'),
  ]);
});

test('background events route directly by mount without main-thread round-trips or stale deliveries', async () => {
  const main = globalThis.lynxTestingEnv.mainThread;
  const background = globalThis.lynxTestingEnv.backgroundThread.lynx;
  const instanceIds = [];
  const updates = rstest.fn();
  for (const name of ['quote', 'other']) {
    inlineModules.main.registerInlineIsland(name, () => ({
      create: () => ({
        render: rstest.fn(),
        onBackgroundReady(_props, { instanceId }) {
          instanceIds.push(instanceId);
        },
        update: updates,
        dispose: rstest.fn(),
      }),
    }));
    inlineModules.background.registerInlineIsland(name, () => ({}));
  }

  const props = { symbol: 'LYNX' };
  const first = rstest.fn();
  const latest = rstest.fn();
  const sibling = rstest.fn();
  const report = rstest.fn();
  const ui = (name, handler) => (
    <view>
      <Island
        entry={{ name }}
        props={props}
        onEvent={handler}
        onError={report}
      />
      <Island
        entry={{ name: 'quote' }}
        props={props}
        onEvent={sibling}
      />
    </view>
  );

  const { rerender } = render(ui('quote', first), {
    enableMainThread: true,
    enableBackgroundThread: true,
  });
  await waitSchedule();
  expect(instanceIds).toHaveLength(2);
  const [leftId, rightId] = instanceIds;
  expect(leftId).not.toBe(rightId);

  const mainDispatch = rstest.spyOn(main.lynx.getJSContext(), 'dispatchEvent');
  const bgDispatch = rstest.spyOn(background.getCoreContext(), 'dispatchEvent');
  const tick = { type: 'tick', price: 42 };

  // Producer background calls emitIslandEvent synchronously on BTS: zero cross-thread hops.
  expect(emitIslandEvent(leftId, tick)).toBeUndefined();
  expect(first).toHaveBeenCalledExactlyOnceWith(tick);
  expect(first.mock.contexts).toEqual([undefined]);
  expect(sibling).not.toHaveBeenCalled();
  expect(mainDispatch).not.toHaveBeenCalled();
  expect(bgDispatch).not.toHaveBeenCalled();

  // Updating onEvent uses the latest handler without triggering renderer.update(props).
  rerender(ui('quote', latest));
  await waitSchedule();
  emitIslandEvent(leftId, tick);
  emitIslandEvent(rightId, tick);
  expect(latest).toHaveBeenCalledExactlyOnceWith(tick);
  expect(sibling).toHaveBeenCalledExactlyOnceWith(tick);
  expect(updates).not.toHaveBeenCalled();

  // Errors thrown by onEvent are caught and reported to onError.
  const failing = rstest.fn(() => {
    throw Error('listener failed');
  });
  rerender(ui('quote', failing));
  await waitSchedule();
  expect(() => emitIslandEvent(leftId, tick)).not.toThrow();
  expect(report).toHaveBeenCalledExactlyOnceWith('Error: listener failed');

  const rejecting = rstest.fn(() => Promise.reject(Error('async failure')));
  rerender(ui('quote', rejecting));
  await waitSchedule();
  expect(emitIslandEvent(leftId, tick)).toBeUndefined();
  await expect(rejecting.mock.results[0].value).rejects.toThrow(
    'async failure',
  );
  expect(report).toHaveBeenCalledTimes(1);

  // Removing onEvent turns background emissions into a no-op.
  rerender(ui('quote', undefined));
  await waitSchedule();
  emitIslandEvent(leftId, tick);
  expect(latest).toHaveBeenCalledTimes(1);

  // Switching entries (quote -> other -> quote) allocates fresh IDs and invalidates old IDs.
  rerender(ui('other', latest));
  await waitSchedule();
  expect(instanceIds).toHaveLength(3);
  const otherId = instanceIds[2];
  expect(otherId).not.toBe(leftId);
  emitIslandEvent(leftId, tick);
  emitIslandEvent(otherId, tick);
  expect(latest).toHaveBeenCalledTimes(2);

  rerender(ui('quote', latest));
  await waitSchedule();
  expect(instanceIds).toHaveLength(4);
  const returnedId = instanceIds[3];
  expect(returnedId).not.toBe(leftId);
  emitIslandEvent(leftId, tick);
  emitIslandEvent(otherId, tick);
  emitIslandEvent(returnedId, tick);
  expect(latest).toHaveBeenCalledTimes(3);

  // Unmounting cleans up all registered listeners.
  rerender(<view />);
  await waitSchedule();
  emitIslandEvent(returnedId, tick);
  emitIslandEvent(rightId, tick);
  expect(latest).toHaveBeenCalledTimes(3);
  expect(sibling).toHaveBeenCalledTimes(1);
  expect(first).toHaveBeenCalledTimes(1);
});

test('background event callbacks reply once synchronously or asynchronously and ignore stale mounts', async () => {
  const main = globalThis.lynxTestingEnv.mainThread;
  const background = globalThis.lynxTestingEnv.backgroundThread.lynx;
  const instanceIds = [];
  for (const name of ['dialog', 'other']) {
    inlineModules.main.registerInlineIsland(name, () => ({
      create: () => ({
        render: rstest.fn(),
        onBackgroundReady(_props, { instanceId }) {
          instanceIds.push(instanceId);
        },
        update: rstest.fn(),
        dispose: rstest.fn(),
      }),
    }));
    inlineModules.background.registerInlineIsland(name, () => ({}));
  }

  const report = rstest.fn();
  const ui = (name, onEvent) => (
    <Island
      entry={{ name }}
      props={{ open: true }}
      onEvent={onEvent}
      onError={report}
    />
  );

  // Sync reply with value, once semantics, undefined receiver, and zero cross-thread hops.
  const syncHandler = rstest.fn((event, callback) => {
    if (event.type === 'confirm') {
      callback?.({ accepted: true });
      callback?.({ accepted: false });
    }
  });
  const { rerender } = render(ui('dialog', syncHandler), {
    enableMainThread: true,
    enableBackgroundThread: true,
  });
  await waitSchedule();
  const [mountId] = instanceIds;

  const mainDispatch = rstest.spyOn(main.lynx.getJSContext(), 'dispatchEvent');
  const bgDispatch = rstest.spyOn(background.getCoreContext(), 'dispatchEvent');
  const syncReply = rstest.fn();
  emitIslandEvent(mountId, { type: 'confirm', id: 1 }, syncReply);
  expect(syncReply).toHaveBeenCalledExactlyOnceWith({ accepted: true });
  expect(syncReply.mock.contexts).toEqual([undefined]);
  expect(mainDispatch).not.toHaveBeenCalled();
  expect(bgDispatch).not.toHaveBeenCalled();

  // Zero-argument ack reply and replacing onEvent keeps in-flight replies for the same mount valid.
  let pendingReply;
  rerender(
    ui('dialog', (_event, callback) => {
      pendingReply = callback;
    }),
  );
  await waitSchedule();
  const asyncAck = rstest.fn();
  emitIslandEvent(mountId, { type: 'ack' }, asyncAck);
  rerender(ui('dialog', rstest.fn()));
  await waitSchedule();
  pendingReply?.();
  pendingReply?.('ignored');
  expect(asyncAck).toHaveBeenCalledExactlyOnceWith();

  // Synchronous errors thrown by the producer callback route to onError without double-firing.
  const throwingReply = rstest.fn(() => {
    throw Error('reply failed');
  });
  rerender(
    ui('dialog', (_event, callback) => {
      callback?.({ accepted: true });
      callback?.({ accepted: false });
    }),
  );
  await waitSchedule();
  expect(() =>
    emitIslandEvent(mountId, { type: 'confirm', id: 2 }, throwingReply)
  ).not.toThrow();
  expect(throwingReply).toHaveBeenCalledTimes(1);
  expect(report).toHaveBeenCalledExactlyOnceWith('Error: reply failed');

  // Removing onEvent ignores pending replies.
  let removedReply;
  rerender(
    ui('dialog', (_event, callback) => {
      removedReply = callback;
    }),
  );
  await waitSchedule();
  const afterRemove = rstest.fn();
  emitIslandEvent(mountId, { type: 'pending' }, afterRemove);
  rerender(ui('dialog', undefined));
  await waitSchedule();
  removedReply?.({ accepted: true });
  expect(afterRemove).not.toHaveBeenCalled();

  // Switching entries ignores pending replies from the superseded mount.
  let switchedReply;
  rerender(
    ui('dialog', (_event, callback) => {
      switchedReply = callback;
    }),
  );
  await waitSchedule();
  const afterSwitch = rstest.fn();
  emitIslandEvent(mountId, { type: 'pending' }, afterSwitch);
  rerender(
    ui('other', (_event, callback) => {
      callback?.({ accepted: true });
    }),
  );
  await waitSchedule();
  switchedReply?.({ accepted: true });
  expect(afterSwitch).not.toHaveBeenCalled();

  // Unmounting ignores pending replies from the unmounted instance.
  let unmountedReply;
  rerender(
    ui('other', (_event, callback) => {
      unmountedReply = callback;
    }),
  );
  await waitSchedule();
  const [, otherId] = instanceIds;
  const afterUnmount = rstest.fn();
  emitIslandEvent(otherId, { type: 'pending' }, afterUnmount);
  rerender(<view />);
  await waitSchedule();
  unmountedReply?.({ accepted: true });
  expect(afterUnmount).not.toHaveBeenCalled();
});

test('same-commit sibling effects running before Island cleanup cannot deliver stale events or replies', async () => {
  const instanceIds = [];
  for (const name of ['dialog', 'other']) {
    inlineModules.main.registerInlineIsland(name, () => ({
      create: () => ({
        render: rstest.fn(),
        onBackgroundReady(_props, { instanceId }) {
          instanceIds.push(instanceId);
        },
        update: rstest.fn(),
        dispose: rstest.fn(),
      }),
    }));
    inlineModules.background.registerInlineIsland(name, () => ({}));
  }

  let onCleanup;
  let cleanupRuns = 0;
  function Trigger({ step }) {
    useEffect(() => () => {
      cleanupRuns++;
      onCleanup?.();
    }, [step]);
    return <view />;
  }

  const received = [];
  let savedReply;
  const ui = (step, name, onEvent) => (
    <view>
      <Trigger step={step} />
      <Island entry={{ name }} props={{ step }} onEvent={onEvent} />
    </view>
  );

  const handler = (event, callback) => {
    received.push(event);
    savedReply = callback;
  };
  const { rerender } = render(ui(1, 'dialog', handler), {
    enableMainThread: true,
    enableBackgroundThread: true,
  });
  await waitSchedule();
  const [mountId] = instanceIds;

  // Case 1: Removing onEvent invalidates saved replies and events before Island cleanup runs.
  const replyOnRemove = rstest.fn();
  emitIslandEvent(mountId, { type: 'before-remove' }, replyOnRemove);
  expect(received).toEqual([{ type: 'before-remove' }]);
  onCleanup = () => {
    savedReply?.({ accepted: true });
    emitIslandEvent(mountId, { type: 'during-remove-commit' });
  };
  rerender(ui(2, 'dialog', undefined));
  await waitSchedule();
  expect(cleanupRuns).toBe(1);
  expect(replyOnRemove).not.toHaveBeenCalled();
  expect(received).toEqual([{ type: 'before-remove' }]);

  // Case 2: Switching entries invalidates saved replies and events before Island cleanup runs.
  onCleanup = undefined;
  rerender(ui(3, 'dialog', handler));
  await waitSchedule();
  const replyOnSwitch = rstest.fn();
  emitIslandEvent(mountId, { type: 'before-switch' }, replyOnSwitch);
  expect(received).toEqual([
    { type: 'before-remove' },
    { type: 'before-switch' },
  ]);
  onCleanup = () => {
    savedReply?.({ accepted: true });
    emitIslandEvent(mountId, { type: 'during-switch-commit' });
  };
  rerender(ui(4, 'other', handler));
  await waitSchedule();
  expect(cleanupRuns).toBe(3);
  expect(replyOnSwitch).not.toHaveBeenCalled();
  expect(received).toEqual([
    { type: 'before-remove' },
    { type: 'before-switch' },
  ]);
});

test('mounts without onEvent skip GlobalEventEmitter registration until a handler is provided', async () => {
  const emitter = globalThis.lynxTestingEnv.backgroundThread.lynx.getJSModule(
    'GlobalEventEmitter',
  );
  const addListener = rstest.spyOn(emitter, 'addListener');
  const removeListener = rstest.spyOn(emitter, 'removeListener');
  const eventName = '@lynx-js/islands:event';
  const ready = rstest.fn();
  const update = rstest.fn();
  inlineModules.main.registerInlineIsland('quiet', () => ({
    create: () => ({
      render: rstest.fn(),
      onBackgroundReady: ready,
      update,
      dispose: rstest.fn(),
    }),
  }));
  inlineModules.background.registerInlineIsland('quiet', () => ({}));

  const ui = (value, onEvent) => (
    <Island entry={{ name: 'quiet' }} props={{ value }} onEvent={onEvent} />
  );
  const { rerender } = render(ui(1), {
    enableMainThread: true,
    enableBackgroundThread: true,
  });
  await waitSchedule();
  expect(ready).toHaveBeenCalledExactlyOnceWith(
    { value: 1 },
    { instanceId: expect.any(String) },
  );
  const { instanceId } = ready.mock.calls[0][1];
  expect(addListener.mock.calls.filter(([name]) => name === eventName))
    .toHaveLength(0);

  const onEvent = rstest.fn();
  emitIslandEvent(instanceId, { type: 'before-subscription' });
  rerender(ui(2, onEvent));
  await waitSchedule();
  expect(ready).toHaveBeenCalledTimes(1);
  expect(update).toHaveBeenCalledExactlyOnceWith({ value: 2 });
  expect(onEvent).not.toHaveBeenCalled();
  expect(addListener.mock.calls.filter(([name]) => name === eventName))
    .toHaveLength(1);
  emitIslandEvent(instanceId, { type: 'ping' });
  expect(onEvent).toHaveBeenCalledExactlyOnceWith({ type: 'ping' });

  rerender(ui(3));
  await waitSchedule();
  expect(removeListener.mock.calls.filter(([name]) => name === eventName))
    .toHaveLength(1);
  emitIslandEvent(instanceId, { type: 'ping' });
  expect(onEvent).toHaveBeenCalledTimes(1);
});

test('first-frame external island receives its background instanceId after hydration for direct BTS events', async () => {
  const url = 'external-bts-event';
  const { renderer, finish } = setupFirstScreen(
    url,
    resolve => resolve({ code: 0, url }),
  );
  let readyInstanceId;
  renderer.onBackgroundReady.mockImplementation((_props, context) => {
    readyInstanceId = context.instanceId;
  });
  const onEvent = rstest.fn();
  const ui = () => (
    <Island
      entry={{ url, name: 'card' }}
      props={{ title: 'First' }}
      onEvent={onEvent}
    />
  );
  render(ui(), {
    enableMainThread: true,
    enableBackgroundThread: false,
  });
  expect(readyInstanceId).toBeUndefined();

  render(ui(), { isRerender: true });
  finish({ code: 0, url });
  await waitSchedule();
  expect(readyInstanceId).toEqual(expect.any(String));
  expect(readyInstanceId.length).toBeGreaterThan(0);

  const event = { type: 'ready-result', value: 100 };
  emitIslandEvent(readyInstanceId, event);
  expect(onEvent).toHaveBeenCalledExactlyOnceWith(event);
});

test('inline content survives hydration, shares module evaluation and never fetches a bundle', async () => {
  const main = globalThis.lynxTestingEnv.mainThread;
  const background = globalThis.lynxTestingEnv.backgroundThread.lynx;
  const tree = main.elementTree;
  main.lynx.fetchBundle = rstest.fn();
  background.fetchBundle = rstest.fn();
  main.lynx.loadScript = rstest.fn();
  background.loadScript = rstest.fn();
  const renderers = [];
  const loadMain = rstest.fn(() => ({
    create() {
      let text, root;
      const renderer = {
        render: rstest.fn((context, { title }) => {
          root = context.container;
          text = tree.__CreateElement('text', 0);
          tree.__SetAttribute(text, 'text', title);
          tree.__AppendElement(root, text);
        }),
        update: rstest.fn(({ title }) =>
          tree.__SetAttribute(text, 'text', title)
        ),
        dispose: rstest.fn(() => tree.__RemoveElement(root, text)),
        onBackgroundReady: rstest.fn(),
      };
      renderers.push(renderer);
      return renderer;
    },
  }));
  const entry = inlineModules.main.registerInlineIsland(
    'local-label',
    loadMain,
  );
  const loadBackground = rstest.fn();
  expect(
    inlineModules.background.registerInlineIsland(
      'local-label',
      loadBackground,
    ),
  ).toEqual(entry);
  const ui = (title = 'First', second = true, url = undefined) => (
    <view>
      <Island
        key='first'
        id='first'
        entry={{ ...entry, url }}
        props={{ title }}
      />
      {second && (
        <Island
          key='second'
          id='second'
          entry={entry}
          props={{ title: 'Second' }}
        />
      )}
    </view>
  );
  const { container } = render(ui(), {
    enableMainThread: true,
    enableBackgroundThread: false,
  });
  const first = container.querySelector('#first text');
  const second = container.querySelector('#second text');
  expect(first.textContent).toBe('First');
  expect(second.textContent).toBe('Second');
  expect(loadMain).toHaveBeenCalledTimes(1);
  expect(loadBackground).not.toHaveBeenCalled();
  expect(renderers).toHaveLength(2);

  const { rerender, unmount } = render(ui(), { isRerender: true });
  await waitSchedule();
  expect(container.querySelector('#first text')).toBe(first);
  expect(container.querySelector('#second text')).toBe(second);
  expect(loadBackground).toHaveBeenCalledTimes(1);
  for (const renderer of renderers) {
    expect(renderer.render).toHaveBeenCalledTimes(1);
    expect(renderer.update).not.toHaveBeenCalled();
    expect(renderer.onBackgroundReady).toHaveBeenCalledTimes(1);
  }
  rerender(ui('First', true, 'default'));
  await waitSchedule();
  expect(container.querySelector('#first text')).toBe(first);
  expect(renderers).toHaveLength(2);
  expect(loadBackground).toHaveBeenCalledTimes(1);
  rerender(ui('Updated', false));
  await waitSchedule();
  expect(container.querySelector('#first text')).toBe(first);
  expect(first.textContent).toBe('Updated');
  expect(renderers[0].dispose).not.toHaveBeenCalled();
  expect(renderers[1].dispose).toHaveBeenCalledTimes(1);
  unmount();
  await waitSchedule();
  expect(renderers[0].dispose).toHaveBeenCalledTimes(1);
  expect(main.lynx.fetchBundle).not.toHaveBeenCalled();
  expect(background.fetchBundle).not.toHaveBeenCalled();
  expect(main.lynx.loadScript).not.toHaveBeenCalled();
  expect(background.loadScript).not.toHaveBeenCalled();
});

test('switching between inline entries and a pending external entry ignores late background work', async () => {
  const background = globalThis.lynxTestingEnv.backgroundThread.lynx;
  let finish;
  background.fetchBundle = () => ({
    then(resolve) {
      finish = resolve;
    },
  });
  background.loadScript = rstest.fn();
  const renderers = ['one', 'two'].map(id => {
    const renderer = {
      render: rstest.fn(),
      update: rstest.fn(),
      dispose: rstest.fn(),
      onBackgroundReady: rstest.fn(),
    };
    inlineModules.main.registerInlineIsland(
      id,
      () => ({ create: () => renderer }),
    );
    inlineModules.background.registerInlineIsland(id, () => undefined);
    return renderer;
  });
  const ui = entry => <Island entry={entry} props={{}} />;
  const { container, rerender } = render(ui({ name: 'one' }));
  await waitSchedule();
  const root = container.firstChild;
  rerender(ui({ url: 'pending-external', name: 'card' }));
  await waitSchedule();
  rerender(ui({ url: 'default', name: 'two' }));
  finish({ url: 'pending-external', code: 0 });
  await waitSchedule();
  expect(container.firstChild).toBe(root);
  expect(renderers[0].dispose).toHaveBeenCalledTimes(1);
  expect(renderers[1].render).toHaveBeenCalledTimes(1);
  expect(renderers[1].onBackgroundReady).toHaveBeenCalledTimes(1);
  expect(background.loadScript).not.toHaveBeenCalled();
});

test('returning to an entry subscribes the new mount before its first ready reply', async () => {
  const { mainThread, backgroundThread } = globalThis.lynxTestingEnv;
  let finish;
  backgroundThread.lynx.fetchBundle = () => ({
    then(resolve) {
      finish = resolve;
    },
  });
  backgroundThread.lynx.loadScript = rstest.fn();
  const readyIds = [];
  const updates = rstest.fn();
  const entry = inlineModules.main.registerInlineIsland('returning', () => ({
    create: () => ({
      render: rstest.fn(),
      update: updates,
      dispose: rstest.fn(),
      onBackgroundReady({ value }, { instanceId }) {
        readyIds.push(instanceId);
        mainThread.lynx.getJSContext().dispatchEvent({
          type: 'returning:request',
          data: { instanceId, value },
        });
      },
    }),
  }));
  inlineModules.background.registerInlineIsland('returning', () => {
    backgroundThread.lynx.getCoreContext().addEventListener(
      'returning:request',
      ({ data }) =>
        emitIslandEvent(data.instanceId, {
          type: 'reply',
          value: data.value,
        }),
    );
  });
  const onEvent = rstest.fn();
  const ui = (resource, value) => (
    <Island entry={resource} props={{ value }} onEvent={onEvent} />
  );
  const { rerender } = render(ui(entry, 1));
  await waitSchedule();
  rerender(ui({ url: 'pending-return', name: 'other' }, 2));
  await waitSchedule();
  rerender(ui(entry, 3));
  await waitSchedule();
  expect(readyIds).toHaveLength(2);
  expect(readyIds[0]).not.toBe(readyIds[1]);
  expect(onEvent.mock.calls).toEqual([
    [{ type: 'reply', value: 1 }],
    [{ type: 'reply', value: 3 }],
  ]);
  finish({ code: 0, url: 'pending-return' });
  emitIslandEvent(readyIds[0], { type: 'stale' });
  rerender(ui(entry, 4));
  await waitSchedule();
  expect(updates).toHaveBeenCalledExactlyOnceWith({ value: 4 });
  expect(readyIds).toHaveLength(2);
  expect(onEvent).toHaveBeenCalledTimes(2);
  expect(backgroundThread.lynx.loadScript).not.toHaveBeenCalled();
});

test('an inline background failure reports once while its main content remains mounted', async () => {
  const renderer = {
    render: rstest.fn(),
    dispose: rstest.fn(),
    onBackgroundReady: rstest.fn(),
  };
  const entry = inlineModules.main.registerInlineIsland(
    'bad-local',
    () => ({ create: () => renderer }),
  );
  inlineModules.background.registerInlineIsland('bad-local', () => {
    throw Error('inline background failed');
  });
  const report = rstest.fn();
  render(<Island entry={entry} props={{}} onError={report} />);
  await waitSchedule();
  expect(renderer.render).toHaveBeenCalledTimes(1);
  expect(renderer.onBackgroundReady).not.toHaveBeenCalled();
  expect(report).toHaveBeenCalledExactlyOnceWith(
    'Error: inline background failed',
  );
});

test('native view attributes and events reach the same island container', () => {
  // Keep the resource pending while testing the host view itself.
  globalThis.lynxTestingEnv.backgroundThread.lynx.fetchBundle = () => ({
    then: rstest.fn(),
  });
  const rootRef = { current: null };
  const tap = rstest.fn();
  const { container, rerender } = render(
    <Island
      ref={rootRef}
      main-thread:ref={element => {
        'main thread';
        element?.setStyleProperty('width', '30px');
      }}
      id='card'
      entry={{ url: 'https://example.com/cards.lynx.bundle', name: 'card' }}
      props={{ title: 'Hello' }}
      className='large'
      style={{ height: '40px' }}
      accessibility-label='Greeting'
      data-testid='slot'
      bindtap={tap}
    />,
  );
  const root = container.firstChild;
  expect(rootRef.current).toBeTruthy();
  expect(root.style.width).toBe('30px');
  expect(root.id).toBe('card');
  expect(root.getAttribute('data-testid')).toBe('slot');
  expect(root.getAttribute('class')).toBe('large');
  expect(root.getAttribute('accessibility-label')).toBe('Greeting');
  expect(root.style.height).toBe('40px');
  fireEvent.tap(root);
  expect(tap).toHaveBeenCalledTimes(1);
  rerender(
    <Island
      id='updated'
      entry={{ url: 'https://example.com/cards.lynx.bundle', name: 'card' }}
      props={{ title: 'Hi' }}
    />,
  );
  expect(container.firstChild).toBe(root);
  expect(root.id).toBe('updated');
  expect(root.getAttribute('accessibility-label')).toBeNull();
  expect(root.className).toBe('');
});

test('the component loads its resource, updates its renderer and releases it on unmount', async () => {
  const url = 'https://example.com/live.lynx.bundle';
  const lifecycle = [];
  const renderer = {
    render: rstest.fn(),
    update: rstest.fn(),
    dispose: rstest.fn(),
    onBackgroundReady: () => lifecycle.push('ready'),
  };
  const main = globalThis.lynxTestingEnv.mainThread;
  const background = globalThis.lynxTestingEnv.backgroundThread.lynx;
  background.fetchBundle = rstest.fn(() => ({
    then(resolve) {
      resolve({ url, code: 0 });
    },
  }));
  background.loadScript = rstest.fn(() => lifecycle.push('initialized'));
  main.lynx.loadScript = rstest.fn(() => ({ create: () => renderer }));
  main.globalThis.__LoadStyleSheet = () => null;

  const { rerender, unmount } = render(
    <Island id='live' entry={{ url, name: 'live' }} props={{ count: 1 }} />,
  );
  await waitSchedule();
  expect(background.fetchBundle).toHaveBeenCalledTimes(1);
  expect(background.loadScript).toHaveBeenCalledWith('live', {
    bundleName: url,
  });
  expect(main.lynx.loadScript).toHaveBeenCalledWith('live__main-thread', {
    bundleName: url,
  });
  const [context, initialProps] = renderer.render.mock.calls[0];
  expect(initialProps).toEqual({ count: 1 });
  expect(context.page).toBe(main.elementTree.root);
  expect(context.container).toBe(main.elementTree.root.querySelector('#live'));
  expect(context.pageId).toBe(
    main.elementTree.__GetElementUniqueID(main.elementTree.root),
  );
  expect(lifecycle).toEqual(['initialized', 'ready']);

  rerender(
    <Island id='live' entry={{ url, name: 'live' }} props={{ count: 2 }} />,
  );
  await waitSchedule();
  expect(renderer.update).toHaveBeenCalledWith({ count: 2 });
  expect(renderer.render).toHaveBeenCalledTimes(1);
  expect(renderer.dispose).not.toHaveBeenCalled();
  unmount();
  await waitSchedule();
  expect(renderer.dispose).toHaveBeenCalledTimes(1);
});

test('removing one island leaves the other container and renderer active', async () => {
  const url = 'independent-containers';
  const main = globalThis.lynxTestingEnv.mainThread;
  const background = globalThis.lynxTestingEnv.backgroundThread.lynx;
  background.fetchBundle = () => Promise.resolve({ code: 0, url });
  background.loadScript = rstest.fn();
  main.globalThis.__LoadStyleSheet = () => null;
  const renderers = [];
  main.lynx.loadScript = rstest.fn(() => ({
    create() {
      const renderer = {
        render: rstest.fn(),
        update: rstest.fn(),
        onBackgroundReady: rstest.fn(),
        dispose: rstest.fn(),
      };
      renderers.push(renderer);
      return renderer;
    },
  }));
  const leftProps = { count: 1 };
  const rightProps = { count: 2 };
  const ui = (showLeft, props) => (
    <view>
      {showLeft && (
        <Island
          key='left'
          id='left'
          entry={{ url, name: 'card' }}
          props={leftProps}
        />
      )}
      <Island
        key='right'
        id='right'
        entry={{ url, name: 'card' }}
        props={props}
      />
    </view>
  );
  const { container, rerender, unmount } = render(ui(true, rightProps));
  await waitSchedule();
  expect(renderers).toHaveLength(2);
  expect(main.lynx.loadScript).toHaveBeenCalledTimes(1);
  const [left, right] = renderers;
  const rightNode = container.querySelector('#right');
  expect(left.render.mock.calls[0][0].container).toBe(
    container.querySelector('#left'),
  );
  expect(right.render.mock.calls[0][0].container).toBe(rightNode);

  rerender(ui(false, { count: 3 }));
  await waitSchedule();
  expect(left.dispose).toHaveBeenCalledTimes(1);
  expect(right.dispose).not.toHaveBeenCalled();
  expect(right.update).toHaveBeenCalledExactlyOnceWith({ count: 3 });
  expect(right.render).toHaveBeenCalledTimes(1);
  expect(right.onBackgroundReady).toHaveBeenCalledTimes(1);
  expect(container.querySelector('#right')).toBe(rightNode);

  unmount();
  await waitSchedule();
  expect(left.dispose).toHaveBeenCalledTimes(1);
  expect(right.dispose).toHaveBeenCalledTimes(1);
});

test('a pending fetch reports failure to the latest error handler', async () => {
  const background = globalThis.lynxTestingEnv.backgroundThread.lynx;
  let finish;
  background.fetchBundle = rstest.fn(() => ({
    then(resolve) {
      finish = resolve;
    },
  }));
  const first = rstest.fn();
  const next = rstest.fn();
  const island = onError => (
    <Island
      entry={{ url: 'pending-error', name: 'card' }}
      props={{}}
      onError={onError}
    />
  );
  const { rerender } = render(island(first));
  rerender(island(next));
  await waitSchedule();
  expect(background.fetchBundle).toHaveBeenCalledTimes(1);
  finish({ code: 1, error_msg: 'offline' });
  await waitSchedule();
  expect(first).not.toHaveBeenCalled();
  expect(next).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining('offline'),
  );
});

test('switching the bundle URL or logical name replaces only the renderer and ignores a superseded fetch', async () => {
  const main = globalThis.lynxTestingEnv.mainThread;
  const background = globalThis.lynxTestingEnv.backgroundThread.lynx;
  const pending = new Map();
  const lifecycle = [];
  background.fetchBundle = entry => ({
    then(resolve) {
      pending.set(entry, () => resolve({ code: 0, url: entry }));
    },
  });
  background.loadScript = (name, { bundleName }) => {
    lifecycle.push(['initialize', bundleName, name]);
  };
  main.globalThis.__LoadStyleSheet = () => null;
  main.lynx.loadScript = (section, { bundleName }) => ({
    create() {
      const name = section.replace('__main-thread', '');
      return {
        render: () => lifecycle.push(['render', bundleName, name]),
        update: () => lifecycle.push(['update', bundleName, name]),
        onBackgroundReady: () => lifecycle.push(['ready', bundleName, name]),
        dispose: () => lifecycle.push(['dispose', bundleName, name]),
      };
    },
  });
  const island = (entry, name) => (
    <Island entry={{ url: entry, name }} props={{}} />
  );
  const { container, rerender, unmount } = render(island('first', 'one'));
  const root = container.firstChild;
  pending.get('first')();
  await waitSchedule();
  expect(lifecycle.splice(0)).toEqual([
    ['initialize', 'first', 'one'],
    ['render', 'first', 'one'],
    ['ready', 'first', 'one'],
  ]);

  rerender(island('pending', 'one'));
  await waitSchedule();
  expect(lifecycle.splice(0)).toEqual([['dispose', 'first', 'one']]);
  rerender(island('last', 'one'));
  pending.get('pending')();
  pending.get('last')();
  await waitSchedule();
  expect(lifecycle).toEqual([
    ['initialize', 'last', 'one'],
    ['render', 'last', 'one'],
    ['ready', 'last', 'one'],
  ]);

  lifecycle.length = 0;
  rerender(island('last', 'two'));
  await waitSchedule();
  expect(container.firstChild).toBe(root);
  expect(lifecycle.filter(event => event[0] !== 'initialize')).toEqual([
    ['dispose', 'last', 'one'],
    ['render', 'last', 'two'],
    ['ready', 'last', 'two'],
  ]);
  expect(
    lifecycle.filter(([event]) => event === 'initialize' || event === 'ready'),
  ).toEqual([
    ['initialize', 'last', 'two'],
    ['ready', 'last', 'two'],
  ]);
  unmount();
  await waitSchedule();
  expect(lifecycle.pop()).toEqual(['dispose', 'last', 'two']);
});

function setupFirstScreen(entry, then, wait) {
  const main = globalThis.lynxTestingEnv.mainThread;
  const background = globalThis.lynxTestingEnv.backgroundThread.lynx;
  const tree = main.elementTree;
  let finish;
  background.fetchBundle = rstest.fn(() => ({
    then(resolve) {
      finish = resolve;
    },
  }));
  background.loadScript = rstest.fn();
  main.lynx.fetchBundle = rstest.fn(() => ({ then, wait }));
  main.globalThis.__LoadStyleSheet = rstest.fn(() => 'sheet');
  main.globalThis.__AdoptStyleSheet = rstest.fn();
  let text;
  const renderer = {
    render: rstest.fn((context, { title }) => {
      const root = context.container;
      text = tree.__CreateElement('text', 0);
      tree.__SetAttribute(text, 'text', title);
      tree.__AppendElement(root, text);
    }),
    update: rstest.fn(({ title }) => tree.__SetAttribute(text, 'text', title)),
    onBackgroundReady: rstest.fn(),
    dispose: rstest.fn(),
  };
  const create = rstest.fn(() => renderer);
  main.lynx.loadScript = rstest.fn(() => ({ create }));
  const island = (title, mode) => (
    <Island
      entry={{ url: entry, name: 'card', mode }}
      props={{ title }}
    />
  );
  return {
    main,
    background,
    renderer,
    create,
    island,
    finish: info => finish(info),
  };
}

test('unmounting during a fetch leaves the cached bundle unevaluated until a later mount', async () => {
  const url = 'unmount-before-fetch';
  const { background, island, finish } = setupFirstScreen(url, () => undefined);
  const { rerender } = render(island('First'));
  await waitSchedule();
  rerender(<view />);
  await waitSchedule();
  finish({ code: 0, url });
  await waitSchedule();
  expect(background.loadScript).not.toHaveBeenCalled();

  rerender(island('Second'));
  await waitSchedule();
  expect(background.fetchBundle).toHaveBeenCalledTimes(1);
  expect(background.loadScript).toHaveBeenCalledExactlyOnceWith('card', {
    bundleName: url,
  });
});

test('a remaining island initializes the shared pending entry once', async () => {
  const url = 'shared-pending-entry';
  const { background, island, renderer, finish } = setupFirstScreen(
    url,
    () => undefined,
  );
  const ui = showFirst => (
    <view>
      {showFirst && island('First')}
      {island('Second')}
    </view>
  );
  const { rerender } = render(ui(true));
  await waitSchedule();
  rerender(ui(false));
  await waitSchedule();
  finish({ code: 0, url });
  await waitSchedule();
  expect(background.fetchBundle).toHaveBeenCalledTimes(1);
  expect(background.loadScript).toHaveBeenCalledExactlyOnceWith('card', {
    bundleName: url,
  });
  expect(renderer.onBackgroundReady).toHaveBeenCalledExactlyOnceWith(
    {
      title: 'Second',
    },
    { instanceId: expect.any(String) },
  );
});

test.each(['cached', 'sync'])(
  '%s content and CSS appear on the first frame and the same instance survives hydration',
  async kind => {
    const entry = 'https://example.com/first-frame-' + kind;
    const resolved = entry + '.bundle';
    const wait = rstest.fn(() => ({ code: 0, url: resolved }));
    const ready = kind === 'cached'
      ? resolve => resolve({ code: 0, url: resolved })
      : () => undefined;
    const mode = kind === 'sync' ? 'sync' : undefined;
    const { island, main, background, create, renderer, finish } =
      setupFirstScreen(entry, ready, wait);
    const { container } = render(island('First', mode), {
      enableMainThread: true,
      enableBackgroundThread: false,
    });
    const text = container.querySelector('text');
    expect(text?.textContent).toBe('First');
    const [context] = renderer.render.mock.calls[0];
    expect(context.page).toBe(main.elementTree.root);
    expect(context.container).toBe(container.firstChild);
    expect(context.pageId).toBe(
      main.elementTree.__GetElementUniqueID(main.elementTree.root),
    );
    expect(main.lynx.fetchBundle).toHaveBeenCalledWith(entry, {});
    expect(main.globalThis.__LoadStyleSheet).toHaveBeenCalledWith(
      'card:CSS',
      resolved,
    );
    expect(main.globalThis.__AdoptStyleSheet).toHaveBeenCalledWith('sheet');
    expect(background.fetchBundle).not.toHaveBeenCalled();
    expect(renderer.onBackgroundReady).not.toHaveBeenCalled();
    expect(wait).toHaveBeenCalledTimes(kind === 'sync' ? 1 : 0);
    if (kind === 'sync') expect(wait).toHaveBeenCalledWith(5);

    const { rerender, unmount } = render(island('First', mode), {
      isRerender: true,
    });
    await waitSchedule();
    expect(container.querySelector('text')).toBe(text);
    expect(renderer.update).not.toHaveBeenCalled();
    rerender(island('Latest', mode));
    await waitSchedule();
    expect(text.textContent).toBe('Latest');
    finish({ code: 0, url: resolved });
    await waitSchedule();
    expect(background.loadScript).toHaveBeenCalledWith('card', {
      bundleName: resolved,
    });
    expect(renderer.onBackgroundReady).toHaveBeenCalledExactlyOnceWith(
      {
        title: 'Latest',
      },
      { instanceId: expect.any(String) },
    );
    expect(create).toHaveBeenCalledTimes(1);
    expect(renderer.render).toHaveBeenCalledTimes(1);
    expect(main.lynx.fetchBundle).toHaveBeenCalledTimes(1);
    expect(container.querySelector('text')).toBe(text);
    expect(renderer.dispose).not.toHaveBeenCalled();
    unmount();
    await waitSchedule();
    expect(renderer.dispose).toHaveBeenCalledTimes(1);
  },
);

test('switching a pending entry to sync waits on its request and preserves the container', async () => {
  const url = 'mode-switch';
  const { island, background, renderer, main } = setupFirstScreen(
    url,
    () => undefined,
  );
  const wait = rstest.fn(() => ({ code: 0, url }));
  background.fetchBundle = rstest.fn(() => ({ then: () => undefined, wait }));
  const { container, rerender } = render(island('First'));
  const root = container.firstChild;
  await waitSchedule();
  expect(renderer.render).not.toHaveBeenCalled();
  expect(wait).not.toHaveBeenCalled();

  rerender(island('Latest', 'sync'));
  await waitSchedule();
  const text = container.querySelector('text');
  expect(text?.textContent).toBe('Latest');
  expect(container.firstChild).toBe(root);
  expect(wait).toHaveBeenCalledExactlyOnceWith(5);
  expect(background.fetchBundle).toHaveBeenCalledTimes(1);
  expect(background.loadScript).toHaveBeenCalledTimes(1);
  expect(renderer.onBackgroundReady).toHaveBeenCalledExactlyOnceWith(
    {
      title: 'Latest',
    },
    { instanceId: expect.any(String) },
  );
  expect(main.lynx.loadScript).toHaveBeenCalledTimes(1);

  rerender(island('After switch', 'async'));
  await waitSchedule();
  expect(container.firstChild).toBe(root);
  expect(container.querySelector('text')).toBe(text);
  expect(text.textContent).toBe('After switch');
  expect(renderer.render).toHaveBeenCalledTimes(1);
  expect(renderer.dispose).not.toHaveBeenCalled();
  expect(renderer.onBackgroundReady).toHaveBeenCalledTimes(1);
});

test('a sync first-frame timeout mounts asynchronously with current props', async () => {
  const wait = rstest.fn(() => ({ code: 1, error_msg: 'timeout' }));
  const { island, renderer, finish } = setupFirstScreen(
    'sync-timeout',
    () => undefined,
    wait,
  );
  const { container, rerender } = render(island('First', 'sync'), {
    enableMainThread: true,
  });
  expect(container.querySelector('text')).toBeNull();
  expect(wait).toHaveBeenCalledExactlyOnceWith(5);
  rerender(island('Latest', 'sync'));
  await waitSchedule();
  finish({ code: 0, url: 'resolved' });
  await waitSchedule();
  expect(container.querySelector('text')?.textContent).toBe('Latest');
  expect(renderer.render).toHaveBeenCalledTimes(1);
  expect(renderer.onBackgroundReady).toHaveBeenCalledExactlyOnceWith(
    {
      title: 'Latest',
    },
    { instanceId: expect.any(String) },
  );
  expect(wait).toHaveBeenCalledTimes(1);
});

test.each([
  [
    'pending',
    resolve => queueMicrotask(() => resolve({ code: 0, url: 'late' })),
  ],
  ['failed', resolve => resolve({ code: 1 })],
  ['unavailable', undefined],
])(
  '%s resource mounts asynchronously with the latest props',
  async (kind, then) => {
    const entry = 'https://example.com/' + kind;
    const { island, main, renderer, finish } = setupFirstScreen(entry, then);
    const { container, rerender } = render(island('First'), {
      enableMainThread: true,
    });
    expect(container.querySelector('text')).toBeNull();
    expect(main.lynx.fetchBundle).toHaveBeenCalledTimes(1);
    rerender(island('Latest'));
    await waitSchedule();
    expect(renderer.render).not.toHaveBeenCalled();
    finish({ code: 0, url: entry });
    await waitSchedule();
    expect(container.querySelector('text')?.textContent).toBe('Latest');
    expect(renderer.render).toHaveBeenCalledTimes(1);
    expect(renderer.onBackgroundReady).toHaveBeenCalledExactlyOnceWith(
      {
        title: 'Latest',
      },
      { instanceId: expect.any(String) },
    );
  },
);

test('unmounting a first-frame island disposes its renderer and skips pending background evaluation', async () => {
  const entry = 'https://example.com/unmounted';
  const { island, renderer, finish } = setupFirstScreen(
    entry,
    resolve => resolve({ code: 0, url: entry }),
  );
  const { container, unmount } = render(island('Visible'), {
    enableMainThread: true,
  });
  expect(container.querySelector('text')?.textContent).toBe('Visible');
  unmount();
  finish({ code: 0, url: entry });
  await waitSchedule();
  expect(globalThis.lynxTestingEnv.backgroundThread.lynx.loadScript).not
    .toHaveBeenCalled();
  expect(renderer.onBackgroundReady).not.toHaveBeenCalled();
  expect(renderer.dispose).toHaveBeenCalledTimes(1);
});

test('changing only a host attribute leaves the mounted renderer alone', async () => {
  const entry = 'https://example.com/container-attributes';
  const { renderer, finish } = setupFirstScreen(
    entry,
    resolve => resolve({ code: 0, url: entry }),
  );
  const props = { title: 'Visible' };
  const island = label => (
    <Island
      entry={{ url: entry, name: 'card' }}
      props={props}
      accessibility-label={label}
    />
  );
  const { container, rerender } = render(island('First'), {
    enableMainThread: true,
  });
  finish({ code: 0, url: entry });
  await waitSchedule();
  const text = container.querySelector('text');
  expect(text?.textContent).toBe('Visible');
  rerender(island('Second'));
  await waitSchedule();
  expect(container.firstChild.getAttribute('accessibility-label')).toBe(
    'Second',
  );
  expect(container.querySelector('text')).toBe(text);
  expect(renderer.render).toHaveBeenCalledTimes(1);
  expect(renderer.update).not.toHaveBeenCalled();
  expect(renderer.onBackgroundReady).toHaveBeenCalledTimes(1);
});

test('a failed download reports once to the latest error handler and stays failed on rerender', async () => {
  let finish;
  const background = globalThis.lynxTestingEnv.backgroundThread.lynx;
  background.fetchBundle = rstest.fn(() => ({
    then(resolve) {
      finish = resolve;
    },
  }));
  const first = rstest.fn();
  const next = rstest.fn();
  background.loadScript = rstest.fn();
  const view = report => (
    <Island
      entry={{ url: 'rejected', name: 'card' }}
      props={{}}
      onError={message => report(message)}
    />
  );
  const { rerender } = render(view(first));
  rerender(view(next));
  finish({ code: 1, error_msg: 'offline' });
  await waitSchedule();
  rerender(view(next));
  await waitSchedule();
  expect(next).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining('offline'),
  );
  expect(first).not.toHaveBeenCalled();
  expect(background.fetchBundle).toHaveBeenCalledTimes(1);
  expect(background.loadScript).not.toHaveBeenCalled();
});

test('a cold island displays its main section even if background evaluation throws', async () => {
  const { main, background, renderer, finish } = setupFirstScreen(
    'cold-script',
    () => undefined,
  );
  background.loadScript = () => {
    throw Error('script failed');
  };
  const onError = rstest.fn();
  const { container } = render(
    <Island
      id='bad:id'
      entry={{ url: 'cold-script', name: 'card' }}
      props={{ title: 'Visible' }}
      onError={onError}
    />,
  );
  finish({ code: 0, url: 'resolved-cold' });
  await waitSchedule();
  expect(container.firstChild.id).toBe('bad:id');
  expect(container.querySelector('text')?.textContent).toBe('Visible');
  expect(main.lynx.loadScript).toHaveBeenCalledTimes(1);
  expect(renderer.onBackgroundReady).not.toHaveBeenCalled();
  expect(onError).toHaveBeenCalledExactlyOnceWith('Error: script failed');
});

test('duplicate and empty host ids target independent native containers', () => {
  const url = 'duplicate-host';
  const { main } = setupFirstScreen(url, resolve => resolve({ code: 0, url }));
  const query = rstest.spyOn(main.globalThis, '__QuerySelector');
  const ids = ['a.b:c', 'a.b:c', ''];
  const { container } = render(
    <view>
      {ids.map((id, i) => (
        <Island
          key={i}
          id={id}
          entry={{ url, name: 'card' }}
          props={{ title: String(i) }}
        />
      ))}
    </view>,
    { enableMainThread: true, enableBackgroundThread: false },
  );
  const nodes = Array.from(container.firstChild.children);
  expect(nodes.map(node => node.id)).toEqual(ids);
  expect(nodes.map(node => node.textContent)).toEqual(['0', '1', '2']);
  expect(nodes.every(node => !node.hasAttribute('lynx-island-owner'))).toBe(
    true,
  );
  expect(query).not.toHaveBeenCalled();
});

test('a first-screen snapshot rebuild releases the previous owner of the reused view', () => {
  const url = 'rebuild';
  const { island, renderer } = setupFirstScreen(
    url,
    resolve => resolve({ code: 0, url }),
  );
  renderer.dispose.mockImplementation(() => {
    globalThis.lynxTestingEnv.mainThread.elementTree.root.querySelector('text')
      ?.remove();
  });
  const { container } = render(island('Visible'), {
    enableMainThread: true,
    enableBackgroundThread: false,
  });
  const view = container.firstChild;
  globalThis.lynxTestingEnv.switchToMainThread();
  globalThis.updatePage({}, { reloadTemplate: true });
  expect(container.firstChild).toBe(view);
  expect(view.querySelectorAll('text')).toHaveLength(1);
  expect(renderer.dispose).toHaveBeenCalledTimes(1);
  expect(renderer.render).toHaveBeenCalledTimes(2);
});

function countRefBindings(element) {
  'main thread';
  const count = Number(element.getAttribute('ref-count') ?? 0);
  element.setAttribute('ref-count', count + 1);
  return () => element.setAttribute('released', 'yes');
}

test('a stable user ref stays bound through prop updates and unbinds once on unmount', async () => {
  const url = 'stable-ref';
  const { finish, renderer } = setupFirstScreen(
    url,
    resolve => resolve({ code: 0, url }),
  );
  const ui = title => (
    <Island
      main-thread:ref={countRefBindings}
      entry={{ url, name: 'card' }}
      props={{ title }}
    />
  );
  const { container, rerender, unmount } = render(ui('First'), {
    enableMainThread: true,
  });
  const node = container.firstChild;
  rerender(ui('Second'));
  await waitSchedule();
  rerender(ui('Second'));
  await waitSchedule();
  expect(renderer.update).toHaveBeenCalledTimes(2);
  finish({ code: 0, url });
  await waitSchedule();
  expect(node.getAttribute('ref-count')).toBe('1');
  expect(node.getAttribute('released')).toBeNull();
  unmount();
  await waitSchedule();
  expect(node.getAttribute('released')).toBe('yes');
});

function throwingRef(element) {
  'main thread';
  if (element) throw Error('ref attach');
  throw Error('ref cleanup');
}

test('ref and disposal errors are reported without interrupting entry replacement or unmount', async () => {
  const { main, background, renderer } = setupFirstScreen(
    'throwing-ref',
    () => undefined,
  );
  background.fetchBundle = url => Promise.resolve({ code: 0, url });
  const next = { render: rstest.fn(), dispose: rstest.fn() };
  main.lynx.loadScript = section => ({
    create: () => section === 'one__main-thread' ? renderer : next,
  });
  renderer.dispose.mockImplementation(() => {
    throw Error('old disposal');
  });
  const errors = [];
  const ui = name => (
    <Island
      main-thread:ref={throwingRef}
      entry={{ url: 'throwing-ref', name }}
      props={{ title: name }}
      onError={message => errors.push(message)}
    />
  );
  const { rerender } = render(ui('one'));
  await waitSchedule();
  rerender(ui('two'));
  await waitSchedule();
  expect(renderer.dispose).toHaveBeenCalledTimes(1);
  expect(next.render).toHaveBeenCalledTimes(1);
  // Keep the host page alive and run its queued cleanup on the simulated main thread.
  rerender(<view />);
  globalThis.lynxTestingEnv.switchToMainThread();
  await Promise.resolve();
  globalThis.lynxTestingEnv.switchToBackgroundThread();
  await waitSchedule();
  expect(next.dispose).toHaveBeenCalledTimes(1);
  expect(errors).toEqual(
    expect.arrayContaining([
      'Error: ref attach',
      'Error: old disposal',
      'Error: ref cleanup',
    ]),
  );
});

test('fallback renders loading on first screen and swaps to the island once loaded', async () => {
  const url = 'fallback-loading';
  const { renderer, finish } = setupFirstScreen(url, () => undefined);
  const states = [];
  const { container } = render(
    <Island
      id='host-box'
      entry={{ url, name: 'card' }}
      props={{ title: 'Loaded' }}
      fallback={state => {
        states.push(state);
        return (
          <text>
            {state.status === 'error' ? `err:${state.error}` : 'loading'}
          </text>
        );
      }}
    />,
    { enableMainThread: true, enableBackgroundThread: true },
  );
  expect(container.firstChild.id).toBe('host-box');
  expect(container.querySelector('text')?.textContent).toBe('loading');
  expect(renderer.render).not.toHaveBeenCalled();

  finish({ code: 0, url });
  await waitSchedule();
  expect(container.firstChild.id).toBe('host-box');
  expect(container.querySelector('text')?.textContent).toBe('Loaded');
  expect(renderer.render).toHaveBeenCalledTimes(1);
  expect(states.every(state => state.status === 'loading')).toBe(true);
});

test('fallback transitions from loading to error on failed download and persists across rerenders and remounts', async () => {
  const url = 'fallback-fetch-error';
  const { finish } = setupFirstScreen(url, () => undefined);
  const onError = rstest.fn();
  const renderFallback = rstest.fn(state => (
    <text>
      {state.status === 'error' ? `err:${state.error}` : 'loading'}
    </text>
  ));
  const ui = title => (
    <Island
      entry={{ url, name: 'card' }}
      props={{ title }}
      onError={onError}
      fallback={renderFallback}
    />
  );

  const { container, rerender } = render(ui('First'));
  await waitSchedule();
  expect(container.querySelector('text')?.textContent).toBe('loading');

  finish({ code: 1, error_msg: 'offline' });
  await waitSchedule();
  expect(container.querySelector('text')?.textContent).toContain('err:');
  expect(container.querySelector('text')?.textContent).toContain('offline');
  expect(onError).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining('offline'),
  );

  // Stays in error state on rerender without reporting again.
  rerender(ui('Second'));
  await waitSchedule();
  expect(container.querySelector('text')?.textContent).toContain('offline');
  expect(onError).toHaveBeenCalledTimes(1);

  // Remounting the same failed URL transitions to error and reports once.
  rerender(<view />);
  await waitSchedule();
  rerender(ui('Third'));
  await waitSchedule();
  expect(container.querySelector('text')?.textContent).toContain('offline');
  expect(onError).toHaveBeenCalledTimes(2);
});

test('fallback shows error when main-thread mount throws and recovers when switching entries', async () => {
  inlineModules.main.registerInlineIsland('broken', () => ({
    create: () => ({
      render() {
        throw Error('render boom');
      },
      update: rstest.fn(),
      dispose: rstest.fn(),
    }),
  }));
  inlineModules.background.registerInlineIsland('broken', () => ({}));
  inlineModules.main.registerInlineIsland('healthy', () => ({
    create: () => ({
      render(context, { title }) {
        const tree = globalThis.lynxTestingEnv.mainThread.elementTree;
        const text = tree.__CreateElement('text', 0);
        tree.__SetAttribute(text, 'text', title);
        tree.__AppendElement(context.container, text);
      },
      update: rstest.fn(),
      dispose: rstest.fn(),
    }),
  }));
  inlineModules.background.registerInlineIsland('healthy', () => ({}));

  const onError = rstest.fn();
  const ui = name => (
    <Island
      entry={{ name }}
      props={{ title: 'Healthy' }}
      onError={onError}
      fallback={state => (
        <text>
          {state.status === 'error' ? `err:${state.error}` : 'loading'}
        </text>
      )}
    />
  );

  const { container, rerender } = render(ui('broken'), {
    enableMainThread: true,
    enableBackgroundThread: true,
  });
  await waitSchedule();
  expect(container.querySelector('text')?.textContent).toBe(
    'err:Error: render boom',
  );
  expect(onError).toHaveBeenCalledExactlyOnceWith('Error: render boom');

  rerender(ui('healthy'));
  await waitSchedule();
  expect(container.querySelector('text')?.textContent).toBe('Healthy');
});

test('fallback is skipped for ready inline bundles and stays hidden when only background evaluation throws', async () => {
  const url = 'fallback-bg-error';
  const { background, finish } = setupFirstScreen(url, () => undefined);
  background.loadScript = () => {
    throw Error('bg boom');
  };
  const onError = rstest.fn();
  const renderFallback = rstest.fn(state => (
    <text>{state.status === 'error' ? state.error : 'loading'}</text>
  ));

  const { container } = render(
    <Island
      entry={{ url, name: 'card' }}
      props={{ title: 'Main Visible' }}
      onError={onError}
      fallback={renderFallback}
    />,
  );
  await waitSchedule();
  expect(container.querySelector('text')?.textContent).toBe('loading');

  finish({ code: 0, url });
  await waitSchedule();
  expect(container.querySelector('text')?.textContent).toBe('Main Visible');
  expect(onError).toHaveBeenCalledExactlyOnceWith('Error: bg boom');
  expect(renderFallback.mock.calls.every(([s]) => s.status === 'loading')).toBe(
    true,
  );
});

test('static fallback node renders while loading and switching from a mounted island to a pending entry shows loading', async () => {
  inlineModules.main.registerInlineIsland('ready', () => ({
    create: () => ({
      render(context, { title }) {
        const tree = globalThis.lynxTestingEnv.mainThread.elementTree;
        const text = tree.__CreateElement('text', 0);
        tree.__SetAttribute(text, 'text', title);
        tree.__AppendElement(context.container, text);
      },
      update: rstest.fn(),
      dispose: rstest.fn(),
    }),
  }));
  inlineModules.background.registerInlineIsland('ready', () => ({}));

  const url = 'fallback-switch-pending';
  const { renderer, finish } = setupFirstScreen(url, () => undefined);
  const { container, rerender } = render(
    <Island
      entry={{ name: 'ready' }}
      props={{ title: 'Inline Ready' }}
      fallback={<text>Static Loading</text>}
    />,
    { enableMainThread: true, enableBackgroundThread: true },
  );
  await waitSchedule();
  expect(container.querySelector('text')?.textContent).toBe('Inline Ready');

  rerender(
    <Island
      entry={{ url, name: 'card' }}
      props={{ title: 'External Ready' }}
      fallback={<text>Static Loading</text>}
    />,
  );
  await waitSchedule();
  expect(container.querySelector('text')?.textContent).toBe('Static Loading');
  expect(renderer.render).not.toHaveBeenCalled();

  finish({ code: 0, url });
  await waitSchedule();
  expect(container.querySelector('text')?.textContent).toBe('External Ready');
  expect(renderer.render).toHaveBeenCalledTimes(1);
});

test('fallback retry clears a cached download failure, refetches once, and ignores stale calls', async () => {
  const url = 'fallback-retry-download';
  const { background, renderer } = setupFirstScreen(url, () => undefined);
  const resolvers = [];
  background.fetchBundle = rstest.fn(() => ({
    then(resolve) {
      resolvers.push(resolve);
    },
  }));
  const onError = rstest.fn();
  let lastRetry;
  const { container } = render(
    <Island
      entry={{ url, name: 'card' }}
      props={{ title: 'Recovered' }}
      onError={onError}
      fallback={state => {
        if (state.status === 'error') {
          lastRetry = state.retry;
          return <text bindtap={state.retry}>{`err:${state.error}`}</text>;
        }
        return <text>loading</text>;
      }}
    />,
  );
  await waitSchedule();
  expect(container.querySelector('text')?.textContent).toBe('loading');
  expect(background.fetchBundle).toHaveBeenCalledTimes(1);

  resolvers[0]({ code: 1, error_msg: 'offline' });
  await waitSchedule();
  expect(container.querySelector('text')?.textContent).toContain('offline');
  expect(onError).toHaveBeenCalledTimes(1);

  // Rapid duplicate calls to the same retry callback only trigger one refetch.
  const firstRetry = lastRetry;
  firstRetry();
  firstRetry();
  await waitSchedule();
  expect(container.querySelector('text')?.textContent).toBe('loading');
  expect(background.fetchBundle).toHaveBeenCalledTimes(2);

  // A second failure reports again and provides a working retry callback.
  resolvers[1]({ code: 1, error_msg: 'timeout' });
  await waitSchedule();
  expect(container.querySelector('text')?.textContent).toContain('timeout');
  expect(onError).toHaveBeenCalledTimes(2);

  const secondRetry = lastRetry;
  secondRetry();
  await waitSchedule();
  expect(container.querySelector('text')?.textContent).toBe('loading');
  expect(background.fetchBundle).toHaveBeenCalledTimes(3);

  resolvers[2]({ code: 0, url });
  await waitSchedule();
  expect(container.querySelector('text')?.textContent).toBe('Recovered');
  expect(renderer.render).toHaveBeenCalledTimes(1);

  // Calling an old retry callback after recovery is a no-op.
  firstRetry();
  secondRetry();
  await waitSchedule();
  expect(background.fetchBundle).toHaveBeenCalledTimes(3);
  expect(container.querySelector('text')?.textContent).toBe('Recovered');
});

test('fallback retry called after unmount is a no-op', async () => {
  const url = 'fallback-retry-unmounted';
  const { background, finish } = setupFirstScreen(url, () => undefined);
  let capturedRetry;
  const { rerender } = render(
    <Island
      entry={{ url, name: 'card' }}
      props={{ title: 'Unmounted' }}
      onError={() => undefined}
      fallback={state => {
        if (state.status === 'error') capturedRetry = state.retry;
        return <text>{state.status}</text>;
      }}
    />,
  );
  await waitSchedule();
  finish({ code: 1, error_msg: 'offline' });
  await waitSchedule();
  expect(typeof capturedRetry).toBe('function');

  rerender(<view />);
  await waitSchedule();
  capturedRetry();
  await waitSchedule();
  expect(background.fetchBundle).toHaveBeenCalledTimes(1);
});

test('a failed sibling island keeps its error fallback after another sibling recovers the shared bundle until retried', async () => {
  const url = 'shared-recovery';
  const { main, background } = setupFirstScreen(url, () => undefined);
  const resolvers = [];
  background.fetchBundle = rstest.fn(() => ({
    then(resolve) {
      resolvers.push(resolve);
    },
  }));
  const renderers = {
    alpha: {
      render: rstest.fn(),
      update: rstest.fn(),
      onBackgroundReady: rstest.fn(),
      dispose: rstest.fn(),
    },
    beta: {
      render: rstest.fn(),
      update: rstest.fn(),
      onBackgroundReady: rstest.fn(),
      dispose: rstest.fn(),
    },
  };
  main.lynx.loadScript = section => ({
    create: () =>
      section === 'alpha__main-thread' ? renderers.alpha : renderers.beta,
  });

  let retryAlpha;
  let retryBeta;
  const ui = tick => (
    <view>
      <Island
        entry={{ url, name: 'alpha' }}
        props={{ tick }}
        onError={() => undefined}
        fallback={state => {
          if (state.status === 'error') retryAlpha = state.retry;
          return <text>{`alpha:${state.status}`}</text>;
        }}
      />
      <Island
        entry={{ url, name: 'beta' }}
        props={{ tick }}
        onError={() => undefined}
        fallback={state => {
          if (state.status === 'error') retryBeta = state.retry;
          return <text>{`beta:${state.status}`}</text>;
        }}
      />
    </view>
  );

  const { container, rerender } = render(ui(0));
  await waitSchedule();
  resolvers[0]({ code: 1, error_msg: 'offline' });
  await waitSchedule();
  expect(typeof retryAlpha).toBe('function');
  expect(typeof retryBeta).toBe('function');

  retryAlpha();
  await waitSchedule();
  resolvers[1]({ code: 0, url });
  await waitSchedule();

  // Rerendering sibling beta keeps its error fallback instead of half-mounting without backgroundReady.
  rerender(ui(1));
  await waitSchedule();
  expect(renderers.alpha.onBackgroundReady).toHaveBeenCalledTimes(1);
  expect(renderers.beta.render).not.toHaveBeenCalled();
  expect(container.textContent).toContain('beta:error');

  // Retrying sibling beta reuses the warm cache and initializes its background entry without refetching.
  retryBeta();
  await waitSchedule();
  expect(background.fetchBundle).toHaveBeenCalledTimes(2);
  expect(renderers.beta.render).toHaveBeenCalledTimes(1);
  expect(renderers.beta.onBackgroundReady).toHaveBeenCalledTimes(1);
  expect(background.loadScript).toHaveBeenCalledWith('alpha', {
    bundleName: url,
  });
  expect(background.loadScript).toHaveBeenCalledWith('beta', {
    bundleName: url,
  });
});

test('switching from a mounted island to a pending fallback preserves main-thread ref and forwards fallback ref errors', async () => {
  inlineModules.main.registerInlineIsland('ref-ready', () => ({
    create: () => ({
      render: rstest.fn(),
      update: rstest.fn(),
      dispose: rstest.fn(),
    }),
  }));
  inlineModules.background.registerInlineIsland('ref-ready', () => ({}));

  const url = 'ref-pending';
  setupFirstScreen(url, () => undefined);
  const errors = [];
  let markRefAlive;
  function Host({ entry, useThrowingRef }) {
    const ref = useMainThreadRef(null);
    markRefAlive = runOnMainThread(tag => {
      'main thread';
      ref.current?.setAttribute('ref-alive', tag);
    });
    return (
      <Island
        main-thread:ref={useThrowingRef ? throwingRef : ref}
        entry={entry}
        props={{}}
        fallback={<text>loading</text>}
        onError={msg => errors.push(msg)}
      />
    );
  }

  const { container, rerender } = render(
    <Host entry={{ name: 'ref-ready' }} useThrowingRef={false} />,
  );
  await waitSchedule();
  await markRefAlive('initial');
  expect(container.firstChild.getAttribute('ref-alive')).toBe('initial');

  // Switch to pending external entry: old island cleanup must not clear fallback ref.
  rerender(
    <Host entry={{ url, name: 'card' }} useThrowingRef={false} />,
  );
  globalThis.lynxTestingEnv.switchToMainThread();
  await Promise.resolve();
  globalThis.lynxTestingEnv.switchToBackgroundThread();
  await waitSchedule();
  expect(container.querySelector('text')?.textContent).toBe('loading');
  await markRefAlive('fallback');
  expect(container.firstChild.getAttribute('ref-alive')).toBe('fallback');

  // Throwing main-thread:ref while fallback is displayed reports through onError.
  rerender(
    <Host entry={{ url, name: 'card' }} useThrowingRef />,
  );
  await waitSchedule();
  expect(errors).toContain('Error: ref attach');
});

test('removing fallback to allow a successful remount clears the previous mount error', async () => {
  let attempts = 0;
  inlineModules.main.registerInlineIsland('recover-toggle', () => ({
    create: () => ({
      render(context, { title }) {
        if (++attempts === 1) throw Error('first render failed');
        const tree = globalThis.lynxTestingEnv.mainThread.elementTree;
        const text = tree.__CreateElement('text', 0);
        tree.__SetAttribute(text, 'text', title);
        tree.__AppendElement(context.container, text);
      },
      update: rstest.fn(),
      dispose: rstest.fn(),
    }),
  }));
  inlineModules.background.registerInlineIsland('recover-toggle', () => ({}));

  const fallback = state => (
    <text>{state.status === 'error' ? `err:${state.error}` : 'loading'}</text>
  );
  const { container, rerender } = render(
    <Island
      entry={{ name: 'recover-toggle' }}
      props={{ title: 'Healthy' }}
      fallback={fallback}
      onError={() => undefined}
    />,
  );
  await waitSchedule();
  expect(container.querySelector('text')?.textContent).toBe(
    'err:Error: first render failed',
  );

  // Disable fallback so the island container mounts and succeeds on attempt 2.
  rerender(
    <Island
      entry={{ name: 'recover-toggle' }}
      props={{ title: 'Healthy' }}
      onError={() => undefined}
    />,
  );
  await waitSchedule();
  expect(container.querySelector('text')?.textContent).toBe('Healthy');

  // Restoring fallback keeps showing the healthy mounted island.
  rerender(
    <Island
      entry={{ name: 'recover-toggle' }}
      props={{ title: 'Healthy' }}
      fallback={fallback}
      onError={() => undefined}
    />,
  );
  await waitSchedule();
  expect(container.querySelector('text')?.textContent).toBe('Healthy');
});

test('onMetrics emits once with loadDuration and native PipelineEntry and cleans up observer on unmount', async () => {
  const url = 'metrics-full';
  const { finish } = setupFirstScreen(url, () => undefined);
  const background = globalThis.lynxTestingEnv.backgroundThread.lynx;
  let observerCallback;
  const observe = rstest.fn();
  const disconnect = rstest.fn();
  const originalPerformance = background.performance;
  background.performance = {
    createObserver: rstest.fn(cb => {
      observerCallback = cb;
      return { observe, disconnect };
    }),
  };

  try {
    const received = [];
    const { container, unmount } = render(
      <Island
        entry={{ url, name: 'card' }}
        props={{ title: 'Timed' }}
        onMetrics={m => received.push(m)}
      />,
    );
    await waitSchedule();
    expect(observe).toHaveBeenCalledWith(['pipeline']);
    // No auto timing flag while bundle is still pending.
    expect(container.firstChild.getAttribute('__lynx_timing_flag')).toBeNull();

    finish({ code: 0, url });
    await waitSchedule();
    // Waits for the native pipeline entry when createObserver is supported.
    expect(received).toEqual([]);

    const timingFlag = container.firstChild.getAttribute('__lynx_timing_flag');
    expect(typeof timingFlag).toBe('string');
    expect(timingFlag.length).toBeGreaterThan(0);

    const pipelineEntry = {
      entryType: 'pipeline',
      name: 'pipeline',
      typeResolved: true,
      identifier: timingFlag,
      pipelineStart: 100,
      mtsRenderStart: 102,
      mtsRenderEnd: 108,
      layoutStart: 110,
      layoutEnd: 115,
      paintEnd: 125,
      pipelineEnd: 125,
    };
    // Unrelated entry is ignored; matching entry emits once.
    observerCallback({
      entryType: 'pipeline',
      identifier: 'other-flag',
      paintEnd: 99,
    });
    observerCallback(pipelineEntry);
    observerCallback(pipelineEntry);

    expect(received).toHaveLength(1);
    expect(received[0].cacheHit).toBe(false);
    expect(received[0].loadDuration).toBeGreaterThanOrEqual(0);
    expect(received[0].pipeline).toBe(pipelineEntry);

    unmount();
    await waitSchedule();
    expect(disconnect).toHaveBeenCalledTimes(1);
  } finally {
    background.performance = originalPerformance;
  }
});

test('onMetrics preserves custom __lynx_timing_flag, flushes on unmount before paint, falls back without PerformanceObserver, and reports load/mount errors once', async () => {
  inlineModules.main.registerInlineIsland('inline-metrics', () => ({
    create: () => ({
      render(context, { title }) {
        const tree = globalThis.lynxTestingEnv.mainThread.elementTree;
        const text = tree.__CreateElement('text', 0);
        tree.__SetAttribute(text, 'text', title);
        tree.__AppendElement(context.container, text);
      },
      onBackgroundReady: rstest.fn(),
      update: rstest.fn(),
      dispose: rstest.fn(),
    }),
  }));
  inlineModules.background.registerInlineIsland('inline-metrics', () => ({}));

  const background = globalThis.lynxTestingEnv.backgroundThread.lynx;
  let observerCallback;
  const originalPerformance = background.performance;
  background.performance = {
    createObserver: rstest.fn(cb => {
      observerCallback = cb;
      return { observe: rstest.fn(), disconnect: rstest.fn() };
    }),
  };

  try {
    const received = [];
    const first = render(
      <Island
        __lynx_timing_flag='custom_fmp_flag'
        entry={{ name: 'inline-metrics' }}
        props={{ title: 'Fast' }}
        onMetrics={m => received.push(m)}
      />,
      { enableMainThread: true, enableBackgroundThread: true },
    );
    await waitSchedule();
    expect(first.container.firstChild.getAttribute('__lynx_timing_flag')).toBe(
      'custom_fmp_flag',
    );
    expect(received).toEqual([]);

    observerCallback({
      entryType: 'pipeline',
      identifier: 'custom_fmp_flag',
      paintEnd: 200,
    });
    expect(received).toHaveLength(1);
    expect(received[0].cacheHit).toBe(true);
    expect(received[0].loadDuration).toBeGreaterThanOrEqual(0);
    expect(received[0].pipeline?.paintEnd).toBe(200);
    first.unmount();
    await waitSchedule();

    // Unmounting after load completes but before paint arrives flushes loadDuration once.
    const earlyUnmount = [];
    const { unmount } = render(
      <Island
        entry={{ name: 'inline-metrics' }}
        props={{ title: 'EarlyExit' }}
        onMetrics={m => earlyUnmount.push(m)}
      />,
    );
    await waitSchedule();
    expect(earlyUnmount).toEqual([]);
    unmount();
    await waitSchedule();
    expect(earlyUnmount).toHaveLength(1);
    expect(earlyUnmount[0].cacheHit).toBe(true);
    expect(earlyUnmount[0].loadDuration).toBeGreaterThanOrEqual(0);
    expect(earlyUnmount[0].pipeline).toBeUndefined();
    expect(earlyUnmount[0].error).toBeUndefined();
  } finally {
    background.performance = originalPerformance;
  }

  // Without PerformanceObserver, onMetrics still fires once after load completes.
  const fallbackMetrics = [];
  render(
    <Island
      entry={{ name: 'inline-metrics' }}
      props={{ title: 'NoObserver' }}
      onMetrics={m => fallbackMetrics.push(m)}
    />,
  );
  await waitSchedule();
  expect(fallbackMetrics).toHaveLength(1);
  expect(fallbackMetrics[0].cacheHit).toBe(true);
  expect(fallbackMetrics[0].loadDuration).toBeGreaterThanOrEqual(0);
  expect(fallbackMetrics[0].pipeline).toBeUndefined();

  // Fetch failures emit once with error + loadDuration, and synchronous exceptions route to onError.
  const url = 'metrics-error';
  const { finish } = setupFirstScreen(url, () => undefined);
  const errors = [];
  const failedMetrics = [];
  render(
    <Island
      entry={{ url, name: 'card' }}
      props={{}}
      onError={msg => errors.push(msg)}
      onMetrics={m => {
        failedMetrics.push(m);
        throw Error('metrics boom');
      }}
    />,
  );
  await waitSchedule();
  finish({ code: 1, error_msg: 'offline' });
  await waitSchedule();
  expect(failedMetrics).toHaveLength(1);
  expect(failedMetrics[0].error).toContain('offline');
  expect(failedMetrics[0].loadDuration).toBeGreaterThanOrEqual(0);
  expect(errors).toEqual(
    expect.arrayContaining([
      'Error: metrics boom',
      expect.stringContaining('offline'),
    ]),
  );
});

test('fallback retry remounts after a transient main-thread mount error', async () => {
  let attempts = 0;
  inlineModules.main.registerInlineIsland('flaky', () => ({
    create: () => ({
      render(context, { title }) {
        if (++attempts === 1) throw Error('transient mount error');
        const tree = globalThis.lynxTestingEnv.mainThread.elementTree;
        const text = tree.__CreateElement('text', 0);
        tree.__SetAttribute(text, 'text', title);
        tree.__AppendElement(context.container, text);
      },
      update: rstest.fn(),
      dispose: rstest.fn(),
    }),
  }));
  inlineModules.background.registerInlineIsland('flaky', () => ({}));

  const onError = rstest.fn();
  const { container } = render(
    <Island
      entry={{ name: 'flaky' }}
      props={{ title: 'Mounted on retry' }}
      onError={onError}
      fallback={state =>
        state.status === 'error'
          ? (
            <text id='retry-btn' bindtap={state.retry}>
              {state.error}
            </text>
          )
          : <text>loading</text>}
    />,
  );
  await waitSchedule();
  expect(container.querySelector('text')?.textContent).toBe(
    'Error: transient mount error',
  );
  expect(onError).toHaveBeenCalledExactlyOnceWith(
    'Error: transient mount error',
  );

  fireEvent.tap(container.querySelector('#retry-btn'));
  await waitSchedule();
  expect(container.querySelector('text')?.textContent).toBe('Mounted on retry');
});

test('mount failure without fallback reports onError once and does not retry mountIsland', async () => {
  const url = 'broken-no-fallback';
  const { renderer, finish } = setupFirstScreen(url, () => undefined);
  renderer.render.mockImplementation(() => {
    throw Error('no-fallback boom');
  });

  const onError = rstest.fn();
  render(
    <Island
      entry={{ url, name: 'card' }}
      props={{ title: 'Broken' }}
      onError={onError}
    />,
  );
  await waitSchedule();
  finish({ code: 0, url });
  await waitSchedule();
  expect(renderer.render).toHaveBeenCalledTimes(1);
  expect(onError).toHaveBeenCalledExactlyOnceWith('Error: no-fallback boom');
});

test('stale retry callback after mount recovery does not rotate instanceId or break onEvent', async () => {
  let attempts = 0;
  let capturedInstanceId;
  inlineModules.main.registerInlineIsland('recover-event', () => ({
    create: () => ({
      render(context, { title }) {
        if (++attempts === 1) throw Error('first mount boom');
        const tree = globalThis.lynxTestingEnv.mainThread.elementTree;
        const text = tree.__CreateElement('text', 0);
        tree.__SetAttribute(text, 'text', title);
        tree.__AppendElement(context.container, text);
      },
      onBackgroundReady(_props, context) {
        capturedInstanceId = context?.instanceId;
      },
      update: rstest.fn(),
      dispose: rstest.fn(),
    }),
  }));
  inlineModules.background.registerInlineIsland('recover-event', () => ({}));

  const events = [];
  let staleRetry;
  const { rerender } = render(
    <Island
      entry={{ name: 'recover-event' }}
      props={{ title: 'Healthy' }}
      onEvent={event => events.push(event)}
      onError={() => undefined}
      fallback={state => {
        if (state.status === 'error') staleRetry = state.retry;
        return <text>{state.status}</text>;
      }}
    />,
  );
  await waitSchedule();
  expect(typeof staleRetry).toBe('function');

  // Removing fallback lets the mount recover on the same instanceId.
  rerender(
    <Island
      entry={{ name: 'recover-event' }}
      props={{ title: 'Healthy' }}
      onEvent={event => events.push(event)}
      onError={() => undefined}
    />,
  );
  await waitSchedule();
  expect(typeof capturedInstanceId).toBe('string');

  // Calling the old retry callback must be a no-op and keep onEvent connected.
  staleRetry();
  await waitSchedule();
  emitIslandEvent(capturedInstanceId, { type: 'ping' });
  expect(events).toEqual([{ type: 'ping' }]);
});

test('first-screen sync island with fallback survives hydration without disposing', async () => {
  const entry = 'https://example.com/first-frame-fallback-sync';
  const resolved = entry + '.bundle';
  const wait = rstest.fn(() => ({ code: 0, url: resolved }));
  const { background, create, renderer } = setupFirstScreen(
    entry,
    () => undefined,
    wait,
  );
  background.fetchBundle = rstest.fn(() => ({
    then: () => undefined,
    wait,
  }));
  const ui = title => (
    <Island
      entry={{ url: entry, name: 'card', mode: 'sync' }}
      props={{ title }}
      fallback={state => <text>{`fallback:${state.status}`}</text>}
    />
  );
  const { container } = render(ui('First'), {
    enableMainThread: true,
    enableBackgroundThread: false,
  });
  const text = container.querySelector('text');
  expect(text?.textContent).toBe('First');

  render(ui('First'), { isRerender: true });
  await waitSchedule();
  expect(container.querySelector('text')).toBe(text);
  expect(create).toHaveBeenCalledTimes(1);
  expect(renderer.render).toHaveBeenCalledTimes(1);
  expect(renderer.dispose).not.toHaveBeenCalled();
  expect(renderer.onBackgroundReady).toHaveBeenCalledTimes(1);
});

test('first-screen cached async island with fallback warms cache without tearing down on async hydration', async () => {
  const entry = 'https://example.com/first-frame-fallback-cached-async';
  const resolved = entry + '.bundle';
  const { main, create, renderer, finish } = setupFirstScreen(
    entry,
    resolve => resolve({ code: 0, url: resolved }),
  );
  const ui = title => (
    <Island
      entry={{ url: entry, name: 'card' }}
      props={{ title }}
      fallback={state => <text>{`fallback:${state.status}`}</text>}
    />
  );
  // First screen warms the native cache and renders fallback instead of mounting eagerly.
  const { container } = render(ui('First'), {
    enableMainThread: true,
    enableBackgroundThread: false,
  });
  expect(main.lynx.fetchBundle).toHaveBeenCalledWith(entry, {});
  expect(container.querySelector('text')?.textContent).toBe('fallback:loading');
  expect(renderer.render).not.toHaveBeenCalled();

  // Hydration stays on fallback while BTS fetchBundle resolves asynchronously, then mounts once.
  render(ui('First'), { isRerender: true });
  await waitSchedule();
  expect(container.querySelector('text')?.textContent).toBe('fallback:loading');
  expect(renderer.dispose).not.toHaveBeenCalled();

  finish({ code: 0, url: resolved });
  await waitSchedule();
  expect(container.querySelector('text')?.textContent).toBe('First');
  expect(create).toHaveBeenCalledTimes(1);
  expect(renderer.render).toHaveBeenCalledTimes(1);
  expect(renderer.dispose).not.toHaveBeenCalled();
  expect(renderer.onBackgroundReady).toHaveBeenCalledTimes(1);
});

test('fallback omits custom __lynx_timing_flag until loaded and cold sync loads report cacheHit false', async () => {
  const url = 'metrics-fallback-flag';
  const { finish } = setupFirstScreen(url, () => undefined);
  const first = render(
    <Island
      __lynx_timing_flag='custom_flag'
      entry={{ url, name: 'card' }}
      props={{ title: 'Loaded' }}
      fallback={<text>loading</text>}
    />,
  );
  await waitSchedule();
  expect(first.container.firstChild.getAttribute('__lynx_timing_flag'))
    .toBeNull();

  finish({ code: 0, url });
  await waitSchedule();
  expect(first.container.firstChild.getAttribute('__lynx_timing_flag')).toBe(
    'custom_flag',
  );
  first.unmount();
  await waitSchedule();

  // A cold sync bundle resolved via wait() is not a cache hit.
  const syncUrl = 'metrics-cold-sync';
  const wait = rstest.fn(() => ({ code: 0, url: syncUrl }));
  const { background } = setupFirstScreen(syncUrl, () => undefined, wait);
  background.fetchBundle = rstest.fn(() => ({ then: () => undefined, wait }));
  const syncMetrics = [];
  render(
    <Island
      entry={{ url: syncUrl, name: 'card', mode: 'sync' }}
      props={{ title: 'Sync' }}
      onMetrics={m => syncMetrics.push(m)}
    />,
  );
  await waitSchedule();
  expect(syncMetrics).toHaveLength(1);
  expect(syncMetrics[0].cacheHit).toBe(false);
});
