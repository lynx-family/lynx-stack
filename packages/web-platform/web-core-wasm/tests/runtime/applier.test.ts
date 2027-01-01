// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The UI-op applier over the DOM of jsdom, fed with flushes the test encoder
// writes: the tree, the nodes of a text, the numbers behind the elements, the
// listeners and the errors. Each test has an applier of its own.
//
// jsdom lays nothing out and does not apply the engine's sheet, so an assertion
// here reads the tree, an attribute or an inline declaration. What needs a box, a
// computed value or a hit test is in
// `web-core-e2e/tests/web-core-wasm/applier.spec.ts`.

import '../support/jsdom.ts';

import { describe, expect, rstest, test } from '@rstest/core';

import { UiOpApplier, type UiOpApplierOptions } from '../../ts/applier.ts';
import {
  LINE_BREAK_ATTRIBUTE,
  SCROLL_EXTENT_ATTRIBUTE,
  TEXT_HOST_ATTRIBUTE,
  TEXT_INLINE_ATTRIBUTE,
  TEXT_LAYER_ATTRIBUTE,
  TEXT_LINE_ATTRIBUTE,
  TEXT_RUN_ATTRIBUTE,
} from '../../ts/engine-layout.ts';
import {
  LAYOUT_FIXED,
  LAYOUT_SCROLL_EXTENT,
  NONE,
  Opcode,
} from '../../ts/ops.ts';
import { ScrollDriver } from '../../ts/scroll/driver.ts';
import { Machine } from '../../ts/scroll/machine/machine.ts';
import { ScrollMachine } from '../../ts/scroll/machine/scroll-machine.ts';
import { lynxViewTag } from '../../ts/shared/lynx-view-tag.ts';
import { Encoder, kindNames, type Line } from '../support/encoder.ts';

const BOX = { x: 0, y: 0, width: 10, height: 10 };

function open(options?: UiOpApplierOptions) {
  const shadow = document.createElement('div').attachShadow({ mode: 'open' });
  const applier = new UiOpApplier(shadow, options);
  const encoder = new Encoder();
  const element = (id: number): HTMLElement => {
    const found = applier.elementOf(id);
    if (found === undefined) throw new Error(`no element of ${String(id)}`);
    return found;
  };
  return {
    shadow,
    applier,
    encoder,
    element,
    /** Applies what the encoder has. */
    flush: (firstScreen = false) => {
      applier.apply(encoder.finish(firstScreen));
    },
    childIds: (id: number) =>
      [...element(id).children].map((child) => applier.idOf(child)),
  };
}

describe('the tree', () => {
  /** A page root with 1, 3 and 2 in it. */
  const openTree = (options?: UiOpApplierOptions) => {
    const view = open(options);
    view.encoder.create(0, 'box').create(1, 'box').create(2, 'box').create(
      3,
      'box',
    ).setRoot(0).insert(0, 1).insert(0, 2).insert(0, 3, 2);
    view.flush(true);
    return view;
  };

  test('has the page root and the children in their order', () => {
    const { shadow, element, childIds } = openTree();
    const root = element(0);
    expect(root.localName).toBe('div');
    expect(root.getAttribute('part')).toBe('page');
    expect(root.parentNode).toBe(shadow);
    expect(childIds(0)).toEqual([1, 3, 2]);
  });

  test('moves a node to another place and another parent', () => {
    const { encoder, flush, childIds } = openTree();
    encoder.remove(0, 3).insert(0, 3).remove(0, 1).insert(3, 1);
    flush();
    expect(childIds(0)).toEqual([2, 3]);
    expect(childIds(3)).toEqual([1]);
  });

  test('forgets a destroyed node, which leaves its parent', () => {
    const { applier, encoder, flush, childIds } = openTree();
    encoder.remove(0, 1).insert(3, 1).remove(0, 2).destroy(2).destroy(1);
    flush();
    expect(childIds(0)).toEqual([3]);
    expect(childIds(3)).toEqual([]);
    expect([applier.elementOf(1), applier.elementOf(2)])
      .toEqual([undefined, undefined]);
  });

  test('reports the number of each flush and which is the first screen', () => {
    const flushes: [sequence: number, firstScreen: boolean][] = [];
    const { flush } = openTree({
      onFlush: ({ sequence, firstScreen }) => {
        flushes.push([sequence, firstScreen]);
      },
    });
    flush();
    flush();
    expect(flushes).toEqual([[0, true], [1, false], [2, false]]);
  });

  test('has an element for every kind of node', () => {
    const { encoder, element, flush } = open();
    kindNames.forEach((kind, id) => {
      encoder.create(id, kind);
    });
    flush();
    const described = kindNames.map((kind, id) => {
      const { localName } = element(id);
      const marks = [
        element(id).hasAttribute(TEXT_HOST_ATTRIBUTE) && 'host',
        element(id).getAttribute('draggable') === 'false' && 'not draggable',
      ].filter((mark) => mark !== false);
      return [kind, localName, ...marks];
    });
    expect(described).toEqual([
      ['box', 'div'],
      ['text', 'div', 'host'],
      ['inline', 'span'],
      ['picture', 'img', 'not draggable'],
      ['line-control', 'input'],
      ['area-control', 'textarea'],
      ['video', 'video'],
      ['frame', lynxViewTag],
      ['web-view', 'iframe'],
      ['audio', 'audio'],
    ]);
  });

  test('takes the page root and the layer above it out when it ends', () => {
    const { shadow, applier, encoder, flush } = openTree();
    const other = document.createElement('span');
    shadow.append(other);
    encoder.create(4, 'box').insert(NONE, 4);
    flush();
    expect(shadow.children).toHaveLength(3);
    applier.dispose();
    expect([...shadow.children]).toEqual([other]);
  });
});

