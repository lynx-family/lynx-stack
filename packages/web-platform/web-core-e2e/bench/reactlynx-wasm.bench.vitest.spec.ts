// Copyright 2027 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { bench, describe } from 'vitest';
import { UiOpFlush, type UiOpVisitor } from '@lynx-js/web-core-wasm/ui-ops';
import { createCard } from '../../web-core-wasm/dist/engine-realm/index.js';
import { createScope } from '../../web-core-wasm/dist/engine-worker/scope.js';
import type {
  BundleSections,
  EngineToMain,
} from '../../web-core-wasm/dist/runtime/protocol.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const wasmDir = path.resolve(__dirname, '../../web-core-wasm/binary/engine');
const glue = await import(
  pathToFileURL(path.join(wasmDir, 'web_core_wasm.js')).href
) as typeof import('../../web-core-wasm/ts/engine/web_core_wasm.js');
glue.initSync({
  module: fs.readFileSync(path.join(wasmDir, 'web_core_wasm_bg.wasm')),
});

const CHARACTER_WIDTH = 8;
const ASCENT = 12;
const DESCENT = 4;
const X_HEIGHT = 6;

const fontHost = {
  advances(
    _font: string,
    _stretch: string,
    _letterSpacing: number,
    _rtl: boolean,
    _text: string,
    lengths: Uint32Array,
    advances: Float32Array,
  ) {
    for (let i = 0; i < lengths.length; i += 1) {
      advances[i] = lengths[i]! * CHARACTER_WIDTH;
    }
  },
  metrics(_font: string, _stretch: string, metrics: Float32Array) {
    metrics[0] = ASCENT;
    metrics[1] = DESCENT;
    metrics[2] = X_HEIGHT;
  },
  declareFace() {},
  removeFace() {},
};

const noopVisitor: UiOpVisitor = {
  create() {},
  insert() {},
  remove() {},
  destroy() {},
  setAttribute() {},
  removeAttribute() {},
  setStyle() {},
  removeStyle() {},
  setLayout() {},
  setText(_id, cursor) {
    while (cursor.nextLine()) {
      while (cursor.nextRun()) {
        // Consume text & style strings to measure full wire decode cost.
        void cursor.text;
        void cursor.style;
      }
    }
  },
  setLooseText() {},
  enableEvent() {},
  disableEvent() {},
  setRoot() {},
  finish() {},
  setInline() {},
  scroll() {},
  setAnimations() {},
  loadPicture() {},
  forgetPicture() {},
  setPicture() {},
  setParameter() {},
  setFieldValue() {},
  setFieldSelection() {},
  setFieldFocus() {},
};

function parseBundleSections(bundle: Uint8Array): BundleSections {
  const view = new DataView(
    bundle.buffer,
    bundle.byteOffset,
    bundle.byteLength,
  );
  const sections: BundleSections = {};
  let at = 12;
  const utf16 = new TextDecoder('utf-16le');
  while (at < bundle.byteLength) {
    const label = view.getUint32(at, true);
    const start = at + 8;
    at = start + view.getUint32(at + 4, true);
    const slice = bundle.subarray(start, at);
    switch (label) {
      case 2:
        sections.styleInfo = slice;
        break;
      case 3:
        sections.lepusCode = slice;
        break;
      case 4:
        sections.customSections = slice;
        break;
      case 6:
        sections.config = utf16.decode(slice);
        break;
      case 7:
        sections.customSectionsStyleInfo = slice;
        break;
    }
  }
  return sections;
}

function loadSections(name: string): BundleSections {
  const raw = fs.readFileSync(
    path.resolve(__dirname, `../dist/${name}.web.bundle`),
  );
  return parseBundleSections(
    new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength),
  );
}

interface MountedBenchCard {
  scope: Record<string, unknown>;
  flush(): void;
  dispose(): void;
}

const CLOSED = new Error('closed');

