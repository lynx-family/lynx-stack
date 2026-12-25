// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

// Read-only inspection fields provided by the test host on template handles.
export interface CompiledTemplateNode {
  readonly __handleId: number;
  readonly __attributeSlots?: unknown[] | null;
  readonly __childSlots?: Array<CompiledTemplateNode[] | null | undefined> | null;
  readonly __options?: Record<string, unknown> | null;
}
