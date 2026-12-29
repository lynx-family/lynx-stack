// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Hands a text field's report (`docs/text-field.md`) to the engine, whose
// component judges it; the flush is the answer.

import type { Engine } from '../engine/web_core_wasm.js';
import type { FieldMessage } from '../runtime/protocol.ts';

export function reportToField(
  engine: Engine,
  { field, report }: FieldMessage,
): Uint8Array | undefined {
  switch (report.type) {
    case 'edit':
      return engine.editField(
        field,
        report.version,
        report.seq,
        report.value,
        report.start,
        report.end,
        report.lineBreak,
        report.composing,
      );
    case 'select':
      return engine.selectInField(
        field,
        report.version,
        report.seq,
        report.start,
        report.end,
      );
    case 'focus':
    case 'blur':
      return engine.focusField(field, report.type === 'focus');
  }
}
