// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// What the background script gets for a query of elements. The Element PAPI is the
// real one, over a host that keeps a small tree and knows selectors of one id, one
// class, one tag or one `react-ref`.

import { beforeEach, describe, expect, it, rstest } from '@rstest/core';
import type { NodeSelection } from '../../ts/builtins/background-calls.ts';
import { createBackgroundQueries } from '../../ts/builtins/background-queries.ts';
import {
  createElementPapi,
  type ElementPapi,
} from '../../ts/builtins/element-papi.ts';
import type { WebCoreWasmNative } from '../../ts/builtins/native.ts';

interface Node {
  tag: string;
  attributes: Map<string, string>;
  children: number[];
}

const MISSING = { code: 2, data: 'node not found' };
const SUCCESS = { code: 0, data: 'success' };

function createTree() {
  const nodes: Node[] = [];
  const create = (tag: string) => {
    nodes.push({ tag, attributes: new Map(), children: [] });
    return nodes.length - 1;
  };
  const parentOf = (id: number) =>
    nodes.findIndex(({ children }) => children.includes(id));
  const matches = (id: number, selector: string) => {
    const { tag, attributes } = nodes[id]!;
    if (selector === '!') throw new Error('\'!\' is not a valid selector');
    if (selector.startsWith('#')) {
      return attributes.get('id') === selector.slice(1);
    }
    if (selector.startsWith('.')) {
      return attributes.get('class') === selector.slice(1);
    }
    const ref = /^\[react-ref="(.*)"\]$/.exec(selector)?.[1];
    return ref === undefined
      ? tag === selector
      : attributes.get('react-ref') === ref;
  };
  const inOrder = (id: number): number[] => [
    id,
    ...nodes[id]!.children.flatMap(inOrder),
  ];
  const animation = {
    play: rstest.fn(),
    pause: rstest.fn(),
    cancel: rstest.fn(),
    finish: rstest.fn(),
  };
  const host = {
    createPage: () => create('page'),
    createElement: create,
    createRawText(text: string) {
      const id = create('raw-text');
      nodes[id]!.attributes.set('text', text);
      return id;
    },
    setAttribute: (id: number, name: string, value: string) =>
      void nodes[id]!.attributes.set(name, value),
    removeAttribute: (id: number, name: string) =>
      void nodes[id]!.attributes.delete(name),
    getAttribute: (id: number, name: string) =>
      nodes[id]!.attributes.get(name) ?? null,
    attributeNames: (id: number) =>
      [...nodes[id]!.attributes.keys()].map((name) => `${name.length}:${name}`)
        .join(''),
    tagName: (id: number) => nodes[id]!.tag,
    insertBefore: (parent: number, child: number) =>
      void nodes[parent]!.children.push(child),
    childElementIds: (id: number) => nodes[id]!.children,
    parentNode: (id: number) => parentOf(id),
    queryElementIds: (
      root: number,
      selector: string,
      firstOnly: number,
      inclusive: number,
    ) => {
      const found = inOrder(root).slice(1 - inclusive)
        .filter((id) => matches(id, selector));
      return firstOnly ? found.slice(0, 1) : found;
    },
    supportsStyleProperty: (name: string) => name === 'width',
    setInlineStyleProperty: rstest.fn(),
    flushElementTree: rstest.fn(),
    callElementMethod: rstest.fn<WebCoreWasmNative['callElementMethod']>(() =>
      0
    ),
    animateElement: rstest.fn<WebCoreWasmNative['animateElement']>(() =>
      animation
    ),
    dispatchCustomEvent: rstest.fn(),
  };
  return { host, animation };
}

let host: ReturnType<typeof createTree>['host'];
let animation: ReturnType<typeof createTree>['animation'];
let papi: ElementPapi;
let queries: ReturnType<typeof createBackgroundQueries>;
let page: object;
let component: object;
let inner: object;
let text: object;

/** The page `0` holds the component `c1`, which holds the view `#inner`, and a text. */
beforeEach(() => {
  ({ host, animation } = createTree());
  const native = host as unknown as WebCoreWasmNative;
  papi = createElementPapi({}, native);
  queries = createBackgroundQueries(native, papi);
  page = papi.__CreatePage('0', 0);
  papi.__SetID(page, 'root');
  component = papi.__CreateComponent(0, 'c1', 0, '', 'Card');
  papi.__SetID(component, 'component');
  papi.__SetClasses(component, 'box');
  papi.__AppendElement(page, component);
  inner = papi.__CreateView(0);
  papi.__SetID(inner, 'inner');
  papi.__SetClasses(inner, 'box');
  papi.__SetDataset(inner, { count: 7 });
  papi.__SetAttribute(inner, 'react-ref', 'ref-1');
  papi.__AppendElement(component, inner);
  text = papi.__CreateText(0);
  papi.__AppendElement(text, papi.__CreateRawText('before'));
  papi.__AppendElement(page, text);
});

