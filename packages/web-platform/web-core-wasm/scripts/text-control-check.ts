// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// A Lynx text field's control (`ts/text-control.ts`) in a real Chrome, typed
// into through the DevTools protocol. The script plays the engine: it reads
// the reports and gives the answers the contract of `docs/text-field.md`
// has, in the orders a round trip can produce.
//
//   pnpm turbo build --filter @lynx-js/web-core-wasm
//   pnpm --filter @lynx-js/web-core-wasm check:text-control [--chrome <path>]
//
// It asserts what a report holds for a key, a deletion, a text of several
// characters, Enter in both controls, a composition and a moved selection;
// which answers apply (a correction of the last report, not of an older one
// nor during a composition; a script's write always); that a report made
// before a script's write is known by its version; focus from a press in the
// padding and from the engine, and that neither is reported twice; that no
// edit event leaves the control and the key events do; a read-only, a
// disabled and a limited control; and that the text and the placeholder have
// the stated properties under the view's sheet and the browser's own.
//
// Of the filters the control applies itself: what is left of a key, of a text
// of several characters, of a drop, of Enter and of a composition, what is
// reported of it, and what undo and redo give after it.
//
// The last part has the engine, in its Worker, with a card that keeps it busy, so
// that an answer takes many frames. A field's value is read at every animation
// frame while it is typed into: no refused character is in one of them, unless
// the filter is one the page leaves to the engine, whose correction then comes.
//
// The clipboard is not used, because a headless Chrome may share the
// machine's: a paste is `Input.insertText`, one edit of several characters, or
// an event a script made, which reaches the control's handler and inserts
// nothing by itself.

import { existsSync } from 'node:fs';
import path from 'node:path';

import {
  check,
  dist,
  evaluate,
  lynxViewTag,
  runCheckPage,
  same,
  session,
  waitFor,
} from './chrome-check.ts';
import { ENGINE_TAP, inEngine, tapEngineWorkers } from './engine-tap.ts';

const CARD = path.resolve(
  dist,
  '../../web-core-wasm-fixtures/dist/web-core-wasm-page/web-core-wasm-page.web-web-core-wasm-page.bundle',
);
if (!existsSync(CARD)) {
  throw new Error(
    'the card is missing: run `pnpm turbo build --filter @lynx-js/web-core-wasm-fixtures` first',
  );
}

const page = `<!doctype html>
<html><head><meta charset="utf-8"><style>body { margin: 0; color: lime; font: italic 700 30px monospace; letter-spacing: 9px }</style></head>
<body><div id="host"></div><button id="other" style="position: absolute; top: 400px">other</button>
<script type="module">${ENGINE_TAP}
import { engineLayoutSheet } from '/dist/engine-layout.js'
import { TextControl } from '/dist/text-control.js'
const shadow = document.getElementById('host').attachShadow({ mode: 'open' })
shadow.adoptedStyleSheets = [engineLayoutSheet()]
window.leaked = []
for (const name of ['beforeinput', 'input', 'change', 'compositionstart', 'compositionupdate', 'compositionend', 'select', 'selectionchange', 'keydown'])
  shadow.addEventListener(name, (event) => window.leaked.push(event.type))
window.add = (multiline, top) => {
  const reports = []
  const control = new TextControl(document.createElement(multiline ? 'textarea' : 'input'), (report) => reports.push(report))
  const stated = {
    color: 'rgb(1, 2, 3)', 'font-family': 'Arial', 'font-size': '14px', 'font-weight': '400', 'font-style': 'normal', 'font-stretch': '100%',
    'line-height': '20px', 'letter-spacing': '1px', 'text-align': 'left', direction: 'ltr',
    '--l-placeholder-color': 'rgb(4, 5, 6)', '--l-placeholder-font-family': 'Courier', '--l-placeholder-font-size': '11px', '--l-placeholder-font-weight': '500',
  }
  for (const [name, value] of Object.entries(stated)) control.element.style.setProperty(name, value)
  // What the engine forwards of the editing host, and must not win.
  Object.assign(control.element.style, { overflowX: 'clip', overflowY: 'clip', userSelect: 'none', webkitUserSelect: 'none', borderColor: 'red' })
  Object.assign(control.element.style, { position: 'absolute', left: '0px', top: top + 'px', width: '300px', height: '80px', padding: '20px' })
  shadow.append(control.element)
  return { control, element: control.element, reports }
}
window.shadow = shadow
window.one = window.add(false, 0)
window.many = window.add(true, 100)
window.openCard = async () => {
  await import('/dist/client/index.js')
  const view = document.createElement('${lynxViewTag}')
  view.id = 'view'
  view.style.cssText = 'display: block; position: absolute; top: 420px; width: 300px; height: 100px'
  view.addEventListener('load', () => { window.loaded = true })
  view.url = '/card.web.bundle'
  document.body.append(view)
}
window.take = (field) => field.reports.splice(0)
window.ready = true
</script></body></html>`;

