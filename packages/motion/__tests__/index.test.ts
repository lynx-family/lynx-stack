// Copyright 2025 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { describe, expect, test } from 'vitest';

describe('Main package exports', () => {
  test('should export all animation functions', async () => {
    const module = await import('../src/index.js');

    expect(module.animate).toBeDefined();
    expect(module.stagger).toBeDefined();
    expect(module.motionValue).toBeDefined();
    expect(module.spring).toBeDefined();
    expect(module.springValue).toBeDefined();
    expect(module.mix).toBeDefined();
    expect(module.progress).toBeDefined();
    expect(module.mapValue).toBeDefined();
    expect(module.clamp).toBeDefined();
    expect(module.transformValue).toBeDefined();
    expect(module.styleEffect).toBeDefined();
  });

  test('should export hooks and declarative components', async () => {
    const module = await import('../src/index.js');

    expect(module.useMotionValueRefEvent).toBeDefined();
    expect(module.useMotionValueRef).toBeDefined();
    expect(module.useMotionValue).toBeDefined();
    expect(module.useTransform).toBeDefined();
    expect(module.useSpring).toBeDefined();
    expect(module.useMotionTemplate).toBeDefined();
    expect(module.useScroll).toBeDefined();
    expect(module.motion).toBeDefined();
    expect(module.motion.view).toBeDefined();
    expect(module.motion.text).toBeDefined();
    expect(module.motion.image).toBeDefined();
    expect(module.motion.create).toBeDefined();
  });
});