function selection(
  identifier: string,
  rest: Partial<NodeSelection> = {},
): NodeSelection {
  return {
    type: 0,
    identifier,
    componentId: '',
    firstOnly: true,
    rootUniqueId: undefined,
    ...rest,
  };
}

/** The ids of what a selection finds, and its status code. */
function found(identifier: string, rest: Partial<NodeSelection> = {}) {
  const { data, status } = queries.getFields(
    selection(identifier, { firstOnly: false, ...rest }),
    ['id'],
  );
  return [
    status.code,
    ...[data ?? []].flat().map((node) => (node as { id: string }).id),
  ];
}

describe('the scope of a query', () => {
  it('is the page with its element, or a component or an element without it', () => {
    const uid = papi.__GetElementUniqueID(component);
    expect(found('#root')).toEqual([0, 'root']);
    expect(found('.box')).toEqual([0, 'component', 'inner']);
    expect(found('.box', { componentId: 'c1' })).toEqual([0, 'inner']);
    expect(found('.box', { rootUniqueId: uid })).toEqual([0, 'inner']);
    expect(found('#root', { componentId: '0' })).toEqual([0]);
    expect(found('.box', { componentId: 'absent' })).toEqual([2]);
    expect(found('.box', { rootUniqueId: 99 })).toEqual([2]);
  });

  it('is what the empty selector finds', () => {
    expect(found('')).toEqual([0, 'root']);
    expect(found('', { componentId: 'c1' })).toEqual([0, 'component']);
  });

  it('does not limit a unique id', () => {
    const uid = String(papi.__GetElementUniqueID(inner));
    expect(found(uid, { type: 2, componentId: 'c1' })).toEqual([0, 'inner']);
    expect(found('99', { type: 2 })).toEqual([2]);
  });

  it('holds the element of a legacy React ref', () => {
    expect(found('ref-1', { type: 1 })).toEqual([0, 'inner']);
  });
});

describe('fields', () => {
  it('answers what web-core does for a selector that finds nothing or is none', () => {
    expect(queries.getFields(selection('#absent'), ['id'])).toEqual({
      data: null,
      status: MISSING,
    });
    expect(
      queries.getFields(selection('#absent', { firstOnly: false }), ['id']),
    ).toEqual({ data: [], status: SUCCESS });
    expect(queries.getFields(selection('!'), ['id'])).toEqual({
      data: null,
      status: { code: 5, data: 'selector not supported' },
    });
  });

  it('reads every field and leaves out an unknown one', () => {
    papi.__SetAttribute(inner, 'name', 'field');
    expect(
      queries.getFields(selection('#inner'), [
        'id',
        'dataset',
        'tag',
        'unique_id',
        'name',
        'class',
        'index',
        'attribute',
        'constructor',
      ]),
    ).toEqual({
      data: {
        id: 'inner',
        dataset: { count: 7 },
        tag: 'view',
        unique_id: papi.__GetElementUniqueID(inner),
        name: 'field',
        class: ['box'],
        index: 0,
        attribute: { 'react-ref': 'ref-1', name: 'field' },
      },
      status: SUCCESS,
    });
  });
});

describe('path', () => {
  it('answers the path of the last match up to the page', () => {
    const node = (tag: string, id: string | undefined, rest = {}) => ({
      tag,
      id,
      class: undefined,
      dataSet: {},
      index: 0,
      ...rest,
    });
    expect(queries.getPathInfo(selection('.box', { firstOnly: false })))
      .toEqual({
        code: 0,
        data: {
          path: [
            node('view', 'inner', { class: 'box', dataSet: { count: 7 } }),
            node('view', 'component', { class: 'box' }),
            node('page', 'root'),
          ],
        },
      });
    expect(queries.getPathInfo(selection('text')).data?.path[0]).toEqual(
      node('text', undefined, { index: 1 }),
    );
  });

  it('answers a code without data for a selector that finds nothing', () => {
    expect(queries.getPathInfo(selection('#absent'))).toEqual({
      code: 2,
      data: undefined,
    });
    expect(queries.getPathInfo(selection('#absent', { firstOnly: false })))
      .toEqual({ code: 1, data: undefined });
  });
});

describe('invoke', () => {
  it('answers what the method answers, also later', async () => {
    const answer = { code: 0, data: { value: 'typed' } };
    host.callElementMethod.mockReturnValueOnce(Promise.resolve(answer));
    await expect(
      queries.invokeUIMethod(selection('#inner'), 'getValue', { a: 1 }),
    ).resolves.toEqual(answer);
    expect(host.callElementMethod).toHaveBeenCalledExactlyOnceWith(
      papi.__GetElementUniqueID(inner),
      'getValue',
      '{"a":1}',
    );
    await expect(
      queries.invokeUIMethod(selection('#absent'), 'getValue', {}),
    ).resolves.toEqual({ code: 2, data: undefined });
  });
});