interface Report {
  type: string;
  version?: number;
  seq?: number;
  value?: string;
  start?: number;
  end?: number;
  lineBreak?: boolean;
  composing?: boolean;
}

type Field = 'one' | 'many';

async function key(name: string, code: number, text?: string): Promise<void> {
  const base = { key: name, code: name, windowsVirtualKeyCode: code };
  await session.send('Input.dispatchKeyEvent', {
    ...base,
    type: text === undefined ? 'rawKeyDown' : 'keyDown',
    ...(text === undefined ? {} : { text }),
  });
  await session.send('Input.dispatchKeyEvent', { ...base, type: 'keyUp' });
}

const type = (character: string): Promise<void> =>
  key(character, character.toUpperCase().charCodeAt(0), character);
const enter = (): Promise<void> => key('Enter', 13, '\r');
const insert = (text: string): Promise<unknown> =>
  session.send('Input.insertText', { text });
const compose = (text: string): Promise<unknown> =>
  session.send('Input.imeSetComposition', {
    text,
    selectionStart: text.length,
    selectionEnd: text.length,
  });

async function press(x: number, y: number): Promise<void> {
  const base = { x, y, button: 'left', clickCount: 1 };
  await session.send('Input.dispatchMouseEvent', {
    ...base,
    type: 'mousePressed',
  });
  await session.send('Input.dispatchMouseEvent', {
    ...base,
    type: 'mouseReleased',
  });
}

const settle = (): Promise<unknown> =>
  evaluate(
    `new Promise((done) => requestAnimationFrame(() => setTimeout(done)))`,
  );

async function take(field: Field): Promise<Report[]> {
  await settle();
  return evaluate<Report[]>(`take(${field})`);
}

async function edits(field: Field): Promise<Report[]> {
  return (await take(field)).filter((report) => report.type === 'edit');
}

const state = (field: Field): Promise<[string, number, number]> =>
  evaluate(
    `[${field}.element.value, ${field}.element.selectionStart, ${field}.element.selectionEnd]`,
  );

/** The engine's next script write to `field`: every one of these is a new version. */
async function write(field: Field, value: string): Promise<void> {
  const length = value.length;
  await evaluate(`{ window.versions ??= { one: 0, many: 0 }
    ${field}.control.setValue(${JSON.stringify(value)}, ${String(length)}, ${
    String(length)
  }, { version: versions.${field} += 1, seen: 0 }) }`);
  await take(field);
}

