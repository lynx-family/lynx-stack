import { describe, expect, it } from 'vitest';

import {
  backgroundElementTemplateDocument as doc,
  BackgroundElementTemplateInstance,
  BackgroundPageRootInstance,
  BUILTIN_RAW_TEXT_TEMPLATE_KEY,
} from '../../../../../src/element-template/background/instance.js';

describe('Background Element Template Adapter', () => {
  it('shares the document across the page root, detached hosts and list nodes', () => {
    const root = new BackgroundPageRootInstance();
    const detached = root.ownerDocument.createElement('div');
    const list = detached.ownerDocument.createElementNS('', 'list');
    expect(root.ownerDocument).toBe(doc);
    expect(detached.ownerDocument).toBe(doc);
    expect(list.ownerDocument).toBe(doc);
  });

  it('creates BackgroundElementTemplateInstance for normal elements', () => {
    const el = doc.createElement('view');
    expect(el).toBeInstanceOf(BackgroundElementTemplateInstance);
    expect(el.ownerDocument).toBe(doc);
    expect(el.type).toBe('view');
    expect(el.text).toBe('');
    expect(el.nodeType).toBe(1);
  });

  it('creates builtin raw-text template instances for text nodes', () => {
    const node = doc.createTextNode('hello');
    expect(node).toBeInstanceOf(BackgroundElementTemplateInstance);
    expect(node.ownerDocument).toBe(doc);
    expect(node.type).toBe(BUILTIN_RAW_TEXT_TEMPLATE_KEY);
    expect(node.text).toBe('hello');
    expect(node.nodeType).toBe(3);
  });
});
