// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The device-pixel ratio the browser snaps border widths with. The engine's
// cascade snaps a computed border width to device pixels, as css-values-4
// asks, and the browser snaps the same border again when it draws it, so
// both must use one ratio. It is `devicePixelRatio` on a screen, but not
// under every emulation: Playwright's `deviceScaleFactor` changes
// `devicePixelRatio` alone, and borders keep snapping to CSS pixels.
//
// It is measured: a border thinner than a device pixel has the computed width
// of one device pixel, whatever the ratio is. `devicePixelRatio` is used when
// the measure says nothing (no computed width, as in a frame that is not
// rendered, or a browser that computes the width as it was declared) and when
// the two agree, since the measured width is rounded to six digits.

const THIN = 0.01;

export function borderSnapRatio(host: Element): number {
  const ratio = globalThis.devicePixelRatio;
  const probe = host.ownerDocument.createElement('div');
  probe.style.cssText =
    `position: absolute; width: 0; height: 0; visibility: hidden; border: 0 solid; border-top-width: ${
      String(THIN)
    }px`;
  const root = host.shadowRoot ?? host;
  root.append(probe);
  const width = Number.parseFloat(getComputedStyle(probe).borderTopWidth);
  probe.remove();
  if (!(width > THIN)) return ratio;
  const measured = Math.round(1000 / width) / 1000;
  return Math.abs(measured - ratio) < 0.01 ? ratio : measured;
}
