// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { builtinEnvironments } from 'vitest/environments';
import type { Environment } from 'vitest/environments';

// Element PAPI needs a document. Keep the Node transform pipeline for compiled
// fixture modules loaded by file URL from temporary directories.
export default {
  ...builtinEnvironments.jsdom,
  name: 'react-lynx-et',
  transformMode: 'ssr',
} satisfies Environment;
