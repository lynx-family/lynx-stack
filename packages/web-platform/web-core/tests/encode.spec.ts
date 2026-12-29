import './jsdom.js';
import { describe, test, expect } from '@rstest/core';
import {
  encodeCSS,
  encodeCSSMap,
  RawStyleInfo,
  Rule,
  Selector,
  RulePrelude,
} from '../ts/encode/encodeCSS.js';
import * as CSS from '@lynx-js/css-serializer';
import {
  get_style_content,
  get_font_face_content,
  decode_style_info,
  encode_style_info,
} from '../binary/encode/encode.js';
import { encode, TasmJSONInfo } from '../ts/encode/webEncoder.js';
import { TemplateSectionLabel } from '../ts/constants.js';
import { loadStyleFromJSON } from '../ts/client/decodeWorker/cssLoader.js';

const X_ELEMENT_ALIASES = [
  ['viewpager', 'x-viewpager-ng'],
  ['viewpager-item', 'x-viewpager-item-ng'],
  ['webview', 'x-webview'],
  ['overlay', 'x-overlay-ng'],
  ['refresh', 'x-refresh-view'],
  ['refresh-header', 'x-refresh-header'],
  ['blur-view', 'x-blur-view'],
  ['scroll-coordinator', 'x-foldview-ng'],
  ['scroll-coordinator-header', 'x-foldview-header-ng'],
  ['scroll-coordinator-slot', 'x-foldview-slot-ng'],
  ['scroll-coordinator-slot-drag', 'x-foldview-slot-drag-ng'],
  ['scroll-coordinator-toolbar', 'x-foldview-toolbar-ng'],
  ['input', 'x-input'],
  ['x-input-ng', 'x-input'],
  ['textarea', 'x-textarea'],
  ['x-textarea-ng', 'x-textarea'],
] as const;

describe('RawStyleInfo', () => {
  test('should encode StyleRule correctly', () => {
    const rawStyleInfo = new RawStyleInfo();

    const rule = new Rule('StyleRule');

    const selector = new Selector();
    selector.push_one_selector_section('ClassSelector', 'foo');

    const prelude = new RulePrelude();
    prelude.push_selector(selector);

    rule.set_prelude(prelude);

    rule.push_declaration('color', 'red');

    rawStyleInfo.push_rule(1, rule);

    const buffer = encode_style_info(rawStyleInfo);
    expect(buffer).toBeInstanceOf(Uint8Array);
    expect(buffer.length).toBeGreaterThan(0);
  });

  test('should encode FontFaceRule correctly', () => {
    const rawStyleInfo = new RawStyleInfo();
    const rule = new Rule('FontFaceRule');

    rule.push_declaration('font-family', 'MyFont');

    rawStyleInfo.push_rule(1, rule);

    const buffer = encode_style_info(rawStyleInfo);
    expect(buffer).toBeInstanceOf(Uint8Array);
    expect(buffer.length).toBeGreaterThan(0);
  });

  test('should handle imports correctly', () => {
    const rawStyleInfo = new RawStyleInfo();
    rawStyleInfo.append_import(1, 2);
    rawStyleInfo.push_rule(2, new Rule('StyleRule'));
    const buffer = encode_style_info(rawStyleInfo);
    expect(buffer).toBeInstanceOf(Uint8Array);
    expect(buffer.length).toBeGreaterThan(0);
  });
});

describe('legacy JSON CSS', () => {
  test('should keep one pair of brackets around an attribute selector', () => {
    const { styleContent } = loadStyleFromJSON(
      {
        '0': {
          content: [],
          rules: [{
            sel: [[['.a', '[data-x="1"]'], [], [], []]],
            decl: [['width', '1px']],
          }],
        },
      },
      true,
      false,
      false,
      false,
      false,
    );
    expect(styleContent).toBe('.a[data-x="1"]:not([l-e-name]){width:1px;}');
  });

  test('should transform XElement aliases in lynx-tag selectors', () => {
    const styleInfo = {
      '0': {
        content: [],
        rules: X_ELEMENT_ALIASES.map(([alias]) => ({
          sel: [[[`[lynx-tag="${alias}"]`], [], [], []]],
          decl: [['width', '1px'] as [string, string]],
        })),
      },
    };

    const decodedStyleInfo = loadStyleFromJSON(
      styleInfo,
      true,
      false,
      false,
      false,
      false,
    );
    const css = decodedStyleInfo.styleContent;

    for (const [, htmlTag] of X_ELEMENT_ALIASES) {
      expect(css).toContain(`${htmlTag}:not([l-e-name]){width:1px;}`);
    }
    expect(css).not.toContain('x-input-ng:not([l-e-name])');
    expect(css).not.toContain('x-textarea-ng:not([l-e-name])');
  });
});

