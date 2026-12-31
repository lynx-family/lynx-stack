// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The control of a Lynx text field (`ts/text-control.ts` of `web-core-wasm`)
// typed into: what it reports for real keys, compositions and presses, what its
// filters leave of an edit and what undo and redo give after it, and how the
// view's sheet draws it. The test plays the engine. Which of the engine's answers
// apply needs no browser and is in `tests/runtime/text-control.test.ts` of that
// package.
//
// The last tests have a card and its engine, and keep the page's messages from
// it, so that every frame before its answer can be read.
//
// The clipboard is not used, because a headless Chrome may share the machine's.
// A paste is `keyboard.insertText`, one edit of several characters, or an event
// the test made, which reaches the control's handler and inserts nothing by
// itself.

import type { CDPSession, Page } from '@playwright/test';

import { expect } from '../../fixtures.js';
import { openCase } from './support/card.js';
import { type EngineTap, test as base } from './support/engine-tap.js';
import { desktop } from './support/input.js';
import { DIST } from './support/applier-page.js';

interface Report {
  type: 'edit' | 'select' | 'focus' | 'blur';
  version: number;
  seq: number;
  value: string;
  start: number;
  end: number;
  lineBreak: boolean;
  composing: boolean;
}

interface Basis {
  version: number;
  seen: number;
}

interface PageField {
  element: HTMLInputElement | HTMLTextAreaElement;
  control: {
    setFocused(focused: boolean): void;
    setValue(value: string, start: number, end: number, basis: Basis): void;
    parameterChanged(name: string, value: string | null): void;
  };
  reports: Report[];
}

type Name = 'input' | 'textarea';

declare global {
  /* eslint-disable no-var */
  var fields: Record<Name, PageField>;
  /** The edit events that left a control. */
  var leaked: Set<string>;
  /** The values of the card's field, one for each change a frame has shown. */
  var valuesSeen: string[];
  /** How many frames after its `beforeinput` each `input` came. */
  var delays: number[];
  /* eslint-enable no-var */
}

/** The top edge of each field. Both are 300 px by 80 px with a padding of 20 px. */
const TOPS = { input: 0, textarea: 100 };

const FIELDS = `<!doctype html>
<html><head><link rel="icon" href="data:,"><style>
  body { margin: 0; color: lime; font: italic 700 30px monospace; letter-spacing: 9px }
</style></head><body><div id="host"></div><script type="module">
  import { engineLayoutSheet } from '${DIST}/engine-layout.js'
  import { TextControl } from '${DIST}/text-control.js'
  const shadow = document.getElementById('host').attachShadow({ mode: 'open' })
  shadow.adoptedStyleSheets = [engineLayoutSheet()]
  globalThis.leaked = new Set()
  for (const name of ['beforeinput', 'input', 'change', 'compositionstart', 'compositionupdate', 'compositionend', 'select', 'selectionchange', 'keydown']) {
    shadow.addEventListener(name, () => leaked.add(name))
  }
  const add = (name, top) => {
    const reports = []
    const element = document.createElement(name)
    const control = new TextControl(element, (report) => reports.push(report))
    const stated = {
      color: 'rgb(1, 2, 3)', 'font-family': 'Arial', 'font-size': '14px', 'font-weight': '400', 'font-style': 'normal', 'font-stretch': '100%',
      'line-height': '20px', 'letter-spacing': '1px', 'text-align': 'left', direction: 'ltr',
      '--l-placeholder-color': 'rgb(4, 5, 6)', '--l-placeholder-font-family': 'Courier', '--l-placeholder-font-size': '11px', '--l-placeholder-font-weight': '500',
      // What the engine forwards of the editing host, and must not win.
      'overflow-x': 'clip', 'overflow-y': 'clip', 'user-select': 'none', 'border-color': 'red',
      position: 'absolute', left: '0px', top: top + 'px', width: '300px', height: '80px', padding: '20px',
    }
    for (const [property, value] of Object.entries(stated)) element.style.setProperty(property, value)
    shadow.append(element)
    return { control, element, reports }
  }
  globalThis.fields = { input: add('input', ${TOPS.input}), textarea: add('textarea', ${TOPS.textarea}) }
</script></body></html>`;

