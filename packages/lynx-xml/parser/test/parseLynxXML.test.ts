// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from '@rstest/core';

import { parseLynxXML, parseLynxXMLResources } from '@lynx-js/lynx-xml/parser';
import type {
  LynxXMLParseResult,
  LynxXMLParseSuccess,
} from '@lynx-js/lynx-xml/parser';

function expectSuccess(result: LynxXMLParseResult): LynxXMLParseSuccess {
  if (!result.success) {
    throw new Error(`expected a successful parse: ${result.error.message}`);
  }
  return result;
}

function expectFailure(source: string): string {
  const result = parseLynxXML(source);
  if (result.success) {
    throw new Error(`expected a failed parse for: ${source}`);
  }
  expect(result.error.formattedMessage).toBe(
    `invalid TemplateBundle XML at offset ${result.error.offset}: ${result.error.message}`,
  );
  expect(result.error.formattedMessage.startsWith(
    'invalid TemplateBundle XML at offset',
  )).toBe(true);
  expect(result.error.offset).toBeGreaterThanOrEqual(0);
  return result.error.message;
}

describe('parseLynxXML', () => {
  describe('happy paths', () => {
    it('parses the canonical Vanilla Lynx XML format', () => {
      const style = '\n.card { width: 100px; color: red; }\n';
      const mainThreadScript = '\nfunction renderPage() { return null; }\n';
      const backgroundThreadScript =
        '\nglobalThis.__background_started = true;\n';
      const result = expectSuccess(parseLynxXML(
        '<!doctype lynx>\n'
          + '<lynx engine-version="4.2">\n'
          + `<style>${style}</style>\n`
          + `<script thread="main">${mainThreadScript}</script>\n`
          + `<script thread="background">${backgroundThreadScript}</script>\n`
          + '</lynx>',
      ));

      expect(result.engineVersion).toBe('4.2');
      expect(result.style).toBe(style);
      expect(result.mainThreadScript).toBe(mainThreadScript);
      expect(result.backgroundThreadScript).toBe(backgroundThreadScript);
    });

    it('parses the minimal legal document', () => {
      const result = expectSuccess(parseLynxXML(
        '<lynx engine-version="5.4.2"><script thread="main">main</script></lynx>',
      ));

      expect(result.config).toBeUndefined();
      expect(result.style).toBeUndefined();
      expect(result.mainThreadScript).toBe('main');
      expect(result.backgroundThreadScript).toBeUndefined();
    });

    it('reads the quoted config JSON object in either attribute order', () => {
      const config = {
        enableAsyncRequestImage: true,
        asyncRedirect: false,
        label: 'a > b',
      };
      const attribute = `config = '${JSON.stringify(config, null, 2)}'`;
      for (
        const [attributes, expected] of [
          [`engine-version="4.2" ${attribute}`, config],
          [`${attribute}\nengine-version="4.2"`, config],
          ['engine-version="4.2" config="{}"', {}],
        ] as const
      ) {
        const result = expectSuccess(parseLynxXML(
          `<lynx ${attributes}><script thread="main">main</script></lynx>`,
        ));
        expect(result.engineVersion).toBe('4.2');
        expect(result.config).toEqual(expected);
      }
    });

    it('keeps section content verbatim, whitespace included', () => {
      const result = expectSuccess(parseLynxXML(
        '<lynx engine-version="5.4.2">\n'
          + '<style>\n.card { width: 1px; }\n</style>\n'
          + '<script thread="main">\nmain\n</script>\n'
          + '</lynx>',
      ));

      expect(result.style).toBe('\n.card { width: 1px; }\n');
      expect(result.mainThreadScript).toBe('\nmain\n');
    });

    it('accepts double and single quoted thread attributes', () => {
      for (
        const attribute of [
          'thread="main"',
          'thread=\'main\'',
        ]
      ) {
        const result = expectSuccess(parseLynxXML(
          `<lynx engine-version="5.4.2"><script ${attribute}>main</script></lynx>`,
        ));
        expect(result.mainThreadScript).toBe('main');
      }
      for (
        const attribute of [
          'thread="background"',
          'thread=\'background\'',
        ]
      ) {
        const result = expectSuccess(parseLynxXML(
          `<lynx engine-version="5.4.2"><script thread="main">main</script>`
            + `<script ${attribute}>bg</script></lynx>`,
        ));
        expect(result.backgroundThreadScript).toBe('bg');
      }
    });

    it('accepts a single quoted engine-version attribute', () => {
      const result = expectSuccess(parseLynxXML(
        '<lynx engine-version = \'5.4.2\'><script thread="main">main</script></lynx>',
      ));
      expect(result.engineVersion).toBe('5.4.2');
      expect(result.mainThreadScript).toBe('main');
    });

    it('skips comments in every ignorable position', () => {
      const result = expectSuccess(parseLynxXML(
        '<!-- before doctype -->\n'
          + '<!doctype lynx>\n'
          + '<!-- before root -->\n'
          + '<lynx engine-version="5.4.2">\n'
          + '<!-- inside root -->\n'
          + '<script thread="main">main</script>\n'
          + '<!-- between sections -->\n'
          + '<script thread="background">bg</script>\n'
          + '</lynx>\n'
          + '<!-- after root -->\n',
      ));

      expect(result.mainThreadScript).toBe('main');
      expect(result.backgroundThreadScript).toBe('bg');
    });

    it('accepts optional sections in any order and a leading BOM', () => {
      const result = expectSuccess(parseLynxXML(
        '\uFEFF<lynx engine-version="5.4.2">\n'
          + '<script thread="background">background-code</script>\n'
          + '<script thread="main">main-code</script>\n'
          + '</lynx>',
      ));

      expect(result.style).toBeUndefined();
      expect(result.mainThreadScript).toBe('main-code');
      expect(result.backgroundThreadScript).toBe('background-code');
    });

    it('parses a document without a style section', () => {
      const result = expectSuccess(parseLynxXML(
        '<lynx engine-version="5.4.2">'
          + '<script thread="main">main</script>'
          + '<script thread="background">bg</script>'
          + '</lynx>',
      ));

      expect(result.style).toBeUndefined();
      expect(result.backgroundThreadScript).toBe('bg');
    });

    it('parses a document without a background script section', () => {
      const result = expectSuccess(parseLynxXML(
        '<lynx engine-version="5.4.2">'
          + '<style>.a { width: 1px; }</style>'
          + '<script thread="main">main</script>'
          + '</lynx>',
      ));

      expect(result.style).toBe('.a { width: 1px; }');
      expect(result.backgroundThreadScript).toBeUndefined();
    });

    it('keeps an empty style section as an empty string', () => {
      const result = expectSuccess(parseLynxXML(
        '<lynx engine-version="5.4.2"><style></style>'
          + '<script thread="main">main</script></lynx>',
      ));

      expect(result.style).toBe('');
    });

    it('accepts extra whitespace around attributes', () => {
      for (
        const source of [
          '<lynx  engine-version = "5.4.2" ><script thread="main">m</script></lynx>',
          '<lynx engine-version="5.4.2" ><script thread="main">m</script></lynx>',
          '<lynx engine-version="5.4.2"><script  thread  =  "main" >m</script></lynx>',
        ]
      ) {
        expect(expectSuccess(parseLynxXML(source)).mainThreadScript).toBe('m');
      }
    });

    it('keeps an empty script section as an empty string', () => {
      const result = expectSuccess(parseLynxXML(
        '<lynx engine-version="5.4.2">'
          + '<script thread="main"></script></lynx>',
      ));

      expect(result.mainThreadScript).toBe('');
    });

    it('tolerates trailing whitespace after the root closing tag', () => {
      const result = expectSuccess(parseLynxXML(
        '<lynx engine-version="5.4.2"><script thread="main">main</script></lynx>\n\n',
      ));

      expect(result.mainThreadScript).toBe('main');
    });
  });

  describe('error branches', () => {
    it.each(['', '{', 'null', '[]', 'true', '42', '"text"'])(
      'rejects invalid config %j',
      (value) => {
        expect(expectFailure(
          `<lynx engine-version="4.2" config='${value}'><script thread="main"></script></lynx>`,
        )).toContain('config');
      },
    );

    it.each([
      'config=\'{}\' config=\'{}\'',
      'config=\'{}\' engine-version="4.2"',
      'config=\'{}\' extra="x"',
      'config-extra=\'{}\'',
      'page-config=\'{}\'',
      'config={}',
      'config=\'{}\'engine-version="4.2"',
    ])('rejects malformed or duplicate root attributes: %s', (attributes) => {
      expectFailure(
        `<lynx engine-version="4.2" ${attributes}><script thread="main"></script></lynx>`,
      );
    });

    it('rejects a missing root element', () => {
      expect(expectFailure('<script thread="main">main</script>')).toContain(
        'root element',
      );
    });

    it('rejects a non lynx doctype', () => {
      expect(expectFailure(
        '<!doctype html><lynx engine-version="5.4.2">'
          + '<script thread="main">main</script></lynx>',
      )).toBe('expected \'<!doctype lynx>\'');
    });

    it('rejects an unterminated doctype declaration', () => {
      expect(expectFailure('<!doctype lynx')).toBe(
        'expected \'<!doctype lynx>\'',
      );
    });

    it('rejects a missing engine-version attribute', () => {
      expect(expectFailure(
        '<lynx><script thread="main">main</script></lynx>',
      )).toContain('\'engine-version\' attribute');
    });

    it('rejects an empty engine-version attribute', () => {
      expect(expectFailure(
        '<lynx engine-version=""><script thread="main">main</script></lynx>',
      )).toContain('\'engine-version\' attribute');
    });

    it('rejects an unrelated root attribute', () => {
      expect(expectFailure(
        '<lynx lang="en"><script thread="main">main</script></lynx>',
      )).toContain('\'engine-version\' attribute');
    });

    it('rejects an unterminated root opening tag', () => {
      expect(expectFailure('<lynx engine-version="5.4.2"')).toBe(
        'unterminated \'<lynx>\' opening tag',
      );
    });

    it('rejects a missing main-thread script', () => {
      expect(expectFailure(
        '<lynx engine-version="5.4.2"><script thread="background">background</script></lynx>',
      )).toBe('missing \'<script thread="main">\' section');
    });

    it('rejects a document with only a style section', () => {
      expect(expectFailure(
        '<lynx engine-version="5.4.2"><style>.a { width: 1px; }</style></lynx>',
      )).toBe('missing \'<script thread="main">\' section');
    });

    it('rejects duplicate script sections', () => {
      expect(expectFailure(
        '<lynx engine-version="5.4.2"><script thread="main">main</script>'
          + '<script thread="main">duplicate</script></lynx>',
      )).toContain('duplicate');
      expect(expectFailure(
        '<lynx engine-version="5.4.2"><script thread="main">main</script>'
          + '<script thread="background">a</script><script thread="background">b</script></lynx>',
      )).toContain('duplicate');
    });

    it('rejects duplicate style sections', () => {
      expect(expectFailure(
        '<lynx engine-version="5.4.2"><style>a</style><style>b</style>'
          + '<script thread="main">main</script></lynx>',
      )).toBe('duplicate \'<style>\' section');
    });

    it('rejects attributes on the style section', () => {
      expect(expectFailure(
        '<lynx engine-version="5.4.2"><style scoped>.a { width: 1px; }</style>'
          + '<script thread="main">main</script></lynx>',
      )).toBe('\'<style>\' does not accept attributes');
    });

    it('rejects a script without a valid thread attribute', () => {
      for (
        const openingTag of [
          '<script>',
          '<script worker>',
          '<script thread>',
          '<script thread="worker">',
          '<script thread="main" defer="true">',
          '<script main-thread="false">',
          '<script background="false">',
          '<script main-thread background>',
        ]
      ) {
        expect(expectFailure(
          `<lynx engine-version="5.4.2">${openingTag}main</script></lynx>`,
        )).toBe(
          '\'<script>\' requires exactly one \'thread="main"\' or \'thread="background"\' attribute',
        );
      }
    });

    it('rejects unknown top-level tags, naming the tag', () => {
      expect(expectFailure(
        '<lynx engine-version="5.4.2"><view></view>'
          + '<script thread="main">main</script></lynx>',
      )).toBe('unsupported top-level tag \'<view>\'');
    });

    it('rejects an unexpected closing tag at the top level', () => {
      expect(expectFailure(
        '<lynx engine-version="5.4.2"></style>'
          + '<script thread="main">main</script></lynx>',
      )).toBe('unexpected closing tag');
    });

    it('rejects an unterminated section opening tag', () => {
      expect(expectFailure(
        '<lynx engine-version="5.4.2"><script thread="main"',
      )).toBe('unterminated opening tag');
    });

    it('rejects CDATA sections', () => {
      expect(expectFailure(
        '<lynx engine-version="5.4.2">'
          + '<script thread="main"><![CDATA[main]]></script></lynx>',
      )).toBe('CDATA sections are not supported');
    });

    it('rejects an unterminated comment', () => {
      expect(expectFailure('<lynx engine-version="5.4.2"><!-- unterminated'))
        .toBe(
          'unterminated comment',
        );
    });

    it('rejects a missing section closing tag', () => {
      expect(
        expectFailure(
          '<lynx engine-version="5.4.2"><script thread="main">main',
        ),
      )
        .toBe('missing closing tag \'</script>\'');
    });

    it('rejects a missing root closing tag', () => {
      expect(expectFailure(
        '<lynx engine-version="5.4.2"><script thread="main">main</script>',
      )).toBe('missing closing tag \'</lynx>\'');
    });

    it('rejects content after the root closing tag', () => {
      expect(expectFailure(
        '<lynx engine-version="5.4.2"><script thread="main">main</script></lynx>trailing',
      )).toBe('unexpected content after \'</lynx>\'');
    });

    it('rejects legacy wrapper syntax', () => {
      const canonical = '<!doctype lynx><lynx engine-version="4.2">'
        + '<script thread="main">main</script></lynx>';
      for (
        const source of [
          `<?xml version="1.0"?>${canonical}`,
          canonical.replace('<!doctype lynx>', '<!DOCTYPE lynx>'),
          canonical.replace('engine-version="4.2"', 'version="5.4.2"'),
          canonical.replace('thread="main"', 'main-thread="true"'),
          '<lynx engine-version="4.2"><script thread="main">main</script>'
          + '<script background="true">background</script></lynx>',
          '<lynx engine-version="4.2"><script thread="main">'
          + '<![CDATA[main]]></script></lynx>',
        ]
      ) {
        expect(parseLynxXML(source).success).toBe(false);
      }
    });

    it('rejects an empty document', () => {
      expect(expectFailure('')).toContain('root element');
    });

    it('rejects bare text between sections', () => {
      expect(expectFailure(
        '<lynx engine-version="5.4.2">garbage'
          + '<script thread="main">main</script></lynx>',
      )).toBe('unexpected content outside a section');
    });

    it('never throws, whatever the input is', () => {
      for (
        const source of [
          '',
          '<',
          '<!',
          '<!-',
          '<?xml',
          '<lynx',
          '<lynx engine-version',
          '<lynx engine-version=',
          '<lynx engine-version="',
          '</lynx>',
          '<![CDATA[',
          '\uFEFF',
          '\uFEFF<lynx engine-version="1">',
        ]
      ) {
        expect(() => parseLynxXML(source)).not.toThrow();
        expect(parseLynxXML(source).success).toBe(false);
      }
    });

    it('reports the offset of the failing section, not of the document', () => {
      const prefix = '<lynx engine-version="5.4.2">\n';
      const result = parseLynxXML(
        `${prefix}<view></view><script thread="main">main</script></lynx>`,
      );
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.offset).toBe(prefix.length);
      }
    });
  });

  /**
   * A comment may appear in every ignorable position, so an *unterminated* one
   * has to be rejected from every one of them. Each slot is a separate call
   * site in `parse()`, and a missed one degrades quietly: the parser would stop
   * scanning and report whatever the state happened to be - typically "missing
   * closing tag" or a bogus success - instead of naming the real defect.
   */
  describe('an unterminated comment is rejected from every position', () => {
    const root =
      '<lynx engine-version="5.4.2"><script thread="main">m</script></lynx>';
    /**
     * `truncated` and `closed` differ only in the comment's `-->`, so the pair
     * shows the rejection is about the missing terminator and not about a
     * comment being disallowed in that position.
     */
    const positions: Record<string, { truncated: string; closed: string }> = {
      'before the doctype': {
        truncated: `<!-- oops\n<!doctype lynx>\n${root}`,
        closed: `<!-- fine -->\n<!doctype lynx>\n${root}`,
      },
      'between the doctype and the root element': {
        truncated: `<!doctype lynx>\n<!-- oops\n${root}`,
        closed: `<!doctype lynx>\n<!-- fine -->\n${root}`,
      },
      'between two sections': {
        truncated:
          '<lynx engine-version="5.4.2"><script thread="main">m</script>\n'
          + '<!-- oops\n<script thread="background">b</script></lynx>',
        closed:
          '<lynx engine-version="5.4.2"><script thread="main">m</script>\n'
          + '<!-- fine -->\n<script thread="background">b</script></lynx>',
      },
      'after the root closing tag': {
        truncated: `${root}\n<!-- oops`,
        closed: `${root}\n<!-- fine -->`,
      },
    };

    for (const [where, { truncated, closed }] of Object.entries(positions)) {
      it(`rejects one ${where}`, () => {
        expect(expectFailure(truncated)).toBe('unterminated comment');

        const result = parseLynxXML(truncated);
        if (result.success) {
          throw new Error('unreachable');
        }
        // Pointing at the comment's own start is what makes the message
        // actionable; the end of the document would be useless.
        expect(result.error.offset).toBe(truncated.indexOf('<!--'));

        expectSuccess(parseLynxXML(closed));
      });
    }
  });

  /**
   * Both attribute matchers start with a `startsWith` test, so a missing
   * follow-up check would accept any attribute that merely *begins* with the
   * expected name. That is the silent-acceptance direction: the document looks
   * legal, and the value is then read from the wrong attribute.
   */
  describe('attribute names are matched whole, not by prefix', () => {
    const engineVersionRejected =
      '\'<lynx>\' requires exactly one non-empty \'engine-version\' attribute';

    it('rejects a bare \'engine-version\' with no value', () => {
      expect(expectFailure(
        '<lynx engine-version><script thread="main">m</script></lynx>',
      )).toBe(engineVersionRejected);
    });

    it('rejects an attribute that only starts with \'engine-version\'', () => {
      for (
        const attribute of [
          'engine-versionless="1"',
          'engine-version-name="5.4.2"',
        ]
      ) {
        expect(expectFailure(
          `<lynx ${attribute}><script thread="main">m</script></lynx>`,
        )).toBe(engineVersionRejected);
      }
    });

    it('rejects a script attribute that only starts with a known name', () => {
      for (const attribute of ['threaded="main"', 'thread-name="background"']) {
        expect(expectFailure(
          `<lynx engine-version="5.4.2"><script ${attribute}>m</script></lynx>`,
        )).toBe(
          '\'<script>\' requires exactly one \'thread="main"\' or \'thread="background"\' attribute',
        );
      }
    });
  });

  describe('real world fixture', () => {
    it('parses markup-card.xml into three non-empty sections', () => {
      const source = readFileSync(
        join(
          dirname(fileURLToPath(import.meta.url)),
          'fixtures',
          'markup-card.xml',
        ),
        'utf8',
      );
      const result = expectSuccess(parseLynxXML(source));

      expect(result.style).toBeTruthy();
      expect(result.style).toContain('.page');
      expect(result.mainThreadScript).toBeTruthy();
      expect(result.mainThreadScript).toContain('__CreatePage');
      expect(result.backgroundThreadScript).toBeTruthy();
      expect(result.backgroundThreadScript).toContain('lynx.getNative()');
      // The fixture uses raw sections, so no legacy wrapper may appear.
      for (
        const section of [
          result.style!,
          result.mainThreadScript,
          result.backgroundThreadScript!,
        ]
      ) {
        expect(section).not.toContain('<![CDATA[');
        expect(section).not.toContain(']]>');
      }
    });
  });

  /**
   * The corpus below pins the rejection and acceptance boundaries of the
   * current Vanilla Lynx XML grammar.
   */
  describe('current grammar boundaries', () => {
    it('rejects every malformed document in the corpus', () => {
      const sources = [
        '<script thread="main">main</script>',
        '<!doctype html><lynx engine-version="5.4.2">'
        + '<script thread="main">main</script></lynx>',
        '<lynx engine-version="5.4.2"><style scoped>.a { width: 1px; }</style>'
        + '<script thread="main">main</script></lynx>',
        '<lynx engine-version="5.4.2"><script>main</script></lynx>',
        '<lynx engine-version="5.4.2"><script worker>main</script></lynx>',
        '<lynx engine-version="5.4.2"><script thread="main">main</script>'
        + '<script thread="main">duplicate</script></lynx>',
        '<lynx engine-version="5.4.2"><script thread="background">background</script></lynx>',
        '<lynx engine-version="5.4.2"><view></view>'
        + '<script thread="main">main</script></lynx>',
        '<lynx engine-version="5.4.2"><script thread="main">main',
        '<lynx engine-version="5.4.2"><!-- unterminated',
        '<lynx><script thread="main">main</script></lynx>',
        '<lynx engine-version=""><script thread="main">main</script></lynx>',
        '<lynx lang="en"><script thread="main">main</script></lynx>',
        '<lynx engine-version="5.4.2">'
        + '<script main-thread="false">main</script></lynx>',
        '<lynx engine-version="5.4.2">'
        + '<script thread="main"><![CDATA[main</script></lynx>',
        '<lynx engine-version="5.4.2">'
        + '<script thread="main">main</script>',
      ];

      expect(sources.filter((source) => parseLynxXML(source).success))
        .toEqual([]);
      for (const source of sources) {
        expectFailure(source);
      }
    });

    it('extracts every current-format section', () => {
      const full = expectSuccess(parseLynxXML(
        '<!doctype lynx>\n'
          + '<!-- A Lynx single-file bundle. -->\n'
          + '<lynx engine-version="5.4.2">\n'
          + '<style>\n.card { width: 100px; }\n</style>\n'
          + '<script thread="main">\nmain\n</script>\n'
          + '<script thread="background">\nbackground\n</script>\n'
          + '</lynx>',
      ));
      expect(full.style).toBe('\n.card { width: 100px; }\n');
      expect(full.mainThreadScript).toBe('\nmain\n');
      expect(full.backgroundThreadScript).toBe('\nbackground\n');

      const anyOrder = expectSuccess(parseLynxXML(
        '\uFEFF<lynx engine-version="5.4.2">\n'
          + '<script thread="background">background-code</script>\n'
          + '<script thread="main">main-code</script>\n'
          + '</lynx>',
      ));
      expect(anyOrder.style).toBeUndefined();
      expect(anyOrder.mainThreadScript).toBe('main-code');
      expect(anyOrder.backgroundThreadScript).toBe('background-code');
    });
  });

  describe('<page> element tree', () => {
    it('parses <page> with nested tags, config, style, and optional main script', () => {
      const result = expectSuccess(parseLynxXML(
        '<!doctype lynx>\n'
          + '<lynx engine-version="4.2" config=\'{"defaultDisplayLinear":true}\'>\n'
          + '<style>.counter { padding: 24px; }</style>\n'
          + '<page class="counter" data-expr="a > b">\n'
          + '  <!-- inside page -->\n'
          + '  <text id="count">0</text>\n'
          + '  <view id="increment" class="button"><text>Add &amp; one</text></view>\n'
          + '  <image src="https://example.com/a.png?x=1&copy=2" />\n'
          + '  <scroll-view scroll-y id="scroller"></scroll-view>\n'
          + '</page>\n'
          + '<script thread="main">const page = __GetPageElement();</script>\n'
          + '</lynx>',
      ));

      expect(result.engineVersion).toBe('4.2');
      expect(result.config).toStrictEqual({ defaultDisplayLinear: true });
      expect(result.style).toBe('.counter { padding: 24px; }');
      expect(result.mainThreadScript).toBe('const page = __GetPageElement();');
      expect(result.page).toMatchObject({
        type: 'element',
        tag: 'page',
        attributes: [
          { name: 'class', value: 'counter', hasValue: true },
          { name: 'data-expr', value: 'a > b', hasValue: true },
        ],
        children: [
          { type: 'text', value: '\n  \n  ' },
          {
            type: 'element',
            tag: 'text',
            attributes: [{ name: 'id', value: 'count', hasValue: true }],
            children: [{ type: 'text', value: '0' }],
          },
          { type: 'text', value: '\n  ' },
          {
            type: 'element',
            tag: 'view',
            attributes: [
              { name: 'id', value: 'increment', hasValue: true },
              { name: 'class', value: 'button', hasValue: true },
            ],
            children: [
              {
                type: 'element',
                tag: 'text',
                attributes: [],
                children: [{ type: 'text', value: 'Add & one' }],
              },
            ],
          },
          { type: 'text', value: '\n  ' },
          {
            type: 'element',
            tag: 'image',
            attributes: [
              {
                name: 'src',
                value: 'https://example.com/a.png?x=1&copy=2',
                hasValue: true,
              },
            ],
            children: [],
          },
          { type: 'text', value: '\n  ' },
          {
            type: 'element',
            tag: 'scroll-view',
            attributes: [
              { name: 'scroll-y', value: '', hasValue: false },
              { name: 'id', value: 'scroller', hasValue: true },
            ],
            children: [],
          },
          { type: 'text', value: '\n' },
        ],
      });
    });

    it('accepts boolean attributes in first, middle, last, and consecutive positions', () => {
      const result = expectSuccess(parseLynxXML(
        '<lynx engine-version="4.2"><page>'
          + '<scroll-view scroll-y id="first" />'
          + '<scroll-view id="mid" scroll-y class="c" />'
          + '<scroll-view scroll-y enable-scroll id="multi" />'
          + '</page></lynx>',
      ));

      const children = result.page!.children;
      expect(children).toHaveLength(3);
      expect(children[0]).toMatchObject({
        tag: 'scroll-view',
        attributes: [
          { name: 'scroll-y', value: '', hasValue: false },
          { name: 'id', value: 'first', hasValue: true },
        ],
      });
      expect(children[1]).toMatchObject({
        tag: 'scroll-view',
        attributes: [
          { name: 'id', value: 'mid', hasValue: true },
          { name: 'scroll-y', value: '', hasValue: false },
          { name: 'class', value: 'c', hasValue: true },
        ],
      });
      expect(children[2]).toMatchObject({
        tag: 'scroll-view',
        attributes: [
          { name: 'scroll-y', value: '', hasValue: false },
          { name: 'enable-scroll', value: '', hasValue: false },
          { name: 'id', value: 'multi', hasValue: true },
        ],
      });
    });

    it('allows omitting <script thread="main"> when <page> is present', () => {
      const result = expectSuccess(parseLynxXML(
        '<lynx engine-version="4.2"><page class="static"><text>Hello</text></page></lynx>',
      ));

      expect(result.mainThreadScript).toBeUndefined();
      expect(result.page?.tag).toBe('page');
      expect(result.page?.children).toHaveLength(1);
    });

    it('accepts a self-closing <page/> element', () => {
      const result = expectSuccess(parseLynxXML(
        '<lynx engine-version="4.2"><page class="empty" /></lynx>',
      ));

      expect(result.mainThreadScript).toBeUndefined();
      expect(result.page).toMatchObject({
        type: 'element',
        tag: 'page',
        attributes: [{ name: 'class', value: 'empty', hasValue: true }],
        children: [],
      });
      expect(result.page?.offset).toBe('<lynx engine-version="4.2">'.length);
    });

    it('decodes semicolon-terminated HTML and numeric entities in a single pass', () => {
      const result = expectSuccess(parseLynxXML(
        '<lynx engine-version="4.2"><page data-v="&quot;&apos;&lt;&gt;&amp;lt;&nbsp;&copy;&#65;&#x42;">'
          + '<text>&amp;lt; &nbsp;&copy;&mdash; &#65; &#x42; &unknown; ?a=1&copy=2</text>'
          + '</page></lynx>',
      ));

      expect(result.page?.attributes[0]?.value).toBe('"\'<>&lt;\u00A0©AB');
      const textEl = result.page?.children[0];
      expect(textEl?.type === 'element' && textEl.children[0]).toMatchObject({
        type: 'text',
        value: '&lt; \u00A0©— A B &unknown; ?a=1&copy=2',
      });
    });

    it('rejects malformed <page> sections with structured errors', () => {
      expect(expectFailure(
        '<lynx engine-version="4.2"><page></page><page></page></lynx>',
      )).toBe('duplicate \'<page>\' section');

      expect(expectFailure(
        '<lynx engine-version="4.2"><page><page></page></page></lynx>',
      )).toBe('nested \'<page>\' element is not supported');

      expect(expectFailure(
        '<lynx engine-version="4.2"><page><script thread="main"></script></page></lynx>',
      )).toBe('\'<script>\' is not supported inside \'<page>\'');

      expect(expectFailure(
        '<lynx engine-version="4.2"><page><style></style></page></lynx>',
      )).toBe('\'<style>\' is not supported inside \'<page>\'');

      expect(expectFailure(
        '<lynx engine-version="4.2"><page><SCRIPT>alert(1)</SCRIPT></page></lynx>',
      )).toBe('invalid element name');

      expect(expectFailure(
        '<lynx engine-version="4.2"><page><PAGE></PAGE></page></lynx>',
      )).toBe('invalid element name');

      expect(expectFailure(
        '<lynx engine-version="4.2"><page><text>hi</view></page></lynx>',
      )).toBe('mismatched closing tag \'</view>\', expected \'</text>\'');

      expect(expectFailure(
        '<lynx engine-version="4.2"><page><text>hi</page></lynx>',
      )).toBe('mismatched closing tag \'</page>\', expected \'</text>\'');

      expect(expectFailure(
        '<lynx engine-version="4.2"><page id="a" id="b"></page></lynx>',
      )).toBe('duplicate attribute \'id\'');

      expect(expectFailure(
        '<lynx engine-version="4.2"><page id=a></page></lynx>',
      )).toBe('attribute \'id\' requires a quoted value');

      expect(expectFailure(
        '<lynx engine-version="4.2"><page id="a"class="b"/></lynx>',
      )).toBe('expected whitespace before attribute');

      expect(expectFailure(
        '<lynx engine-version="4.2"><page><view /hidden/></page></lynx>',
      )).toBe('unexpected \'/\' inside \'<view>\' opening tag');

      for (
        const [source, expectedMessage, expectedNeedle] of [
          [
            '<lynx engine-version="4.2"><page//></lynx>',
            'unexpected \'/\' inside \'<page>\' opening tag',
            '//>',
          ],
          [
            '<lynx engine-version="4.2"><page / ></lynx>',
            'malformed self-closing \'<page>\' tag',
            '/ >',
          ],
          [
            '<lynx engine-version="4.2"><page><view //></page></lynx>',
            'unexpected \'/\' inside \'<view>\' opening tag',
            '//>',
          ],
          [
            '<lynx engine-version="4.2"><page><view foo / /></page></lynx>',
            'unexpected \'/\' inside \'<view>\' opening tag',
            '/ />',
          ],
          [
            '<lynx engine-version="4.2"><page><view a="1"//></page></lynx>',
            'unexpected \'/\' inside \'<view>\' opening tag',
            '//>',
          ],
          [
            '<lynx engine-version="4.2"><page><view a="1" / ></page></lynx>',
            'malformed self-closing \'<view>\' tag',
            '/ >',
          ],
        ] as const
      ) {
        const parsed = parseLynxXML(source);
        expect(parsed.success).toBe(false);
        if (!parsed.success) {
          expect(parsed.error.message).toBe(expectedMessage);
          expect(parsed.error.offset).toBe(source.indexOf(expectedNeedle));
        }
      }

      expect(expectFailure(
        '<lynx engine-version="4.2"><page></ page></lynx>',
      )).toBe('malformed closing tag \'</page>\'');

      expect(expectFailure(
        '<lynx engine-version="4.2"><page><![CDATA[x]]></page></lynx>',
      )).toBe('CDATA sections are not supported');

      expect(expectFailure(
        '<lynx engine-version="4.2"><page><?pi?></page></lynx>',
      )).toBe('processing instructions are not supported');

      expect(expectFailure(
        '<lynx engine-version="4.2"><page><!-- oops</page></lynx>',
      )).toBe('unterminated comment');

      for (
        const [source, expectedMessage, expectedNeedle] of [
          [
            '<lynx engine-version="4.2"><page></></page></lynx>',
            'unexpected \'<\' in element text',
            '</>',
          ],
          [
            '<lynx engine-version="4.2"><page>< view/></page></lynx>',
            'unexpected \'<\' in element text',
            '< view/>',
          ],
          [
            '<lynx engine-version="4.2"><page><!--note--!><text>Hi</text></page></lynx>',
            'malformed comment terminator',
            '--!>',
          ],
        ] as const
      ) {
        const parsed = parseLynxXML(source);
        expect(parsed.success).toBe(false);
        if (!parsed.success) {
          expect(parsed.error.message).toBe(expectedMessage);
          expect(parsed.error.offset).toBe(source.indexOf(expectedNeedle));
        }
      }

      const escapedLt = expectSuccess(
        parseLynxXML(
          '<lynx engine-version="4.2"><page><!--note--><text>&lt;/&gt;</text></page></lynx>',
        ),
      );
      expect(
        escapedLt.page?.children[0]?.type === 'element'
          && escapedLt.page.children[0].children[0],
      ).toMatchObject({ type: 'text', value: '</>' });

      for (
        const truncated of [
          '<lynx engine-version="4.2"><page',
          '<lynx engine-version="4.2"><page id="',
          '<lynx engine-version="4.2"><page><view',
          '<lynx engine-version="4.2"><page><view>',
          '<lynx engine-version="4.2"><page></page',
        ]
      ) {
        expect(() => parseLynxXML(truncated)).not.toThrow();
        expect(parseLynxXML(truncated).success).toBe(false);
      }
    });
  });
});