describe('setNativeProps', () => {
  it('sets a style by a name CSS has, else an attribute, and flushes', () => {
    queries.setNativeProps(selection('.box', { firstOnly: false }), {
      width: '10px',
      title: 'named',
    });
    const ids = [component, inner].map(papi.__GetElementUniqueID);
    expect(host.setInlineStyleProperty.mock.calls).toEqual(
      ids.map((id) => [id, 'width', '10px']),
    );
    expect(papi.__GetAttributeByName(inner, 'title')).toBe('named');
    expect(host.flushElementTree).toHaveBeenCalledTimes(1);
  });

  it('sets the text of a text on its raw text', () => {
    queries.setNativeProps(selection('text'), { text: 'after' });
    expect(papi.__GetAttributeByName(papi.__FirstElement(text), 'text'))
      .toBe('after');
    expect(papi.__GetAttributeByName(text, 'text')).toBeNull();
  });

  it.each([
    { text: 'after', width: '10px' },
    { width: '10px', text: 'after' },
  ])('sets the other props on the selected text: %j', (props) => {
    queries.setNativeProps(selection('text'), props);
    expect(papi.__GetAttributeByName(papi.__FirstElement(text), 'text'))
      .toBe('after');
    expect(host.setInlineStyleProperty.mock.calls).toEqual([
      [papi.__GetElementUniqueID(text), 'width', '10px'],
    ]);
  });
});

describe('the element of lynx.getElementById', () => {
  const animate = (operation: number, id: string, rest = {}) => {
    queries.triggerElementMethod('animate', '#inner', {
      operation,
      id,
      ...rest,
    });
  };

  it('sets each property as a style', () => {
    queries.triggerElementMethod('setProperty', '#inner', {
      width: '10px',
      color: null,
    });
    const uid = papi.__GetElementUniqueID(inner);
    expect(host.setInlineStyleProperty.mock.calls).toEqual([
      [uid, 'width', '10px'],
      [uid, 'color', ''],
    ]);
  });

  it('starts an animation with the timing names of the standard', () => {
    animate(0, 'a', {
      keyframes: [{ opacity: 0 }, { opacity: 1 }],
      timingOptions: {
        duration: 500,
        iterations: Infinity,
        easing: 'ease',
        fill: 'both',
        endDelay: 10,
      },
    });
    animate(0, 'b');
    const standard = {
      duration: 0,
      delay: 0,
      endDelay: 0,
      iterationStart: 0,
      iterations: 1,
      direction: 'normal',
      fill: 'auto',
      easing: 'linear',
    };
    const uid = papi.__GetElementUniqueID(inner);
    expect(host.animateElement.mock.calls).toEqual([
      [uid, [{ opacity: '0' }, { opacity: '1' }], {
        ...standard,
        duration: 500,
        iterations: Infinity,
        easing: 'ease',
        fill: 'both',
        endDelay: 10,
      }],
      [uid, [], standard],
    ]);
  });

  it('files the background\'s animations apart from the main thread\'s', () => {
    papi.__ElementAnimate(inner, [0, 'a', [], {}]);
    animate(1, 'a');
    expect(animation.play).not.toHaveBeenCalled();
    animate(0, 'a');
    animate(0, 'a');
    expect(animation.cancel).not.toHaveBeenCalled();
    animate(1, 'a');
    animate(2, 'a');
    animate(4, 'a');
    animate(3, 'a');
    expect(animation.play).toHaveBeenCalledTimes(1);
    expect(animation.pause).toHaveBeenCalledTimes(1);
    expect(animation.finish).toHaveBeenCalledTimes(1);
    expect(animation.cancel).not.toHaveBeenCalled();
  });
});

describe('components', () => {
  it('selects by the component id of the last match', () => {
    expect(queries.selectComponent('card', '#component', true)).toEqual(['c1']);
    expect(queries.selectComponent('card', '.box', false)).toEqual([undefined]);
    expect(queries.selectComponent('c1', '#absent', true)).toEqual([]);
  });

  it('dispatches an event on the element of a component', () => {
    const detail = { value: 1 };
    const params = { eventOption: { bubbles: true }, eventDetail: detail };
    queries.triggerComponentEvent('change', { componentId: 'c1', ...params });
    queries.triggerComponentEvent('change', { componentId: 'x', ...params });
    expect(host.dispatchCustomEvent).toHaveBeenCalledExactlyOnceWith(
      papi.__GetElementUniqueID(component),
      'change',
      true,
      detail,
    );
  });
});
