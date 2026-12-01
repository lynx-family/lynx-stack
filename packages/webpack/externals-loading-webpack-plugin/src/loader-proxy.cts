// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

// Included into every layered entry and required by the externals runtime
// module. `__lynx_external_loader__` is aliased to the configured loader.
// Reading `default` keeps it from being tree-shaken.
const loader = require('__lynx_external_loader__') as
  | ((req: unknown) => unknown)
  | { default: (req: unknown) => unknown };

module.exports = typeof loader === 'function' ? loader : loader.default;