async function mountCard(
  sections: BundleSections,
  initData: Record<string, unknown> = {},
): Promise<MountedBenchCard> {
  const baseUrl = 'http://bench.local/';
  const cardUrl = `${baseUrl}card.web.bundle`;
  const scope = createScope(() => baseUrl);
  let engine: InstanceType<typeof glue.Engine> | undefined;
  let firstScreenSettled = false;
  let resolveFirstScreen!: () => void;
  let rejectFirstScreen!: (error: Error) => void;
  const firstScreen = new Promise<void>((resolve, reject) => {
    resolveFirstScreen = resolve;
    rejectFirstScreen = reject;
  });

  const backgroundStub = {
    start() {},
    updateData: () => Promise.resolve(),
    updateGlobalProps() {},
    sendGlobalEvent() {},
    publishEvent() {},
    publicComponentEvent() {},
    dispatchContextEvent() {},
    i18nResourceMissed() {},
  };

  const program = createCard(scope, {
    natives: {
      console,
      queueTask: queueMicrotask,
      setTimeout: (fn, delay) => Number(setTimeout(fn, delay)),
      clearTimeout: (id) => clearTimeout(id),
      setInterval: (fn, delay) => Number(setInterval(fn, delay)),
      clearInterval: (id) => clearInterval(id),
      requestAnimationFrame: (fn) =>
        Number(setTimeout(() => fn(performance.now()), 0)),
      cancelAnimationFrame: (id) => clearTimeout(id),
    },
    post(message: EngineToMain) {
      if (message.type === 'flush') {
        const flush = new UiOpFlush(message.buffer);
        flush.visit(noopVisitor);
        if (!firstScreenSettled) {
          firstScreenSettled = true;
          resolveFirstScreen();
        }
      } else if (message.type === 'error') {
        const err = new Error(message.message);
        if (!firstScreenSettled) {
          firstScreenSettled = true;
          rejectFirstScreen(err);
          return;
        }
        throw err;
      }
    },
    createEngine: async (
      w,
      h,
      r,
      autoH,
      hostFontFamily,
      defaultDisplayLinear,
      defaultOverflowVisible,
      enableCssSelector,
      enableCssInheritance,
    ) => {
      engine = new glue.Engine(
        w,
        h,
        r,
        autoH,
        fontHost,
        hostFontFamily,
        defaultDisplayLinear,
        defaultOverflowVisible,
        enableCssSelector,
        enableCssInheritance,
      );
      return engine;
    },
    pageFontsSettled: () => Promise.resolve(),
    pressScrolled() {},
    scrolledPress: () => 0,
    checkFinish: (d, i) => glue.Engine.checkFinish(d, i),
    background: () => backgroundStub,
    registerContainer: () => Promise.resolve(),
    replaceStyleSheet() {},
    modulesLoaded: () => Promise.resolve(),
    mainThreadModule: () => undefined,
    inspect: () => ({ value: undefined }),
    closed: CLOSED,
  });

  const channel = new MessageChannel();
  program.receive({
    type: 'start',
    url: '/card.web.bundle',
    cardUrl,
    baseUrl,
    bundle: {
      ...sections,
      // Clone customSections if present because host.ts clears its reference on first parse.
      ...(sections.customSections
        && { customSections: sections.customSections }),
    },
    manifest: {},
    background: channel.port1,
    mainThreadModules: {},
    screen: { pixelRatio: 2, pixelWidth: 786, pixelHeight: 1454 },
    initData,
    processorName: undefined,
    globalProps: {},
    i18nResources: [],
    viewport: {
      width: 393,
      height: 727,
      snapRatio: 2,
      autoWidth: false,
      autoHeight: false,
    },
    hostFontFamily: 'sans-serif',
    timelines: { scroll: true, view: true },
    transformVW: false,
    transformVH: false,
    transformREM: false,
    transformSP: false,
    isProfiling: false,
    ssr: false,
  });

  await firstScreen;
  channel.port1.close();
  channel.port2.close();

  return {
    scope: scope as unknown as Record<string, unknown>,
    flush() {
      const bytes = engine?.flush();
      if (bytes) {
        new UiOpFlush(bytes.buffer as ArrayBuffer).visit(noopVisitor);
      }
    },
    dispose() {
      program.dispose();
      engine?.free();
      engine = undefined;
    },
  };
}

