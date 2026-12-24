// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { describe, expect, it } from '@rstest/core';

import {
  parseLynxXML,
  parseLynxXMLResources,
  validateLynxXMLPage,
} from '@lynx-js/lynx-xml/parser';
import { serializeLynxXML } from '@lynx-js/lynx-xml/serializer';

describe('serializeLynxXML', () => {
  it('wraps pre-escaped page content exactly once', () => {
    const page = '<text>Tea &amp; coffee</text>';
    const xml = serializeLynxXML({ page });
    expect(xml).toContain(page);
    const parsed = parseLynxXML(xml);
    if (!parsed.success || !parsed.page) throw new Error('Expected a page');
    expect(parsed.engineVersion).toBe('4.2');
    expect(validateLynxXMLPage(parsed.page)).toEqual({ success: true });
    expect(parsed.page.children.filter(node => node.type === 'element'))
      .toMatchObject([
        { tag: 'text', children: [{ value: 'Tea & coffee' }] },
      ]);
  });

  it('round-trips JSON and page attributes using their respective quoting rules', () => {
    const config = { note: 'it\'s <a> &amp; "b"' };
    const title = '"A" & <B>';
    const xml = serializeLynxXML({
      page: '<view />',
      config,
      engineVersion: '4.1',
      pageAttributes: { id: '', class: true, 'data-ready': true, title },
    });
    const parsed = parseLynxXML(xml);
    if (!parsed.success || !parsed.page) throw new Error('Expected a page');
    expect(parsed.engineVersion).toBe('4.1');
    expect(parsed.config).toEqual(config);
    expect(parsed.page.attributes).toMatchObject([
      { name: 'data-ready', hasValue: false },
      { name: 'title', value: title },
    ]);
  });

  it('preserves resource order, external URLs, and inline closing tags', () => {
    const xml = serializeLynxXML({
      page: '<view />',
      baseHref: 'https://cdn.example.com/app/',
      styles: [{ src: 'base.css?a=1&b=2' }, '/* </style> */'],
      mainScripts: ['const tag = "</script>";', { src: 'main.js' }],
      backgroundScripts: [{ src: 'bg.js', async: true }],
    });
    expect(xml.indexOf('<style')).toBeLessThan(xml.indexOf('<page>'));
    expect(xml.indexOf('<page>')).toBeLessThan(xml.indexOf('<script'));
    expect(xml).toContain('base.css?a=1&amp;b=2');
    const parsed = parseLynxXMLResources(xml);
    if (!parsed.success) throw new Error(parsed.error.formattedMessage);
    const resources = parsed.resources.map(resource =>
      'content' in resource
        ? { ...resource, content: resource.content.trim() }
        : resource
    );
    expect(resources).toMatchObject([
      { kind: 'style', src: 'https://cdn.example.com/app/base.css?a=1&b=2' },
      { kind: 'style', content: '/* <\\/style> */' },
      { kind: 'main', content: 'const tag = "<\\/script>";' },
      {
        kind: 'main',
        src: 'https://cdn.example.com/app/main.js',
        async: false,
      },
      {
        kind: 'background',
        src: 'https://cdn.example.com/app/bg.js',
        async: true,
      },
    ]);
  });

  it('rejects invalid attribute names', () => {
    expect(() =>
      serializeLynxXML({ page: '', pageAttributes: { 'a b': true } })
    ).toThrow('Invalid page attribute name');
  });
});
