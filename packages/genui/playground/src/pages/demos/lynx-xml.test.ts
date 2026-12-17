// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { runInNewContext } from 'node:vm';

import { describe, expect, rstest, test } from '@rstest/core';

import { toNativeLynxXmlArtifact } from '@lynx-js/genui/lynx-xml';

import {
  LYNX_XML_DEMOS_LIST_SOURCE,
  LYNX_XML_DEMOS_PAGE_SOURCE,
  LYNX_XML_SCENARIOS,
} from './lynx-xml.js';
import { PROTOCOLS } from '../../utils/protocol.js';

const FLEX_LAYOUT_CLASSES: Readonly<Record<string, readonly string[]>> = {
  counter: ['flex'],
  'travel-plan': [
    'scroll',
    'content',
    'hero',
    'hero-stats',
    'hero-stat',
    'day-tabs',
    'day-tab',
    'route-host',
    'route-card',
    'route-header',
    'stop',
    'stop-copy',
  ],
  'product-card': [
    'product-card',
    'visual',
    'content',
    'meta-row',
    'swatches',
    'swatch',
    'purchase-row',
    'price-block',
    'quantity',
    'quantity-button',
    'add-button',
  ],
  'weather-card': [
    'weather-card',
    'hero',
    'top-row',
    'location-block',
    'condition-icon',
    'temperature-row',
    'condition-copy',
    'city-tabs',
    'city-tab',
    'details',
    'metrics',
    'metric',
    'bar-track',
    'refresh-button',
  ],
  'todo-list': [
    'scroll',
    'content',
    'header',
    'add-button',
    'filter-row',
    'filter-button',
    'list',
    'todo-row',
    'checkbox',
    'todo-copy',
    'footer',
    'clear-button',
  ],
};

const ROW_LAYOUT_CLASSES: Readonly<Record<string, readonly string[]>> = {
  counter: ['flex-row'],
  'travel-plan': ['hero-stats', 'day-tabs', 'route-header', 'stop'],
  'product-card': ['meta-row', 'swatches', 'purchase-row', 'quantity'],
  'weather-card': [
    'top-row',
    'temperature-row',
    'city-tabs',
    'metrics',
    'bar-track',
  ],
  'todo-list': ['filter-row', 'todo-row', 'footer'],
};

function expectCssDeclaration(
  source: string,
  className: string,
  declaration: string,
): void {
  expect(source).toMatch(
    new RegExp(
      `\\.${className}\\s*\\{[^}]*${declaration.replaceAll(' ', '\\s*')}`,
      'u',
    ),
  );
}

function createEventSource() {
  type Handler = (event?: { data: unknown }) => void;
  const listeners = new Map<string, Handler>();
  return {
    listeners,
    addEventListener(name: string, handler: Handler) {
      listeners.set(name, handler);
    },
    removeEventListener(name: string, handler: Handler) {
      expect(listeners.get(name)).toBe(handler);
      listeners.delete(name);
    },
  };
}