describe('the style of a node', () => {
  const openBox = () => {
    const view = open();
    view.encoder.create(0, 'box').create(1, 'box').setRoot(0).insert(0, 1);
    return view;
  };

  test('has what SetStyle gives it', () => {
    const { encoder, element, flush } = openBox();
    encoder.setStyle(1, 'background-color', 'rgb(0, 128, 0)');
    flush();
    expect(element(1).style.backgroundColor).toBe('rgb(0, 128, 0)');
  });

  test('has a position only while the node is fixed', () => {
    const { encoder, element, flush } = openBox();
    encoder.setLayout(1, BOX, LAYOUT_FIXED);
    flush();
    expect(element(1).style.position).toBe('fixed');
    encoder.setLayout(1, BOX);
    flush();
    expect(element(1).style.position).toBe('');
  });
});

describe('a scroll extent', () => {
  const isExtent = (element: Element | null) =>
    element?.hasAttribute(SCROLL_EXTENT_ATTRIBUTE);

  /** Node 1 has an extent, and node 2 came into it later. */
  const openScroller = (overflow: string) => {
    const view = open();
    const { encoder, flush } = view;
    encoder.create(0, 'box').create(1, 'box').setRoot(0).insert(0, 1);
    encoder.setLayout(1, BOX, LAYOUT_SCROLL_EXTENT, [10, 250])
      .setStyle(1, 'overflow-y', overflow);
    flush();
    encoder.create(2, 'box').insert(1, 2);
    flush();
    return view;
  };

  test('is before a child added later, whose scroller is the node', () => {
    const { applier, element } = openScroller('scroll');
    const [scroller, inner] = [element(1), element(2)];
    expect(isExtent(scroller.firstElementChild)).toBe(true);
    expect(scroller.lastElementChild).toBe(inner);
    expect(applier.scrollerAbove(inner)).toBe(scroller);
    expect(applier.scrollerAbove(scroller)).toBeNull();
  });

  test('makes no scroller of a box that only clips', () => {
    const { applier, element } = openScroller('hidden');
    expect(applier.scrollerAbove(element(2))).toBeNull();
  });

  test('goes when the flag does', () => {
    const { encoder, element, flush } = openScroller('scroll');
    encoder.setLayout(1, BOX);
    flush();
    expect([...element(1).children]).toEqual([element(2)]);
  });
});

/** A page root with the text host 1, which has the picture 2 after its text. */
const openText = () => {
  const view = open();
  view.encoder.create(0, 'box').create(1, 'text').create(2, 'picture')
    .setRoot(0).insert(0, 1).insert(1, 2);
  return view;
};