describe('parseLynxXMLResources', () => {
  it('preserves block order and resolves URLs against the preceding base', () => {
    const firstScript =
      '<script src="https://example.org/init.js" thread="main"/>';
    const inlineStyle = '<style>.card {}</style>';
    const bgScript =
      '<script async="false" thread="background" src="../a.js?x=1&amp;y=2"> </script>';
    const extStyle = '<style src="./a.css" />';
    const inlineScript =
      '<script async thread="main">if (a < b) run()</script>';
    const source = `<lynx engine-version="4.2">
      ${firstScript}
      ${inlineStyle}
      <base href="https://cdn.example.org/app/index.xml" />
      ${bgScript}
      ${extStyle}
      ${inlineScript}
    </lynx>`;
    const result = parseLynxXMLResources(source);
    expect(result).toEqual({
      success: true,
      engineVersion: '4.2',
      rootOpenTagOffset: 0,
      rootOpenTagEndOffset: '<lynx engine-version="4.2">'.length,
      resources: [
        { kind: 'main', src: 'https://example.org/init.js', async: false },
        { kind: 'style', content: '.card {}' },
        {
          kind: 'background',
          src: 'https://cdn.example.org/a.js?x=1&y=2',
          async: true,
        },
        {
          kind: 'style',
          src: 'https://cdn.example.org/app/a.css',
          async: false,
        },
        { kind: 'main', content: 'if (a < b) run()' },
      ],
      resourceLocations: [
        {
          offset: source.indexOf(firstScript),
          contentStart: source.indexOf(firstScript) + firstScript.length,
          contentEnd: source.indexOf(firstScript) + firstScript.length,
          endOffset: source.indexOf(firstScript) + firstScript.length,
        },
        {
          offset: source.indexOf(inlineStyle),
          contentStart: source.indexOf('.card {}'),
          contentEnd: source.indexOf('.card {}') + '.card {}'.length,
          endOffset: source.indexOf(inlineStyle) + inlineStyle.length,
        },
        {
          offset: source.indexOf(bgScript),
          contentStart: source.indexOf('> </script>') + 1,
          contentEnd: source.indexOf('</script>', source.indexOf(bgScript)),
          endOffset: source.indexOf(bgScript) + bgScript.length,
        },
        {
          offset: source.indexOf(extStyle),
          contentStart: source.indexOf(extStyle) + extStyle.length,
          contentEnd: source.indexOf(extStyle) + extStyle.length,
          endOffset: source.indexOf(extStyle) + extStyle.length,
        },
        {
          offset: source.indexOf(inlineScript),
          contentStart: source.indexOf('if (a < b) run()'),
          contentEnd: source.indexOf('if (a < b) run()')
            + 'if (a < b) run()'.length,
          endOffset: source.indexOf(inlineScript) + inlineScript.length,
        },
      ],
    });
  });

  it('reports UTF-16 resourceLocations across BOM, comments, CRLF, and repeated blocks', () => {
    const style1 = '<style>.a { content: "🎉"; }</style>';
    const ext =
      '<script thread="main" src="https://example.org/rt.js"></script>';
    const main1 = '<script thread="main">\r\nconst x = "🚀";\r\n</script>';
    const main2 = '<script thread="main">run(x);</script>';
    const source =
      `\uFEFF<!-- lead 🎉 -->\r\n<!doctype lynx>\r\n<lynx engine-version="4.2">\r\n`
      + `${style1}\r\n<!-- mid -->\r\n${ext}\r\n${main1}\r\n${main2}\r\n</lynx>`;
    const parsed = parseLynxXMLResources(source);
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;

    expect(parsed.resourceLocations).toHaveLength(parsed.resources.length);
    const expectedBlocks = [style1, ext, main1, main2];
    for (let i = 0; i < expectedBlocks.length; i++) {
      const loc = parsed.resourceLocations[i]!;
      const resource = parsed.resources[i]!;
      expect(source.slice(loc.offset, loc.endOffset)).toBe(expectedBlocks[i]);
      if (resource.src === undefined) {
        expect(source.slice(loc.contentStart, loc.contentEnd)).toBe(
          resource.content,
        );
      } else {
        expect(source.slice(loc.contentStart, loc.contentEnd)).toBe('');
      }
    }
  });

  it.each([
    '<script thread="main" src="./a.js"/><base href="https://example.org/"/>',
    '<style src="/a.css"/>',
    '<base href="./app/"/>',
    '<base href="data:text/plain,opaque"/>',
    '<base href="https://example.org"></base>',
    '<base href="https://example.org"/><base href="https://example.org"/>',
    '<script thread="main" src=" "/>',
    '<style src=""/>',
    '<style src="https://example.org/a.css">body{}</style>',
    '<script thread="main" src="https://example.org/a.js">run()</script>',
    '<script thread="background" defer async src="https://example.org/a.js"/>',
    '<script thread="main" defer="false"></script>',
    '<script thread="style" src="https://example.org/a.js"/>',
    '<script src="https://example.org/a.js"/>',
    '<style src="https://example.org/a" src="https://example.org/b"/>',
    '<style async src="https://example.org/a.css"/>',
  ])('rejects %s', section => {
    const result = parseLynxXMLResources(
      `<lynx engine-version="4.2"><page/>${section}</lynx>`,
    );
    expect(result.success).toBe(false);
  });

  it('reports UTF-16 source offsets for root opening tag and <page> elements', () => {
    const rootTag =
      '<lynx\n  engine-version="4.2"\n  config=\'{"label":"a > b","emoji":"🎉"}\'\n>';
    const selfClosing = '<image src="https://example.com/a.png" />';
    const textEl = '<text id="title">今日 &lt; 昨日 🎉</text  >';
    const wrapperEl =
      `<view class="card" data-expr="x > y">\n    <!-- keep -->\n    ${textEl}\n    ${selfClosing}\n  </view>`;
    const pageMarkup = `<page class="root">\n  ${wrapperEl}\n</page>`;
    const source =
      `\uFEFF<!-- header -->\n<!doctype lynx>\n${rootTag}\n${pageMarkup}\n</lynx>`;

    for (
      const parsed of [parseLynxXML(source), parseLynxXMLResources(source)]
    ) {
      expect(parsed.success).toBe(true);
      if (!parsed.success) continue;

      expect(
        source.slice(parsed.rootOpenTagOffset, parsed.rootOpenTagEndOffset),
      ).toBe(rootTag);

      const page = parsed.page!;
      expect(source.slice(page.offset, page.endOffset)).toBe(pageMarkup);
      expect(source.slice(page.offset, page.openTagEndOffset)).toBe(
        '<page class="root">',
      );
      expect(
        source.slice(page.openTagEndOffset, page.closeTagStartOffset),
      ).toBe(`\n  ${wrapperEl}\n`);

      const wrapper = page.children.find(child => child.type === 'element')!;
      expect(wrapper.type).toBe('element');
      if (wrapper.type !== 'element') continue;
      expect(source.slice(wrapper.offset, wrapper.endOffset)).toBe(wrapperEl);
      expect(source.slice(wrapper.offset, wrapper.openTagEndOffset)).toBe(
        '<view class="card" data-expr="x > y">',
      );
      expect(
        source.slice(wrapper.openTagEndOffset, wrapper.closeTagStartOffset),
      ).toBe(`\n    <!-- keep -->\n    ${textEl}\n    ${selfClosing}\n  `);

      const [textNode, imageNode] = wrapper.children.filter(
        child => child.type === 'element',
      );
      expect(textNode?.type).toBe('element');
      if (textNode?.type === 'element') {
        expect(source.slice(textNode.offset, textNode.endOffset)).toBe(textEl);
        expect(
          source.slice(textNode.openTagEndOffset, textNode.closeTagStartOffset),
        ).toBe('今日 &lt; 昨日 🎉');
        expect(source.slice(textNode.closeTagStartOffset!, textNode.endOffset))
          .toBe('</text  >');
      }
      expect(imageNode?.type).toBe('element');
      if (imageNode?.type === 'element') {
        expect(source.slice(imageNode.offset, imageNode.endOffset)).toBe(
          selfClosing,
        );
        expect(imageNode.openTagEndOffset).toBe(imageNode.endOffset);
        expect(imageNode.closeTagStartOffset).toBeUndefined();
      }
    }

    const selfClosingPageSource =
      '<lynx engine-version="4.2"><page class="empty" /></lynx>';
    const selfClosingParsed = expectSuccess(
      parseLynxXML(selfClosingPageSource),
    );
    expect('resourceLocations' in selfClosingParsed).toBe(false);
    expect(
      selfClosingPageSource.slice(
        selfClosingParsed.page!.offset,
        selfClosingParsed.page!.endOffset,
      ),
    ).toBe('<page class="empty" />');
    expect(selfClosingParsed.page!.openTagEndOffset).toBe(
      selfClosingParsed.page!.endOffset,
    );
    expect(selfClosingParsed.page!.closeTagStartOffset).toBeUndefined();
  });
});
