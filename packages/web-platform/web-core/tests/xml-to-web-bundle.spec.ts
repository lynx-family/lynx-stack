// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

/**
 * XML markup document -> `.web.bundle` bytes -> back through the decoder.
 *
 * The claim under test is that a hand-written card can be *built*, rather than
 * needing a load-time bypass: the bytes must be an ordinary modern bundle, with
 * the same header, the same sections and the same rkyv-encoded `StyleInfo` a
 * ReactLynx build produces. So the assertions do not inspect intermediate
 * structures - they walk the produced bytes exactly as
 * `decodeWorker/decode.worker.ts` does, and hand the `StyleInfo` section to the
 * same `decode_style_info` the browser calls. If the encoder produced something
 * the decoder could not read, `from_bytes_unchecked` on the other side would not
 * return this CSS.
 */

import './jsdom.js';
import { describe, expect, test } from '@rstest/core';
import * as CSS from '@lynx-js/css-serializer';
import { parseLynxXML } from '@lynx-js/lynx-xml/parser';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as vm from 'node:vm';

import {
  decode_style_info,
  get_font_face_content,
  get_style_content,
} from '../binary/encode/encode.js';
import {
  destroyLifetimeEvent,
  EngineMessageEventType,
  TemplateSectionLabel,
} from '../ts/constants.js';
import { createElementAPI } from '../ts/client/mainthread/elementAPIs/createElementAPI.js';
import { WASMJSBinding } from '../ts/client/mainthread/elementAPIs/WASMJSBinding.js';
import { LynxEngineContextImpl } from '../ts/client/mainthread/LynxEngineContext.js';
import { executeTemplate } from '../ts/server/deploy.js';
import {
  diagnoseDiscardedAtRules,
  encodeLynxXML,
  lowerLynxXMLPage,
  xmlToTasmJSON,
} from '../ts/encode/index.js';
import { createTestLynxViewInstance } from './createTestLynxViewInstance.js';

const MagicHeader0 = 0x41524453;
const MagicHeader1 = 0x464F5257;

/**
 * Walks a bundle the way the decode worker does: magic, version, then
 * label/length framed sections until EOF.
 *
 * Deliberately not sharing code with the encoder - a shared helper could agree
 * with a wrong encoder.
 */
function readBundle(buffer: Uint8Array) {
  const view = new DataView(
    buffer.buffer,
    buffer.byteOffset,
    buffer.byteLength,
  );
  expect(view.getUint32(0, true)).toBe(MagicHeader0);
  expect(view.getUint32(4, true)).toBe(MagicHeader1);
  const version = view.getUint32(8, true);
  // The decoder rejects anything above 1.
  expect(version).toBeLessThanOrEqual(1);

  const sections = new Map<number, Uint8Array>();
  let offset = 12;
  while (offset < buffer.byteLength) {
    const label = view.getUint32(offset, true);
    offset += 4;
    const length = view.getUint32(offset, true);
    offset += 4;
    expect(offset + length).toBeLessThanOrEqual(buffer.byteLength);
    // Copied, not a view. `StreamReader.read` copies too (via `slice`), and the
    // decoder relies on it: `decodeJSONMap` builds a `Uint16Array` over
    // `byteOffset`, which throws for an odd offset - and a section can start at
    // one, since `LepusCode` is UTF-8 and may have odd length. Taking a view
    // here would fail on a bundle the browser reads fine.
    sections.set(label, buffer.slice(offset, offset + length));
    offset += length;
  }
  // Framing consumed the buffer exactly, with no trailing slack.
  expect(offset).toBe(buffer.byteLength);
  return { version, sections };
}

/**
 * `Configurations` and `CustomSections` are UTF-16 code units of a JSON string,
 * see `encodeAsJSON`.
 */
function readJSONSection(bytes: Uint8Array): Record<string, unknown> {
  const units = new Uint16Array(
    bytes.buffer,
    bytes.byteOffset,
    bytes.byteLength / 2,
  );
  return JSON.parse(String.fromCharCode(...units));
}

/**
 * `Manifest` and `LepusCode` are a count followed by length-prefixed UTF-8
 * key/value pairs, see `encodeStringMap`.
 */
function readStringMap(bytes: Uint8Array): Record<string, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  const count = view.getUint32(0, true);
  let offset = 4;
  const out: Record<string, string> = {};
  for (let i = 0; i < count; i++) {
    const keyLength = view.getUint32(offset, true);
    offset += 4;
    const key = decoder.decode(bytes.subarray(offset, offset + keyLength));
    offset += keyLength;
    const valueLength = view.getUint32(offset, true);
    offset += 4;
    const value = decoder.decode(bytes.subarray(offset, offset + valueLength));
    offset += valueLength;
    out[key] = value;
  }
  expect(offset).toBe(bytes.byteLength);
  return out;
}

/**
 * Runs the `StyleInfo` section through the decoder the browser uses, and returns
 * the stylesheet it yields.
 */
function decodeStyle(
  section: Uint8Array,
  config: Record<string, unknown>,
  {
    transformVW = false,
    transformVH = false,
    transformREM = false,
    transformSP = false,
  } = {},
) {
  const decoded = decode_style_info(
    section,
    config['isLazy'] === 'true' ? 'http://example.com/card' : undefined,
    config['enableCSSSelector'] === 'true',
    transformVW,
    transformVH,
    transformREM,
    transformSP,
  );
  return {
    css: get_style_content(decoded),
    fontFace: get_font_face_content(decoded),
  };
}

function xml(
  { style, background }: { style?: string; background?: string } = {},
) {
  return [
    '<!doctype lynx>',
    '<lynx engine-version="4.2">',
    style === undefined ? '' : `<style>${style}</style>`,
    '<script thread="main">globalThis.__mts = 1;</script>',
    background === undefined
      ? ''
      : `<script thread="background">${background}</script>`,
    '</lynx>',
  ].filter(Boolean).join('\n');
}

function build(source: string) {
  const result = encodeLynxXML(source);
  if (!result.success) {
    throw new Error(`expected a bundle, got: ${result.message}`);
  }
  return result;
}