describe('the runs of a text', () => {
  const style = 'font: 16px Georgia';
  const run = (x: number, text: string, inline?: number) => ({
    x,
    width: 10,
    text,
    style,
    contentHeight: 18,
    ...(inline !== undefined && { inline }),
  });
  const TWO_LINES: Line[] = [
    { baseline: 20, height: 20, runs: [run(0, 'a'), run(10, 'b')] },
    { baseline: 40, height: 20, runs: [run(0, 'c'), run(10, 'd')] },
  ];

  const runsOf = (host: Element) => [
    ...host.querySelectorAll(`[${TEXT_RUN_ATTRIBUTE}]`),
  ];

  /** `div(...)` for a line, `span(...)` for an inline element and `span:text` for a run. */
  const shape = (element: Element): string => {
    const { localName } = element;
    return element.hasAttribute(TEXT_RUN_ATTRIBUTE)
      ? `${localName}:${String(element.textContent)}`
      : `${localName}(${[...element.children].map(shape).join()})`;
  };

  test('are in a layer, which stays before the children of the host', () => {
    const { encoder, element, flush } = openText();
    encoder.setText(1, TWO_LINES);
    flush();
    const { firstElementChild: layer, lastElementChild } = element(1);
    expect(layer!.hasAttribute(TEXT_LAYER_ATTRIBUTE)).toBe(true);
    expect(lastElementChild).toBe(element(2));
    expect([...layer!.children].map(shape)).toEqual([
      'div(span:a,span:b)',
      'div(span:c,span:d)',
    ]);
    expect(layer!.querySelectorAll(`[${TEXT_LINE_ATTRIBUTE}]`))
      .toHaveLength(2);
  });

  test('stand for the text', () => {
    const { applier, encoder, element, flush } = openText();
    encoder.setText(1, TWO_LINES);
    flush();
    expect(
      runsOf(element(1)).map(({ firstChild }) => applier.idOf(firstChild!)),
    )
      .toEqual([1, 1, 1, 1]);
  });

  test('are the lines themselves where a line has one', () => {
    const { applier, encoder, element, flush } = openText();
    encoder.setText(1, [
      { baseline: 20, height: 20, runs: [run(0, 'a')] },
      { baseline: 40, height: 20, runs: [run(0, 'b')] },
    ]);
    flush();
    const lines = [...element(1).firstElementChild!.children];
    expect(lines.map(shape)).toEqual(['span:a', 'span:b']);
    expect(lines.map(({ firstChild }) => applier.idOf(firstChild!)))
      .toEqual([1, 1]);
  });

  test('replace those of the SetText before', () => {
    const { encoder, element, flush } = openText();
    encoder.setText(1, TWO_LINES);
    flush();
    encoder.setText(1, [{ baseline: 20, runs: [run(1, 'again')] }]);
    flush();
    expect(runsOf(element(1)).map(({ textContent }) => textContent))
      .toEqual(['again']);
  });

  test('leave with their layer when a text has no lines', () => {
    const { encoder, childIds, flush } = openText();
    encoder.setText(1, TWO_LINES);
    flush();
    encoder.setText(1, []);
    flush();
    expect(childIds(1)).toEqual([2]);
  });

  test('are inside their inline elements, one element for each node', () => {
    const { applier, encoder, element, flush } = openText();
    // 4 is in 3, which goes over two lines.
    encoder.create(3, 'inline').setAttribute(3, 'id', 'outer').setInline(3, 1);
    encoder.create(4, 'inline').setInline(4, 3);
    encoder.setText(1, [
      {
        baseline: 30,
        height: 40,
        runs: [run(0, 'a'), run(12, 'b', 3), run(25, 'c', 4), run(35, 'd', 3)],
      },
      { baseline: 70, height: 40, runs: [run(0, 'e', 3)] },
    ]);
    flush();
    const layer = element(1).firstElementChild!;
    expect([...layer.children].map(shape)).toEqual([
      'div(span:a,span(span:b,span(span:c),span:d))',
      'div(span(span:e))',
    ]);
    const outer = element(3);
    expect(
      [
        outer,
        element(4),
        outer.firstElementChild!.firstChild!,
        layer.lastElementChild!.firstElementChild!,
      ].map((node) => applier.idOf(node)),
    ).toEqual([3, 4, 3, 3]);
    expect(layer.querySelectorAll('#outer')).toHaveLength(1);

    encoder.setText(1, [{ baseline: 30, height: 40, runs: [run(0, 'a')] }])
      .destroy(4).destroy(3);
    flush();
    expect(element(1).querySelectorAll(`[${TEXT_INLINE_ATTRIBUTE}]`))
      .toHaveLength(0);
  });
});