async function runFocus(): Promise<void> {
  await press(5, 5);
  same(
    (await take('one')).map(({ type }) => type),
    ['focus'],
    'a press in the padding focuses the field',
  );
  check(
    await evaluate<boolean>(`shadow.activeElement === one.element`),
    'the control has the focus',
  );
  await evaluate(`one.control.setFocused(false)`);
  same(
    (await take('one')).map(({ type }) => type),
    [],
    'the engine takes the focus away and is not told',
  );
  check(
    await evaluate<boolean>(`shadow.activeElement === null`),
    'the control has lost the focus',
  );
  await evaluate(`one.control.setFocused(true)`);
  await evaluate(`one.control.setFocused(true)`);
  same(
    (await take('one')).map(({ type }) => type),
    [],
    'nor of a focus it asked for',
  );
  check(
    await evaluate<boolean>(`shadow.activeElement === one.element`),
    'the engine focuses the control',
  );
  await evaluate(
    `{ one.element.style.display = 'none'; many.control.setFocused(true); one.control.setFocused(true); one.element.style.display = ''; many.control.setFocused(false) }`,
  );
  same(
    (await take('one')).map(({ type }) => type),
    ['blur'],
    'a focus the browser refuses is a blur',
  );
  await evaluate(`one.control.setFocused(true)`);
}

async function runTyping(): Promise<void> {
  await evaluate(`window.leaked = []`);
  await type('a');
  const [first, ...more] = await take('one');
  const { seq, ...rest } = first ?? {};
  same(rest, {
    type: 'edit',
    version: 0,
    value: 'a',
    start: 1,
    end: 1,
    lineBreak: false,
    composing: false,
  }, 'one key');
  same(more, [], 'one key is one report');
  await insert('bcd');
  const pasted = (await take('one'))[0];
  same(
    [pasted?.value, pasted?.start, pasted?.seq],
    ['abcd', 4, (seq ?? 0) + 1],
    'several characters at once',
  );
  await key('Backspace', 8);
  same((await take('one')).map(({ value, start }) => [value, start]), [[
    'abc',
    3,
  ]], 'a deletion');
  await key('ArrowLeft', 37);
  same((await take('one')).map(({ type, start, end }) => [type, start, end]), [[
    'select',
    2,
    2,
  ]], 'a moved caret');
  await enter();
  same((await take('one')).map(({ value, lineBreak }) => [value, lineBreak]), [[
    'abc',
    true,
  ]], 'Enter in an input is one report and no text');
  same(
    await evaluate<string[]>(`[...new Set(leaked)]`),
    ['keydown'],
    'only the key events leave the control',
  );

  await press(5, 105);
  same(
    (await take('one')).map(({ type }) => type),
    ['blur'],
    'the other field takes the focus',
  );
  await take('many');
  await type('x');
  await enter();
  same((await take('many')).map(({ value, lineBreak }) => [value, lineBreak]), [
    ['x', false],
    ['x\n', true],
  ], 'Enter in a textarea');
}

async function runAnswers(): Promise<void> {
  await evaluate(`one.control.setFocused(true)`);
  await write('one', 'abc');
  same(await state('one'), ['abc', 3, 3], 'a script write applies');
  await type('d');
  const [d] = await take('one');
  same(
    [d?.version, d?.value],
    [1, 'abcd'],
    'a report names the write it follows',
  );
  await evaluate(
    `one.control.setValue('abc', 3, 3, { version: 1, seen: ${
      String(d?.seq)
    } })`,
  );
  same(
    await state('one'),
    ['abc', 3, 3],
    'a correction of the last report applies',
  );
  same(await take('one'), [], 'a correction is not reported back');

  await type('e');
  await type('f');
  const [e, f] = await take('one');
  await evaluate(
    `one.control.setValue('abc', 3, 3, { version: 1, seen: ${
      String(e?.seq)
    } })`,
  );
  same(
    (await state('one'))[0],
    'abcef',
    'a correction of an older report waits for the next',
  );
  await evaluate(
    `one.control.setSelection(0, 2, { version: 1, seen: ${String(e?.seq)} })`,
  );
  same((await state('one')).slice(1), [5, 5], 'so does a selection');
  await evaluate(
    `one.control.setValue('abc', 3, 3, { version: 1, seen: ${
      String(f?.seq)
    } })`,
  );
  same((await state('one'))[0], 'abc', 'the answer to the last report applies');
  await evaluate(
    `one.control.setSelection(0, 2, { version: 1, seen: ${String(f?.seq)} })`,
  );
  same((await state('one')).slice(1), [0, 2], 'the engine selects');
  same(await take('one'), [], 'and is not told');

  await type('g');
  const [g] = await take('one');
  await evaluate(
    `one.control.setValue('', 0, 0, { version: 2, seen: ${
      String((g?.seq ?? 0) - 1)
    } })`,
  );
  same(
    await state('one'),
    ['', 0, 0],
    'a script write applies over a key it had not seen',
  );
  await type('h');
  const [h] = await take('one');
  check(
    g?.version === 1 && h?.version === 2 && h.value === 'h',
    'the versions tell the reports of the two values apart',
  );
  await evaluate(`versions.one = 2`);
}