describe('encodeCSS', () => {
  test('should transform XElement alias type selectors', () => {
    const cssMap = {
      '0': CSS.parse(
        X_ELEMENT_ALIASES.map(([alias]) => `${alias} { width: 1px; }`).join(
          '\n',
        ),
      ).root,
    };

    const buffer = encodeCSS(cssMap);
    const css = get_style_content(
      decode_style_info(buffer, undefined, true),
    );

    for (const [, htmlTag] of X_ELEMENT_ALIASES) {
      expect(css).toContain(`${htmlTag}:not([l-e-name]){width:1px;}`);
    }
    expect(css).not.toContain('x-input-ng:not([l-e-name])');
    expect(css).not.toContain('x-textarea-ng:not([l-e-name])');
  });

  test('should encode basic StyleRule', () => {
    const css = `
      .foo {
        color: red;
      }
    `;
    const cssMap = {
      '1': CSS.parse(css).root,
    };
    const buffer = encodeCSS(cssMap);
    expect(buffer).toBeInstanceOf(Uint8Array);
    expect(buffer.length).toBeGreaterThan(0);
  });

  test('should encode FontFaceRule', () => {
    const css = `
      @font-face {
        font-family: "MyFont";
        src: url("myfont.woff");
      }
    `;
    const cssMap = {
      '1': CSS.parse(css).root,
    };
    const buffer = encodeCSS(cssMap);
    expect(buffer).toBeInstanceOf(Uint8Array);
    expect(buffer.length).toBeGreaterThan(0);
  });

  test('should encode ImportRule', () => {
    const css = `
      @import "2";
    `;
    const cssMap = {
      '1': CSS.parse(css).root,
      '2': CSS.parse('.bar { color: blue; }').root,
    };
    const buffer = encodeCSS(cssMap);
    expect(buffer).toBeInstanceOf(Uint8Array);
    expect(buffer.length).toBeGreaterThan(0);
  });

  test('should encode KeyframesRule', () => {
    const css = `
      @keyframes my-animation {
        from {
          opacity: 0;
        }
        to {
          opacity: 1;
        }
      }
    `;
    const cssMap = {
      '1': CSS.parse(css).root,
    };
    const buffer = encodeCSS(cssMap);
    expect(buffer).toBeInstanceOf(Uint8Array);
    expect(buffer.length).toBeGreaterThan(0);
  });

  test('should encode KeyframesRule with CSS variables', () => {
    const css = `
      @keyframes my-animation-with-vars {
        from {
          --my-var: 0;
          opacity: var(--my-var);
        }
        to {
          --my-var: 1;
          opacity: var(--my-var);
        }
      }
    `;
    const cssMap = {
      '1': CSS.parse(css).root,
    };
    const buffer = encodeCSS(cssMap);
    expect(buffer).toBeInstanceOf(Uint8Array);
    expect(buffer.length).toBeGreaterThan(0);
    const decodedString = get_style_content(
      decode_style_info(buffer, undefined, true),
    );
    expect(decodedString.trim()).toMatchSnapshot();
  });

  test('should preserve fallback values in css var for keyframes', () => {
    const css = `
      @keyframes my-animation-with-vars-fallback {
        from {
          opacity: var(--my-var, .6);
        }
        to {
          opacity: var(--my-var, 1);
        }
      }
    `;
    const cssMap = {
      '1': CSS.parse(css).root,
    };
    const buffer = encodeCSS(cssMap);
    const decodedString = get_style_content(
      decode_style_info(buffer, undefined, true),
    );
    expect(decodedString).toContain('opacity:var(--my-var, .6);');
    expect(decodedString).toContain('opacity:var(--my-var, 1);');
  });

  test('should handle complex selectors', () => {
    const css = `
      div > .foo + #bar[attr="val"]::before:hover {
        color: blue;
      }
    `;
    const cssMap = {
      '0': CSS.parse(css).root,
    };
    const buffer = encodeCSS(cssMap);
    expect(buffer).toBeInstanceOf(Uint8Array);
    expect(buffer.length).toBeGreaterThan(0);
  });

  test('should handle :root selector', () => {
    const css = `
      :root {
        --main-color: black;
      }
    `;
    const cssMap = {
      '0': CSS.parse(css).root,
    };
    const buffer = encodeCSS(cssMap);
    expect(buffer).toBeInstanceOf(Uint8Array);
    expect(buffer.length).toBeGreaterThan(0);
  });

  test('should preserve fallback values in css var for color', () => {
    const css = `
      .foo {
        color: var(--Text-TextQuaternary, rgba(22, 24, 35, .6));
      }
    `;
    const cssMap = {
      '1': CSS.parse(css).root,
    };
    const buffer = encodeCSS(cssMap);
    const decodedString = get_style_content(
      decode_style_info(buffer, undefined, true),
    );
    expect(decodedString).toContain(
      'color:var(--Text-TextQuaternary, rgba(22,24,35,.6));',
    );
  });

  test('should preserve fallback values in css var for background-color', () => {
    const css = `
      .foo {
        background-color: var(--missing-bg-color, green);
      }
    `;
    const cssMap = {
      '1': CSS.parse(css).root,
    };
    const buffer = encodeCSS(cssMap);
    const decodedString = get_style_content(
      decode_style_info(buffer, undefined, true),
    );
    expect(decodedString).toContain(
      'background-color:var(--missing-bg-color, green);',
    );
  });

  test('should preserve nested fallback values in css var for background-color', () => {
    const css = `
      .foo {
        background-color: var(--missing-bg-color, var(--missing-bg-color-2, green));
      }
    `;
    const cssMap = {
      '1': CSS.parse(css).root,
    };
    const buffer = encodeCSS(cssMap);
    const decodedString = get_style_content(
      decode_style_info(buffer, undefined, true),
    );
    expect(decodedString).toContain(
      'background-color:var(--missing-bg-color, var(--missing-bg-color-2,green));',
    );
  });

  test('should handle ::placeholder selector', () => {
    const css = `
      input::placeholder {
        color: gray;
      }
    `;
    const cssMap = {
      '0': CSS.parse(css).root,
    };
    const buffer = encodeCSS(cssMap);
    expect(buffer).toBeInstanceOf(Uint8Array);
    expect(buffer.length).toBeGreaterThan(0);
  });

  test('should throw error for invalid cssId', () => {
    const css = `.foo { color: red; }`;
    const cssMap = {
      'invalid': CSS.parse(css).root,
    };
    expect(() => encodeCSS(cssMap)).toThrowError(/Invalid cssId/);
  });

  test('should throw error for invalid importCssId', () => {
    const css = `@import "invalid";`;
    const cssMap = {
      '0': CSS.parse(css).root,
    };
    expect(() => encodeCSS(cssMap)).toThrowError(/Invalid importCssId/);
  });

  test('normal css', () => {
    const cssMap = {
      '0': CSS.parse(`
        .foo {
          background: red;
        }
      `).root,
    };
    const buffer = encodeCSS(cssMap);
    const decodedString = get_style_content(
      decode_style_info(buffer, undefined, true),
    );
    expect(decodedString.trim()).toMatchSnapshot();
  });
  test(':root', () => {
    const cssMap = {
      '0': CSS.parse(`
        :root {
          background: red;
        }
      `).root,
    };
    const buffer = encodeCSS(cssMap);
    const decodedString = get_style_content(
      decode_style_info(buffer, undefined, true),
    );
    expect(decodedString.trim()).toMatchSnapshot();
  });
  test('complex-root', () => {
    const cssMap = {
      '0': CSS.parse(`
        .dark:root {
          background: red;
        }
      `).root,
    };
    const buffer = encodeCSS(cssMap);
    const decodedString = get_style_content(
      decode_style_info(buffer, undefined, true),
    );
    expect(decodedString.trim()).toMatchSnapshot();
  });

  test('font-family-at-rule', () => {
    const cssMap = {
      '0': CSS.parse(`
        @font-face {
          font-family: "MyFont";
          src: url("myfont.woff");
        }
      `).root,
    };
    const buffer = encodeCSS(cssMap);
    const decodedString = get_font_face_content(
      decode_style_info(buffer, undefined, true),
    );
    expect(decodedString.trim()).toMatchSnapshot();
  });

  test('font-face should preserve fallback values in css var', () => {
    const cssMap = {
      '0': CSS.parse(`
        @font-face {
          font-family: var(--font-family, "MyFont");
          src: url("myfont.woff");
        }
      `).root,
    };
    const buffer = encodeCSS(cssMap);
    const decodedString = get_font_face_content(
      decode_style_info(buffer, undefined, true),
    );
    expect(decodedString).toContain(
      'font-family:var(--font-family, "MyFont");',
    );
  });

  test('keyframes-rule', () => {
    const cssMap = {
      '0': CSS.parse(`
        @keyframes my-animation {
          from {
            opacity: 0;
          }
          to {
            opacity: 1;
          }
        }
      `).root,
    };
    const buffer = encodeCSS(cssMap);
    const decodedString = get_style_content(
      decode_style_info(buffer, undefined, true),
    );
    expect(decodedString.trim()).toMatchSnapshot();
  });

  test('scoped css', () => {
    const cssMap = {
      '1': CSS.parse(`
        .foo {
          background: red;
        }
      `).root,
    };
    const buffer = encodeCSS(cssMap);
    const decodedString = get_style_content(
      decode_style_info(buffer, undefined, true),
    );
    expect(decodedString.trim()).toMatchSnapshot();
  });

  test('scoped css, 2 css id', () => {
    const cssMap = {
      '1': CSS.parse(`
        @import "2";
      `).root,
      '2': CSS.parse(`
        .foo {
          background: red;
        }
      `).root,
    };
    const buffer = encodeCSS(cssMap);
    const decodedString = get_style_content(
      decode_style_info(buffer, undefined, true),
    );
    expect(decodedString.trim()).toMatchSnapshot();
  });

  test.each(
    [
      [false, undefined],
      [false, 'lazy-entry'],
      [true, undefined],
      [true, 'lazy-entry'],
    ] as const,
  )(
    'imported scope and child rules, global=%s, entry=%s',
    (global, entry) => {
      const cssMap = {
        [global ? '0' : '1']: CSS.parse('@import "20";').root,
        '2': CSS.parse('@import "20";').root,
        '20': CSS.parse(`
          .foo, .parent > .bar:hover {
            width: 100px;
            linear-weight-sum: 2;
          }
        `).root,
      };
      const decodedString = get_style_content(
        decode_style_info(encodeCSS(cssMap), entry, true),
      );
      expect(decodedString).toMatchSnapshot();
    },
  );

  test('scoped css, import non existing', () => {
    const cssMap = {
      '1': CSS.parse(`
        @import "20";
        @import "0";
      `).root,
      '2': CSS.parse(`
        @import "20";
      `).root,
      '20': CSS.parse(`
        .foo {
          background: red;
        }
      `).root,
    };
    const buffer = encodeCSS(cssMap);
    const decodedString = get_style_content(
      decode_style_info(buffer, undefined, true),
    );
    expect(decodedString.trim()).toMatchSnapshot();
  });

  test('css cascading order', () => {
    const cssMap = {
      '0': CSS.parse(`
        .foo {
          background: red;
        }
        .foo, .bar {
          height: 100px;
        }
      `).root,
    };
    const buffer = encodeCSS(cssMap);
    const decodedString = get_style_content(
      decode_style_info(buffer, undefined, true),
    );
    expect(decodedString.trim()).toMatchSnapshot();
  });

  test('no css', () => {
    const cssMap = {};
    const buffer = encodeCSS(cssMap);
    const decodedString = get_style_content(
      decode_style_info(buffer, undefined, true),
    );
    expect(decodedString.trim()).toBe('');
  });

  test('non ascii characters', () => {
    const cssMap = {
      '0': CSS.parse(`
        .class145[data-status="complete"]:before {
          content: "✓ ";
        }
      `).root,
    };
    const buffer = encodeCSS(cssMap);
    const decodedString = get_style_content(
      decode_style_info(buffer, undefined, true),
    );
    expect(decodedString.trim()).toMatchSnapshot();
  });

  test.each([
    ['.a[data-x]', '.a[data-x]'],
    ['.a[data-x=b]', '.a[data-x=b]'],
    ['.a[data-x="1"]', '.a[data-x="1"]'],
    [`.a[data-x='1']`, '.a[data-x="1"]'],
    ['.a[data-x~="1"]', '.a[data-x~="1"]'],
    ['.a[data-x|="1"]', '.a[data-x|="1"]'],
    ['.a[data-x^="1"]', '.a[data-x^="1"]'],
    ['.a[data-x$="1"]', '.a[data-x$="1"]'],
    ['.a[data-x*="1"]', '.a[data-x*="1"]'],
    ['.a[data-x="b" i]', '.a[data-x="b"i]'],
    ['.a[data-x=b s]', '.a[data-x=b s]'],
    ['.a[data-x="[1]"]', '.a[data-x="[1]"]'],
    ['[data-x][data-y="1"]', '[data-x][data-y="1"]'],
    ['.a[data-x="1"]:hover', '.a[data-x="1"]:hover'],
    ['.a:not([data-x="1"])', '.a:not([data-x="1"])'],
    ['.a:is([data-x],.b)', '.a:is([data-x],.b)'],
    ['.a:where([data-x^="1"])', '.a:where([data-x^="1"])'],
  ])('attribute selector %s', (selector, expected) => {
    const buffer = encodeCSS({
      '0': CSS.parse(`${selector} { width: 1px; }`).root,
    });
    expect(get_style_content(decode_style_info(buffer, undefined, true))).toBe(
      `${expected}:not([l-e-name]){width:1px;}`,
    );
  });

  test('complex combinator selector', () => {
    const cssMap = {
      '0': CSS.parse(`
        .parent > :not([hidden]) ~ :not([hidden]) {
          background-color: green;
        }
      `).root,
    };
    const buffer = encodeCSS(cssMap);
    const decodedString = get_style_content(
      decode_style_info(buffer, undefined, true),
    );
    expect(decodedString.trim()).toMatchSnapshot();
  });

  // test('cssog basic', () => {    const cssMap = {
  //   '0': CSS.parse(`
  //       .parent{
  //         background-color: green;
  //       }
  //     `).root,
  //   };
  //   const buffer = encodeCSS(cssMap);
  //    const decodedString = get_style_content(
  //     DecodedStyle.webWorkerDecode(buffer, true, undefined),
  //   );
  //   expect(decodedString.trim()).toBe('');
  // })
});