/** Two frames: an event the browser fires late has come, and a frame has shown the value. */
const drawn = (page: Page) =>
  page.evaluate(() =>
    new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    })
  );

/** The text of a composition, with the caret at its end. */
const compose = (session: CDPSession, text: string) =>
  session.send('Input.imeSetComposition', {
    text,
    selectionStart: text.length,
    selectionEnd: text.length,
  });

/** One field, with the engine's calls and what it has reported. */
class Field {
  readonly #page: Page;
  readonly #name: Name;
  #version = 0;

  constructor(page: Page, name: Name) {
    this.#page = page;
    this.#name = name;
  }

  /** What the control has reported since the last call. */
  async take(): Promise<Report[]> {
    await drawn(this.#page);
    return this.#page.evaluate(
      (name) => fields[name].reports.splice(0),
      this.#name,
    );
  }

  async types(): Promise<string[]> {
    return (await this.take()).map(({ type }) => type);
  }

  async edits(): Promise<Report[]> {
    return (await this.take()).filter(({ type }) => type === 'edit');
  }

  /** The value and the caret of each edit reported since the last call. */
  async values(): Promise<[string, number][]> {
    return (await this.edits()).map(({ value, start }) => [value, start]);
  }

  value(): Promise<string> {
    return this.#page.evaluate(
      (name) => fields[name].element.value,
      this.#name,
    );
  }

  /** The value and the selection. */
  state(): Promise<[string, number | null, number | null]> {
    return this.#page.evaluate((name) => {
      const { value, selectionStart, selectionEnd } = fields[name].element;
      return [value, selectionStart, selectionEnd];
    }, this.#name);
  }

  isFocused(): Promise<boolean> {
    return this.#page.evaluate((name) => {
      const { element } = fields[name];
      return (element.getRootNode() as ShadowRoot).activeElement === element;
    }, this.#name);
  }

  async focus(): Promise<void> {
    await this.#page.evaluate((name) => {
      fields[name].control.setFocused(true);
    }, this.#name);
  }

  /** Presses in the padding. */
  async press(): Promise<void> {
    await this.#page.mouse.click(5, TOPS[this.#name] + 5);
  }

  /** A write of the engine for a script, and nothing reported before it. */
  async write(value: string): Promise<void> {
    this.#version += 1;
    await this.#answer(value, 0);
    await this.take();
  }

  /** The engine's correction of the report numbered `seen`. */
  correct(value: string, seen: number): Promise<void> {
    return this.#answer(value, seen);
  }

  #answer(value: string, seen: number): Promise<void> {
    return this.#page.evaluate(([name, value, version, seen]) => {
      fields[name].control.setValue(value, value.length, value.length, {
        version,
        seen,
      });
    }, [this.#name, value, this.#version, seen] as const);
  }

  /** A rule of the field, `null` for one it has no more. */
  async rule(name: string, value: string | null): Promise<void> {
    await this.#page.evaluate(([field, name, value]) => {
      fields[field].control.parameterChanged(name, value);
    }, [this.#name, name, value] as const);
  }

  /** Sets an attribute of the control, or removes it. */
  async attribute(name: string, value: string | null): Promise<void> {
    await this.#page.evaluate(([field, name, value]) => {
      const { element } = fields[field];
      if (value === null) element.removeAttribute(name);
      else element.setAttribute(name, value);
    }, [this.#name, name, value] as const);
  }

  async select(start: number, end: number): Promise<void> {
    await this.#page.evaluate(([name, start, end]) => {
      fields[name].element.setSelectionRange(start, end);
    }, [this.#name, start, end] as const);
    await this.take();
  }

  /** The value after the user undid or redid once. */
  async history(way: 'undo' | 'redo'): Promise<string> {
    await this.#page.keyboard.press(
      way === 'undo' ? 'ControlOrMeta+z' : 'ControlOrMeta+Shift+z',
    );
    return this.value();
  }

  /** Whether the control cancelled the `beforeinput` of a paste. */
  paste(text: string): Promise<boolean> {
    return this.#page.evaluate(
      ([name, data]) =>
        !fields[name].element.dispatchEvent(
          new InputEvent('beforeinput', {
            inputType: 'insertFromPaste',
            data,
            cancelable: true,
            bubbles: true,
          }),
        ),
      [this.#name, text] as const,
    );
  }

  async drop(session: CDPSession, text: string): Promise<void> {
    const data = {
      items: [{ mimeType: 'text/plain', data: text }],
      dragOperationsMask: 1,
    };
    for (const type of ['dragEnter', 'dragOver', 'drop'] as const) {
      await session.send('Input.dispatchDragEvent', {
        type,
        x: 25,
        y: TOPS[this.#name] + 40,
        data,
      });
    }
  }
}