describe('a loose text', () => {
  type View = ReturnType<typeof openText>;

  /** What is before the picture: a text node by its characters, a line end by its kind and what it holds. */
  const contents = ({ element }: View) => {
    const nodes = [...element(1).childNodes];
    expect(nodes.pop()).toBe(element(2));
    return nodes.map((node) =>
      node.nodeType === 3 ? node.textContent : [
        (node as Element).hasAttribute(LINE_BREAK_ATTRIBUTE) ? 'break' : 'hang',
        node.textContent,
      ]
    );
  };

  /** A view whose text is `text`. */
  const openLoose = (...text: Parameters<Encoder['setLooseText']>) => {
    const view = openText();
    view.encoder.setLooseText(...text);
    view.flush();
    return view;
  };

  test('is the characters in the host, whose node a later one keeps', () => {
    const view = openLoose(1, 'one\ntwo three');
    const { applier, encoder, element, flush } = view;
    const characters = element(1).firstChild!;
    expect(contents(view)).toEqual(['one\ntwo three']);
    expect(applier.idOf(characters)).toBe(1);
    encoder.setLooseText(1, 'three');
    flush();
    expect(contents(view)).toEqual(['three']);
    expect(element(1).firstChild).toBe(characters);
    expect(applier.idOf(characters)).toBe(1);
  });

  const SOURCE = 'one  two\n three \nfour';

  test('has an element for each line end, which adds no character', () => {
    const view = openLoose(1, 'one');
    const { encoder, element, flush } = view;
    const characters = element(1).firstChild;
    encoder.setLooseText(1, SOURCE, [[3, 2, true], [15, 1, false]]);
    flush();
    expect(contents(view)).toEqual([
      'one',
      ['break', '  '],
      'two\n three',
      ['hang', ' '],
      '\nfour',
    ]);
    expect(element(1).textContent).toBe(SOURCE);
    expect(element(1).firstChild).toBe(characters);
  });

  test('writes only the characters that changed', () => {
    const view = openLoose(1, SOURCE, [[3, 2, true], [15, 1, false]]);
    const { encoder, element, flush } = view;
    const { MutationObserver } = document.defaultView!;
    const observer = new MutationObserver(() => {});
    observer.observe(element(1), {
      childList: true,
      characterData: true,
      subtree: true,
    });
    encoder.setLooseText(1, 'one  two\n thrice \nfour', [
      [3, 2, true],
      [16, 1, false],
    ]);
    flush();
    expect(
      observer.takeRecords().map(({ type, target }) => [
        type,
        target.textContent,
      ]),
    ).toEqual([['characterData', 'two\n thrice']]);
  });

  test('makes and removes line ends as their number changes', () => {
    const view = openLoose(1, SOURCE, [[3, 2, true], [15, 1, false]]);
    const { encoder, flush } = view;
    encoder.setLooseText(1, 'one two four', [[8, 0, true]]);
    flush();
    expect(contents(view)).toEqual(['one two ', ['break', ''], 'four']);
    encoder.setLooseText(1, 'one two four');
    flush();
    expect(contents(view)).toEqual(['one two four']);
    encoder.setLooseText(1, 'one two four', [[4, 0, true], [8, 0, true]]);
    flush();
    expect(contents(view)).toEqual([
      'one ',
      ['break', ''],
      'two ',
      ['break', ''],
      'four',
    ]);
  });

  test('is found after a scroll extent that came later', () => {
    const { encoder, element, flush } = openLoose(1, 'one');
    const host = element(1);
    const characters = host.firstChild;
    encoder.setLayout(1, BOX, LAYOUT_SCROLL_EXTENT, [10, 250]);
    flush();
    const extent = host.firstElementChild!;
    expect(extent.hasAttribute(SCROLL_EXTENT_ATTRIBUTE)).toBe(true);
    encoder.setLooseText(1, 'two');
    flush();
    expect(host.textContent).toBe('two');
    expect(host.childNodes).toHaveLength(3);
    expect(host.firstChild).toBe(extent);
    expect(extent.nextSibling).toBe(characters);
    encoder.setText(1, []);
    flush();
    expect(host.textContent).toBe('');
    expect(host.firstChild).toBe(extent);
  });
});

