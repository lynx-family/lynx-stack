// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { describe, expect, it } from '@rstest/core';

import {
  parseLynxXML,
  parseLynxXMLResources,
  validateLynxXMLPage,
} from '@lynx-js/lynx-xml/parser';
import {
  compileLynxXMLPage,
  lowerLynxXMLPage,
  lowerLynxXMLView,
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
      offset: source.indexOf('custom'),
    });

    for (
      const [invalidSource, expected, marker] of [
        [
          '<lynx engine-version="4.2"><page><view>bare</view></page></lynx>',
          'must be wrapped in \'<text>\'',
          'bare',
        ],
        [
          '<lynx engine-version="4.2"><page><list /></page></lynx>',
          '\'<list>\' is not supported in static \'<page>\' markup',
          '<list />',
        ],
        [
          '<lynx engine-version="4.2"><page id="a" ID="b" /></lynx>',
          'duplicate attribute \'ID\'',
          'ID="b"',
        ],
        [
          '<lynx engine-version="4.2"><page class /></lynx>',
          'attribute \'class\' requires a value',
          'class',
        ],
        [
          '<lynx engine-version="4.2"><page onclick="run()" /></lynx>',
          'attribute \'onclick\' is not supported',
          'onclick',
        ],
        [
          '<lynx engine-version="4.2"><page><text><raw-text text="a">b</raw-text></text></page></lynx>',
          'cannot specify both \'text\' attribute and text content',
          '<raw-text',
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
      expect(result.offset).toBe(invalidSource.indexOf(marker));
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

describe('lowerLynxXMLView', () => {
  it('returns a detached view without a host context or page listener', () => {
    const doc = parseLynxXML(
      '<lynx engine-version="4.2"><page><text>Hi</text></page></lynx>',
    );
    if (!doc.success || !doc.page) throw new Error('Expected a parsed page');
    const result = lowerLynxXMLView(doc.page);
    if (!result.success) throw new Error(result.message);
    expect(result.script).toContain('__CreateView(__pid)');
    expect(result.script).toContain('__CreateText(__pid)');
    expect(result.script).toContain('return __n0;');
    expect(result.script).not.toMatch(/context|__CreatePage|__RenderPage/);
  });
});

describe('compileLynxXMLPage', () => {
  it('registers the page before ordered scripts and preserves external resources', () => {
    const source = `<!doctype lynx>
<lynx engine-version="3.9" config='{"name":"你好"}'>
  <base href="https://example.org/scripts/"/>
  <script thread="main" src="runtime.js"></script>
  <style>.title { color: red; }</style>
  <script thread="background" async src="worker.js"/>
  <page><text>&lt;/script&gt;</text></page>
  <style src="../theme.css"/>
  <script thread="main">render(); // trailing comment</script>
</lynx>`;
    const original = parseLynxXMLResources(source);
    const compiled = compileLynxXMLPage(source);
    if (!original.success || !compiled.success) {
      throw new Error('Expected valid XML');
    }
    const result = parseLynxXMLResources(compiled.xml);
    if (!result.success) throw new Error(result.error.formattedMessage);
    expect(result.page).toBeUndefined();
    expect(result.config).toEqual(original.config);
    const first = result.resources[0];
    expect(first?.kind).toBe('main');
    expect(first).toHaveProperty(
      'content',
      expect.stringContaining('__CreatePage("0", 0)'),
    );
    expect(result.resources.slice(1)).toEqual(original.resources);
    expect(compiled.xml).toContain('src="runtime.js"');
  });

  it('preserves the entire validated source for hosts with native page support', () => {
    const source = `<!doctype lynx>
<lynx engine-version="3.9">
  <base href="https://example.org/"/>
  <script thread="main" src="runtime.js"></script>
  <page><text>hello</text></page>
  <script thread="main">render()</script>
</lynx>`;
    expect(compileLynxXMLPage(source, { preservePage: true })).toEqual({
      success: true,
      xml: source,
    });
    expect(
      compileLynxXMLPage(source.replace('<text>hello</text>', 'bare'), {
        preservePage: true,
      }).success,
    ).toBe(false);
    expect(compileLynxXMLPage(source, { mergeResources: true })).toEqual({
      success: false,
      message:
        'Resolve src before merging LynXML resources: https://example.org/runtime.js',
    });
  });

  it('merges inline resources independently of page lowering and engine version', () => {
    const source = `<lynx engine-version="4.2" config='{"flag":true}'>
      <style>.a { color: red; }</style>
      <script thread="main">const x = 1 // trailing comment</script>
      <script thread="background">start()</script>
      <page><text>hello</text></page>
      <script thread="main">(use)(x)</script>
      <style>.a { color: blue; }</style>
      <script thread="background">listen()</script>
    </lynx>`;
    for (const preservePage of [false, true]) {
      const result = compileLynxXMLPage(source, {
        preservePage,
        mergeResources: true,
      });
      if (!result.success) throw new Error(result.message);
      const doc = parseLynxXML(result.xml);
      if (!doc.success) throw new Error(doc.error.formattedMessage);
      expect(doc.engineVersion).toBe('4.2');
      expect(doc.config).toEqual({ flag: true });
      expect(Boolean(doc.page)).toBe(preservePage);
      expect(doc.mainThreadScript?.includes('__CreatePage')).toBe(
        !preservePage,
      );
      expect(doc.mainThreadScript).toContain(
        'const x = 1 // trailing comment\n;\n(use)(x)',
      );
      expect(doc.backgroundThreadScript).toBe('start()\n;\nlisten()');
      expect(doc.style).toBe('.a { color: red; }\n.a { color: blue; }');
    }
  });

  it('merges script-only input without synthesizing a page or a background script', () => {
    const source =
      '<lynx engine-version="4.2"><script thread="main">a()</script><script thread="main">b()</script></lynx>';
    const result = compileLynxXMLPage(source, { mergeResources: true });
    if (!result.success) throw new Error(result.message);
    expect(parseLynxXML(result.xml)).toMatchObject({
      success: true,
      mainThreadScript: 'a()\n;\nb()',
      backgroundThreadScript: undefined,
    });
  });

  it('keeps repeated inline scripts separate with a self-closing page', () => {
    const scripts = '<script thread="main">first()</script>'
      + '<script thread="main">second()</script>';
    const result = compileLynxXMLPage(
      `<lynx engine-version="3.9"><page/>${scripts}</lynx>`,
    );
    if (!result.success) throw new Error(result.message);
    expect(result.xml).toContain(scripts);
    expect(result.xml).not.toContain('<page');
  });

  it('creates a standalone main script and protects encoded closing tags', () => {
    const doc = standalone(
      '<lynx engine-version="4.2"><page><text>&lt;/script&gt; &lt;/script &gt;</text></page></lynx>',
    );
    expect(doc.mainThreadScript).toContain('__CreatePage("0", 0)');
    expect(doc.mainThreadScript).toContain(
      '__CreateRawText("\\u003c/script> \\u003c/script >")',
    );
    expect(doc.mainThreadScript).not.toMatch(/<\/script[\t\n\f\r ]*>/iu);
    expect(doc.mainThreadScript).not.toContain('__LoadLepusChunk');
    expect(doc.backgroundThreadScript).toBeUndefined();
    expect(doc.style).toBeUndefined();
  });

  it('inlines resolved external resources in declaration order when merging', () => {
    const source = `<!doctype lynx>
<lynx engine-version="4.2">
  <base href="https://example.org/app/"/>
  <style src="base.css"/>
  <style>.local { color: blue; }</style>
  <page><text>hello</text></page>
  <script thread="main" src="runtime.js"></script>
  <script thread="main">init()</script>
  <script thread="main" src="runtime.js"></script>
  <script thread="background" src="empty.js"></script>
  <script thread="background">bg()</script>
</lynx>`;
    const resolvedResources = new Map<string, string>([
      [
        'https://example.org/app/base.css',
        '\uFEFF/* url(./ignored-in-comment.png) @import "ignored.css" */\n.base { background-image: url("https://cdn.example.org/bg.png"); background: url("\\68ttps://cdn.example.org/escaped.png"); list-style-image: image-set("https://cdn.example.org/a.avif" type("image/avif"), "https://cdn.example.org/a.png" 1x); mask: url(#shape); content: "@import"; }',
      ],
      ['https://example.org/app/runtime.js', '\uFEFFvar R = 1'],
      ['https://example.org/app/empty.js', ''],
    ]);

    const merged = compileLynxXMLPage(source, {
      mergeResources: true,
      resolvedResources,
    });
    if (!merged.success) throw new Error(merged.message);
    const doc = parseLynxXML(merged.xml);
    if (!doc.success) throw new Error(doc.error.formattedMessage);
    expect(doc.page).toBeUndefined();
    expect(doc.style).toContain('.base {');
    expect(doc.style).not.toContain('\uFEFF');
    expect(doc.style).toContain('.local { color: blue; }');
    expect(doc.style!.indexOf('.base')).toBeLessThan(
      doc.style!.indexOf('.local'),
    );
    expect(doc.mainThreadScript).toContain('__CreatePage("0", 0)');
    expect(doc.mainThreadScript).toContain(
      'var R = 1\n;\ninit()\n;\nvar R = 1',
    );
    expect(doc.backgroundThreadScript).toBe('\n;\nbg()');

    // mergeResources: false ignores resolvedResources and keeps external tags.
    const unmerged = compileLynxXMLPage(source, { resolvedResources });
    if (!unmerged.success) throw new Error(unmerged.message);
    expect(unmerged.xml).toContain('src="runtime.js"');

    // preservePage + mergeResources keeps <page> while merging resolved resources.
    const preserved = compileLynxXMLPage(source, {
      preservePage: true,
      mergeResources: true,
      resolvedResources,
    });
    if (!preserved.success) throw new Error(preserved.message);
    const preservedDoc = parseLynxXML(preserved.xml);
    if (!preservedDoc.success) {
      throw new Error(preservedDoc.error.formattedMessage);
    }
    expect(preservedDoc.page?.tag).toBe('page');
    expect(preservedDoc.mainThreadScript).toBe(
      'var R = 1\n;\ninit()\n;\nvar R = 1',
    );

    // Script-only document with external src merges cleanly when resolvedResources is provided.
    const scriptOnly = compileLynxXMLPage(
      '<lynx engine-version="4.2"><script thread="main" src="https://example.org/app/runtime.js"/></lynx>',
      { mergeResources: true, resolvedResources },
    );
    if (!scriptOnly.success) throw new Error(scriptOnly.message);
    const scriptOnlyDoc = parseLynxXML(scriptOnly.xml);
    if (!scriptOnlyDoc.success) {
      throw new Error(scriptOnlyDoc.error.formattedMessage);
    }
    expect(scriptOnlyDoc.mainThreadScript).toBe('var R = 1');
  });

  it('rejects async scripts, hashbangs, unsafe closing sequences, and external CSS @import or relative references when merging', () => {
    const asyncSource =
      '<lynx engine-version="4.2"><page/><script thread="main" async src="https://user:pass@example.org/a.js?token=secret#frag-secret"/></lynx>';
    const asyncResult = compileLynxXMLPage(asyncSource, {
      mergeResources: true,
      resolvedResources: new Map([
        [
          'https://user:pass@example.org/a.js?token=secret#frag-secret',
          'run()',
        ],
      ]),
    });
    expect(asyncResult).toEqual({
      success: false,
      message:
        'Cannot merge async main resource: https://example.org/a.js?...#...',
    });

    const scriptClosing =
      '<lynx engine-version="4.2"><page/><script thread="main" src="https://example.org/a.js"/></lynx>';
    expect(
      compileLynxXMLPage(scriptClosing, {
        mergeResources: true,
        resolvedResources: new Map([
          ['https://example.org/a.js', 'const s = "</script >";'],
        ]),
      }),
    ).toEqual({
      success: false,
      message:
        'Cannot merge main script resource containing \'</script>\' closing sequence: https://example.org/a.js',
    });

    for (
      const hashbang of [
        '#!/usr/bin/env node\nrun();',
        '\uFEFF#!/usr/bin/env node\nrun();',
      ]
    ) {
      expect(
        compileLynxXMLPage(scriptClosing, {
          mergeResources: true,
          resolvedResources: new Map([['https://example.org/a.js', hashbang]]),
        }),
      ).toEqual({
        success: false,
        message:
          'Cannot merge main script resource starting with \'#!\': https://example.org/a.js',
      });
    }

    const inlineClosing =
      '<lynx engine-version="4.2"><page/><script thread="main">const s = "</SCRIPT\t>";</script></lynx>';
    expect(
      compileLynxXMLPage(inlineClosing, { mergeResources: true }),
    ).toEqual({
      success: false,
      message:
        'Cannot merge main script resource containing \'</script>\' closing sequence: inline block',
    });

    // Reject cross-block closing </style\n> created by joining two style blocks.
    const crossBlockStyle = compileLynxXMLPage(
      '<lynx engine-version="4.2"><style src="https://example.org/a.css"/><style src="https://example.org/b.css"/><page/></lynx>',
      {
        mergeResources: true,
        resolvedResources: new Map([
          ['https://example.org/a.css', '/* </style'],
          ['https://example.org/b.css', '> */ .a { color: red; }'],
        ]),
      },
    );
    expect(crossBlockStyle).toEqual({
      success: false,
      message:
        'Cannot merge style resources: merged output contains \'</style>\' closing sequence',
    });

    const styleSource =
      '<lynx engine-version="4.2"><style src="https://example.org/theme.css"/><page/></lynx>';
    for (
      const [css, expected] of [
        ['.a { background: url(../img.png); }', 'relative url(../img.png)'],
        ['.a { background: url("/abs.png"); }', 'relative url(/abs.png)'],
        [
          '.a { background: url(https:icon.png); }',
          'relative url(https:icon.png)',
        ],
        [
          '.a { background: url(/*icon.png); }',
          'relative url(/*icon.png)',
        ],
        [
          '.a { background: url("\u00A0https://example.org/icon.png"); }',
          'relative url(\u00A0https://example.org/icon.png)',
        ],
        [
          '.a { background: url(//user:pw@example.org/x?token=abc#frag); }',
          'relative url(//example.org/x?...#...)',
        ],
        [
          '.a { background: u\\72l(../img.png); }',
          'relative url(../img.png)',
        ],
        [
          '.card { --marker: \\\'; background-image: url(./icon.png); }',
          'relative url(./icon.png)',
        ],
        [
          '.a { background-image: image-set("a.png" 1x, "b.png" 2x); }',
          'relative image-set(a.png)',
        ],
        [
          '.a { background-image: image-set(var(--unset, "./fallback.png") 1x); }',
          'relative image-set(var(...))',
        ],
        [
          '.a { background-image: -webkit-image-set(url("./a.png") 1x); }',
          'relative url(./a.png)',
        ],
        ['@import "./base.css";', 'containing @import:'],
        [
          '@import "https://example.org/base.css";',
          'containing @import:',
        ],
        ['@\\69mport "./base.css";', 'containing @import:'],
        [
          '.a { content: "</style >"; }',
          'containing \'</style>\' closing sequence',
        ],
      ] as const
    ) {
      const result = compileLynxXMLPage(styleSource, {
        mergeResources: true,
        resolvedResources: new Map([['https://example.org/theme.css', css]]),
      });
      expect(result.success).toBe(false);
      if (result.success) throw new Error('Expected merge failure');
      expect(result.message).toContain(expected);
      expect(result.message).not.toContain('pw');
      expect(result.message).not.toContain('token=abc');
    }

    // Deeply nested image-set() functions do not overflow the call stack.
    const deepNested = `.a { --x: ${'image-set('.repeat(6000)}${
      ')'.repeat(6000)
    }; }`;
    const deepResult = compileLynxXMLPage(styleSource, {
      mergeResources: true,
      resolvedResources: new Map([
        ['https://example.org/theme.css', deepNested],
      ]),
    });
    expect(deepResult.success).toBe(true);
  });

  it('preserves metadata and raw sections, places style first, and registers page creation first', () => {
    const main = 'throw new Error("must not execute while transforming");';
    const background = '\nconst value = 42;\n';
    const compiled = compileLynxXMLPage(
      '<lynx engine-version="4.1" config=\'{"title":"It\\u0027s a card"}\'>'
        + '<style></style><script thread="main">' + main + '</script>'
        + '<page><view /></page>'
        + '<script thread="background">' + background + '</script></lynx>',
    );
    if (!compiled.success) throw new Error(compiled.message);
    expect(compiled.xml.indexOf('<style>')).toBeLessThan(
      compiled.xml.indexOf('<script thread="main">'),
    );
    const doc = parseLynxXML(compiled.xml);
    if (!doc.success) throw new Error(doc.error.formattedMessage);
    if (doc.page) throw new Error('Unexpected declarative page in output');
    expect(doc.engineVersion).toBe('4.1');
    expect(doc.config).toEqual({ title: 'It\'s a card' });
    expect(doc.mainThreadScript).toContain('__RenderPage');
    expect(doc.mainThreadScript.endsWith(main)).toBe(true);
    expect(doc.backgroundThreadScript).toBe(background);
    expect(doc.style).toBe('');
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
