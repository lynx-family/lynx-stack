// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { afterEach, describe, expect, rstest, test } from '@rstest/core';
import { createAnimationFrame } from '../ts/client/background/background-apis/createAnimationFrame.js';

describe('background requestAnimationFrame', () => {
  afterEach(() => {
    rstest.useRealTimers();
    rstest.unstubAllGlobals();
  });

  test('uses the frames of a dedicated worker', () => {
    const request = rstest.fn(() => 7);
    const cancel = rstest.fn();
    rstest.stubGlobal('requestAnimationFrame', request);
    rstest.stubGlobal('cancelAnimationFrame', cancel);
    const apis = createAnimationFrame();

    const callback = () => {};
    expect(apis.requestAnimationFrame(callback)).toBe(7);
    apis.cancelAnimationFrame(7);

    expect(request).toHaveBeenCalledWith(callback);
    expect(cancel).toHaveBeenCalledWith(7);
  });

  test('uses a cancellable timer when animation frames are unavailable', () => {
    rstest.stubGlobal('requestAnimationFrame', undefined);
    rstest.stubGlobal('cancelAnimationFrame', undefined);
    rstest.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'performance'],
    });
    const apis = createAnimationFrame();
    const first = rstest.fn();
    const canceled = rstest.fn();
    const last = rstest.fn();

    const handles = [first, canceled, last].map((callback) =>
      apis.requestAnimationFrame(callback)
    );
    expect(new Set(handles).size).toBe(3);
    apis.cancelAnimationFrame(handles[1]!);
    rstest.advanceTimersByTime(15);
    expect(first).not.toHaveBeenCalled();
    rstest.advanceTimersByTime(1);

    expect(first).toHaveBeenCalledTimes(1);
    expect(first).toHaveBeenCalledWith(performance.now());
    expect(canceled).not.toHaveBeenCalled();
    expect(last).toHaveBeenCalledTimes(1);
  });
});