async function runComposition(): Promise<void> {
  await write('one', 'ab');
  await compose('に');
  await compose('にほ');
  const steps = await edits('one');
  same(steps.map(({ value, composing }) => [value, composing]), [
    ['abに', true],
    ['abにほ', true],
  ], 'each step of a composition');
  await evaluate(
    `one.control.setValue('ab', 2, 2, { version: 3, seen: ${
      String(steps.at(-1)?.seq)
    } })`,
  );
  same(
    (await state('one'))[0],
    'abにほ',
    'no correction applies during a composition',
  );
  await insert('日本');
  const last = (await edits('one')).at(-1);
  same(
    [last?.value, last?.start, last?.composing],
    ['ab日本', 4, false],
    'the end of a composition',
  );
  await evaluate(
    `one.control.setValue('ab日', 3, 3, { version: 3, seen: ${
      String(last?.seq)
    } })`,
  );
  same(await state('one'), ['ab日', 3, 3], 'its correction applies');

  await compose('か');
  await take('one');
  await write('one', 'new');
  same((await state('one'))[0], 'new', 'a script write ends a composition');
  await type('z');
  const after = (await edits('one')).at(-1);
  same([after?.value, after?.composing], ['newz', false], 'and typing goes on');
}

async function runSurface(): Promise<void> {
  await evaluate(
    `one.element.setAttribute('type', 'password'); one.element.setAttribute('placeholder', 'hint'); one.element.setAttribute('maxlength', '5')`,
  );
  await write('one', 'abcd');
  await insert('efg');
  same(
    (await state('one'))[0],
    'abcde',
    'the browser enforces a maxlength it is given',
  );
  await evaluate(
    `one.element.setAttribute('type', 'text'); one.element.removeAttribute('maxlength'); one.element.setAttribute('readonly', '')`,
  );
  await take('one');
  await type('q');
  same(await take('one'), [], 'a read-only control reports no edit');
  await evaluate(
    `{ one.element.removeAttribute('readonly'); one.element.setAttribute('disabled', '') }`,
  );
  await take('one');
  await press(5, 5);
  same(
    (await take('one')).map(({ type }) => type),
    [],
    'a disabled control is not focused',
  );
  await evaluate(`one.element.removeAttribute('disabled')`);

  const style = await evaluate<Record<string, string>>(`{
    const s = getComputedStyle(one.element), p = getComputedStyle(one.element, '::placeholder')
    ;({ color: s.color, family: s.fontFamily, size: s.fontSize, weight: s.fontWeight, slant: s.fontStyle, line: s.lineHeight, spacing: s.letterSpacing, align: s.textAlign,
      select: s.userSelect, border: s.borderTopWidth + ' ' + s.borderTopColor, radius: s.borderTopLeftRadius, background: s.backgroundColor, width: String(one.element.getBoundingClientRect().width),
      placeholder: [p.color, p.opacity, p.fontFamily, p.fontSize, p.fontWeight].join(' | ') }) }`);
  same(
    style,
    {
      color: 'rgb(1, 2, 3)',
      family: 'Arial',
      size: '14px',
      weight: '400',
      slant: 'normal',
      line: '20px',
      spacing: '1px',
      align: 'left',
      select: 'text',
      border: '0px rgba(0, 0, 0, 0)',
      radius: '0px',
      background: 'rgba(0, 0, 0, 0)',
      width: '300',
      placeholder: 'rgb(4, 5, 6) | 1 | Courier | 11px | 500',
    },
    'the control has the stated styles',
  );
  await evaluate(`many.element.setAttribute('placeholder', 'hint')`);
  await evaluate(
    `for (const { element } of [one, many]) for (const name of [...element.style]) if (name.startsWith('--l-')) element.style.removeProperty(name)`,
  );
  same(
    await evaluate(
      `[one, many].map(({ element }) => { const p = getComputedStyle(element, '::placeholder'); return [p.color, p.fontSize, p.fontWeight] })`,
    ),
    [['rgb(128, 128, 128)', '14px', '400'], [
      'rgb(128, 128, 128)',
      '14px',
      '400',
    ]],
    'the placeholder without values of its own is grey, not the browser colour',
  );
  same(
    await evaluate(
      `((s) => [s.resize, s.overflowY])(getComputedStyle(many.element))`,
    ),
    ['none', 'auto'],
    'a textarea scrolls and has no grip',
  );
}