const coldSuites = {
  'reactlynx-cold-div-100': loadSections('basic-performance-div-100'),
  'reactlynx-cold-div-1000': loadSections('basic-performance-div-1000'),
  'reactlynx-cold-nest-level-100': loadSections(
    'basic-performance-nest-level-100',
  ),
  'reactlynx-cold-text-200': loadSections('basic-performance-text-200'),
  'reactlynx-cold-large-css': loadSections('basic-performance-large-css'),
  'reactlynx-cold-scroll-view-100': loadSections(
    'basic-performance-scroll-view-100',
  ),
  'reactlynx-cold-feed-120': loadSections('basic-performance-reactlynx-feed'),
};

describe('web-core-wasm ReactLynx CSR cold mount', () => {
  for (const [name, sections] of Object.entries(coldSuites)) {
    bench(name, async () => {
      const card = await mountCard(sections);
      card.dispose();
    });
  }
});

describe('web-core-wasm Element PAPI incremental patch & reorder', () => {
  const feedSections = coldSuites['reactlynx-cold-feed-120'];
  let revision = 0;
  let mounted: MountedBenchCard | undefined;
  let itemElements: unknown[] = [];
  let scrollContainer: unknown;

  const ensureMounted = async (): Promise<MountedBenchCard> => {
    if (mounted !== undefined) return mounted;
    const card = await mountCard(feedSections, {
      count: 120,
      revision: 0,
      mode: 'initial',
    });
    const getPage = card.scope['__GetPageElement'] as () => unknown;
    const getChildren = card.scope['__GetChildren'] as (
      el: unknown,
    ) => unknown[];
    const rootView = getChildren(getPage())[0]!;
    scrollContainer = getChildren(rootView)[1]!;
    itemElements = getChildren(scrollContainer);
    mounted = card;
    return card;
  };

  bench('reactlynx-mts-patch-partial-120', async () => {
    const card = await ensureMounted();
    revision += 1;
    const setClasses = card.scope['__SetClasses'] as (
      el: unknown,
      cls: string,
    ) => void;
    const setAttr = card.scope['__SetAttribute'] as (
      el: unknown,
      k: string,
      v: string,
    ) => void;
    const setInlineStyles = card.scope['__SetInlineStyles'] as (
      el: unknown,
      s: string,
    ) => void;
    const getChildren = card.scope['__GetChildren'] as (
      el: unknown,
    ) => unknown[];
    // Mutate 25% of the 120 feed items (classes, dataset attr, inline style, raw text).
    for (let i = revision % 4; i < itemElements.length; i += 4) {
      const item = itemElements[i]!;
      const hot = ((i + revision) % 3) === 0;
      setClasses(item, hot ? 'feed-card feed-card-hot' : 'feed-card');
      setAttr(item, 'data-score', String(100 + ((i * 13 + revision) % 900)));
      const badge = getChildren(item)[0]!;
      setInlineStyles(
        badge,
        `background-color: ${
          (i + revision) % 2 === 0 ? '#2563eb' : '#db2777'
        };`,
      );
      const body = getChildren(item)[1]!;
      const titleText = getChildren(body)[0]!;
      const rawText = getChildren(titleText)[0]!;
      setAttr(rawText, 'text', `Item #${i} · Rev ${revision}`);
    }
    card.flush();
  });

  bench('reactlynx-mts-patch-reorder-120', async () => {
    const card = await ensureMounted();
    revision += 1;
    const removeEl = card.scope['__RemoveElement'] as (
      parent: unknown,
      child: unknown,
    ) => void;
    const insertBefore = card.scope['__InsertElementBefore'] as (
      parent: unknown,
      child: unknown,
      ref?: unknown,
    ) => void;
    // Rotate 24 items from the front to the end of the 120-item scroll-view, then flush layout + UI ops.
    for (let step = 0; step < 24; step += 1) {
      const moved = itemElements.shift()!;
      removeEl(scrollContainer, moved);
      insertBefore(scrollContainer, moved, undefined);
      itemElements.push(moved);
    }
    card.flush();
  });
});
