// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { afterEach, describe, expect, rs, test } from '@rstest/core';

import { supportNapi } from '@lynx-js/tasm';

import { encode } from '../src/encode.js';

const encodeOptions = {
  compilerOptions: { targetSdkVersion: '3.2' },
  sourceContent: {
    dsl: 'react_nodiff',
    appType: 'card',
    config: {},
  },
  css: {
    cssMap: {},
    cssSource: {},
  },
  lepusCode: { lepusChunk: {} },
  manifest: {},
  customSections: {},
};

interface EncodeTraceRow {
  name: string;
  duration_us: number;
  duration_ms: number;
}

function isEncodeTraceRow(value: unknown): value is EncodeTraceRow {
  return typeof value === 'object'
    && value !== null
    && 'name' in value
    && typeof value.name === 'string'
    && 'duration_us' in value
    && typeof value.duration_us === 'number'
    && 'duration_ms' in value
    && typeof value.duration_ms === 'number';
}

const testWithNativeTasm = supportNapi() ? test : test.skip;

const elementTemplateEncodeOptions = {
  ...encodeOptions,
  compilerOptions: {
    ...encodeOptions.compilerOptions,
    enableFiberArch: true,
    enableElementTemplate: true,
  },
  sourceContent: {
    ...encodeOptions.sourceContent,
    config: { enableElementTemplate: true },
  },
  lepusCode: {
    root: '',
    lepusChunk: {},
    filename: 'main-thread.js',
  },
};

describe('encode', () => {
  afterEach(() => {
    rs.restoreAllMocks();
    rs.unstubAllEnvs();
  });

  testWithNativeTasm('prints the TASM encode trace when enabled', async () => {
    rs.stubEnv('DEBUG', 'rspeedy:template');
    const log = rs.spyOn(console, 'log').mockImplementation(() => void 0);
    const table = rs.spyOn(console, 'table').mockImplementation(() => void 0);

    await encode(encodeOptions);

    expect(log.mock.calls).toEqual([
      ['[TASM Encode Trace]'],
      ['[TASM Encode Trace] End!\n'],
    ]);
    expect(table).toHaveBeenCalledTimes(1);
    const tableOutput: unknown = table.mock.calls[0]?.[0];
    const traceRows = Array.isArray(tableOutput)
      ? tableOutput.filter(row => isEncodeTraceRow(row))
      : [];
    const encodeRow = traceRows.find(row => row.name === 'Encode');

    expect(typeof encodeRow?.duration_us).toBe('number');
    expect(typeof encodeRow?.duration_ms).toBe('number');
    expect(traceRows.some(row => row.name === 'ParseEncodeOptions')).toBe(true);
  });

  testWithNativeTasm(
    'encodes elementSlotIndex through the resolved TASM package',
    async () => {
      const encodeChildSlot = async (slot: Record<string, number>) => {
        const result = await encode({
          ...elementTemplateEncodeOptions,
          elementTemplate: {
            test: [{
              kind: 'element',
              type: 'view',
              attributesArray: [],
              children: [{
                kind: 'childSlot',
                type: 'slot',
                ...slot,
              }],
            }],
          },
        });

        expect(result.status).toBe(0);
        return result.buffer;
      };

      const elementSlotOne = await encodeChildSlot({ elementSlotIndex: 1 });
      const elementSlotTwo = await encodeChildSlot({ elementSlotIndex: 2 });
      const runtimeNamedSlot = await encodeChildSlot({ childSlotIndex: 1 });
      const slotWithoutIndex = await encodeChildSlot({});

      expect(elementSlotOne.equals(elementSlotTwo)).toBe(false);
      expect(runtimeNamedSlot.equals(slotWithoutIndex)).toBe(true);
    },
  );

  test('does not print the TASM encode trace when disabled', async () => {
    rs.stubEnv('DEBUG', 'rspeedy');
    const log = rs.spyOn(console, 'log').mockImplementation(() => void 0);
    const table = rs.spyOn(console, 'table').mockImplementation(() => void 0);

    await encode(encodeOptions);

    expect(log).not.toHaveBeenCalled();
    expect(table).not.toHaveBeenCalled();
  });
});