describe('Lynx XML showcase', () => {
  test('offers representative zero-build application scenarios', () => {
    expect(LYNX_XML_SCENARIOS.map(({ id }) => id)).toEqual([
      'counter',
      'travel-plan',
      'product-card',
      'weather-card',
      'todo-list',
    ]);
    for (const { source, authoredSource } of LYNX_XML_SCENARIOS) {
      expect(authoredSource).toMatch(
        /^<!doctype lynx>\s*<lynx engine-version="4.2">/u,
      );
      expect(authoredSource).toMatch(
        /<page class="[^"]+">\s*<scroll-view [^>]*scroll-orientation="vertical"/u,
      );
      expect(authoredSource).toContain('LynxRuntime.onRenderPage');
      expect(authoredSource).toContain('LynxRuntime.onDestroy');
      expect(authoredSource).toContain('LynxRuntime.flushElementTree()');
      expect(authoredSource).not.toMatch(
        /__CreatePage|__FlushElementTree|lynx\.get|var LynxRuntime|<template>/u,
      );
      expect(source).toContain('<page class=');
      expect(source.split('// BEGIN @lynx-js/lynx-runtime iife/mts'))
        .toHaveLength(2);
      expect(source).not.toContain('__CreatePage');
      const native = toNativeLynxXmlArtifact(source);
      expect(native).toContain('__CreatePage');
      expect(native).not.toContain('<page class=');
    }
    expect(LYNX_XML_SCENARIOS[1]!.source).toContain('__ReplaceElements');
    expect(LYNX_XML_SCENARIOS[3]!.source).toContain(
      '<script thread="background">',
    );
    expect(LYNX_XML_DEMOS_LIST_SOURCE.sections).toMatchObject([
      { title: 'Examples', layout: 'flow' },
    ]);
  });

  test('enables flex explicitly on every layout container', () => {
    for (const scenario of LYNX_XML_SCENARIOS) {
      for (const className of FLEX_LAYOUT_CLASSES[scenario.id] ?? []) {
        expectCssDeclaration(scenario.source, className, 'display: flex;');
      }
      for (const className of ROW_LAYOUT_CLASSES[scenario.id] ?? []) {
        expectCssDeclaration(
          scenario.source,
          className,
          'flex-direction: row;',
        );
      }
    }
  });

  test('weather uses the background runtime and cancels its pending forecast on teardown', () => {
    const { source } = LYNX_XML_DEMOS_PAGE_SOURCE.findScenario('weather-card')!;
    const background = source.split('<script thread="background">')[1]!.split(
      '</script>',
    )[0]!;
    expect(background).toContain('// BEGIN @lynx-js/lynx-runtime iife/bts');
    const app = { callDestroyLifetimeFun: () => undefined };
    const mainThread = createEventSource();
    const clearTimeout = rstest.fn();
    runInNewContext(background, {
      lynx: { getApp: () => app, getCoreContext: () => mainThread },
      setTimeout: () => 42,
      clearTimeout,
    });
    mainThread.listeners.get('WeatherForecastRequest')!({
      data: { city: 'Tokyo', requestId: 1 },
    });
    app.callDestroyLifetimeFun();
    expect(clearTimeout).toHaveBeenCalledWith(42);
    expect(mainThread.listeners.size).toBe(0);
  });

  test('enables HTML language support in the Lynx XML editor', () => {
    expect(LYNX_XML_DEMOS_PAGE_SOURCE.editor.extensions).toHaveLength(1);
  });

  test.each(LYNX_XML_SCENARIOS)(
    'previews and shares the assembled $id example',
    scenario => {
      const previewUrl = new URL(LYNX_XML_DEMOS_LIST_SOURCE.createPreviewUrl({
        baseUrl: 'https://lynx-stack.dev/genui/',
        protocol: PROTOCOLS['lynx-xml'],
        scenario,
        theme: 'light',
      }));
      expect(previewUrl.pathname).toBe('/genui/render.html');
      expect(previewUrl.searchParams.get('protocol')).toBe('lynx-xml');
      expect(previewUrl.searchParams.get('exampleId')).toBe(scenario.id);
      expect(previewUrl.searchParams.get('sourceUrl')).toBe(
        `https://lynx-stack.dev/genui/${scenario.sourcePath}`,
      );
      const expected = {
        source: scenario.source,
        sourcePath: scenario.sourcePath,
      };
      expect(LYNX_XML_DEMOS_PAGE_SOURCE.createScenarioPreviewInput(scenario))
        .toEqual(expected);
      const editorValue = LYNX_XML_DEMOS_PAGE_SOURCE.getEditorValue(scenario);
      expect(editorValue).toBe(scenario.authoredSource);
      expect(
        LYNX_XML_DEMOS_PAGE_SOURCE.commit({
          scenario,
          editorValue,
          editorEdited: false,
        }).value?.previewInput,
      ).toEqual(expected);
      const invalid = editorValue.replace('</page>', '');
      expect(
        LYNX_XML_DEMOS_PAGE_SOURCE.commit({
          scenario,
          editorValue: invalid,
          editorEdited: true,
        }).error,
      ).toContain('invalid TemplateBundle XML');
      const transformed = LYNX_XML_DEMOS_PAGE_SOURCE.editor.views[1]!;
      expect(transformed.editable).toBe(false);
      expect(transformed.getValue({ editorValue: invalid, scenario }))
        .toContain('Conversion failed:');
    },
  );

  test('resolves previous counter links without duplicating cards', () => {
    for (
      const id of [
        'template-counter',
        'style-preset-counter',
        'script-reuse-counter',
      ]
    ) {
      expect(LYNX_XML_DEMOS_PAGE_SOURCE.findScenario(id)?.id).toBe('counter');
    }
  });

  test('keeps editable counter markup and styles separate from the assembled runtime', () => {
    const scenario = LYNX_XML_DEMOS_PAGE_SOURCE.findScenario('counter')!;
    const original = LYNX_XML_DEMOS_PAGE_SOURCE.getEditorValue(scenario);
    expect(original).toContain('LynxRuntime.onUpdateData');
    expect(original).not.toContain('display: flex;');
    expectCssDeclaration(
      scenario.source,
      'bg-white',
      'background-color: #ffffff;',
    );
    const editorValue = original.replace('count += 1;', 'count += 2;')
      .replace('bg-white', 'bg-indigo-50');
    const edited = LYNX_XML_DEMOS_PAGE_SOURCE.commit({
      scenario,
      editorValue,
      editorEdited: true,
    });
    if (!edited.value) throw new Error(edited.error);
    const { source, sourcePath } = edited.value.previewInput;
    expect(sourcePath).toBeUndefined();
    expect(source).not.toContain('<template>');
    expect(source).toContain('var LynxRuntime');
    expect(source).not.toContain('__CreatePage');
    expect(source).toContain('count += 2;');
    expectCssDeclaration(source, 'bg-indigo-50', 'background-color: #eef2ff;');
    expect(LYNX_XML_DEMOS_PAGE_SOURCE.editor.views[1]!.getValue({
      editorValue,
      scenario,
    })).toBe(source);
    expect(LYNX_XML_DEMOS_PAGE_SOURCE.commit({
      scenario,
      editorValue: original.replaceAll('LynxRuntime.', 'missingHelper.'),
      editorEdited: true,
    })).toMatchObject({
      error: 'Register LynxRuntime.onRenderPage() in the main script',
    });
  });

  test.each(LYNX_XML_SCENARIOS)(
    'renders $id once, handles events, and cleans up',
    scenario => {
      const { id } = scenario;
      interface Element {
        tag: string;
        children: Element[];
        text?: string;
        classes?: string;
      }
      const create = (tag: string): Element => ({ tag, children: [] });
      const page = create('page');
      const byId = new Map<string, Element>();
      const taps = new Map<Element, () => void>();
      const engine = createEventSource();
      const native = createEventSource();
      const dispatchEvent = rstest.fn();
      const bridge = { ...createEventSource(), dispatchEvent };
      const flush = rstest.fn();
      let createPage: (() => void) | undefined;
      const context = {
        lynx: {
          getEngine: () => ({
            addEventListener(
              name: string,
              handler: () => void,
              options?: { capture: boolean },
            ) {
              if (options?.capture) createPage = handler;
              else engine.addEventListener(name, handler);
            },
          }),
          getNative: () => native,
          getJSContext: () => bridge,
        },
        __CreatePage: () => page,
        __GetPageElement: () => page,
        __QuerySelector: (root: Element, selector: string) => {
          expect(root).toBe(page);
          return byId.get(selector.slice(1));
        },
        __GetElementUniqueID: () => 0,
        __CreateScrollView: () => create('scroll-view'),
        __CreateView: () => create('view'),
        __CreateText: () => create('text'),
        __CreateRawText: (text: string) => ({ ...create('raw-text'), text }),
        __SetClasses: (node: Element, classes: string) => {
          node.classes = classes;
        },
        __GetClasses: (node: Element) => node.classes?.split(' ') ?? [],
        __SetInlineStyles: rstest.fn(),
        __RemoveElement: (parent: Element, child: Element) => {
          const index = parent.children.indexOf(child);
          expect(index).toBeGreaterThanOrEqual(0);
          parent.children.splice(index, 1);
        },
        __ReplaceElements: (
          parent: Element,
          children: Element[],
          old: Element[],
        ) => {
          expect(parent.children).toEqual(old);
          parent.children = children;
        },
        __SetAttribute: (node: Element, name: string, value: string) => {
          if (name === 'text') node.text = value;
        },
        __SetID: (node: Element, id: string) => byId.set(id, node),
        __AppendElement: (parent: Element, child: Element) =>
          parent.children.push(child),
        __GetChildren: (node: Element) => [...node.children],
        __AddEventListener: (
          node: Element,
          _name: string,
          handler: () => void,
        ) => taps.set(node, handler),
        __RemoveEventListener: (node: Element) => taps.delete(node),
        __FlushElementTree: flush,
      };
      const script = toNativeLynxXmlArtifact(scenario.source).split(
        '<script thread="main">',
      )[1]!.split(
        '</script>',
      )[0]!;
      runInNewContext(script, context);
      createPage!();
      engine.listeners.get('__RenderPage')!({ data: [{}] });
      engine.listeners.get('__RenderPage')!({ data: [{}] });
      const label = (name: string) => byId.get(name)?.children[0]?.text;
      expect(page.children).toHaveLength(1);
      expect(page.children[0]).toMatchObject({ tag: 'scroll-view' });
      expect(flush).not.toHaveBeenCalled();
      const tap = (name: string) => taps.get(byId.get(name)!)!();
      const child = (name: string, index: number) =>
        byId.get(name)!.children[index]!;
      if (id === 'counter') {
        expect(label('count')).toBe('8');
        tap('increment');
        expect(label('count')).toBe('9');
        expect(label('remaining')).toBe('3');
        for (let step = 0; step < 3; step++) tap('increment');
        expect(label('note')).toBe('Daily goal reached!');
        tap('reset');
        tap('decrement');
        expect(label('count')).toBe('0');
        engine.listeners.get('__UpdatePage')!({ data: [{ count: 6 }] });
        expect(label('count')).toBe('6');
        expect(label('remaining')).toBe('6');
        expect(flush).toHaveBeenCalledTimes(7);
      } else if (id === 'travel-plan') {
        const initial = child('routes', 0);
        expect(byId.get('routes')!.children).toHaveLength(1);
        taps.get(child('days', 1))!();
        expect(JSON.stringify(child('routes', 0))).toContain(
          'Serralves Museum',
        );
        taps.get(child('days', 2))!();
        expect(JSON.stringify(child('routes', 0))).toContain(
          'Station departure',
        );
        taps.get(child('days', 0))!();
        expect(child('routes', 0)).toBe(initial);
      } else if (id === 'product-card') {
        tap('ink');
        tap('increment');
        expect(label('price')).toBe('$256');
        tap('add');
        expect(label('confirmation')).toBe('2 Ink pairs added');
        tap('decrement');
        expect(label('confirmation')).toBe('Add to bag');
      } else if (id === 'todo-list') {
        const completed = child('list', 1);
        tap('done');
        expect(label('shown')).toBe('1 item shown');
        tap('clear');
        expect(taps.has(completed)).toBe(false);
        expect(label('shown')).toBe('0 items shown');
        tap('add');
        expect(label('summary')).toBe('3 open · 0 completed');
        taps.get(child('list', 0))!();
        expect(label('summary')).toBe('2 open · 1 completed');
        tap('active');
        expect(label('shown')).toBe('2 items shown');
      } else if (id === 'weather-card') {
        expect(dispatchEvent).toHaveBeenCalledTimes(1);
        taps.get(child('cities', 2))!();
        expect(label('location')).toBe('Paris');
        expect(dispatchEvent).toHaveBeenLastCalledWith({
          type: 'WeatherForecastRequest',
          data: { city: 'Paris', requestId: 2 },
        });
        const result = bridge.listeners.get('WeatherForecastResult')!;
        result({ data: { requestId: 1, temperature: 23 } });
        expect(label('temperature')).toBe('--°');
        result({ data: { requestId: 2, temperature: 14 } });
        expect(label('temperature')).toBe('14°');
        tap('refresh');
        expect(dispatchEvent).toHaveBeenCalledTimes(3);
      }
      expect(flush).toHaveBeenCalled();
      native.listeners.get('__DestroyLifetime')!();
      expect(taps.size).toBe(0);
      expect(native.listeners.size + bridge.listeners.size).toBe(0);
      engine.listeners.get('__RenderPage')!({ data: [{}] });
      expect(taps.size).toBe(0);
    },
  );
});
