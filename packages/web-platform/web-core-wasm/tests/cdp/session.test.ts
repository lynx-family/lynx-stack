// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The `./cdp` entry over a fake card: the session and its errors, the node ids
// across a reset, the tree by depth and pierce, the node at a location, matched
// styles as CDP's objects, edits by range and the box rule. What needs a
// browser is in `web-core-e2e/tests/web-core-wasm/inspector.spec.ts`.

import { beforeEach, describe, expect, it, rstest } from '@rstest/core';

import {
  type CDPNode,
  CDPProtocolError,
  getCDPSession,
  type LynxCDPSession,
  type SourceRange,
} from '../../ts/cdp/index.ts';
import { FakeCard, type FakeNode, fakeView, viewStyle } from './fake-card.ts';

beforeEach(() => {
  rstest.stubGlobal('getComputedStyle', viewStyle);
  rstest.stubGlobal('cancelAnimationFrame', () => undefined);
  rstest.stubGlobal('document', {
    URL: 'https://page.example/',
    baseURI: 'https://page.example/base/',
  });
  return () => {
    rstest.unstubAllGlobals();
  };
});

const quad = (left: number, top: number, right: number, bottom: number) => [
  left,
  top,
  right,
  top,
  right,
  bottom,
  left,
  bottom,
];

function nodes() {
  const text = { tag: 'raw-text', attributes: { text: 'Hello' } };
  const box: FakeNode = {
    tag: 'view',
    attributes: { id: 'box', style: 'color: blue;' },
    children: [{ tag: 'text', children: [text] }],
    // Margin 1, border 2 and padding 3 around a content of 30 by 20.
    box: [
      ...quad(16, 26, 46, 46),
      ...quad(13, 23, 49, 49),
      ...quad(11, 21, 51, 51),
      ...quad(10, 20, 52, 52),
      40,
      30,
    ],
    drawn: { left: 60, top: 60, right: 100.4, bottom: 90 },
    matched: [
      ...['1', 'color', 'blue', '0'],
      ...['user-agent', '', '', '1', 'view', '1', '1', 'display', 'flex', '0'],
      ...['author', '', '', '2', '.none', '0', '#box', '1'],
      ...['1', 'width', '10rpx', '1'],
      ...['author', '0', '0', '1', 'view', '1', '0'],
      ...['author', '7', '0', '1', 'view', '1', '0'],
    ],
  };
  const inside: FakeNode = { tag: 'input', children: [{ text: 'typed' }] };
  const field: FakeNode = { tag: 'x-input', shadow: [inside] };
  return {
    text,
    box,
    inside,
    field,
    page: { tag: 'page', children: [box, field] },
  };
}

function open(shown = nodes()) {
  const card = new FakeCard(shown.page);
  const view = fakeView(card);
  return { ...shown, card, view, session: getCDPSession(view) };
}

async function tree(session: LynxCDPSession, pierce = false): Promise<CDPNode> {
  return (await session.send('DOM.getDocument', { depth: -1, pierce })).root;
}

function find(node: CDPNode, name: string): CDPNode {
  const search = (at: CDPNode): CDPNode | undefined =>
    at.localName === name
      ? at
      : [...(at.children ?? []), ...(at.shadowRoots ?? [])]
        .map(search).find((found) => found !== undefined);
  return search(node)!;
}

const idOf = async (session: LynxCDPSession, name: string) =>
  find(await tree(session, true), name).nodeId;

const rejects = (answer: Promise<unknown>, code: number, message = '') =>
  expect(answer).rejects.toMatchObject({
    name: 'CDPProtocolError',
    code,
    message: expect.stringContaining(message) as string,
  });