describe('XML markup document to web bundle', () => {
  test('SSR renders through Engine and propagates render errors', () => {
    const { buffer } = build(`<lynx engine-version="4.2"><script thread="main">
      lynx.getNative().addEventListener('__RenderPage', () => { throw Error('wrong source'); });
      lynx.getEngine().addEventListener('__RenderPage', ({ data: [id] }) => {
        if (!id) throw Error('missing id');
        __SetID(__CreatePage('0', 0), id);
      });
      lynx.getEngine().addEventListener('__RenderPage', ({ data: [id] }) => {
        if (!id) throw Error('later error');
      });
    </script></lynx>`);
    const render = (id: string) =>
      executeTemplate(Buffer.from(buffer), id, {}, [], false, false);
    expect(render('first-frame')).toContain('id="first-frame"');
    expect(() => render('')).toThrow('missing id');
  });

  test('produces a bundle the decoder frames and reads', () => {
    const { buffer } = build(
      xml({
        style: '.a{color:red}',
        background: 'globalThis.__bts = 1;',
      }),
    );
    const { version, sections } = readBundle(buffer);
    expect(version).toBe(1);

    // Every section a markup card can fill, and only those: the format carries
    // no custom sections and no element templates.
    expect([...sections.keys()].sort((a, b) => a - b)).toStrictEqual([
      TemplateSectionLabel.Manifest,
      TemplateSectionLabel.StyleInfo,
      TemplateSectionLabel.LepusCode,
      TemplateSectionLabel.CustomSections,
      TemplateSectionLabel.Configurations,
    ].sort((a, b) => a - b));

    const config = readJSONSection(
      sections.get(TemplateSectionLabel.Configurations)!,
    );
    expect(config).toMatchObject({
      cardType: 'react',
      isLazy: 'false',
      enableCSSSelector: 'true',
      enableRemoveCSSScope: 'true',
      defaultDisplayLinear: 'true',
      defaultOverflowVisible: 'true',
      enableJSDataProcessor: 'false',
    });

    // The main-thread script rides the `root` lepus chunk.
    expect(readStringMap(sections.get(TemplateSectionLabel.LepusCode)!))
      .toStrictEqual({ root: 'globalThis.__mts = 1;' });
    // The background script rides the manifest, verbatim.
    expect(readStringMap(sections.get(TemplateSectionLabel.Manifest)!))
      .toStrictEqual({ '/app-service.js': 'globalThis.__bts = 1;' });

    const { css } = decodeStyle(
      sections.get(TemplateSectionLabel.StyleInfo)!,
      config,
    );
    expect(css).toContain('color:red');
    // The stylesheet has to land under css id 0, the card's own sheet. Any other
    // id makes the decoder scope every selector with `:where([l-css-id="N"])`,
    // which never matches the card's elements - the rules would decode fine and
    // still apply to nothing.
    expect(css).not.toContain('l-css-id');
    expect(css).toContain('.a:not([l-e-name])');
  });

  test('synthesizes the required empty background entry when omitted', () => {
    // No `<style>` and no background script: the encoder must still frame a
    // readable bundle and satisfy Lynx Core's fixed app-service load without a
    // network fallback.
    const { buffer } = build(xml());
    const { sections } = readBundle(buffer);
    expect(readStringMap(sections.get(TemplateSectionLabel.Manifest)!))
      .toStrictEqual({ '/app-service.js': '' });
    expect(
      readJSONSection(sections.get(TemplateSectionLabel.CustomSections)!),
    ).toStrictEqual({});
    expect(sections.has(TemplateSectionLabel.ElementTemplates)).toBe(false);
  });

  test('preserves an explicitly empty background script', () => {
    const { buffer } = build(xml({ background: '' }));
    const { sections } = readBundle(buffer);
    expect(readStringMap(sections.get(TemplateSectionLabel.Manifest)!))
      .toStrictEqual({ '/app-service.js': '' });
  });

  /**
   * Proves the framing assertions above are load-bearing.
   *
   * `readBundle` is the whole basis for claiming the bytes are a valid bundle, so
   * if it accepted a corrupted one the round-trip tests would be vacuous. These
   * corrupt a known-good bundle in the three ways the decoder itself rejects.
   */
  describe('the bundle reader rejects what the decoder rejects', () => {
    function goodBundle() {
      return build(xml({ style: '.a{color:red}' })).buffer;
    }

    test('rejects a wrong magic header', () => {
      const buffer = goodBundle();
      // The decoder throws `Invalid Magic Header` on exactly this.
      buffer[0] = buffer[0]! ^ 0xff;
      expect(() => readBundle(buffer)).toThrow();
    });

    test('rejects a version the decoder would refuse', () => {
      const buffer = goodBundle();
      new DataView(buffer.buffer, buffer.byteOffset).setUint32(8, 2, true);
      expect(() => readBundle(buffer)).toThrow();
    });

    test('rejects a truncated bundle', () => {
      const buffer = goodBundle();
      // Losing the tail makes the last section's declared length overrun, which
      // is the `Unexpected EOF reading section content` case.
      expect(() => readBundle(buffer.subarray(0, buffer.byteLength - 4)))
        .toThrow();
    });

    test('rejects a bundle with a lying section length', () => {
      const buffer = goodBundle();
      const view = new DataView(buffer.buffer, buffer.byteOffset);
      // The first section's length, at magic(8) + version(4) + label(4).
      view.setUint32(16, view.getUint32(16, true) + 1, true);
      expect(() => readBundle(buffer)).toThrow();
    });
  });

  test('reports a malformed document instead of throwing', () => {
    const result = encodeLynxXML('<lynx>no closing tag');
    expect(result.success).toBe(false);
    if (result.success) {
      throw new Error('unreachable');
    }
    expect(result.message).toMatch(/invalid TemplateBundle XML at offset \d+:/);
  });

  describe('the style pipeline the bundle path unlocks', () => {
    test('translates Lynx layout properties through the real decoder', () => {
      // `display: linear` is not web CSS - a browser discards the value and
      // falls back to `block`. Because the bundle carries tokenized rules, the
      // Rust style transformer runs and turns it into custom properties plus a
      // real `display`.
      const { buffer } = build(
        xml({ style: '.row{display:linear;linear-direction:row}' }),
      );
      const { sections } = readBundle(buffer);
      const config = readJSONSection(
        sections.get(TemplateSectionLabel.Configurations)!,
      );
      const { css } = decodeStyle(
        sections.get(TemplateSectionLabel.StyleInfo)!,
        config,
      );
      expect(css).toContain('--lynx-display:linear');
      expect(css).toContain('display:flex');
      expect(css).toContain('--lynx-linear-orientation:horizontal');
    });

    test('rewrites rem, sp, vw and vh when the host asks for it', () => {
      const { buffer } = build(
        xml({ style: '.a{padding:1rem;font-size:16sp;width:50vw;height:2vh}' }),
      );
      const { sections } = readBundle(buffer);
      const config = readJSONSection(
        sections.get(TemplateSectionLabel.Configurations)!,
      );
      const section = sections.get(TemplateSectionLabel.StyleInfo)!;

      const on = decodeStyle(section, config, {
        transformREM: true,
        transformSP: true,
        transformVW: true,
        transformVH: true,
      });
      expect(on.css).toContain('padding:calc(1 * var(--rem-unit))');
      expect(on.css).toContain('font-size:calc(16 * var(--sp-unit))');
      expect(on.css).toContain('width:calc(50 * var(--vw-unit))');
      expect(on.css).toContain('height:calc(2 * var(--vh-unit))');

      // Same bytes, transforms off: the units survive. Proves the rewrite is the
      // decoder's doing and is driven by the host, not baked into the bundle.
      const off = decodeStyle(section, config);
      expect(off.css).toContain('padding:1rem');
      expect(off.css).toContain('font-size:16sp');
      expect(off.css).toContain('width:50vw');
    });

    test('rewrites :root, which never matches inside a shadow root', () => {
      const { buffer } = build(
        xml({ style: ':root{--accent:#f00;font-size:14px}' }),
      );
      const { sections } = readBundle(buffer);
      const config = readJSONSection(
        sections.get(TemplateSectionLabel.Configurations)!,
      );
      const { css } = decodeStyle(
        sections.get(TemplateSectionLabel.StyleInfo)!,
        config,
      );
      expect(css).toContain('[part="page"]');
      expect(css).not.toContain(':root');
    });

    test('restores var() rather than shipping the interchange placeholder', () => {
      // `css-serializer` rewrites `var()` into `{{--name}}` as its own wire
      // format; unrestored it would reach the engine as literal text.
      const { buffer } = build(
        xml({
          style:
            '.a{background-color:var(--accent);border:var(--w, 2px) solid red}',
        }),
      );
      const { sections } = readBundle(buffer);
      const config = readJSONSection(
        sections.get(TemplateSectionLabel.Configurations)!,
      );
      const { css } = decodeStyle(
        sections.get(TemplateSectionLabel.StyleInfo)!,
        config,
      );
      expect(css).toContain('var(--accent)');
      expect(css).toContain('var(--w, 2px)');
      expect(css).not.toContain('{{');
    });

    test('carries @keyframes and @font-face, the two group kinds Lynx has', () => {
      const { buffer, discarded } = build(
        xml({
          style: '@keyframes spin{from{opacity:0}to{opacity:1}}'
            + '@font-face{font-family:CardFont;src:url(a.woff2)}',
        }),
      );
      expect(discarded).toStrictEqual([]);
      const { sections } = readBundle(buffer);
      const config = readJSONSection(
        sections.get(TemplateSectionLabel.Configurations)!,
      );
      const { css, fontFace } = decodeStyle(
        sections.get(TemplateSectionLabel.StyleInfo)!,
        config,
      );
      expect(css).toContain('@keyframes spin');
      expect(css).toContain('opacity:1');
      expect(fontFace).toContain('CardFont');
    });
  });

  /**
   * Specified behaviour, not a defect.
   *
   * Lynx's style format has three rule kinds and no conditional group, so
   * `@media` / `@supports` / `@layer` are not Lynx features on any platform, and
   * the CSS parser has no case for the rest. Carrying them on web would give a
   * markup card a capability a ReactLynx card does not have, so they are dropped
   * - and reported, so the author is not left guessing.
   */
  describe('at-rules Lynx does not support are dropped and reported', () => {
    const cases: Record<
      string,
      { css: string; reason: 'unrepresentable' | 'unsupported'; gone: string }
    > = {
      '@media': {
        css: '@media (max-width:600px){.i{color:navy}}',
        reason: 'unrepresentable',
        gone: 'navy',
      },
      '@supports': {
        css: '@supports (display:grid){.i{color:teal}}',
        reason: 'unrepresentable',
        gone: 'teal',
      },
      '@layer': {
        css: '@layer base{.i{color:olive}}',
        reason: 'unrepresentable',
        gone: 'olive',
      },
      '@container': {
        css: '@container (min-width:1px){.i{color:maroon}}',
        reason: 'unsupported',
        gone: 'maroon',
      },
      '@property': {
        css: '@property --x{syntax:"<length>";inherits:false}',
        reason: 'unsupported',
        gone: 'syntax',
      },
      '@scope': {
        css: '@scope (.a){.i{color:peru}}',
        reason: 'unsupported',
        gone: 'peru',
      },
      '@page': {
        css: '@page{margin:1cm}',
        reason: 'unsupported',
        gone: '1cm',
      },
      '@charset': {
        css: '@charset "utf-8";',
        reason: 'unsupported',
        gone: 'utf-8',
      },
      '@namespace': {
        css: '@namespace svg url(http://www.w3.org/2000/svg);',
        reason: 'unsupported',
        gone: 'w3.org',
      },
      '@starting-style': {
        css: '@starting-style{.i{opacity:0}}',
        reason: 'unsupported',
        gone: 'opacity',
      },
      'an at-rule newer than the parser': {
        css: '@future-thing x{.i{color:plum}}',
        reason: 'unsupported',
        gone: 'plum',
      },
    };

    for (const [name, { css: atRule, reason, gone }] of Object.entries(cases)) {
      test(`drops ${name} and says so`, () => {
        const source = xml({
          style: `.before{color:red}${atRule}.after{color:black}`,
        });
        const { buffer, discarded } = build(source);

        // Reported once, with the right reason.
        expect(discarded).toStrictEqual([{
          name: name.startsWith('@') ? name : '@future-thing',
          reason,
        }]);

        const { sections } = readBundle(buffer);
        const config = readJSONSection(
          sections.get(TemplateSectionLabel.Configurations)!,
        );
        const { css } = decodeStyle(
          sections.get(TemplateSectionLabel.StyleInfo)!,
          config,
        );
        // The rules around it are untouched...
        expect(css).toContain('color:red');
        expect(css).toContain('color:black');
        // ... and nothing from inside it was promoted to top level.
        expect(css).not.toContain(gone);
        expect(css).not.toContain('.i');
      });
    }

    test('drops a URL @import instead of failing the build', () => {
      // `encodeCSS` throws on a non-numeric css id, so an unfiltered
      // `@import url(...)` would abort bundle production. It is not a Lynx
      // feature for this format - a markup card owns one stylesheet and has
      // nothing to link to - so it is dropped like the rest.
      const source = xml({
        style: '@import url("theme.css");\n.a{color:red}',
      });
      expect(() => build(source)).not.toThrow();
      const { buffer, discarded } = build(source);
      // Reported, so the author is not left wondering where the import went.
      expect(discarded).toStrictEqual([
        { name: '@import', reason: 'unresolvable' },
      ]);
      const { sections } = readBundle(buffer);
      const config = readJSONSection(
        sections.get(TemplateSectionLabel.Configurations)!,
      );
      const { css } = decodeStyle(
        sections.get(TemplateSectionLabel.StyleInfo)!,
        config,
      );
      expect(css).toContain('color:red');
      expect(css).not.toContain('theme.css');
    });

    test('keeps a numeric @import, which a build step does emit', () => {
      // `@import` itself is representable - the tokenized channel links one
      // numeric css id to another. Only the URL form is not, so the numeric form
      // must survive untouched.
      const { discarded } = build(
        xml({ style: '@import url("1");\n.a{color:red}' }),
      );
      expect(discarded).toStrictEqual([]);
    });

    test('reports a hollow group, which looks preserved but is not', () => {
      // The nastiest shape: `css-serializer` produces a `MediaRule` with zero
      // children and an empty `errors` array, so the group appears to have been
      // understood while its contents are already gone.
      const style = '@media screen{@font-face{font-family:CardFont}}';
      const parsed = CSS.parse(style);
      expect(parsed.errors).toStrictEqual([]);
      expect(parsed.root).toStrictEqual([{
        type: 'MediaRule',
        prelude: { value: 'screen', loc: { line: 1, column: 14 } },
        rules: [],
      }]);

      const { discarded } = build(xml({ style }));
      // Both losses are named, so the report matches what actually happened.
      expect(discarded).toStrictEqual([
        { name: '@media', reason: 'unrepresentable' },
      ]);
    });

    test('names every distinct at-rule once, at any depth', () => {
      const found = diagnoseDiscardedAtRules(
        '@media screen{.a{color:red}}'
          + '@media print{.b{color:red}}'
          + '@supports (display:grid){@container (min-width:1px){.c{color:red}}}'
          + '@keyframes k{from{opacity:0}}',
      );
      expect(found).toStrictEqual([
        { name: '@media', reason: 'unrepresentable' },
        { name: '@supports', reason: 'unrepresentable' },
        // Nested inside the group, and still reported.
        { name: '@container', reason: 'unsupported' },
      ]);
    });

    test('says so on the console, which is the only place a build looks', () => {
      // The design's whole justification for dropping rather than failing is
      // that the loss is *reported*. `discarded` alone does not achieve that:
      // the common caller is a build script that never reads the return value,
      // so the console message is the actual delivery mechanism and has to be
      // asserted rather than assumed.
      const source = xml({
        style: '@media screen{.a{color:red}}'
          + '@property --x{syntax:"<length>";inherits:false}'
          + '@import url("theme.css");',
      });

      const warnings: string[] = [];
      const originalWarn = console.warn;
      console.warn = (...args: unknown[]) => {
        warnings.push(args.map(String).join(' '));
      };
      let discarded;
      try {
        discarded = build(source).discarded;
      } finally {
        console.warn = originalWarn;
      }

      // One line per distinct at-rule, and each names its own reason - a single
      // generic "some CSS was dropped" would not tell an author what to change.
      expect(discarded).toStrictEqual([
        { name: '@media', reason: 'unrepresentable' },
        { name: '@property', reason: 'unsupported' },
        { name: '@import', reason: 'unresolvable' },
      ]);
      expect(warnings).toHaveLength(3);
      expect(warnings.every((line) => line.startsWith('[lynx-web] '))).toBe(
        true,
      );
      expect(warnings.find((line) => line.includes('@media'))).toContain(
        'no representation in the Lynx style format',
      );
      expect(warnings.find((line) => line.includes('@property'))).toContain(
        'not recognised by the Lynx CSS parser',
      );
      expect(warnings.find((line) => line.includes('@import'))).toContain(
        'owns a single stylesheet',
      );
    });

    test('stays silent when the card uses nothing unsupported', () => {
      // The counterpart to the test above: a warning that fires for a clean
      // card would train authors to ignore it.
      const warnings: string[] = [];
      const originalWarn = console.warn;
      console.warn = (...args: unknown[]) => {
        warnings.push(args.map(String).join(' '));
      };
      try {
        build(xml({ style: '.a{color:red}@keyframes k{from{opacity:0}}' }));
      } finally {
        console.warn = originalWarn;
      }
      expect(warnings).toStrictEqual([]);
    });
  });

  describe('the conversion\'s own output contract', () => {
    test('tells an empty stylesheet apart from an absent one', () => {
      // `<style></style>` is not the same document as no `<style>` at all, and
      // the difference has to survive into `styleInfo`: the card's css id must
      // exist with no rules rather than not exist. Testing for truthiness
      // instead of `undefined` anywhere on this path would collapse the two.
      const empty = xmlToTasmJSON(xml({ style: '' }));
      const absent = xmlToTasmJSON(xml());
      if (!empty.success || !absent.success) {
        throw new Error('unreachable');
      }
      expect(empty.tasmJSON.styleInfo).toStrictEqual({ '0': [] });
      expect(absent.tasmJSON.styleInfo).toStrictEqual({});

      // Both still frame into a bundle the reader accepts.
      for (const source of [xml({ style: '' }), xml()]) {
        expect(() => readBundle(build(source).buffer)).not.toThrow();
      }
    });

    test('merges config over fresh markup defaults for each document', () => {
      const first = xmlToTasmJSON(
        `<lynx engine-version="4.2" config='{"defaultDisplayLinear":false,"asyncRedirect":false}'>
          <script thread="main"></script>
        </lynx>`,
      );
      if (!first.success) {
        throw new Error('unreachable');
      }
      expect(first.tasmJSON.pageConfig).toMatchObject({
        enableCSSSelector: 'true',
        defaultDisplayLinear: false,
        defaultOverflowVisible: 'true',
        asyncRedirect: false,
      });

      const second = xmlToTasmJSON(xml());
      if (!second.success) {
        throw new Error('unreachable');
      }
      expect(second.tasmJSON.pageConfig['defaultDisplayLinear']).toBe('true');
      expect(second.tasmJSON.pageConfig['defaultOverflowVisible']).toBe('true');
      expect(second.tasmJSON.pageConfig).not.toHaveProperty('asyncRedirect');
    });

    test('passes the parser\'s own message through unchanged', () => {
      // The conversion must not restate the failure in its own words, or the
      // offset and wording stop matching the reference implementation.
      const source = '<lynx engine-version="4.2"><view></view></lynx>';
      const result = xmlToTasmJSON(source);
      expect(result.success).toBe(false);
      if (result.success) {
        throw new Error('unreachable');
      }
      expect(result.message).toBe(
        `invalid TemplateBundle XML at offset ${
          source.indexOf('<view>')
        }: unsupported top-level tag '<view>'`,
      );
    });
  });

  describe('the real world fixture', () => {
    const source = readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        '../../../lynx-xml/parser/test/fixtures/markup-card.xml',
      ),
      'utf-8',
    );

    test('builds into a bundle with every section populated', () => {
      const { buffer, discarded } = build(source);
      // A hand-authored card written for Lynx uses nothing unsupported.
      expect(discarded).toStrictEqual([]);

      const { sections } = readBundle(buffer);
      const config = readJSONSection(
        sections.get(TemplateSectionLabel.Configurations)!,
      );
      expect(readStringMap(sections.get(TemplateSectionLabel.LepusCode)!).root)
        .toContain('__RenderPage');
      expect(
        readStringMap(sections.get(TemplateSectionLabel.Manifest)!)[
          '/app-service.js'
        ],
      ).toBeTypeOf('string');

      const { css } = decodeStyle(
        sections.get(TemplateSectionLabel.StyleInfo)!,
        config,
        { transformREM: true, transformVW: true, transformVH: true },
      );
      // The card's own custom property survives, and its rem paddings are
      // rewritten against the lynx-view box.
      expect(css).toContain('--accent');
      expect(css).toContain('var(--rem-unit)');
      // This fixture scopes to `.page` rather than `:root` (see its own comment),
      // so the selector rewrite to check for is the css-scope suffix.
      expect(css).toContain('.page:not([l-e-name])');
    });

    test('is deterministic', () => {
      // A build artifact has to be reproducible, or caching downstream breaks.
      const a = build(source).buffer;
      const b = build(source).buffer;
      expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
    });
  });

  test('keeps the JSON encode path reachable and unchanged in shape', () => {
    // `xmlToTasmJSON` must produce the very shape `encode` already accepts, with
    // no markup-specific field, or the two paths have silently diverged.
    const result = xmlToTasmJSON(xml({ style: '.a{color:red}' }));
    if (!result.success) {
      throw new Error('unreachable');
    }
    expect(Object.keys(result.tasmJSON).sort()).toStrictEqual([
      'appType',
      'cardType',
      'customSections',
      'elementTemplates',
      'lepusCode',
      'manifest',
      'pageConfig',
      'styleInfo',
    ]);
  });

  describe('declarative <page> markup lowering', () => {
    function runInClientMainThread(
      lepusCode: Record<string, string>,
      initData: unknown = {},
      ssrHtml?: string,
    ) {
      const lynxViewDom = document.createElement(
        'div',
      ) as unknown as HTMLElement;
      const rootDom = lynxViewDom.attachShadow({ mode: 'open' });
      let ssrPage: Element | null = null;
      if (ssrHtml !== undefined) {
        const container = document.createElement('div');
        container.innerHTML = ssrHtml;
        const declarativeTemplate = container.querySelector(
          'template[shadowrootmode="open"]',
        ) as HTMLTemplateElement | null;
        expect(declarativeTemplate).not.toBeNull();
        rootDom.innerHTML = declarativeTemplate!.innerHTML;
        ssrPage = rootDom.querySelector('[part="page"]');
        expect(ssrPage).not.toBeNull();
      }
      const mtsBinding = new WASMJSBinding(
        createTestLynxViewInstance(rootDom),
      );
      const mts = createElementAPI(
        rootDom,
        mtsBinding,
        true,
        false,
        false,
        false,
        false,
        false,
        false,
      );
      const engine = new LynxEngineContextImpl('ENGINECONTEXT');
      const native = new LynxEngineContextImpl('NATIVECONTEXT');
      let context: vm.Context;
      const runChunk = (chunkName: string, script: string) => {
        vm.runInContext(
          `(function () {\n"use strict";\n${script}\n})();`,
          context,
          { filename: chunkName },
        );
      };
      const sandbox: Record<string, unknown> = {
        ...mts,
        console,
        __LoadLepusChunk: (path: string) => {
          if (!Object.prototype.hasOwnProperty.call(lepusCode, path)) {
            return false;
          }
          runChunk(path, lepusCode[path]!);
          return true;
        },
        lynx: {
          getEngine: () => engine.source,
          getNative: () => native.source,
        },
      };
      context = vm.createContext(sandbox);
      if (lepusCode['root'] !== undefined) {
        runChunk('root', lepusCode['root']);
      }
      const processData = sandbox['processData'];
      const processedData = typeof processData === 'function'
        ? (processData as (data: unknown) => unknown)(initData)
        : initData;
      if (ssrHtml !== undefined) {
        rootDom.querySelector('[part="page"]')?.remove();
      }
      engine.dispatchEvent({
        type: EngineMessageEventType.RenderPage,
        data: [processedData],
      });
      mts.__FlushElementTree();
      return { rootDom, mts, engine, native, ssrPage };
    }

    test('can combine a parsed page and its main script without a chunk loader', () => {
      const doc = parseLynxXML(`
        <lynx engine-version="4.2">
          <page><text id="title">Hello</text></page>
          <script thread="main">
            lynx.getEngine().addEventListener('__RenderPage', () => {
              const title = __QuerySelector(__GetPageElement(), '#title', {});
              __SetAttribute(__GetChildren(title)[0], 'text', 'Ready');
            });
          </script>
        </lynx>`);
      if (!doc.success || !doc.page) throw new Error('Expected a parsed page');
      const result = lowerLynxXMLPage(doc.page);
      if (!result.success) throw new Error(result.message);
      expect(result.script).not.toContain('__LoadLepusChunk');
      const { mts } = runInClientMainThread({
        root: `${result.script}\n${doc.mainThreadScript}`,
      });
      const page = mts.__GetPageElement() as HTMLElement;
      const title = mts.__QuerySelector(page, '#title', {}) as HTMLElement;
      expect(mts.__GetChildren(title)[0]?.getAttribute('text')).toBe('Ready');
    });

    test('renders a static <page> without <script thread="main"> on both SSR and CSR', () => {
      const source = [
        '<!doctype lynx>',
        '<lynx engine-version="4.2" config=\'{"defaultDisplayLinear":true}\'>',
        '<style>.counter { padding: 24px; }</style>',
        '<page class="counter" id="root" data-kind="static">',
        '  <!-- static tree -->',
        '  <text id="title">Hello&nbsp;&amp;&nbsp;Lynx &copy;</text>',
        '  <view data-id="123" style="display: linear"><image SRC="https://example.com/a.png" /></view>',
        '  <scroll-view id="scroller" scroll-y></scroll-view>',
        '  <text id="inline">Hello <text class="b">world</text>!</text>',
        '  <text><raw-text text="raw" /></text>',
        '</page>',
        '</lynx>',
      ].join('\n');

      const { buffer } = build(source);
      const { sections } = readBundle(buffer);
      const config = readJSONSection(
        sections.get(TemplateSectionLabel.Configurations)!,
      );
      const lepusCode = readStringMap(
        sections.get(TemplateSectionLabel.LepusCode)!,
      );
      expect(config).not.toHaveProperty('mtsEntries');
      expect(Object.keys(lepusCode)).toStrictEqual(['root']);
      const rootScript = lepusCode['root']!;
      expect(
        rootScript.startsWith(
          'lynx.getEngine().addEventListener("__RenderPage", function () {',
        ),
      ).toBe(true);
      expect(rootScript).toContain('var __n0 = __CreatePage("0", 0);');
      expect(rootScript.endsWith('}, { once: true, capture: true });')).toBe(
        true,
      );
      expect(rootScript).not.toContain('__LoadLepusChunk');
      expect(rootScript).not.toContain('(function');
      expect(readStringMap(sections.get(TemplateSectionLabel.Manifest)!))
        .toStrictEqual({ '/app-service.js': '' });

      // SSR execution succeeds for static <page> and preserves data-* attributes.
      const html = executeTemplate(
        Buffer.from(buffer),
        {},
        {},
        [],
        false,
        false,
      );
      expect(html).toContain('part="page"');
      expect(html).toContain('id="root"');
      expect(html).toContain('class="counter"');
      expect(html).toContain('data-kind="static"');
      expect(html).toContain('data-id="123"');
      expect(html).toContain('id="title"');
      expect(html).toContain('Hello\u00a0&amp;\u00a0Lynx \u00a9');
      expect(html).toContain('src="https://example.com/a.png"');
      expect(html).toContain('<scroll-view');

      // CSR execution (including SSR -> CSR handover) removes the SSR page and
      // leaves exactly one page, and a repeated __RenderPage dispatch does not
      // duplicate static children.
      const { rootDom, mts, engine, ssrPage } = runInClientMainThread(
        lepusCode,
        {},
        html,
      );
      const page = mts.__GetPageElement() as HTMLElement;
      expect(page).toBeDefined();
      expect(ssrPage).not.toBeNull();
      expect(ssrPage!.isConnected).toBe(false);
      expect(page).not.toBe(ssrPage);
      expect(rootDom.querySelectorAll('[part="page"]')).toHaveLength(1);
      expect(rootDom.querySelector('[part="page"]')).toBe(page);
      const initialChildCount = mts.__GetChildren(page).length;
      engine.dispatchEvent({
        type: EngineMessageEventType.RenderPage,
        data: [{}],
      });
      expect(mts.__GetChildren(page)).toHaveLength(initialChildCount);
      expect(page.getAttribute('id')).toBe('root');
      expect(page.getAttribute('class')).toBe('counter');
      expect(mts.__GetDataset(page)).toEqual({ kind: 'static' });

      const title = mts.__QuerySelector(page, '#title', {}) as HTMLElement;
      expect(mts.__GetChildren(title)[0]?.getAttribute('text')).toBe(
        'Hello\u00a0&\u00a0Lynx \u00a9',
      );
      const scroller = mts.__QuerySelector(
        page,
        '#scroller',
        {},
      ) as HTMLElement;
      expect(scroller.tagName.toLowerCase()).toBe('scroll-view');
      expect(scroller.getAttribute('scroll-y')).toBe('true');
    });

    test('keeps <script thread="main"> verbatim via sibling chunk and __LoadLepusChunk and runs interactive tagged-counter', async () => {
      const mainThreadScript = [
        'lynx.getEngine().addEventListener("__RenderPage", () => {',
        '  const page = __GetPageElement();',
        '  const button = __QuerySelector(page, "#increment", {});',
        '  const label = __QuerySelector(page, "#count", {});',
        '  const rawText = label && __GetChildren(label)[0];',
        '  if (button && rawText) {',
        '    let count = 0;',
        '    const options = {};',
        '    function increment() {',
        '      count += 1;',
        '      __SetAttribute(rawText, "text", String(count));',
        '      __FlushElementTree();',
        '    }',
        '    __AddEventListener(button, "tap", increment, options);',
        '    lynx.getNative().addEventListener("__DestroyLifetime", () => {',
        '      __RemoveEventListener(button, "tap", increment, options);',
        '    });',
        '  }',
        '});',
      ].join('\n');
      const source = [
        '<!doctype lynx>',
        '<lynx engine-version="4.2">',
        '<page class="counter">',
        '  <text id="count">0</text>',
        '  <view id="increment" class="button"><text>Add one</text></view>',
        '</page>',
        `<script thread="main">${mainThreadScript}</script>`,
        '</lynx>',
      ].join('\n');

      const { buffer } = build(source);
      const { sections } = readBundle(buffer);
      const lepusCode = readStringMap(
        sections.get(TemplateSectionLabel.LepusCode)!,
      );
      expect(Object.keys(lepusCode)).toStrictEqual(['root', 'main-thread']);
      expect(lepusCode['root']).toContain('__CreatePage("0", 0)');
      expect(lepusCode['root']).toContain('__LoadLepusChunk("main-thread")');
      expect(lepusCode['main-thread']).toBe(mainThreadScript);

      const { mts, native } = runInClientMainThread(lepusCode);
      const page = mts.__GetPageElement() as HTMLElement;
      const button = mts.__QuerySelector(page, '#increment', {}) as HTMLElement;
      const count = mts.__QuerySelector(page, '#count', {}) as HTMLElement;
      const rawText = mts.__GetChildren(count)[0] as HTMLElement;
      expect(rawText.getAttribute('text')).toBe('0');

      const click = () => {
        button.dispatchEvent(
          new MouseEvent('click', {
            bubbles: true,
            cancelable: true,
          }),
        );
        return new Promise<void>((resolve) =>
          queueMicrotask(() => queueMicrotask(resolve))
        );
      };

      await click();
      expect(rawText.getAttribute('text')).toBe('1');
      await click();
      expect(rawText.getAttribute('text')).toBe('2');

      native.dispatchEvent({ type: destroyLifetimeEvent, data: undefined });
      await click();
      expect(rawText.getAttribute('text')).toBe('2');
    });

    test('runs declarative <page> construction before user capture-phase __RenderPage listeners on CSR and SSR', () => {
      const source = [
        '<!doctype lynx>',
        '<lynx engine-version="4.2">',
        '<page id="root-page"><text id="static">Header</text></page>',
        '<script thread="main">',
        'lynx.getEngine().addEventListener("__RenderPage", () => {',
        '  const page = __GetPageElement();',
        '  if (!page) throw new Error("expected <page> before capture listener");',
        '  __AddDataset(page, "captureSawPage", __GetID(page));',
        '  const pid = __GetElementUniqueID(page);',
        '  const note = __CreateText(pid);',
        '  __SetID(note, "from-capture");',
        '  __AppendElement(note, __CreateRawText("ok"));',
        '  __AppendElement(page, note);',
        '}, { capture: true });',
        '</script>',
        '</lynx>',
      ].join('\n');

      const { buffer } = build(source);
      const { sections } = readBundle(buffer);
      const lepusCode = readStringMap(
        sections.get(TemplateSectionLabel.LepusCode)!,
      );

      const { mts } = runInClientMainThread(lepusCode);
      const page = mts.__GetPageElement() as HTMLElement;
      expect(page).toBeDefined();
      expect(mts.__GetDataset(page)).toEqual({ captureSawPage: 'root-page' });
      expect(mts.__QuerySelector(page, '#static', {})).not.toBeNull();
      expect(mts.__QuerySelector(page, '#from-capture', {})).not.toBeNull();

      const html = executeTemplate(
        Buffer.from(buffer),
        {},
        {},
        [],
        false,
        false,
      );
      expect(html).toContain('data-captureSawPage="root-page"');
      expect(html).toContain('id="static"');
      expect(html).toContain('id="from-capture"');
      expect(html!.indexOf('id="static"')).toBeLessThan(
        html!.indexOf('id="from-capture"'),
      );
    });

    test('supports processData and __RenderPage initData with <page> on CSR and SSR', () => {
      const source = [
        '<!doctype lynx>',
        '<lynx engine-version="4.2">',
        '<page><text id="static">Header</text></page>',
        '<script thread="main">',
        'globalThis.processData = function (raw) {',
        '  return { label: "processed:" + (raw && raw.name ? raw.name : "none") };',
        '};',
        'lynx.getEngine().addEventListener("__RenderPage", (event) => {',
        '  const data = event.data && event.data[0];',
        '  const page = __GetPageElement();',
        '  const pid = __GetElementUniqueID(page);',
        '  const badge = __CreateText(pid);',
        '  __SetID(badge, "dynamic");',
        '  __AppendElement(badge, __CreateRawText(data.label));',
        '  __AppendElement(page, badge);',
        '});',
        '</script>',
        '</lynx>',
      ].join('\n');

      const { buffer } = build(source);
      const { sections } = readBundle(buffer);
      const lepusCode = readStringMap(
        sections.get(TemplateSectionLabel.LepusCode)!,
      );

      const { mts } = runInClientMainThread(lepusCode, {
        name: 'CSR',
      });
      const page = mts.__GetPageElement() as HTMLElement;
      const dynamic = mts.__QuerySelector(page, '#dynamic', {}) as HTMLElement;
      expect(mts.__GetChildren(dynamic)[0]?.getAttribute('text')).toBe(
        'processed:CSR',
      );

      const html = executeTemplate(
        Buffer.from(buffer),
        { name: 'SSR' },
        {},
        [],
        false,
        false,
      );
      expect(html).toContain('Header');
      expect(html).toContain('id="dynamic"');
      expect(html).toContain('processed:SSR');
    });

    test('runs processData before <page> renders and preserves FIFO __RenderPage order on CSR and SSR', () => {
      const source = [
        '<!doctype lynx>',
        '<lynx engine-version="4.2">',
        '<page><text id="static">Header</text></page>',
        '<script thread="main">',
        'let pageDuringProcessData = "unset";',
        'globalThis.processData = function (raw) {',
        '  pageDuringProcessData = __GetPageElement() === undefined ? "none" : "exists";',
        '  return { tag: raw.tag, seen: pageDuringProcessData };',
        '};',
        'lynx.getEngine().addEventListener("__RenderPage", (event) => {',
        '  const data = event.data && event.data[0];',
        '  const page = __GetPageElement();',
        '  __SetID(page, "processed-" + data.tag + "-" + data.seen);',
        '});',
        '</script>',
        '</lynx>',
      ].join('\n');

      const { buffer } = build(source);
      const { sections } = readBundle(buffer);
      const lepusCode = readStringMap(
        sections.get(TemplateSectionLabel.LepusCode)!,
      );

      const { mts } = runInClientMainThread(lepusCode, {
        tag: 'csr',
      });
      expect((mts.__GetPageElement() as HTMLElement).getAttribute('id')).toBe(
        'processed-csr-none',
      );

      const html = executeTemplate(
        Buffer.from(buffer),
        { tag: 'ssr' },
        {},
        [],
        false,
        false,
      );
      expect(html).toContain('id="processed-ssr-none"');
      expect(html).toContain('Header');
    });

    test('rejects reserved host attributes, case-insensitive duplicates, and reserved bundle config keys', () => {
      const partSource =
        '<lynx engine-version="4.2"><page part="card"><view /></page></lynx>';
      const partResult = encodeLynxXML(partSource);
      expect(partResult.success).toBe(false);
      if (partResult.success) throw new Error('unreachable');
      expect(partResult.message).toBe(
        `invalid TemplateBundle XML at offset ${
          partSource.indexOf('part="card"')
        }: attribute 'part' is reserved by the Web runtime`,
      );

      for (
        const [source, expected] of [
          [
            '<lynx engine-version="4.2"><page PART="card" /></lynx>',
            'attribute \'PART\' is reserved by the Web runtime',
          ],
          [
            '<lynx engine-version="4.2"><page l-disposed="" /></lynx>',
            'attribute \'l-disposed\' is reserved by the Web runtime',
          ],
          [
            '<lynx engine-version="4.2"><page><view l-uid="1" /></page></lynx>',
            'attribute \'l-uid\' is reserved by the Web runtime',
          ],
          [
            '<lynx engine-version="4.2"><page><view update-list-info="x" /></page></lynx>',
            'attribute \'update-list-info\' is reserved by the Web runtime',
          ],
          [
            '<lynx engine-version="4.2"><page><view onclick="alert(1)" /></page></lynx>',
            'attribute \'onclick\' is not supported; attach events in \'<script thread="main">\'',
          ],
          [
            '<lynx engine-version="4.2"><page><view onClick="alert(1)" /></page></lynx>',
            'attribute \'onClick\' is not supported; attach events in \'<script thread="main">\'',
          ],
          [
            '<lynx engine-version="4.2"><page lynx-default-display-linear="true" /></lynx>',
            'attribute \'lynx-default-display-linear\' is reserved by the Web runtime',
          ],
          [
            '<lynx engine-version="4.2"><page id="a" ID="b" /></lynx>',
            'duplicate attribute \'ID\'',
          ],
          [
            '<lynx engine-version="4.2" config=\'{"isLazy":true}\'><page /></lynx>',
            '\'isLazy\' is reserved by the bundle loader',
          ],
          [
            '<lynx engine-version="4.2" config=\'{"isExternalBundle":true}\'><page /></lynx>',
            '\'isExternalBundle\' is reserved by the bundle loader',
          ],
        ] as const
      ) {
        const failed = encodeLynxXML(source);
        expect(failed.success).toBe(false);
        if (failed.success) throw new Error('unreachable');
        expect(failed.message).toContain(expected);
      }
    });

    test('reports invalid <page> semantics with source offsets instead of throwing', () => {
      const bareTextSource =
        '<lynx engine-version="4.2"><page><view>bare text</view></page></lynx>';
      const result = encodeLynxXML(bareTextSource);
      expect(result.success).toBe(false);
      if (result.success) {
        throw new Error('unreachable');
      }
      expect(result.message).toBe(
        `invalid TemplateBundle XML at offset ${
          bareTextSource.indexOf('bare text')
        }: text content inside '<view>' must be wrapped in '<text>'`,
      );

      for (
        const [source, expected] of [
          [
            '<lynx engine-version="4.2"><page><text><raw-text><view/></raw-text></text></page></lynx>',
            '\'<raw-text>\' cannot contain child elements',
          ],
          [
            '<lynx engine-version="4.2"><page><text><raw-text text="A">B</raw-text></text></page></lynx>',
            '\'<raw-text>\' cannot specify both \'text\' attribute and text content',
          ],
          [
            '<lynx engine-version="4.2"><page><text><raw-text TEXT="A">B</raw-text></text></page></lynx>',
            '\'<raw-text>\' cannot specify both \'text\' attribute and text content',
          ],
          [
            '<lynx engine-version="4.2"><page><view><raw-text>B</raw-text></view></page></lynx>',
            '\'<raw-text>\' must be placed inside \'<text>\'',
          ],
          [
            '<lynx engine-version="4.2"><page><list></list></page></lynx>',
            '\'<list>\' is not supported in static \'<page>\' markup',
          ],
          [
            '<lynx engine-version="4.2"><page><x-list></x-list></page></lynx>',
            '\'<x-list>\' is not supported in static \'<page>\' markup',
          ],
          [
            '<lynx engine-version="4.2"><page class></page></lynx>',
            'attribute \'class\' requires a value',
          ],
          [
            '<lynx engine-version="4.2"><page><text><raw-text text /></text></page></lynx>',
            'attribute \'text\' requires a value',
          ],
          [
            '<lynx engine-version="4.2"><page><text><raw-text TEXT /></text></page></lynx>',
            'attribute \'TEXT\' requires a value',
          ],
        ] as const
      ) {
        const failed = encodeLynxXML(source);
        expect(failed.success).toBe(false);
        if (failed.success) {
          throw new Error('unreachable');
        }
        expect(failed.message).toMatch(
          /^invalid TemplateBundle XML at offset \d+:/,
        );
        expect(failed.message).toContain(expected);
      }
    });
  });
});
