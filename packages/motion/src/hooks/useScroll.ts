// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { MotionValue } from 'motion-dom';

import { useMainThreadRef } from '@lynx-js/react';
import type { MainThread } from '@lynx-js/types';

import { useMotionValue } from './useMotionValue.js';

interface Viewport {
  width: number;
  height: number;
}

interface ScrollDetail {
  scrollLeft: number;
  scrollTop: number;
  scrollWidth: number;
  scrollHeight: number;
}

interface ScrollTarget {
  invoke: (method: 'boundingClientRect') => Promise<Viewport>;
}

/**
 * Main-thread scroll event accepted by `ScrollMotionValues.onScroll`.
 *
 * @public
 */
export interface MainThreadScrollEvent {
  detail: ScrollDetail;
  currentTarget: ScrollTarget;
}

/**
 * Scroll `MotionValue`s and main-thread event handlers returned by `useScroll`.
 *
 * @public
 */
export interface ScrollMotionValues {
  /** Horizontal scroll offset in pixels (preserves negative overscroll). */
  scrollX: MotionValue<number>;
  /** Vertical scroll offset in pixels (preserves negative overscroll). */
  scrollY: MotionValue<number>;
  /** Normalized horizontal scroll progress clamped to `[0, 1]`. */
  scrollXProgress: MotionValue<number>;
  /** Normalized vertical scroll progress clamped to `[0, 1]`. */
  scrollYProgress: MotionValue<number>;
  /** Bind to `main-thread:bindscroll` on `<scroll-view>`. */
  onScroll: (event: MainThreadScrollEvent) => void;
  /** Bind to `main-thread:bindlayoutchange` on `<scroll-view>`. */
  onLayoutChange: (event: Pick<MainThread.LayoutChangeEvent, 'detail'>) => void;
}

/**
 * Track a Lynx `<scroll-view>` on the main thread. Bind the returned `onScroll`
 * and `onLayoutChange` handlers to `main-thread:bindscroll` and `main-thread:bindlayoutchange`.
 *
 * @public
 */
export function useScroll(): ScrollMotionValues {
  const scrollX = useMotionValue(0);
  const scrollY = useMotionValue(0);
  const scrollXProgress = useMotionValue(0);
  const scrollYProgress = useMotionValue(0);
  const viewport = useMainThreadRef<Viewport>({ width: 0, height: 0 });
  const content = useMainThreadRef<Viewport>({ width: 0, height: 0 });
  const measuring = useMainThreadRef(false);

  function updateProgress() {
    'main thread';
    const horizontalRange = content.current.width - viewport.current.width;
    const verticalRange = content.current.height - viewport.current.height;
    scrollXProgress.set(
      viewport.current.width > 0 && horizontalRange > 0
        ? Math.min(1, Math.max(0, scrollX.get() / horizontalRange))
        : 0,
    );
    scrollYProgress.set(
      viewport.current.height > 0 && verticalRange > 0
        ? Math.min(1, Math.max(0, scrollY.get() / verticalRange))
        : 0,
    );
  }

  function onScroll({ detail, currentTarget }: MainThreadScrollEvent) {
    'main thread';
    content.current = {
      width: detail.scrollWidth,
      height: detail.scrollHeight,
    };
    scrollX.set(detail.scrollLeft);
    scrollY.set(detail.scrollTop);
    updateProgress();

    // A first-screen layout event can arrive before the scroll binding is
    // installed. Measure once on the first scroll when the viewport is unknown.
    const hasMeasuredViewport = viewport.current.width > 0
      || viewport.current.height > 0;
    if (hasMeasuredViewport || measuring.current) {
      return;
    }
    measuring.current = true;
    void currentTarget.invoke('boundingClientRect').then((rect: Viewport) => {
      if (viewport.current.width === 0 && viewport.current.height === 0) {
        viewport.current = { width: rect.width, height: rect.height };
        updateProgress();
      }
    }, () => {
      // Keep the last known viewport and retry on a later scroll.
    }).finally(() => {
      measuring.current = false;
    });
  }

  function onLayoutChange(
    { detail }: Pick<MainThread.LayoutChangeEvent, 'detail'>,
  ) {
    'main thread';
    viewport.current = { width: detail.width, height: detail.height };
    updateProgress();
  }

  return {
    scrollX,
    scrollY,
    scrollXProgress,
    scrollYProgress,
    onScroll,
    onLayoutChange,
  };
}
