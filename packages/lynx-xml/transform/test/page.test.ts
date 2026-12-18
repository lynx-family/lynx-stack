// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { runInNewContext } from 'node:vm';

import { describe, expect, it } from '@rstest/core';

import { parseLynxXML, validateLynxXMLPage } from '@lynx-js/lynx-xml/parser';
import {
  compileLynxXMLPage,
  lowerLynxXMLPage,
} from '@lynx-js/lynx-xml/transform';

function standalone(source: string) {
  const result = compileLynxXMLPage(source);
  if (!result.success) throw new Error(result.message);
  const doc = parseLynxXML(result.xml);
  if (!doc.success) throw new Error(doc.error.formattedMessage);
  if (doc.page) throw new Error('Unexpected declarative page in output');
  return doc;
}

describe('validateLynxXMLPage', () => {
  it('validates static page rules and host attribute callbacks without generating code', () => {
    const source = '<lynx engine-version="4.2">'
      + '<page class="card"><text><raw-text text="Hi" custom /></text></page></lynx>';
    const doc = parseLynxXML(source);
    if (!doc.success || !doc.page) throw new Error('Expected a parsed page');

    expect(validateLynxXMLPage(doc.page)).toEqual({ success: true });
    expect(
      validateLynxXMLPage(
        doc.page,
        (name, isPage) =>
          !isPage && name === 'custom' ? 'unsupported attribute' : undefined,
      ),
    ).toEqual({
      success: false,
      message: 'invalid TemplateBundle XML at offset '
        + source.indexOf('custom') + ': unsupported attribute',
    });

    for (
      const [invalidSource, expected] of [
        [
          '<lynx engine-version="4.2"><page><view>bare</view></page></lynx>',
          'must be wrapped in \'<text>\'',
        ],
        [
          '<lynx engine-version="4.2"><page><list /></page></lynx>',
          '\'<list>\' is not supported in static \'<page>\' markup',
        ],
        [
          '<lynx engine-version="4.2"><page id="a" ID="b" /></lynx>',
          'duplicate attribute \'ID\'',
        ],
        [
          '<lynx engine-version="4.2"><page class /></lynx>',
          'attribute \'class\' requires a value',
        ],
        [
          '<lynx engine-version="4.2"><page onclick="run()" /></lynx>',
          'attribute \'onclick\' is not supported',
        ],
        [
          '<lynx engine-version="4.2"><page><text><raw-text text="a">b</raw-text></text></page></lynx>',
          'cannot specify both \'text\' attribute and text content',
        ],
      ] as const
    ) {
      const invalidDoc = parseLynxXML(invalidSource);
      if (!invalidDoc.success || !invalidDoc.page) {
        throw new Error('Expected parsed page');
      }
      const result = validateLynxXMLPage(invalidDoc.page);
      expect(result.success).toBe(false);
      if (result.success) throw new Error('Expected validation failure');
      expect(result.message).toContain(expected);
    }
  });
});

describe('lowerLynxXMLPage', () => {
  it('generates a one-time page listener and checks host attributes at their original offsets', () => {
    const source = '<lynx engine-version="4.2">'
      + '<page class="card"><text><raw-text text="Hi" custom /></text></page></lynx>';
    const doc = parseLynxXML(source);
    if (!doc.success || !doc.page) throw new Error('Expected a parsed page');

    const result = lowerLynxXMLPage(doc.page);
    if (!result.success) throw new Error(result.message);
    expect(result.script).toContain('__CreateRawText("Hi")');
    expect(result.script).toContain('{ once: true, capture: true }');
    expect(result.script).not.toContain('__LoadLepusChunk');

    const checked = lowerLynxXMLPage(
      doc.page,
      (name, isPage) =>
        !isPage && name === 'custom' ? 'unsupported attribute' : undefined,
    );
    expect(checked).toEqual({
      success: false,
      message: 'invalid TemplateBundle XML at offset '
        + source.indexOf('custom') + ': unsupported attribute',
    });
  });
});

