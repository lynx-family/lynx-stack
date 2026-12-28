// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The Worker that runs a small card through the engine while the page has no
// view yet (`ts/engine-worker/warm-up.ts` says why), and then ends.
//
// The calls are those a card's boot makes, in its order: the engine, a font,
// the bundle, the page, then a flush each for a box, a styled box in it, a
// text and a scroller with a picture. The card is `card.xml`, the sections of a
// bundle by the time the program is built, and the font is Ahem, a file of 22 KB. Both are
// in the program, so the sample makes no request. The font covers all of the
// sample's text, so no fallback font is asked for and no missing one is
// reported; what the engine asks is dropped here. Ahem has no kerning or
// ligature tables, so the code that reads those is not covered.
//
// A new call a first screen makes of the engine belongs here too.
//
// Its one message is the engine's compiled module. The instance made here
// shares the module's compiled code with the views' and nothing else.

import { Engine, FontFile, initSync } from '../engine/web_core_wasm.js';
import font from '../../../web-core-engine/tests/fixtures/Ahem.ttf';
import bundle from './card.xml';

const scope = self as unknown as DedicatedWorkerGlobalScope;
const URL_OF_SAMPLE = 'https://warm-up.invalid/card';

function warmUp(module: WebAssembly.Module): void {
  initSync({ module });
  const engine = new Engine(400, 800, 1, true);
  engine.registerFont('Ahem', new FontFile(font));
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
    engine.takeFontLoads();
    engine.takeFallbackRequests();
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

scope.addEventListener(
  'message',
  ({ data }: MessageEvent<WebAssembly.Module>) => {
    try {
      warmUp(data);
    } catch (error) {
      console.warn('the warm-up of the engine stopped:', error);
    }
    scope.close();
  },
);