describe('webEncoder', () => {
  test('should skip elementTemplates section if empty', () => {
    const tasmJSON: TasmJSONInfo = {
      styleInfo: {},
      manifest: {},
      cardType: 'card',
      appType: 'card',
      pageConfig: {},
      lepusCode: {},
      customSections: {},
      elementTemplates: {},
    };
    const buffer = encode(tasmJSON);
    const view = new DataView(buffer.buffer);
    let offset = 8 + 4; // Magic + Version

    while (offset < buffer.byteLength) {
      const label = view.getUint32(offset, true);
      offset += 4;
      const length = view.getUint32(offset, true);
      offset += 4;
      if (label === TemplateSectionLabel.ElementTemplates) {
        throw new Error('ElementTemplates section should not be present');
      }
      offset += length;
    }
  });

  function readSections(buffer: Uint8Array): Map<number, Uint8Array> {
    const view = new DataView(buffer.buffer);
    const sections = new Map<number, Uint8Array>();
    let offset = 8 + 4; // Magic + Version
    while (offset < buffer.byteLength) {
      const label = view.getUint32(offset, true);
      offset += 4;
      const length = view.getUint32(offset, true);
      offset += 4;
      sections.set(label, buffer.subarray(offset, offset + length));
      offset += length;
    }
    expect(offset).toBe(buffer.byteLength);
    return sections;
  }

  function readCustomSections(
    sections: Map<number, Uint8Array>,
  ): Record<string, unknown> {
    return JSON.parse(
      new TextDecoder('utf-16le').decode(
        sections.get(TemplateSectionLabel.CustomSections),
      ),
    );
  }

  test('should encode the CSS custom sections with the css encoder', () => {
    const ruleListMap = {
      foo: CSS.parse('.foo { background-color: red; }').root,
      bar: CSS.parse('.bar { background-color: green; }').root,
    };
    const sections = readSections(encode({
      styleInfo: {},
      manifest: {},
      cardType: 'card',
      appType: 'card',
      pageConfig: {},
      lepusCode: {},
      customSections: {
        foo: { encoding: 'CSS', content: { ruleList: ruleListMap.foo } },
        bar: { encoding: 'CSS', content: { ruleList: ruleListMap.bar } },
        baz: { content: 'baz' },
        qux: { encoding: 'JsBytecode', content: 'qux' },
      },
      elementTemplates: {},
    }));

    expect(readCustomSections(sections)).toEqual({
      baz: { content: 'baz' },
      qux: { encoding: 'JsBytecode', content: 'qux' },
    });
    expect(sections.get(TemplateSectionLabel.CustomSectionsStyleInfo))
      .toEqual(encodeCSSMap(ruleListMap));
  });

  test('should skip the custom sections style info if there is no CSS custom section', () => {
    const sections = readSections(encode({
      styleInfo: {},
      manifest: {},
      cardType: 'card',
      appType: 'card',
      pageConfig: {},
      lepusCode: {},
      customSections: { baz: { content: 'baz' } },
      elementTemplates: {},
    }));

    expect(readCustomSections(sections)).toEqual({ baz: { content: 'baz' } });
    expect(sections.has(TemplateSectionLabel.CustomSectionsStyleInfo)).toBe(
      false,
    );
  });
});
