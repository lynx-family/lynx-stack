// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import type { Rspack } from '@rsbuild/core'

type DevtoolValue = Extract<Rspack.DevTool, string | false>

/** Resolve the last Rspack devtool entry that applies to JavaScript. */
export function getJavaScriptDevtool(
  devtool: DevtoolValue | {
    type: 'all' | 'javascript' | 'css'
    use: DevtoolValue
  }[] | undefined,
): DevtoolValue | undefined {
  if (!Array.isArray(devtool)) return devtool
  let javascript: DevtoolValue = false
  for (const { type, use } of devtool) {
    if (type !== 'css') javascript = use
  }
  return javascript
}