const test = base.extend<{
  input: Field;
  textarea: Field;
  opened: void;
  session: CDPSession;
}>({
  opened: async ({ page }, use) => {
    await page.route('**/fields.html', (route) =>
      route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: FIELDS,
      }));
    await page.goto('/fields.html');
    await page.waitForFunction(() => 'fields' in globalThis);
    await use();
  },
  input: async ({ page, opened: _ }, use) => {
    await use(new Field(page, 'input'));
  },
  textarea: async ({ page, opened: _ }, use) => {
    await use(new Field(page, 'textarea'));
  },
  session: async ({ page, context }, use) => {
    await use(await context.newCDPSession(page));
  },
});

test.use(desktop);

test('a press in the padding focuses the field, and takes the focus of the other', async ({ input, textarea }) => {
  await input.press();
  expect(await input.types()).toEqual(['focus']);
  expect(await input.isFocused()).toBe(true);
  await textarea.press();
  expect(await input.types()).toEqual(['blur']);
  expect(await textarea.types()).toEqual(['focus']);
});

test('a focus the browser refuses is a blur', async ({ page, input }) => {
  await input.focus();
  await page.evaluate(() => {
    const { input, textarea } = fields;
    input.element.style.display = 'none';
    textarea.control.setFocused(true);
    input.control.setFocused(true);
  });
  expect(await input.types()).toEqual(['blur']);
});

test('each edit is one report with the whole value', async ({ page, input, textarea }) => {
  await input.press();
  await input.take();
  await page.evaluate(() => {
    leaked.clear();
  });
  await page.keyboard.press('a');
  const [first, ...more] = await input.take();
  expect(first).toEqual({
    type: 'edit',
    version: 0,
    seq: first!.seq,
    value: 'a',
    start: 1,
    end: 1,
    lineBreak: false,
    composing: false,
  });
  expect(more).toEqual([]);
  // Several characters at once.
  await page.keyboard.insertText('bcd');
  expect((await input.take())[0]).toMatchObject({
    value: 'abcd',
    start: 4,
    seq: first!.seq + 1,
  });
  await page.keyboard.press('Backspace');
  expect(await input.values()).toEqual([['abc', 3]]);
  await page.keyboard.press('ArrowLeft');
  const moved = await input.take();
  expect(moved).toMatchObject([{ type: 'select', start: 2, end: 2 }]);
  // Enter in an input changes nothing and is reported.
  await page.keyboard.press('Enter');
  const entered = await input.take();
  expect(entered).toMatchObject([{ value: 'abc', lineBreak: true }]);
  expect(await page.evaluate(() => [...leaked])).toEqual(['keydown']);

  await textarea.press();
  await textarea.take();
  await page.keyboard.press('x');
  await page.keyboard.press('Enter');
  const lines = await textarea.take();
  expect(lines.map(({ value, lineBreak }) => [value, lineBreak]))
    .toEqual([['x', false], ['x\n', true]]);
});

test('no correction applies during a composition, and a script\'s write ends it', async ({ page, input, session }) => {
  await input.focus();
  await input.write('ab');
  await compose(session, 'に');
  await compose(session, 'にほ');
  const steps = await input.edits();
  expect(steps.map(({ value, composing }) => [value, composing]))
    .toEqual([['abに', true], ['abにほ', true]]);
  await input.correct('ab', steps.at(-1)!.seq);
  expect(await input.value()).toBe('abにほ');
  await page.keyboard.insertText('日本');
  const last = (await input.edits()).at(-1)!;
  expect(last).toMatchObject({ value: 'ab日本', start: 4, composing: false });
  await input.correct('ab日', last.seq);
  expect(await input.state()).toEqual(['ab日', 3, 3]);

  await compose(session, 'か');
  await input.take();
  await input.write('new');
  expect(await input.value()).toBe('new');
  await page.keyboard.press('z');
  expect((await input.edits()).at(-1))
    .toMatchObject({ value: 'newz', composing: false });
});