describe('compileLynxXMLPage', () => {
  it('creates a standalone main script and protects encoded closing tags', () => {
    const doc = standalone(
      '<lynx engine-version="4.2"><page><text>&lt;/script&gt;</text></page></lynx>',
    );
    expect(doc.mainThreadScript).toContain('__CreatePage("0", 0)');
    expect(doc.mainThreadScript).toContain('__CreateRawText("<\\/script>")');
    expect(doc.mainThreadScript).not.toContain('__LoadLepusChunk');
    expect(doc.backgroundThreadScript).toBeUndefined();
    expect(doc.style).toBeUndefined();
  });

  it('preserves metadata and raw sections and registers page creation first', () => {
    const main = 'throw new Error("must not execute while transforming");';
    const background = '\nconst value = 42;\n';
    const doc = standalone(
      '<lynx engine-version="4.1" config=\'{"title":"It\\u0027s a card"}\'>'
        + '<style></style><script thread="main">' + main + '</script>'
        + '<page><view /></page>'
        + '<script thread="background">' + background + '</script></lynx>',
    );
    expect(doc.engineVersion).toBe('4.1');
    expect(doc.config).toEqual({ title: 'It\'s a card' });
    expect(doc.mainThreadScript).toContain('__RenderPage');
    expect(doc.mainThreadScript.endsWith(main)).toBe(true);
    expect(doc.backgroundThreadScript).toBe(background);
    expect(doc.style).toBe('');
  });

  it('preserves leading directive prologues without misclassifying string expressions', () => {
    const strictCheck =
      'var strict = (function () { return this === undefined; })();';
    for (
      const main of [
        `"use strict";\n${strictCheck}`,
        `'use strict'\n${strictCheck}`,
        `// header\n/* block */\n"use strict";\n"custom directive"\n${strictCheck}`,
        `"use strict"; ${strictCheck}`,
      ]
    ) {
      const doc = standalone(
        `<lynx engine-version="4.2"><page><view /></page><script thread="main">${main}</script></lynx>`,
      );
      expect(doc.mainThreadScript.indexOf('use strict')).toBeLessThan(
        doc.mainThreadScript.indexOf('__RenderPage'),
      );
      expect(doc.mainThreadScript.indexOf('__RenderPage')).toBeLessThan(
        doc.mainThreadScript.indexOf('var strict'),
      );
      const sandbox: Record<string, unknown> = {
        lynx: {
          getEngine: () => ({ addEventListener: () => undefined }),
        },
      };
      runInNewContext(doc.mainThreadScript, sandbox);
      expect(sandbox.strict).toBe(true);
    }

    for (
      const expression of [
        '"hello" + " world";',
        '"hello"\n+ " world";',
        '"hello".toUpperCase();',
        '"hello"\n(fn);',
        '"hello"\n[0];',
        '"use strict"\nin obj;',
      ]
    ) {
      const doc = standalone(
        `<lynx engine-version="4.2"><page><view /></page><script thread="main">${expression}</script></lynx>`,
      );
      expect(doc.mainThreadScript.indexOf('__RenderPage')).toBeLessThan(
        doc.mainThreadScript.indexOf(expression),
      );
    }
  });

  it('reports parser errors, missing pages and invalid page markup', () => {
    for (
      const [source, reason] of [
        ['<broken>', 'invalid TemplateBundle XML at offset'],
        [
          '<lynx engine-version="4.2"><script thread="main">run()</script></lynx>',
          'Expected a <page>',
        ],
        [
          '<lynx engine-version="4.2"><page onclick="go()" /></lynx>',
          'attribute \'onclick\'',
        ],
      ] as const
    ) {
      const result = compileLynxXMLPage(source);
      if (result.success) throw new Error('Unexpected transform success');
      expect(result.message).toContain(reason);
    }
  });
});
