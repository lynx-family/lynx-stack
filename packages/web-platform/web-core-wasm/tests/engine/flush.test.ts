// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The engine without a browser: the sections of a card go into the WebAssembly
// module, and the flush that comes out is read with the page's own reader.
//
// The card's script does not run: its realm is a part of the Worker's program.
// The calls the realm makes for an Element PAPI function are made here directly.

import { encodeLynxXML } from '@lynx-js/web-core/encode';
import { expect, test } from '@rstest/core';

import { parsePageConfig } from '../../ts/engine-realm/container-sources.ts';
import { bundleSections } from '../support/bundle-sections.ts';
import { dump } from '../support/dump.ts';
import {
  ASCENT,
  CHARACTER_WIDTH,
  createEngine,
  DESCENT,
} from '../support/engine.ts';

const CARD = `<lynx engine-version="4.2"><style>
.row { display: flex; flex-direction: row; padding: 10px; }
.fixed { width: 60px; height: 40px; }
.label { align-self: flex-start; }
.rest { flex-grow: 1; background-color: red; }
</style><script thread="main">globalThis.renderPage = () => {}</script></lynx>`;

test('lays out a card with the rules of its bundle', () => {
  const encoded = encodeLynxXML(CARD);
  if (!encoded.success) throw new Error(encoded.message);
  const sections = bundleSections(encoded.buffer);
  const engine = createEngine(300, 200);
  engine.setBaseUrl('http://localhost/');
  const config = parsePageConfig(sections.config);
  engine.loadBundle(
    'http://localhost/card.web.bundle',
    config.defaultDisplayLinear,
    config.defaultOverflowVisible,
    config.enableCSSSelector,
    config.enableCSSInheritance,
    sections.styleInfo,
    sections.customSectionsStyleInfo,
  );
  const page = engine.createPage();
  const append = (parent: number, tag: string, classes: string): number => {
    const element = engine.createElement(tag);
    engine.setAttribute(element, 'class', classes);
    engine.insertBefore(parent, element);
    return element;
  };
  const row = append(page, 'view', 'row');
  append(row, 'view', 'fixed');
  const text = append(row, 'text', 'label');
  engine.insertBefore(text, engine.createRawText('Hello'));
  append(row, 'view', 'rest');
  const ops = dump(engine.flush()!.buffer as ArrayBuffer);
  engine.free();

  const written = (...names: string[]): string[] =>
    ops.filter((op) => names.includes(op.split(' ', 1)[0]!));
  // The element that shows a node has the node's class.
  const element = (name: string): string =>
    ops.find((op) => op.endsWith(` "class" "${name}"`))!.split(' ')[1]!;
  const [r, f, l, e] = ['row', 'fixed', 'label', 'rest'].map(element);
  expect(written('set-root', 'finish')).toEqual(['set-root 0', 'finish 1']);
  expect(written('insert')).toEqual([
    `insert 0 ${r} before=none`,
    `insert ${r} ${e} before=none`,
    `insert ${r} ${l} before=${e}`,
    `insert ${r} ${f} before=${l}`,
  ]);
  const none = 'padding=0,0,0,0 border=0,0,0,0';
  const label = 5 * CHARACTER_WIDTH;
  const line = ASCENT + DESCENT;
  expect(written('set-layout').toSorted()).toEqual([
    `set-layout 0 x=0 y=0 w=300 h=200 ${none}`,
    `set-layout ${r} x=0 y=0 w=300 h=60 padding=10,10,10,10 border=0,0,0,0 contained`,
    `set-layout ${f} x=10 y=10 w=60 h=40 ${none}`,
    `set-layout ${l} x=70 y=10 w=${label} h=${line} ${none}`,
    `set-layout ${e} x=${70 + label} y=10 w=${220 - label} h=40 ${none}`,
  ].toSorted());
  expect(written('set-loose-text')).toEqual([`set-loose-text ${l} "Hello"`]);
  expect(ops).toContain(
    `set-style ${e} "background-color" "rgb(255, 0, 0)"`,
  );
});