describe('the listeners', () => {
  const openListened = () => {
    const listens: [id: number, name: string, enabled: boolean][] = [];
    const view = open({
      onListen: (...given) => {
        listens.push(given);
      },
    });
    view.encoder.create(0, 'box').create(1, 'box').setRoot(0).insert(0, 1);
    view.flush();
    const names = (id: number) => [...view.applier.eventsOf(id)];
    return { ...view, listens, names };
  };

  test('are told once for each name that starts or ends', () => {
    const { encoder, flush, listens, names } = openListened();
    encoder.enableEvent(1, 'tap').enableEvent(1, 'tap')
      .enableEvent(1, 'touchstart').disableEvent(1, 'tap');
    flush();
    expect(listens).toEqual([
      [1, 'tap', true],
      [1, 'touchstart', true],
      [1, 'tap', false],
    ]);
    expect(names(1)).toEqual(['touchstart']);
  });

  test('may be on a number without an element, such as an inline-text cut away', () => {
    const { encoder, flush, names } = openListened();
    encoder.enableEvent(900, 'tap');
    flush();
    expect(names(900)).toEqual(['tap']);
    encoder.disableEvent(900, 'tap');
    flush();
    expect(names(900)).toEqual([]);
  });

  test('of a destroyed node stay until the engine ends them', () => {
    const { encoder, flush, listens, names } = openListened();
    encoder.create(2, 'box').enableEvent(2, 'tap').destroy(2);
    flush();
    expect(names(2)).toEqual(['tap']);
    encoder.disableEvent(2, 'tap');
    flush();
    expect(names(2)).toEqual([]);
    expect(listens.at(-1)).toEqual([2, 'tap', false]);
  });

  test('of the whole view are named by NONE', () => {
    const { encoder, flush, listens } = openListened();
    encoder.enableEvent(NONE, 'wheel').disableEvent(NONE, 'wheel');
    flush();
    expect(listens).toEqual([[NONE, 'wheel', true], [NONE, 'wheel', false]]);
  });
});

describe('a flush the applier refuses', () => {
  const errorOf = (call: () => void): unknown => {
    try {
      call();
    } catch (error) {
      return error;
    }
    return undefined;
  };

  test('names a node nobody created', () => {
    const { encoder, flush } = open();
    encoder.create(1, 'box').insert(1, 77);
    expect(errorOf(flush)).toMatchObject({
      name: 'UiOpProtocolError',
      opcode: Opcode.Insert,
      id: 77,
    });
  });

  test('comes after one that is missing', () => {
    const { encoder, flush } = open();
    encoder.sequence = 1;
    expect(errorOf(flush)).toMatchObject({
      name: 'UiOpSequenceError',
      expected: 0,
      received: 1,
    });
  });
});

test('a view without a scroll container calls no scroll machine', () => {
  const calls = [Machine.prototype, ScrollMachine.prototype].flatMap(
    (prototype) =>
      Object.entries(Object.getOwnPropertyDescriptors(prototype))
        .filter(([name, { value }]) =>
          name !== 'constructor' && typeof value === 'function'
        )
        .map(([name]) => rstest.spyOn(prototype, name as never)),
  );
  expect(calls.length).toBeGreaterThan(0);
  const driver = new ScrollDriver(document, 1, () => {});
  const { encoder, flush } = open({ scroll: driver });
  encoder.create(0, 'box').setRoot(0).setLayout(0, BOX);
  flush();
  driver.dispose();
  const called = calls.filter(({ mock }) => mock.calls.length > 0);
  for (const spy of calls) spy.mockRestore();
  expect(called).toHaveLength(0);
});