const rule = (field: Field, name: string, value: string | null) =>
  evaluate(
    `${field}.control.parameterChanged(${JSON.stringify(name)}, ${
      JSON.stringify(value)
    })`,
  );

/** The user's undo or redo, which a script's `execCommand` is not: that fires no `beforeinput`. */
async function command(name: 'undo' | 'redo'): Promise<void> {
  const base = { key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90 };
  await session.send('Input.dispatchKeyEvent', {
    ...base,
    type: 'rawKeyDown',
    commands: [name],
  });
  await session.send('Input.dispatchKeyEvent', { ...base, type: 'keyUp' });
}

/** A `beforeinput` of `type` as the browser fires it; whether the control cancelled it. */
const before = (
  field: Field | 'typed',
  type: string,
  data: string,
): Promise<boolean> =>
  evaluate(
    `!${field}.element.dispatchEvent(new InputEvent('beforeinput', ${
      JSON.stringify({ inputType: type, data, cancelable: true, bubbles: true })
    }))`,
  );

async function drop(field: Field, text: string): Promise<void> {
  const [x, y] = await evaluate<[number, number]>(
    `(({ left, top, height }) => [left + 25, top + height / 2])(${field}.element.getBoundingClientRect())`,
  );
  const data = {
    items: [{ mimeType: 'text/plain', data: text }],
    dragOperationsMask: 1,
  };
  for (const type of ['dragEnter', 'dragOver', 'drop']) {
    await session.send('Input.dispatchDragEvent', { type, x, y, data });
  }
}

