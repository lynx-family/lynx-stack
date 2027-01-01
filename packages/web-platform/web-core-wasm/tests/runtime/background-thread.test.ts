// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Which background Worker a view joins, what the page posts there and when the
// Worker ends (`ts/runtime/background-worker.ts`, `background-thread.ts`), with a
// `Worker` that records what it is told.
//
// The Worker that the frames of a page share has to be seen with frames and a
// `SharedWorker`, in a browser.

import '../support/jsdom.ts';

import { beforeEach, expect, rstest, test } from '@rstest/core';

import { BackgroundThread } from '../../ts/runtime/background-thread.ts';
import { joinBackgroundWorker } from '../../ts/runtime/background-worker.ts';

const workers: RecordedWorker[] = [];
class RecordedWorker extends EventTarget {
  readonly posted: unknown[] = [];
  terminated = 0;
  constructor() {
    super();
    workers.push(this);
  }
  postMessage(message: unknown): void {
    this.posted.push(message);
  }
  terminate(): void {
    this.terminated += 1;
  }
}
Object.assign(globalThis, {
  Worker: RecordedWorker,
  window: globalThis,
  addEventListener() {},
  removeEventListener() {},
});

beforeEach(() => {
  workers.length = 0;
});

const failures: string[] = [];
const join = (group?: number, scope: 'document' | 'page' = 'document') =>
  joinBackgroundWorker(
    group,
    scope,
    ({ message }) => {
      failures.push(message);
    },
    () => undefined,
  );

const thread = (group?: number): BackgroundThread =>
  new BackgroundThread(join(group), {
    entryTemplateUrl: '/card.web.bundle',
    globalProps: { theme: 'dark' },
    nativeModulesMap: {},
    nativeModulesInitData: undefined,
    napiModulesMap: {},
    isProfiling: false,
  });

test('a view without a group has a Worker of its own, which ends with it', () => {
  const views = [join(), join()];
  expect(workers).toHaveLength(2);
  views[0]!.leave();
  expect(workers.map(({ terminated }) => terminated)).toEqual([1, 0]);
});

test('the views of a group share a Worker until the last one leaves, and a later view starts another', () => {
  const views = [join(3), join(3), join(4)];
  expect(workers).toHaveLength(2);
  views[0]!.leave();
  expect(workers[0]!.terminated).toBe(0);
  views[1]!.leave();
  expect(workers.map(({ terminated }) => terminated)).toEqual([1, 0]);
  join(3);
  expect(workers).toHaveLength(3);
});

test('the page scope needs a group', () => {
  const warn = rstest.spyOn(console, 'warn').mockReturnValue(undefined);
  join(undefined, 'page');
  expect(warn.mock.calls).toEqual([[
    '[lynx-web] lynx-group-scope="page" has no effect without lynx-group-id.',
  ]]);
  warn.mockRestore();
});

test('a Worker that cannot be loaded fails the view, and an error of its script does not', () => {
  join();
  workers[0]!.dispatchEvent(
    Object.assign(new Event('error'), { message: 'thrown' }),
  );
  expect(failures).toEqual([]);
  workers[0]!.dispatchEvent(new Event('error'));
  expect(failures).toEqual(['the BTS Worker failed to load']);
});

test('the start message has what the element and the bundle give', () => {
  const view = thread();
  view.prepare({ cardType: 'react', customSections: { a: 'b' } });
  expect(view.started).toBe(false);
  view.start({
    type: 'startBackground',
    initData: { b: 1 },
    systemInfo: { platform: 'web' },
  });
  expect(view.started).toBe(true);
  expect(workers[0]!.posted).toMatchObject([{
    entryTemplateUrl: '/card.web.bundle',
    globalProps: { theme: 'dark' },
    cardType: 'react',
    customSections: { a: 'b' },
    initData: { b: 1 },
    systemInfo: { platform: 'web' },
  }]);
  const [{ card }] = workers[0]!.posted as [{ card: string }];
  view.hide();
  expect(workers[0]!.posted[1]).toEqual({ endCard: card });
  expect(workers[0]!.terminated).toBe(1);
  view.leave();
  expect(workers[0]!.terminated).toBe(1);
  view.port.close();
});

test('the URLs of the scripts are revoked as the view leaves, and at once after that', async () => {
  const made = () => URL.createObjectURL(new Blob(['1']));
  const readable = (url: string) => fetch(url).then(() => true, () => false);
  const view = thread();
  const [early, late] = [made(), made()];
  view.own({ '/app-service.js': early });
  expect(await readable(early)).toBe(true);
  view.leave();
  expect(await readable(early)).toBe(false);
  view.own({ '/app-service.js': late });
  expect(await readable(late)).toBe(false);
  view.port.close();
});
