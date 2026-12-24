import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { h } from 'preact';

import { renderMainThread } from '../../../../src/element-template/runtime/render/render-main-thread.js';
import type { ElementTemplateHydrateCommitContext } from '../../../../src/element-template/protocol/types.js';
import { createElementTemplatePage, setupPage } from '../../../../src/element-template/runtime/page/page.js';
import { setRoot } from '../../../../src/element-template/runtime/page/root-instance.js';
import { resetTemplateId } from '../../../../src/element-template/runtime/template/handle.js';
import { elementTemplateRegistry } from '../../../../src/element-template/runtime/template/registry.js';
import {
  BUILTIN_RAW_TEXT_TEMPLATE_ID,
  clearTemplates,
  registerBuiltinRawTextTemplate,
  registerTemplates,
} from '../../test-utils/debug/registry.js';
import { installMockNativePapi, lastMock, renderedTree } from '../../test-utils/mock/mockNativePapi.js';

describe('renderMainThread contract', () => {
  beforeEach(() => {
    installMockNativePapi({ clearTemplatesOnCleanup: true });
    clearTemplates();
    registerBuiltinRawTextTemplate();
    registerTemplates([
      {
        templateId: '_et_contract_root',
        compiledTemplate: {
          kind: 'element',
          type: 'view',
          attributesArray: [
            { kind: 'slot', key: 'id', attrSlotIndex: 0 },
          ],
          children: [
            { kind: 'childSlot', type: 'slot', elementSlotIndex: 0 },
          ],
        },
      },
    ]);

    resetTemplateId();
    elementTemplateRegistry.clear();
    setRoot({ __jsx: h('_et_contract_root', { attributeSlots: ['main', 'lazy-entry'], $0: 'hello' }) });
    setupPage(createElementTemplatePage());
    globalThis.__MAIN_THREAD__ = true;
    globalThis.__BACKGROUND__ = false;
  });

  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    clearTemplates();
    elementTemplateRegistry.clear();
    resetTemplateId();
  });

  it('creates serializable root refs through the real ET create path', () => {
    const dispatchEvent = vi.fn();
    (globalThis.lynx as typeof lynx & {
      getJSContext?: () => { dispatchEvent: typeof dispatchEvent };
    }).getJSContext = vi.fn(() => ({ dispatchEvent, addEventListener: vi.fn(), removeEventListener: vi.fn() }));

    renderMainThread();

    const nativeLog = lastMock!.nativeLog;
    expect(nativeLog).toContainEqual([
      '__CreateElementTemplate',
      BUILTIN_RAW_TEXT_TEMPLATE_ID,
      null,
      ['hello'],
      [],
      -1,
      undefined,
    ]);
    expect(nativeLog).toContainEqual([
      '__CreateElementTemplate',
      '_et_contract_root',
      null,
      ['main', 'lazy-entry'],
      [[expect.any(Object)]],
      -2,
      undefined,
    ]);

    const dispatched = dispatchEvent.mock.calls.find(([event]) => event.type === 'rLynxElementTemplateHydrate')?.[0] as
      | { type: string; data: ElementTemplateHydrateCommitContext }
      | undefined;
    expect(dispatched?.type).toBe('rLynxElementTemplateHydrate');
    expect(typeof dispatched?.data.reloadVersion).toBe('number');
    expect(dispatched?.data).not.toHaveProperty('instances');
    expect(dispatched?.data).not.toHaveProperty('pageAttributes');
    expect(dispatched?.data.page).toMatchObject({
      tag: 'page',
      attributes: null,
      uid: 0,
    });

    const [rootSerialized] = dispatched!.data.page.childSlots?.[0] as Array<Record<string, unknown>>;
    expect(rootSerialized).toMatchObject({
      templateKey: '_et_contract_root',
      attributeSlots: ['main', 'lazy-entry'],
      uid: -2,
    });

    expect(renderedTree(elementTemplateRegistry.get(-2)!)).toMatchObject({
      attributes: {
        id: 'main',
      },
    });

    const slotChildren = rootSerialized['childSlots'] as unknown[][];
    expect(slotChildren[0]?.[0]).toMatchObject({
      templateKey: BUILTIN_RAW_TEXT_TEMPLATE_ID,
      attributeSlots: ['hello'],
      uid: -1,
    });
    expect(elementTemplateRegistry.get(-1)).toBeDefined();
    expect(elementTemplateRegistry.get(-2)).toBeDefined();
  });
});
