// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import './jsdom.js';
import { afterEach, describe, expect, rstest, test } from '@rstest/core';
import type { Rpc } from '@lynx-js/web-worker-rpc';
import { createAnimationFrame } from '../ts/client/background/background-apis/createAnimationFrame.js';

describe('background requestAnimationFrame', () => {
  afterEach(() => {
    rstest.unstubAllGlobals();
  });

  test('uses the frames of a dedicated worker', () => {
    const request = rstest.fn(() => 7);
    const cancel = rstest.fn();
    rstest.stubGlobal('requestAnimationFrame', request);
    rstest.stubGlobal('cancelAnimationFrame', cancel);
    const createCall = rstest.fn();
    const apis = createAnimationFrame({ createCall } as unknown as Rpc);

    const callback = () => {};
    expect(apis.requestAnimationFrame(callback)).toBe(7);
    apis.cancelAnimationFrame(7);

    expect(request).toHaveBeenCalledWith(callback);
    expect(cancel).toHaveBeenCalledWith(7);
    expect(createCall).not.toHaveBeenCalled();
  });

  test('uses the frames of the page in a shared worker', async () => {
    rstest.stubGlobal('requestAnimationFrame', undefined);
    const frames: ((time: number) => void)[] = [];
    const requestFrame = () =>
      new Promise<number>((resolve) => frames.push(resolve));
    const apis = createAnimationFrame(
      { createCall: () => requestFrame } as unknown as Rpc,
    );
    const first = rstest.fn();
    const canceled = rstest.fn();
    const last = rstest.fn();

    const handles = [first, canceled, last].map((callback) =>
      apis.requestAnimationFrame(callback)
    );
    expect(new Set(handles).size).toBe(3);
    apis.cancelAnimationFrame(handles[1]!);
    expect(first).not.toHaveBeenCalled();

    // The page and the worker have different time origins.
    for (const resolve of frames) resolve(performance.timeOrigin + 16);
    await Promise.resolve();

    expect(first).toHaveBeenCalledTimes(1);
    expect(first.mock.calls[0]![0]).toBeCloseTo(16, 1);
    expect(canceled).not.toHaveBeenCalled();
    expect(last).toHaveBeenCalledTimes(1);
  });
});
