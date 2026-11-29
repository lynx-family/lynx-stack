// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import assert from 'node:assert/strict';

import { afterEach, test } from '@rstest/core';

import {
  initializeIslandBackground,
  mountIsland,
  requestIslandBundle,
} from '@lynx-js/islands';

const restorers = [];
afterEach(() => {
  for (const restore of restorers.splice(0)) restore();
});

function globals(values) {
  for (const [key, value] of Object.entries(values)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    restorers.push(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else delete globalThis[key];
    });
  }
}

test('a first-frame request can retry a miss and reuse a later success', () => {
  let finish;
  let fetches = 0;
  globals({
    lynx: {
      fetchBundle() {
        fetches++;
        return {
          then(resolve) {
            finish = resolve;
          },
        };
      },
    },
  });
  assert.equal(requestIslandBundle('first-frame'), undefined);
  assert.equal(requestIslandBundle('first-frame'), undefined);
  assert.equal(fetches, 1);
  finish({ code: 1, error_msg: 'offline' });
  assert.equal(requestIslandBundle('first-frame'), undefined);
  finish({ code: 0, url: 'resolved-first-frame' });
  assert.equal(requestIslandBundle('first-frame'), 'resolved-first-frame');
  assert.equal(fetches, 2);
});

test('concurrent consumers share the fetch and evaluate each resolved background section once', async () => {
  const fetches = [];
  const sections = [];
  let finish;
  globals({
    lynx: {
      fetchBundle(entry) {
        fetches.push(entry);
        return {
          then(resolve) {
            finish = resolve;
          },
        };
      },
      getCustomSectionSync(key, bundle) {
        assert.deepEqual([key, bundle], ['__sectionMap', 'resolved']);
        return { math: 'math.123' };
      },
      loadScript(name, { bundleName }) {
        sections.push([name, bundleName]);
        return { name };
      },
    },
  });
  assert.equal(requestIslandBundle('requested'), undefined);
  const first = initializeIslandBackground('requested', 'math');
  const second = initializeIslandBackground('requested', 'math');
  const third = initializeIslandBackground('requested', 'card');
  finish({ code: 0, url: 'resolved' });
  assert.equal(await first, await second);
  assert.equal(await third, 'resolved');
  assert.deepEqual(fetches, ['requested']);
  assert.deepEqual(sections, [['math.123', 'resolved'], ['card', 'resolved']]);
});

test('a failed fetch or script evaluation can be retried', async () => {
  let fetches = 0;
  let loads = 0;
  globals({
    lynx: {
      fetchBundle() {
        return {
          then(resolve) {
            resolve(
              ++fetches === 1
                ? { code: 1, error_msg: 'offline' }
                : { code: 0, url: 'retried' },
            );
          },
        };
      },
      loadScript() {
        if (++loads === 1) throw Error('script failed');
        return 42;
      },
    },
  });
  await assert.rejects(initializeIslandBackground('retry', 'math'), /offline/);
  await assert.rejects(
    initializeIslandBackground('retry', 'math'),
    /script failed/,
  );
  assert.equal(await initializeIslandBackground('retry', 'math'), 'retried');
  assert.equal(fetches, 2);
  assert.equal(loads, 2);
});

test('two mounts share script and CSS and own independent renderers', () => {
  const calls = [];
  let count = 0;
  globals({
    lynx: {
      loadScript: (name, { bundleName }) => {
        calls.push([name, bundleName]);
        return {
          create() {
            const id = ++count;
            return {
              render(selector, props) {
                calls.push([id, selector, props]);
              },
              update(props) {
                calls.push([id, props]);
              },
              dispose() {
                calls.push([id, 'dispose']);
              },
            };
          },
        };
      },
    },
    __LoadStyleSheet(name, url) {
      calls.push([name, url]);
      return 0;
    },
    __AdoptStyleSheet(sheet) {
      calls.push(['adopt', sheet]);
    },
  });
  const first = mountIsland('resource', 'math', '#one', 'A');
  const second = mountIsland('resource', 'math', '#two', 'B');
  first.update('C');
  first.dispose();
  second.update('D');
  assert.deepEqual(calls, [
    ['math__main-thread', 'resource'],
    ['math:CSS', 'resource'],
    ['adopt', 0],
    [1, '#one', 'A'],
    [2, '#two', 'B'],
    [1, 'C'],
    [1, 'dispose'],
    [2, 'D'],
  ]);
});

test('an island without CSS can mount, and a partially mounted renderer is disposed on error', () => {
  let disposed = false;
  globals({
    lynx: {
      loadScript: () => ({
        create: () => ({
          render() {
            throw Error('render failed');
          },
          dispose() {
            disposed = true;
          },
        }),
      }),
    },
    __LoadStyleSheet: () => null,
    __AdoptStyleSheet: assert.fail,
  });
  assert.throws(
    () => mountIsland('no-css', 'card', '#one', {}),
    /render failed/,
  );
  assert.equal(disposed, true);
});

test('an inline island initializes once in the host card without fetching', async () => {
  const loads = [];
  globals({
    lynx: {
      fetchBundle: assert.fail,
      loadScript(name, { bundleName }) {
        loads.push([name, bundleName]);
      },
    },
  });
  assert.equal(requestIslandBundle(undefined), '__Card__');
  const results = await Promise.all([
    initializeIslandBackground(undefined, 'inline'),
    initializeIslandBackground(undefined, 'inline'),
  ]);
  assert.deepEqual(results, ['__Card__', '__Card__']);
  assert.deepEqual(loads, [['inline', '__Card__']]);
});