/** Lets the calls that nobody waits for reach the card. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 10));

const columns = (startColumn: number, endColumn: number): SourceRange => ({
  startLine: 0,
  startColumn,
  endLine: 0,
  endColumn,
});

describe('the session', () => {
  it('is one per view until it is disposed', async () => {
    const { view, session } = open();
    expect(getCDPSession(view)).toBe(session);
    session.dispose();
    session.dispose();
    expect(session.isDisposed).toBe(true);
    expect(view.inspector).toBeUndefined();
    await rejects(session.send('DOM.enable'), -32000, 'Session disposed');
    expect(getCDPSession(view)).not.toBe(session);
  });

  it('leaves the hook of a later session on the view', () => {
    const { view, session } = open();
    const hook = { reset: () => undefined };
    view.inspector = hook;
    session.dispose();
    expect(view.inspector).toBe(hook);
  });

  it('refuses unknown methods, the names of an object among them', async () => {
    const { session } = open();
    for (const method of ['Runtime.evaluate', 'constructor', '__proto__']) {
      await rejects(session.send(method), -32601, `'${method}' wasn't found`);
    }
  });

  it('refuses invalid parameters', async () => {
    const { session } = open();
    const nodeId = await idOf(session, 'view');
    const calls: [string, Record<string, unknown>?][] = [
      ['DOM.getDocument', { depth: 'all' }],
      ['DOM.getNodeForLocation'],
      ['DOM.getNodeForLocation', { x: 1, y: Number.NaN }],
      ['CSS.setStyleSheetText', { styleSheetId: 'a' }],
      ['CSS.setStyleTexts'],
      ['CSS.setStyleTexts', { edits: [null] }],
      ['CSS.setStyleTexts', { edits: [{ styleSheetId: 'a' }] }],
      ['CSS.setStyleTexts', {
        edits: [{ styleSheetId: `inline:${String(nodeId)}`, text: '' }],
      }],
      ['Overlay.highlightNode', { nodeId }],
      ['Page.captureScreenshot', { format: 'gif' }],
      ['Page.captureScreenshot', { clip: { x: 0 } }],
    ];
    for (const [method, params] of calls) {
      await rejects(session.send(method, params), -32602);
    }
  });

  it('answers the methods that change nothing here', async () => {
    const { session } = open();
    for (
      const method of [
        'CSS.enable',
        'CSS.disable',
        'Overlay.enable',
        'Overlay.disable',
        'Overlay.hideHighlight',
        'Page.enable',
        'Page.disable',
      ]
    ) expect(await session.send(method)).toEqual({});
  });
});

describe('node ids', () => {
  it('count on across a load and refuse those from before', async () => {
    const { view, session } = open();
    const events: unknown[] = [];
    const off = session.on('DOM.documentUpdated', (params) => {
      events.push(params);
    });
    const before = await idOf(session, 'x-input');
    view.show(new FakeCard(nodes().page));
    expect(events).toEqual([]);

    expect(await session.send('DOM.enable')).toEqual({});
    view.show(new FakeCard(nodes().page));
    expect(events).toEqual([{}]);
    await rejects(
      session.send('DOM.getBoxModel', { nodeId: before }),
      -32000,
      'Could not find node with given id',
    );
    expect((await tree(session)).nodeId).toBeGreaterThan(before);

    off();
    view.show(new FakeCard(nodes().page));
    expect(events).toHaveLength(1);
  });

  it('are dropped without an event when the card is gone or the domain is disabled', async () => {
    const { view, session } = open();
    const events: unknown[] = [];
    session.on('DOM.documentUpdated', (params) => {
      events.push(params);
    });
    await session.send('DOM.enable');
    const first = await idOf(session, 'view');
    await session.send('DOM.disable');
    await rejects(session.send('DOM.getBoxModel', { nodeId: first }), -32000);
    const second = await idOf(session, 'view');
    view.show(undefined);
    await rejects(session.send('DOM.getBoxModel', { nodeId: second }), -32000);
    expect(await tree(session)).toMatchObject({
      childNodeCount: 0,
      children: [],
    });
    view.show(new FakeCard(nodes().page));
    expect(events).toEqual([]);
  });

  it('name an element where one is asked for', async () => {
    const { card, field, session } = open();
    const root = await tree(session, true);
    const view = find(root, 'view');
    const typed = find(root, 'input').children![0]!;
    const refused = (params: object, message: string) =>
      rejects(session.send('DOM.getBoxModel', params), -32000, message);
    await refused(root, 'Node is not an Element');
    await refused(typed, 'Node is not an Element');
    await refused({}, 'Could not find node');
    await refused({ nodeId: view.nodeId, backendNodeId: 1 }, 'Could not find');
    await refused({ backendNodeId: 9999 }, 'Could not find node');
    card.drop(field);
    await refused(find(root, 'x-input'), 'Could not find node');
  });
});

describe('DOM.getDocument', () => {
  it('answers the document and as deep as asked', async () => {
    const { session } = open();
    const { root } = await session.send('DOM.getDocument');
    expect(root).toEqual({
      nodeId: 1,
      backendNodeId: 1,
      nodeType: 9,
      nodeName: '#document',
      localName: '',
      nodeValue: '',
      childNodeCount: 1,
      children: [{
        nodeId: 2,
        backendNodeId: 2,
        parentId: 1,
        nodeType: 1,
        nodeName: 'page',
        localName: 'page',
        nodeValue: '',
        childNodeCount: 2,
        attributes: [],
      }],
      documentURL: 'https://cards.example/card.web.bundle',
      baseURL: 'https://page.example/base/',
      xmlVersion: '',
    });
    const none = await session.send('DOM.getDocument', { depth: 0 });
    expect(none.root.childNodeCount).toBe(1);
    expect(none.root.children).toBeUndefined();
    const two = await session.send('DOM.getDocument', { depth: 2 });
    expect(find(two.root, 'view')).toMatchObject({
      attributes: ['id', 'box', 'style', 'color: blue;'],
      childNodeCount: 1,
    });
    expect(find(two.root, 'view').children).toBeUndefined();
    expect(find(await tree(session), 'raw-text')).toMatchObject({
      attributes: ['text', 'Hello'],
      childNodeCount: 0,
      children: [],
    });
  });

  it('has the shadow tree of a host only when it pierces', async () => {
    const { session } = open();
    expect(find(await tree(session), 'x-input')).not.toHaveProperty(
      'shadowRoots',
    );
    const host = find(await tree(session, true), 'x-input');
    expect(host.childNodeCount).toBe(0);
    expect(host.shadowRoots).toMatchObject([{
      parentId: host.nodeId,
      nodeType: 11,
      nodeName: '#document-fragment',
      shadowRootType: 'user-agent',
      children: [{
        localName: 'input',
        children: [{ nodeType: 3, nodeName: '#text', nodeValue: 'typed' }],
      }],
    }]);
  });
});

it('every read is one call, whatever is under the node', async () => {
  const { box, card, view, session } = open();
  const nodeId = await idOf(session, 'view');
  view.hits = [box, box];
  card.asked.length = 0;
  await session.send('DOM.getDocument', { depth: -1, pierce: true });
  await session.send('DOM.getNodeForLocation', { x: 0, y: 0 });
  await session.send('DOM.getBoxModel', { nodeId });
  await session.send('CSS.getComputedStyleForNode', { nodeId });
  await session.send('CSS.getMatchedStylesForNode', { nodeId });
  expect(card.asked).toEqual([
    'tree',
    'locate',
    'box',
    'computedStyle',
    'styles',
  ]);
});

describe('DOM.getNodeForLocation', () => {
  it('asks the page by the content box and answers the engine\'s node', async () => {
    const { box, view, session } = open();
    view.hits = [{}, box, {}];
    const { nodeId, backendNodeId, frameId } = await session.send(
      'DOM.getNodeForLocation',
      { x: 5, y: 7 },
    );
    expect(view.points).toEqual([[55, 47]]);
    expect(nodeId).toBe(await idOf(session, 'view'));
    expect(backendNodeId).toBe(nodeId);
    expect(frameId).toMatch(/^lynx-frame-\d+$/);
  });

  it('answers the host for what is in its shadow tree, unless asked', async () => {
    const { inside, view, session } = open();
    view.hits = [inside];
    const at = { x: 0, y: 0 };
    const plain = await session.send('DOM.getNodeForLocation', at);
    expect(plain.nodeId).toBe(await idOf(session, 'x-input'));
    const flagged = await session.send('DOM.getNodeForLocation', {
      ...at,
      includeUserAgentShadowDOM: true,
    });
    expect(flagged.nodeId).toBe(await idOf(session, 'input'));
  });

  it('fails where nothing of the card is', async () => {
    const { view, session } = open();
    const at = { x: 0, y: 0 };
    view.hits = [{}];
    const message = 'Could not find node at given location';
    await rejects(session.send('DOM.getNodeForLocation', at), -32000, message);
    view.show(undefined);
    await rejects(session.send('DOM.getNodeForLocation', at), -32000, message);
  });
});

describe('DOM.getBoxModel', () => {
  const model = async (session: LynxCDPSession) =>
    (await session.send('DOM.getBoxModel', {
      nodeId: await idOf(session, 'view'),
    })).model;

  it('puts the engine\'s edges around the drawn rectangle', async () => {
    const { session } = open();
    expect(await model(session)).toEqual({
      border: quad(10, 20, 100.4 - 50, 50),
      padding: quad(12, 22, 100.4 - 50 - 2, 48),
      content: quad(15, 25, 100.4 - 50 - 5, 45),
      margin: quad(9, 19, 100.4 - 50 + 1, 51),
      width: 40,
      height: 30,
    });
  });

  it('has an empty inside for a box drawn smaller than its edges', async () => {
    const shown = nodes();
    shown.box.drawn = { left: 50, top: 40, right: 54, bottom: 44 };
    const { border, padding, content } = await model(open(shown).session);
    expect(border).toEqual(quad(0, 0, 4, 4));
    expect(padding).toEqual(quad(2, 2, 2, 2));
    expect(content).toEqual(quad(5, 5, 5, 5));
  });

  it('is the engine\'s for a node that is not drawn', async () => {
    const shown = nodes();
    delete shown.box.drawn;
    expect(await model(open(shown).session)).toEqual({
      content: quad(16, 26, 46, 46),
      padding: quad(13, 23, 49, 49),
      border: quad(11, 21, 51, 51),
      margin: quad(10, 20, 52, 52),
      width: 40,
      height: 30,
    });
  });

  it('fails for a node without a box', async () => {
    const { session } = open();
    await rejects(
      session.send('DOM.getBoxModel', { nodeId: await idOf(session, 'text') }),
      -32000,
      'Could not compute box model.',
    );
  });
});

describe('the CSS domain', () => {
  it('answers every computed property', async () => {
    const { session } = open();
    const nodeId = await idOf(session, 'view');
    expect(await session.send('CSS.getComputedStyleForNode', { nodeId }))
      .toEqual({
        computedStyle: [
          { name: 'color', value: 'red' },
          { name: '--a:b', value: '1:2' },
        ],
      });
  });

  it('answers the inline style and the rules with their origins', async () => {
    const { session } = open();
    const { styleSheetId } = await session.send('CSS.createStyleSheet');
    const nodeId = await idOf(session, 'view');
    const { inlineStyle, matchedCSSRules } = await session.send(
      'CSS.getMatchedStylesForNode',
      { nodeId },
    );
    expect(inlineStyle).toEqual({
      styleSheetId: `inline:${String(nodeId)}`,
      cssProperties: [
        {
          name: 'color',
          value: 'blue',
          important: false,
          text: 'color: blue;',
        },
      ],
      shorthandEntries: [],
      cssText: 'color: blue;',
    });
    expect(matchedCSSRules!.map(({ rule }) => [rule.origin, rule.styleSheetId]))
      .toEqual([
        ['user-agent', undefined],
        ['regular', undefined],
        ['inspector', styleSheetId],
        ['regular', undefined],
      ]);
    expect(matchedCSSRules![1]).toEqual({
      rule: {
        origin: 'regular',
        selectorList: {
          selectors: [{ text: '.none' }, { text: '#box' }],
          text: '.none, #box',
        },
        style: {
          cssProperties: [{
            name: 'width',
            value: '10rpx',
            important: true,
            text: 'width: 10rpx !important;',
          }],
          shorthandEntries: [],
          cssText: 'width: 10rpx !important;',
        },
      },
      matchingSelectors: [1],
    });
  });

  it('has no declarations for what the engine does not style', async () => {
    const { session } = open();
    const nodeId = await idOf(session, 'text');
    expect(await session.send('CSS.getMatchedStylesForNode', { nodeId }))
      .toMatchObject({
        inlineStyle: { cssProperties: [], cssText: '' },
        matchedCSSRules: [],
      });
  });

  it('edits the inline style and its own sheets by range, one after another', async () => {
    const { card, session } = open();
    const { styleSheetId } = await session.send('CSS.createStyleSheet');
    expect(styleSheetId).toMatch(/^inspector-stylesheet-\d+$/);
    const text = '.a { width: 1px }\n.b { height: 2px }';
    expect(await session.send('CSS.setStyleSheetText', { styleSheetId, text }))
      .toEqual({});
    const inline = `inline:${String(await idOf(session, 'view'))}`;
    const { styles } = await session.send('CSS.setStyleTexts', {
      edits: [
        { styleSheetId: inline, range: columns(7, 11), text: 'red' },
        { styleSheetId: inline, range: columns(11, 11), text: ' top: 1rpx' },
        {
          styleSheetId,
          range: { startLine: 1, startColumn: 4, endLine: 1, endColumn: 17 },
          text: ' height: 3rpx ',
        },
        { styleSheetId, range: columns(0, 0), text: '.c {}' },
      ],
    });
    expect(card.edits).toEqual([
      ['create', ''],
      ['replace', 0, text],
      ['style', 'view', 'color: red;'],
      ['style', 'view', 'color: red; top: 1rpx'],
      ['replace', 0, '.a { width: 1px }\n.b { height: 3rpx }'],
      ['replace', 0, '.c {}.a { width: 1px }\n.b { height: 3rpx }'],
    ]);
    expect(styles.map(({ cssText }) => cssText)).toEqual([
      'color: red;',
      'color: red; top: 1rpx',
      'height: 3rpx;',
      '',
    ]);
  });

  it('answers the declarations of the edited rule of its own sheet', async () => {
    const { session } = open();
    const { styleSheetId } = await session.send('CSS.createStyleSheet');
    const edit = async (range: SourceRange, text: string) => {
      const { styles } = await session.send('CSS.setStyleTexts', {
        edits: [{ styleSheetId, range, text }],
      });
      return styles[0];
    };
    const style = (...declarations: [name: string, value: string][]) => {
      const cssProperties = declarations.map(([name, value]) => ({
        name,
        value,
        important: false,
        text: `${name}: ${value};`,
      }));
      return {
        styleSheetId,
        cssProperties,
        shorthandEntries: [],
        cssText: cssProperties.map(({ text }) => text).join(' '),
      };
    };
    // Outside every rule the first is answered, and none in a sheet without one.
    expect(await edit(columns(0, 0), 'x')).toEqual(style());
    expect(await edit(columns(0, 1), '.a { width: 1px } .b {}')).toEqual(
      style(['width', '1px']),
    );
    expect(await edit(columns(22, 22), 'top: 1rpx; left: 2px')).toEqual(
      style(['top', '1rpx'], ['left', '2px']),
    );
  });

  it('removes the attribute of an inline style whose text becomes blank', async () => {
    const { session } = open();
    const nodeId = await idOf(session, 'view');
    const { styles } = await session.send('CSS.setStyleTexts', {
      edits: [{
        styleSheetId: `inline:${String(nodeId)}`,
        range: columns(0, 12),
        text: ' ',
      }],
    });
    expect(styles[0]).toMatchObject({ cssText: '' });
    expect(find(await tree(session), 'view').attributes).toEqual(['id', 'box']);
  });

  it('applies none of the edits when one is refused', async () => {
    const { card, session } = open();
    const { styleSheetId } = await session.send('CSS.createStyleSheet');
    const inline = `inline:${String(await idOf(session, 'view'))}`;
    const good = { styleSheetId: inline, range: columns(0, 0), text: 'x' };
    const refused = (edit: object, code: number, message: string) =>
      rejects(
        session.send('CSS.setStyleTexts', {
          edits: [good, { ...good, ...edit }],
        }),
        code,
        message,
      );
    // The first edit makes the text one longer.
    await refused({ range: columns(0, 14) }, -32602, 'out of bounds');
    await refused({ range: columns(3, 2) }, -32602, 'start exceeds end');
    await refused({ range: columns(-1, 2) }, -32602, 'out of bounds');
    await refused(
      { styleSheetId, range: { ...columns(0, 0), endLine: 1 } },
      -32602,
      'out of bounds',
    );
    await refused({ styleSheetId: 'none' }, -32000, 'No style sheet');
    await refused({ styleSheetId: 'inline:999' }, -32000, 'Could not find');
    expect(card.edits).toEqual([['create', '']]);
  });

  it('removes its sheets when it is disposed, and forgets those of a card that is gone', async () => {
    const { card, view, session } = open();
    const { styleSheetId } = await session.send('CSS.createStyleSheet');
    const next = new FakeCard(nodes().page);
    view.show(next);
    await rejects(
      session.send('CSS.setStyleSheetText', { styleSheetId, text: '' }),
      -32000,
      'No style sheet with given id found',
    );
    const other = await session.send('CSS.createStyleSheet');
    expect(other.styleSheetId).not.toBe(styleSheetId);
    session.dispose();
    await settled();
    expect(card.edits).toEqual([['create', '']]);
    expect(next.edits).toEqual([['create', ''], ['remove', 0]]);
  });

  it('asks the engine once for an edit with its answer, however many the edits', async () => {
    const { card, session } = open();
    const { styleSheetId } = await session.send('CSS.createStyleSheet');
    const inline = `inline:${String(await idOf(session, 'view'))}`;
    card.asked.length = 0;
    await session.send('CSS.setStyleTexts', {
      edits: [
        { styleSheetId: inline, range: columns(0, 0), text: 'top: 0;' },
        { styleSheetId, range: columns(0, 0), text: '.a {}' },
        { styleSheetId: inline, range: columns(0, 0), text: 'left: 0;' },
      ],
    });
    expect(card.asked).toEqual(['editStyles']);
  });

  it('makes the edits in the order they are sent, answered or not', async () => {
    const { session } = open();
    const styleSheetId = `inline:${String(await idOf(session, 'view'))}`;
    const insert = (text: string) =>
      session.send('CSS.setStyleTexts', {
        edits: [{ styleSheetId, range: columns(0, 0), text }],
      });
    const [, second] = await Promise.all([
      insert('top: 0;'),
      insert('left: 0;'),
    ]);
    expect(second.styles[0]?.cssText).toBe('left: 0;top: 0;color: blue;');
  });

  it('leaves no sheet when it is disposed before one is answered', async () => {
    const { card, session } = open();
    const created = session.send('CSS.createStyleSheet');
    session.dispose();
    await created;
    await settled();
    expect(card.edits).toEqual([['create', ''], ['remove', 0]]);
  });

  it('refuses an edit while no card is shown', async () => {
    const session = getCDPSession(fakeView());
    await rejects(session.send('CSS.createStyleSheet'), -32000, 'No card');
    const edits = [{
      styleSheetId: 'inline:1',
      range: columns(0, 0),
      text: '',
    }];
    await rejects(session.send('CSS.setStyleTexts', { edits }), -32000);
  });
});

it('the error is the protocol\'s', () => {
  expect(new CDPProtocolError('no')).toMatchObject({
    name: 'CDPProtocolError',
    message: 'no',
    code: -32000,
  });
});
