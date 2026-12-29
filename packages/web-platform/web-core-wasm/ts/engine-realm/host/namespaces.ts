// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The built-in modules of the main-thread realm by engine name, bundle
// names included, filled by `../realm.ts` once the built-ins are evaluated.
// The host answers a `require` or a `loadModuleSync` of an engine name from
// it.

export const namespaces: Map<string, Record<string, unknown>> = new Map();
