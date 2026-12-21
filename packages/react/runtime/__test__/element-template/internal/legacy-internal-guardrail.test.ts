import { describe, expect, it } from 'vitest';

import * as ElementTemplateRuntime from '../../../src/element-template/index.js';
import * as ElementTemplateInternal from '../../../src/element-template/internal.js';
import { SnapshotInstance } from '../../../src/element-template/internal.js';

describe('legacy internal guardrail', () => {
  it('fails fast when stale SnapshotInstance imports reach the ET entry', () => {
    expect(() => new SnapshotInstance('div')).toThrowError(
      'SnapshotInstance should not be instantiated when using Element Template.',
    );
  });

  it('keeps attr plan registration on the ET internal surface without leaking slot adapters', () => {
    expect(ElementTemplateInternal.__etAttrPlanBundle).toBeTypeOf('function');
    expect('__etAttrPlanBundle' in ElementTemplateRuntime).toBe(false);
    expect('__etAttrPlanMap' in ElementTemplateInternal).toBe(false);
    expect('adaptRefAttrSlot' in ElementTemplateInternal).toBe(false);
    expect('adaptRefAttrSlot' in ElementTemplateRuntime).toBe(false);
    expect('adaptMTRefAttrSlot' in ElementTemplateInternal).toBe(false);
    expect('adaptMTRefAttrSlot' in ElementTemplateRuntime).toBe(false);
  });

  it('keeps the ET main-thread event loader surface minimal', () => {
    expect('loadWorkletRuntime' in ElementTemplateInternal).toBe(false);
    expect('loadWorkletRuntime' in ElementTemplateRuntime).toBe(false);

    expect(ElementTemplateInternal.captureMainThreadObject({ value: 1 })).toBeUndefined();
    expect('captureMainThreadObject' in ElementTemplateRuntime).toBe(false);

    expect('registerWorkletOnBackground' in ElementTemplateInternal).toBe(false);
    expect('registerWorkletOnBackground' in ElementTemplateRuntime).toBe(false);
    expect(ElementTemplateInternal.transformToWorklet).toBeTypeOf('function');
    expect('transformToWorklet' in ElementTemplateRuntime).toBe(false);
    expect(ElementTemplateRuntime.runOnBackground).toBeTypeOf('function');
    expect(ElementTemplateRuntime.runOnMainThread).toBeTypeOf('function');
    expect('updateWorkletEvent' in ElementTemplateInternal).toBe(false);
    expect('updateWorkletRef' in ElementTemplateInternal).toBe(false);
  });
});
