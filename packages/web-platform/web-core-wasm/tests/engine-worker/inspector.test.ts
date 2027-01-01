// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// An inspector's requests to a card (`ts/shared/inspector-calls.ts`), as the page
// makes them: the nodes of the card's document, the box model, the style sheets of
// the inspector and an edit of an inline style, each seen in what the card
// flushes. The wire of the requests is what is tested here; the CDP answers made
// of them are `web-core-e2e/tests/web-core-wasm/inspector.spec.ts`.

import { expect, test } from '@rstest/core';

import { readMatchedStyles } from '../../ts/shared/matched-styles.ts';
import {
  eventually,
  scriptCard,
  startProgram,
} from '../support/engine-worker.ts';

test('an inspector reads the nodes and the styles of a card, and edits them', async () => {
  const program = await startProgram();
  const card = await program.show(scriptCard(`
globalThis.renderPage = () => {
  const box = __CreateView(0)
  __SetID(box, 'box')
  __SetClasses(box, 'box')
  __SetInlineStyles(box, 'position: absolute; width: 40px; height: 30px')
  const page = __CreatePage('0', 0)
  __AppendElement(page, box)
  __AppendElement(page, __CreateElement('x-input', 0))
}`));
  const engine = await program.engineOf(card);
  const page = engine.createPage();
  const [box, field] = Array.from(engine.childNodeIds(page)).slice(-2) as [
    number,
    number,
  ];

  const root = engine.shadowRoot(field)!;
  const texts: string[] = [];
  const walk = (node: number): void => {
    if (engine.nodeType(node) === 3) texts.push(typeof engine.nodeText(node));
    for (const child of Array.from(engine.childNodeIds(node))) walk(child);
  };
  walk(root);
  expect(texts.length).toBeGreaterThan(0);
  expect({
    wire: engine.nodeOf(engine.wireId(box)!) === box,
    none: engine.nodeOf(4294967294),
    types: [engine.parentNode(page)!, page, root].map((node) =>
      engine.nodeType(node)
    ),
    host: engine.shadowHost(root) === field,
    plain: [engine.shadowRoot(box), engine.nodeText(box)],
    texts: new Set(texts),
  }).toEqual({
    wire: true,
    none: undefined,
    types: [9, 1, 11],
    host: true,
    plain: [undefined, undefined],
    texts: new Set(['string']),
  });

  const model = engine.boxModel(box)!;
  expect([model.length, ...model.slice(-2)]).toEqual([34, 40, 30]);
  const gone = engine.createElement('view');
  engine.dropElement(gone);
  expect(() => engine.nodeType(gone))
    .toThrow('Engine.nodeType received a stale node id');
  expect(() => {
    engine.removeInspectorSheet(7);
  }).toThrow('no inspector sheet has the number 7');

  let asked = 0;
  /** One of `InspectorCalls`, as the page makes it; it must not be refused. */
  const request = async (
    call: string,
    ...args: unknown[]
  ): Promise<unknown> => {
    const id = asked += 1;
    card.post(
      {
        type: 'request',
        id,
        call: 'inspect',
        args: [call, args],
      } as Parameters<typeof card.post>[0],
    );
    const answer = () =>
      card.received.find((message) =>
        message.type === 'answer' && message.id === id
      ) as { failed: boolean; value: { value: unknown } } | undefined;
    await eventually(answer).toBeDefined();
    const { failed, value } = answer()!;
    expect([failed, 'refused' in value], call).toEqual([false, false]);
    return value.value;
  };
  const drawn = (): unknown[] => [
    card.sizeOf('box')?.[0],
    card.ops.findLast((op) => /^(?:set|remove)-style \d+ "opacity"/.test(op))
      ?.replace(/^(\S+) \d+ /, '$1 '),
  ];

  const sheet = await request('createSheet') as number;
  await request(
    'setSheetText',
    sheet,
    '.other {} .box { opacity: 0.5; width: 60px !important }',
  );
  await eventually(drawn).toEqual([60, 'set-style "opacity" "0.5"']);
  const { inline, rules } = readMatchedStyles(engine.matchedStyles(box)!);
  expect(inline.map(({ name, value }) => `${name}: ${value}`))
    .toEqual(['position: absolute', 'width: 40px', 'height: 30px']);
  expect(rules.at(-1)).toEqual({
    origin: 'author',
    sheet: { number: sheet, index: 1 },
    selectors: [{ text: '.box', matches: true }],
    declarations: [
      { name: 'opacity', value: '0.5', important: false },
      { name: 'width', value: '60px', important: true },
    ],
  });
  expect([rules[0]?.origin, rules[0]?.sheet]).toEqual([
    'user-agent',
    undefined,
  ]);

  await request('setSheetText', sheet, '.box { opacity: 0.25 }');
  await eventually(drawn).toEqual([40, 'set-style "opacity" "0.25"']);
  const text = 'position: absolute;  width: 50px !important';
  await request('editStyles', [{
    target: { node: box },
    range: {
      startLine: 0,
      startColumn: 0,
      endLine: 0,
      endColumn: engine.getAttribute(box, 'style')!.length,
    },
    text,
  }]);
  await eventually(drawn).toEqual([50, 'set-style "opacity" "0.25"']);
  expect(engine.getAttribute(box, 'style')).toBe(text);
  await request('removeSheets', [sheet]);
  await eventually(drawn).toEqual([50, 'remove-style "opacity"']);
  expect(card.errors).toEqual([]);
  await program.end();
});
