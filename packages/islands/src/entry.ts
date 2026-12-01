// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

/** Identifies a logical entry in an external island bundle. @public */
export interface IslandEntry {
  /** URL of the external island bundle. */
  url: string;
  /** Logical entry name in the external bundle. */
  name: string;
}
