// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

interface AnimationFrameApis {
  requestAnimationFrame(callback: FrameRequestCallback): number;
  cancelAnimationFrame(handle: number): void;
}

export function createAnimationFrame(): AnimationFrameApis {
  if (typeof globalThis.requestAnimationFrame === 'function') {
    return {
      requestAnimationFrame: (callback) => requestAnimationFrame(callback),
      cancelAnimationFrame: (handle) => cancelAnimationFrame(handle),
    };
  }

  return {
    requestAnimationFrame: (callback) =>
      Number(setTimeout(() => callback(performance.now()), 16)),
    cancelAnimationFrame: (handle) => clearTimeout(handle),
  };
}