test('a limited, a read-only and a disabled control', async ({ page, input }) => {
  await input.focus();
  await input.attribute('maxlength', '5');
  await input.write('abcd');
  await page.keyboard.insertText('efg');
  expect(await input.value()).toBe('abcde');

  await input.attribute('maxlength', null);
  await input.attribute('readonly', '');
  await input.take();
  await page.keyboard.press('q');
  expect(await input.take()).toEqual([]);

  await input.attribute('readonly', null);
  await input.attribute('disabled', '');
  await input.take();
  await input.press();
  expect(await input.take()).toEqual([]);
});

test('the text and the placeholder have the stated properties', async ({ page, input, textarea }) => {
  await input.attribute('placeholder', 'hint');
  await textarea.attribute('placeholder', 'hint');
  const styles = await page.evaluate(() => {
    const style = getComputedStyle(fields.input.element);
    const placeholder = getComputedStyle(fields.input.element, '::placeholder');
    return {
      color: style.color,
      family: style.fontFamily,
      size: style.fontSize,
      weight: style.fontWeight,
      slant: style.fontStyle,
      line: style.lineHeight,
      spacing: style.letterSpacing,
      align: style.textAlign,
      select: style.userSelect,
      border: `${style.borderTopWidth} ${style.borderTopColor}`,
      radius: style.borderTopLeftRadius,
      background: style.backgroundColor,
      width: fields.input.element.getBoundingClientRect().width,
      placeholder: [
        placeholder.color,
        placeholder.opacity,
        placeholder.fontFamily,
        placeholder.fontSize,
        placeholder.fontWeight,
      ],
    };
  });
  expect(styles).toEqual({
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
    width: 300,
    placeholder: ['rgb(4, 5, 6)', '1', 'Courier', '11px', '500'],
  });

  // Without values of its own the placeholder is grey, and not the browser's colour.
  const plain = await page.evaluate(() =>
    Object.values(fields).map(({ element }) => {
      for (const name of [...element.style]) {
        if (name.startsWith('--l-')) element.style.removeProperty(name);
      }
      const { color, fontSize, fontWeight } = getComputedStyle(
        element,
        '::placeholder',
      );
      return [color, fontSize, fontWeight];
    })
  );
  const grey = ['rgb(128, 128, 128)', '14px', '400'];
  expect(plain).toEqual([grey, grey]);

  // A textarea scrolls and has no grip.
  const area = await page.evaluate(() => {
    const { resize, overflowY } = getComputedStyle(fields.textarea.element);
    return [resize, overflowY];
  });
  expect(area).toEqual(['none', 'auto']);
});

for (const name of ['input', 'textarea'] as const) {
  test.describe(`a filter of letters in the ${name}`, () => {
    const filterTest = test.extend<{ field: Field }>({
      field: async ({ page, opened: _ }, use) => {
        const field = new Field(page, name);
        await field.focus();
        await field.write('');
        await field.rule('input-filter', '[a-z]');
        await use(field);
      },
    });

    filterTest(
      'takes what it refuses out of keys and texts, also of their history',
      async ({ page, field }) => {
        for (const key of ['1', 'a', '2']) await page.keyboard.press(key);
        expect(await field.values()).toEqual([['1', 1], ['12', 2]]);
        await page.keyboard.insertText('b3c4');
        expect(await field.values()).toEqual([['1234', 4]]);
        const undone: string[] = [];
        for (const way of ['undo', 'undo', 'redo', 'redo'] as const) {
          undone.push(await field.history(way));
        }
        expect(undone).toEqual(['12', '', '12', '1234']);
        expect((await field.values()).map(([value]) => value)).toEqual(undone);
        // A refused key deletes the selection it would replace.
        await field.select(1, 3);
        await page.keyboard.press('d');
        expect(await field.values()).toEqual([['14', 1]]);
        expect(await field.history('undo')).toBe('1234');
      },
    );

    filterTest(
      'takes it out of a composition at its end',
      async ({ page, field, session }) => {
        await field.write('12');
        await compose(session, 'に');
        await page.keyboard.insertText('に3e');
        expect(await field.values())
          .toEqual([['12に', 3], ['12に3e', 5], ['12に3', 4]]);
        // Its history has no stop at the refused value.
        expect(await field.history('undo')).toBe('12');
        expect(await field.history('redo')).toBe('12に3');
      },
    );

    filterTest(
      'takes it out of a paste and a drop',
      async ({ field, session }) => {
        expect(await field.paste('e5f6')).toBe(true);
        expect(await field.values()).toEqual([['56', 2]]);
        // One with nothing refused is the browser's.
        expect(await field.paste('78')).toBe(false);
        await field.write('');
        await field.drop(session, 'g7h8');
        expect((await field.values()).map(([value]) => value)).toEqual(['78']);
      },
    );

    filterTest(
      'comes after the limit, and is the engine\'s where the page cannot read it',
      async ({ page, field }) => {
        await field.attribute('maxlength', '3');
        await field.write('1');
        await page.keyboard.insertText('i2345');
        expect(await field.values()).toEqual([['12', 2]]);
        await field.attribute('maxlength', null);
        await field.rule('input-filter', '[]a]');
        await page.keyboard.press('a');
        expect(await field.values()).toEqual([['12a', 3]]);
      },
    );
  });
}