async function runFilters(): Promise<void> {
  const values = async (field: Field): Promise<unknown[]> =>
    (await edits(field)).map(({ value, start }) => [value, start]);
  for (const field of ['one', 'many'] as const) {
    await evaluate(`${field}.control.setFocused(true)`);
    await write(field, '');
    await rule(field, 'input-filter', '[a-z]');
    await type('1');
    await type('a');
    await type('2');
    same(
      await values(field),
      [['1', 1], ['12', 2]],
      `${field}: a refused key is no edit`,
    );
    await insert('b3c4');
    same(
      await values(field),
      [['1234', 4]],
      `${field}: the rest of a text is one edit`,
    );
    const undone: unknown[] = [];
    for (const name of ['undo', 'undo', 'redo', 'redo'] as const) {
      await command(name);
      undone.push((await state(field))[0]);
    }
    same(
      undone,
      ['12', '', '12', '1234'],
      `${field}: undo and redo pass a filtered insertion`,
    );
    same(
      (await values(field)).map((report) => (report as unknown[])[0]),
      undone,
      `${field}: and are reported`,
    );
    await evaluate(`${field}.element.setSelectionRange(1, 3)`);
    await take(field);
    await type('d');
    same(
      await values(field),
      [['14', 1]],
      `${field}: a refused key deletes the selection it would replace`,
    );
    await command('undo');
    same(
      (await state(field))[0],
      '1234',
      `${field}: which undo brings back`,
    );
    await write(field, '12');

    await compose('に');
    await insert('に3e');
    same(
      await values(field),
      [['12に', 3], ['12に3e', 5], ['12に3', 4]],
      `${field}: a composition is filtered at its end`,
    );
    const composed: unknown[] = [];
    for (const name of ['undo', 'redo'] as const) {
      await command(name);
      composed.push((await state(field))[0]);
    }
    same(
      composed,
      ['12', '12に3'],
      `${field}: undo and redo do not stop at what the composition had`,
    );
    await write(field, '');

    check(
      await before(field, 'insertFromPaste', 'e5f6'),
      `${field}: a paste with a refused character is cancelled`,
    );
    same(
      await values(field),
      [['56', 2]],
      `${field}: and what is left of it inserted`,
    );
    check(
      !(await before(field, 'insertFromPaste', '78')),
      `${field}: any other is the browser's`,
    );
    await write(field, '');
    await drop(field, 'g7h8');
    same(
      (await values(field)).map((report) => (report as unknown[])[0]),
      ['78'],
      `${field}: a drop`,
    );

    await evaluate(`${field}.element.setAttribute('maxlength', '3')`);
    await write(field, '1');
    await insert('i2345');
    same(
      await values(field),
      [['12', 2]],
      `${field}: the limit cuts before the filter`,
    );
    await evaluate(`${field}.element.removeAttribute('maxlength')`);

    await rule(field, 'input-filter', '[]a]');
    await type('a');
    same(
      await values(field),
      [['12a', 3]],
      `${field}: a filter that is the engine's to read is not applied`,
    );
    await rule(field, 'input-filter', null);
  }

  await evaluate(`one.control.setFocused(true)`);
  await rule('one', 'number', '');
  await write('one', '1.2');
  await insert('.');
  same(
    await values('one'),
    [['12.', 3]],
    'a number has its last full stop',
  );
  await insert('x\n3');
  same(
    await values('one'),
    [['12.3', 4]],
    'a text of two lines in an input is filtered as it is inserted',
  );
  await rule('one', 'number', null);

  await evaluate(`many.control.setFocused(true)`);
  await rule('many', 'input-filter', String.raw`\n`);
  await write('many', 'a');
  await enter();
  same(
    (await edits('many')).map(({ value, lineBreak }) => [value, lineBreak]),
    [['a', true]],
    'a refused Enter in a textarea is reported, for `confirm`',
  );
  await rule('many', 'input-filter', null);
}

