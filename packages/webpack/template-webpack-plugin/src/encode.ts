// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import type { EncodeResult } from '@lynx-js/tasm';

export async function encode(encodeOptions: unknown): Promise<EncodeResult> {
  const { encodeAsync } = await import('@lynx-js/tasm');
  const enableTrace = isDebug();
  try {
    return await encodeAsync(encodeOptions, enableTrace);
  } finally {
    if (enableTrace) {
      // biome-ignore lint/suspicious/noConsoleLog: This is opt-in encode trace output.
      console.log('[TASM Encode Trace] End!\n');
    }
  }
}

export function isDebug(): boolean {
  if (!process.env['DEBUG']) {
    return false;
  }

  const values = process.env['DEBUG'].toLocaleLowerCase().split(',');
  return [
    'lynx:*',
    'lynx:template',
    'rspeedy:*',
    'rspeedy:template',
  ].some(value => values.includes(value));
}