test('a number has its last full stop, and a text of two lines is filtered in an input', async ({ page, input }) => {
  await input.focus();
  await input.rule('number', '');
  await input.write('1.2');
  await page.keyboard.insertText('.');
  expect(await input.values()).toEqual([['12.', 3]]);
  await page.keyboard.insertText('x\n3');
  expect(await input.values()).toEqual([['12.3', 4]]);
});

test('a refused Enter in a textarea is reported, for `confirm`', async ({ page, textarea }) => {
  await textarea.focus();
  await textarea.rule('input-filter', String.raw`\n`);
  await textarea.write('a');
  await page.keyboard.press('Enter');
  expect(await textarea.edits()).toMatchObject([{
    value: 'a',
    lineBreak: true,
  }]);
});

test.describe('the field of a card', () => {
  /** Opens the card, focuses its field and reads its value at every frame. */
  const open = async (page: Page) => {
    await openCase(page, 'web-core-wasm-text-field');
    const control = page.locator('#lynxview1 input');
    await control.click();
    await control.evaluate((control: HTMLInputElement) => {
      globalThis.valuesSeen = [];
      globalThis.delays = [];
      let frames = 0;
      let began = 0;
      const frame = () => {
        frames += 1;
        if (valuesSeen.at(-1) !== control.value) valuesSeen.push(control.value);
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
      const root = control.getRootNode();
      root.addEventListener('beforeinput', () => {
        began = frames;
      }, true);
      root.addEventListener('input', () => {
        delays.push(frames - began);
      }, true);
    });
    await drawn(page);
    return control;
  };
  const seen = (page: Page) => page.evaluate(() => valuesSeen);

  test('shows no refused character in any frame before the engine has answered', async ({ page, engine, session }) => {
    const control = await open(page);
    const release = await engine.hold();
    for (const key of ['1', 'a', '2']) {
      await page.keyboard.press(key);
      await drawn(page);
    }
    await page.keyboard.insertText('b3c');
    await drawn(page);
    const pasted = await control.evaluate((control) =>
      control.dispatchEvent(
        new InputEvent('beforeinput', {
          inputType: 'insertFromPaste',
          data: 'd4e',
          cancelable: true,
          bubbles: true,
        }),
      )
    );
    expect(pasted).toBe(false);
    await drawn(page);
    await compose(session, 'に');
    await drawn(page);
    await page.keyboard.insertText('5f');
    await drawn(page);
    const steps = ['', '1', '12', '123', '1234', '1234に', '12345'];
    expect(await seen(page)).toEqual(steps);
    // An accepted character is there in the frame it was typed in.
    expect(await page.evaluate(() => [...new Set(delays)])).toEqual([0]);

    const view = page.locator('#lynxview1');
    expect(await engine.run('globalThis.heard ?? []', view)).toEqual([]);
    await release();
    await expect.poll(() => engine.run('globalThis.heard ?? []', view))
      .toEqual(['1', '12', '123', '1234', '12345']);
    await drawn(page);
    expect(await seen(page)).toEqual(steps);
  });

  test('takes a new rule for its next key, and shows what only the engine can refuse until it does', async ({ page, engine }) => {
    const control = await open(page);
    const view = page.locator('#lynxview1');
    /** Runs `change` of `field` in the card; the page has it once the placeholder of the same flush is there. */
    const change = async (change: string, mark: string) => {
      await engine.run(
        `void (() => {
          const field = __QuerySelector(__GetPageElement(), '#field', {});
          ${change};
          __SetAttribute(field, 'placeholder', '${mark}');
          __FlushElementTree();
        })()`,
        view,
      );
      await expect(control).toHaveAttribute('placeholder', mark);
    };
    await page.keyboard.press('5');
    await change(`__SetAttribute(field, 'input-filter', '[6-9]')`, 'digits');
    await page.keyboard.press('6');
    await drawn(page);
    await page.keyboard.press('a');
    await drawn(page);
    expect(await seen(page)).toEqual(['', '5', '5a']);

    // A pattern the page does not read as the engine does.
    await change(
      `__InvokeUIMethod(field, 'setInputFilter', { pattern: '[]b]' }, () => {})`,
      'engine',
    );
    const release = await engine.hold();
    await page.keyboard.press('b');
    await drawn(page);
    expect(await seen(page)).toEqual(['', '5', '5a', '5ab']);
    await release();
    await expect.poll(() => seen(page)).toEqual(['', '5', '5a', '5ab', '5a']);
    const value = await engine.run(
      `new Promise((resolve) => {
        const field = __QuerySelector(__GetPageElement(), '#field', {});
        __InvokeUIMethod(field, 'getValue', {}, ({ data }) => resolve(data.value));
      })`,
      view,
    );
    expect(value).toBe('5a');
  });

  /** The value of the control, and what the engine has for it. */
  const both = async (page: Page, engine: EngineTap) => [
    await page.locator('#lynxview1 input').inputValue(),
    await engine.run(
      `new Promise((resolve) => {
        const field = __QuerySelector(__GetPageElement(), '#field', {});
        __InvokeUIMethod(field, 'getValue', {}, ({ data }) => resolve(data.value));
      })`,
      page.locator('#lynxview1'),
    ),
  ];

  test('has the value a script writes after its flush ended a composition', async ({ page, engine, session }) => {
    await open(page);
    await compose(session, 'に');
    await expect.poll(() => both(page, engine)).toEqual(['に', 'に']);
    await engine.run(
      `void (() => {
        const field = __QuerySelector(__GetPageElement(), '#field', {});
        __InvokeUIMethod(field, 'blur', {}, () => {});
        __FlushElementTree();
        __InvokeUIMethod(field, 'setValue', { value: '7' }, () => {});
        __FlushElementTree();
      })()`,
      page.locator('#lynxview1'),
    );
    await expect.poll(() => both(page, engine)).toEqual(['7', '7']);
    await drawn(page);
    expect(await both(page, engine)).toEqual(['7', '7']);
    await engine.end();
  });

  test('has three edits of one script, the first of which it refuses', async ({ page, engine }) => {
    await open(page);
    await page.evaluate(() => {
      document.execCommand('insertText', false, 'a');
      document.execCommand('delete');
      document.execCommand('insertText', false, '1');
    });
    await expect.poll(() => both(page, engine)).toEqual(['1', '1']);
    await drawn(page);
    expect(await both(page, engine)).toEqual(['1', '1']);
    await engine.end();
  });

  test('reports once the blur of the flush that removes it', async ({ page, engine }) => {
    await open(page);
    const view = page.locator('#lynxview1');
    const reports = async () =>
      (await engine.sent(view, 'field')).map(({ report }) =>
        (report as Report).type
      );
    await expect.poll(reports).toEqual(['focus']);
    await engine.run(
      `void (() => {
        const field = __QuerySelector(__GetPageElement(), '#field', {});
        __RemoveElement(__GetPageElement(), field);
        __FlushElementTree();
      })()`,
      view,
    );
    await expect(page.locator('#lynxview1 input')).toHaveCount(0);
    await expect.poll(reports).toEqual(['focus', 'blur']);
    await drawn(page);
    expect(await reports()).toEqual(['focus', 'blur']);
    await engine.end();
  });
});