/** Types into fields of a card whose Worker is busy, and reads the value at every frame. */
async function runEngine(): Promise<void> {
  await evaluate(`void openCard()`);
  await waitFor(`window.loaded === true`, 'the card is drawn');
  await inEngine(`void (() => {
    globalThis.heard = []
    const field = globalThis.field = __CreateElement('x-input', 0)
    __AddInlineStyle(field, 'width', '200px')
    __AddInlineStyle(field, 'height', '30px')
    __SetAttribute(field, 'input-filter', '[a-z]')
    __AddEventListener(field, 'input', ({ detail }) => heard.push(detail.value), {})
    __AppendElement(__GetPageElement(), field)
    __FlushElementTree()
    // Each turn is longer than several frames.
    globalThis.busy = setInterval(() => { const end = performance.now() + 150; while (performance.now() < end); }, 0)
  })()`);
  const control =
    `document.getElementById('view').shadowRoot.querySelector('input')`;
  await waitFor(`${control} !== null`, 'the field is drawn');
  await evaluate(`{
    const control = ${control}
    window.typed = { element: control }
    control.focus()
    window.sampled = [], window.frames = 0, window.delays = []
    let began = 0
    const sample = () => {
      frames += 1
      if (sampled.at(-1) !== control.value) sampled.push(control.value)
      requestAnimationFrame(sample)
    }
    requestAnimationFrame(sample)
    const { shadowRoot } = document.getElementById('view')
    shadowRoot.addEventListener('beforeinput', () => { began = frames }, true)
    shadowRoot.addEventListener('input', () => delays.push(frames - began), true)
  }`);
  const rest = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 100));
  };
  const seen = async (): Promise<string[]> => {
    // The engine has answered all that was sent when it answers this.
    await inEngine(`0`);
    await rest();
    return evaluate<string[]>(`sampled.splice(0, sampled.length - 1)`)
      .then(async (
        values,
      ) => [...values, await evaluate<string>(`sampled[0]`)]);
  };
  const engineValue = (): Promise<string> =>
    inEngine(
      `new Promise((done) => __InvokeUIMethod(field, 'getValue', {}, ({ data }) => done(data.value)))`,
    );

  await rest();
  for (const character of ['1', 'a', '2']) {
    await type(character);
    await rest();
  }
  await insert('b3c');
  await rest();
  check(
    await before('typed', 'insertFromPaste', 'd4e'),
    'a paste into the field of a card is filtered',
  );
  await rest();
  await compose('に');
  await rest();
  await insert('5f');
  await rest();
  const steps = ['', '1', '12', '123', '1234', '1234に', '12345'];
  same(
    await seen(),
    steps,
    'no refused character is in the value at any frame while the engine is busy',
  );
  same(
    [...new Set(await evaluate<number[]>(`delays`))],
    [0],
    'an accepted character is there in the frame it was typed in',
  );
  const deadline = Date.now() + 5000;
  while (
    await inEngine<number>(`heard.length`) < 5 && Date.now() < deadline
  ) await rest();
  same(
    [await inEngine(`heard`), await engineValue()],
    [['1', '12', '123', '1234', '12345'], '12345'],
    'the card hears each accepted value and has the last',
  );

  await inEngine(
    `void (__SetAttribute(field, 'input-filter', '[6-9]'), __FlushElementTree())`,
  );
  await seen();
  await type('6');
  await rest();
  await type('a');
  same(
    await seen(),
    ['12345', '12345a'],
    'a new rule holds for the next key',
  );

  await inEngine(
    `void (__InvokeUIMethod(field, 'setInputFilter', { pattern: '[]b]' }, () => {}), __FlushElementTree())`,
  );
  await seen();
  await type('b');
  same(
    await seen(),
    ['12345a', '12345ab', '12345a'],
    'a refused key that the page leaves to the engine is seen until it answers',
  );
  same(await engineValue(), '12345a', 'and both have the same value');
  await inEngine(`clearInterval(busy)`);
}

async function runDispose(): Promise<void> {
  await evaluate(
    `{ one.control.setFocused(true); one.reports.length = 0; one.control.dispose(); one.element.remove(); document.dispatchEvent(new Event('selectionchange')) }`,
  );
  same(
    (await take('one')).filter(({ type }) => type === 'select'),
    [],
    'a disposed control does not follow the document',
  );
}

await runCheckPage({
  name: 'text control check',
  needs: ['text-control.js', 'engine-layout.js', 'client/index.js'],
  html: page,
  serve: ({ pathname }) =>
    pathname === '/card.web.bundle' ? { file: CARD } : undefined,
  metrics: { width: 800, height: 600 },
  prepare: tapEngineWorkers,
  run: async () => {
    await runFocus();
    await runTyping();
    await runAnswers();
    await runComposition();
    await runSurface();
    await runFilters();
    await runEngine();
    await runDispose();
  },
});
