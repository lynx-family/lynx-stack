// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Compiles the engine's functions before the page's first view needs them.
//
// Chrome compiles a WebAssembly function at its first call, so a first screen
// waits for the compilation of each function it calls. So once the Worker has
// its instance and no card, it runs a small built-in card through an engine of
// that instance and frees it (`index.ts`). The sample is one call without a
// pause: a card that arrives meanwhile starts after it. A card that is there
// first runs without the sample, since it compiles what it calls itself.
//
// Nothing of the sample is left to a card: the engine is freed, the page is
// sent nothing, and the engine keeps no state of a document outside its
// `Engine`.
//
// The calls are those a card's boot makes, in its order: the engine, the
// bundle, the page, then a flush each for a box, a styled box in it, a
// text and a scroller with a picture. The card is `warm-up.xml`, the sections of
// a bundle by the time the program is built. It is in the program, and its text
// is in a system font, so the sample makes no request.
//
// A new call a first screen makes of the engine belongs here too.

import type { Engine } from '../engine/web_core_wasm.js';
import { CardFonts } from './fonts.ts';
import type { EngineInstance } from './instance.ts';
import bundle from './warm-up.xml';

const URL_OF_SAMPLE = 'https://warm-up.invalid/card';

function draw(engine: Engine): void {
  engine.setBaseUrl(URL_OF_SAMPLE);
  engine.loadBundle(
    URL_OF_SAMPLE,
    bundle.config,
    bundle.styleInfo,
    bundle.customSectionsStyleInfo,
    bundle.lepusCode,
    bundle.customSections,
  );
  engine.bootText(1, 400, 800);
  engine.mainThreadBody(URL_OF_SAMPLE);

  const add = (parent: number, tag: string, name: string): number => {
    const element = engine.createElement(tag);
    engine.setAttribute(element, 'class', name);
    engine.insertBefore(parent, element);
    return element;
  };
  const flush = (): void => {
    engine.syncClock(performance.now());
    engine.flush();
    engine.wantsFrame();
    engine.nextTick();
    engine.nextAutoplay();
  };

  engine.createDocument(false, false, true, false, false);
  const page = engine.createPage();
  engine.setCssIds(new Uint8Array(new Float64Array([page]).buffer), 0);
  flush();
  const column = add(page, 'view', 'column');
  flush();
  engine.setInlineStyles(add(column, 'view', 'box'), [
    'height',
    '50%',
    'background',
    'orange',
  ]);
  flush();
  const text = add(column, 'text', 'box');
  engine.insertBefore(text, engine.createRawText('Lynx 1'));
  engine.setAttribute(text, 'id', 'text');
  engine.setAttribute(text, 'data-sample', '1');
  engine.listenerOpened(text, 'tap', 1);
  flush();
  const scroller = add(page, 'scroll-view', 'turned');
  engine.setAttribute(scroller, 'scroll-y', 'true');
  add(scroller, 'image', 'box');
  engine.removeAttribute(text, 'id');
  flush();
}

/** Runs the sample on `instance`. A failure costs the cards nothing but the time saved. */
export function warmUp(instance: EngineInstance): void {
  try {
    const fonts = new CardFonts(() => undefined);
    const engine = instance.createEngine(400, 800, 1, true, fonts);
    try {
      draw(engine);
    } finally {
      instance.free(engine);
      fonts.close();
    }
  } catch (error) {
    console.warn('the warm-up of the engine stopped:', error);
  }
}
