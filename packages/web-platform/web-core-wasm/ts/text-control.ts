// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// A Lynx text field's control: the `<input>` or `<textarea>` the browser
// needs for the keyboard, the IME, autofill, the clipboard and the caret.
//
// The engine's component (`web-core-engine/src/lynx/text_field.rs`) has
// the rules, the events and the UI methods, and its value is the one a card
// reads. This module reports what the user did and shows what the engine
// answers. The contract, with the reasons, is `docs/text-field.md`. The
// control's attributes and styles are ops like any other element's, and its
// base is in `engine-layout.ts`.
//
// - A report carries the whole value, never a change to one: the engine
//   compares it with the last value it accepted, so what it still has to
//   judge is right after any number of unanswered reports.
// - `version` counts the values the engine wrote on a script's behalf. Such a
//   write always applies, and the engine ignores a report of an older version.
//   The control can report between two flushes of one task: a flush that takes
//   the focus from a composition ends it, and the next has the script's value.
// - `seq` counts the reports. A correction names the last one the engine had
//   seen, and applies only if no other was sent since: the answer to the
//   newer one follows. One running script can make several edits
//   (`document.execCommand`), all of them before the first answer. None
//   applies during a composition, which writing the value would end; the
//   composition's own end is reported and answered.
// - The control's edit events stop here. A card hears the component's
//   `input`, not the browser's, as web-core stops them at its `<form>`.
// - A selection is reported when it differs from the last one known on both
//   sides, whichever event told of it: browsers differ in where
//   `selectionchange` is fired for a control.
// - A focus the engine asked for is not reported back, or the report could
//   undo what the engine decided since. One the browser refuses is a `blur`.
// - The field's own filters (`field-filter.ts`) act before the browser draws
//   what they refuse, since the engine's correction comes in a later task. An
//   insertion is cancelled at `beforeinput` and what is left of it inserted
//   instead; a composition, which cannot be cancelled, is filtered at its end,
//   and what could not be judged at `beforeinput` at its `input`. The engine
//   is reported the filtered value and still judges it.
// - What is left is inserted with `execCommand`, because the browser forgets
//   its undo history when a script assigns `value`. The history then has what
//   a composition was before its filter, and the user's undo and redo pass it.
//   They are repeated at `beforeinput`, since a command does nothing in the
//   `input` event of an undo.

import { cutToLimit, fieldFilter } from './field-filter.ts';
import type { Edited, FieldFilter } from './field-filter.ts';
import type { FieldReport } from './runtime/protocol.ts';

/** What an answer was computed from. */
export interface Basis {
  version: number;
  /** The `seq` of the last report the engine had handled. */
  seen: number;
}

const EDIT_EVENTS = [
  'beforeinput',
  'input',
  'change',
  'compositionstart',
  'compositionupdate',
  'compositionend',
  'select',
  'selectionchange',
] as const;

/** Set while the engine moves the focus, which takes it from another control. */
let quiet = false;

export class TextControl {
  readonly element: HTMLInputElement | HTMLTextAreaElement;
  readonly #report: (report: FieldReport) => void;
  #version = 0;
  #seq = 0;
  #composing = false;
  #start = 0;
  #end = 0;
  #number = false;
  #pattern: string | null = null;
  #filter: FieldFilter | undefined;
  /**
   * The value this module made last and has reported. The browser can fire the
   * `input` of an edit made in a `beforeinput` handler after that handler.
   */
  #replaced: string | undefined;
  /** Set while this module edits the control, whose events are not the user's. */
  #own = false;

  constructor(
    element: HTMLInputElement | HTMLTextAreaElement,
    report: (report: FieldReport) => void,
  ) {
    this.element = element;
    this.#report = report;
    for (const name of EDIT_EVENTS) {
      element.addEventListener(name, this.#onEdit);
    }
    element.addEventListener('focus', this.#onFocus);
    element.addEventListener('blur', this.#onBlur);
    // Browsers that fire a control's `selectionchange` at the document alone.
    document.addEventListener('selectionchange', this.#onSelection);
  }

  /** Shows the engine's value: a script's write (`version` grew) or a correction. */
  setValue(value: string, start: number, end: number, basis: Basis): void {
    if (!this.#accepts(basis)) return;
    if (this.element.value !== value) this.element.value = value;
    this.#select(start, end);
  }

  /** Shows the engine's selection. */
  setSelection(start: number, end: number, basis: Basis): void {
    if (this.#accepts(basis)) this.#select(start, end);
  }

  /** A rule of the field changed: `number` or `input-filter`, `null` for one it has no more. */
  parameterChanged(name: string, value: string | null): void {
    if (name === 'number') this.#number = value !== null;
    else if (name === 'input-filter') this.#pattern = value;
    this.#filter = fieldFilter(this.#number, this.#pattern);
  }

  setFocused(focused: boolean): void {
    quiet = true;
    if (focused) this.element.focus();
    else this.element.blur();
    quiet = false;
    if (focused && !this.#hasFocus()) this.#report({ type: 'blur' });
  }

  dispose(): void {
    document.removeEventListener('selectionchange', this.#onSelection);
  }

  #hasFocus(): boolean {
    return (this.element.getRootNode() as Document | ShadowRoot).activeElement
      === this.element;
  }

  #accepts({ version, seen }: Basis): boolean {
    if (version > this.#version) {
      this.#version = version;
      this.#composing = false;
      return true;
    }
    return version === this.#version && seen === this.#seq && !this.#composing;
  }

  #select(start: number, end: number): void {
    const { element } = this;
    if (element.selectionStart !== start || element.selectionEnd !== end) {
      element.setSelectionRange(start, end);
    }
    this.#note();
  }

  #note(): void {
    this.#start = this.element.selectionStart ?? 0;
    this.#end = this.element.selectionEnd ?? 0;
  }

  readonly #onEdit = (event: Event): void => {
    event.stopPropagation();
    if (this.#own) return;
    switch (event.type) {
      case 'compositionstart':
        this.#composing = true;
        break;
      case 'compositionend':
        this.#composing = false;
        this.#settle();
        this.#edit(false);
        break;
      case 'input':
        // A script's write can end a composition without a `compositionend`.
        this.#composing = (event as InputEvent).isComposing;
        if (!this.#composing) {
          const { value } = this.element;
          if (value === this.#replaced) break;
          this.#replaced = undefined;
          this.#settle();
        }
        this.#edit((event as InputEvent).inputType === 'insertLineBreak');
        break;
      case 'beforeinput':
        this.#replaced = undefined;
        // Enter in an `<input>` inserts nothing, so no `input` follows.
        if (
          (event as InputEvent).inputType === 'insertLineBreak'
          && this.element instanceof HTMLInputElement
        ) this.#edit(true);
        else this.#prefilter(event as InputEvent);
        break;
      case 'select':
      case 'selectionchange':
        this.#onSelection();
    }
  };

  /** Inserts what the filter leaves of an insertion the browser is about to make. */
  #prefilter(event: InputEvent): void {
    const { element } = this;
    if (event.inputType === 'historyUndo') return this.#history(event, 'undo');
    if (event.inputType === 'historyRedo') return this.#history(event, 'redo');
    const lineBreak = event.inputType === 'insertLineBreak';
    const text = lineBreak
      ? '\n'
      : (event.data ?? event.dataTransfer?.getData('text/plain'))?.replace(
        /\r\n?/g,
        '\n',
      );
    if (
      this.#filter === undefined || !text || !event.cancelable
      || event.isComposing || !event.inputType.startsWith('insert')
      // The browser writes the line breaks of an `<input>` in its own way.
      || (element instanceof HTMLInputElement && text.includes('\n'))
    ) return;
    const { value } = element;
    const before = value.slice(0, element.selectionStart ?? 0);
    const after = value.slice(element.selectionEnd ?? 0);
    const inserted = cutToLimit(
      text,
      before.length + after.length,
      element.maxLength,
    );
    if (inserted === '') return;
    const kept = this.#filter({
      value: before + inserted + after,
      caret: before.length + inserted.length,
    });
    if (kept === undefined) return;
    event.preventDefault();
    if (kept.value !== value) this.#replace(kept);
    else if (!lineBreak) return;
    this.#edit(lineBreak);
  }

  /** Undoes or redoes as often as the value is one the filter refuses. */
  #history(event: InputEvent, command: 'undo' | 'redo'): void {
    if (this.#filter === undefined || !event.cancelable) return;
    event.preventDefault();
    const { element } = this;
    const old = element.value;
    let before: string;
    do {
      before = element.value;
      this.#command(command);
    } while (element.value !== before && this.#refiltered() !== undefined);
    this.#settle();
    if (element.value !== old) this.#edit(false);
  }

  /** Takes out what the filter refuses of a value the browser has already changed. */
  #settle(): void {
    const kept = this.#refiltered();
    if (kept !== undefined) this.#replace(kept);
  }

  #refiltered(): Edited | undefined {
    const { value, selectionEnd } = this.element;
    return this.#filter?.({ value, caret: selectionEnd ?? value.length });
  }

  /** Makes the value `value` by one edit, which the browser can undo. */
  #replace({ value, caret }: Edited): void {
    const { element } = this;
    const old = element.value;
    const shorter = Math.min(old.length, value.length);
    let start = 0;
    while (start < shorter && old[start] === value[start]) start += 1;
    let end = 0;
    while (end < shorter - start && old.at(-1 - end) === value.at(-1 - end)) {
      end += 1;
    }
    // The command acts on the control with the focus.
    if (this.#hasFocus()) {
      this.#own = true;
      element.setSelectionRange(start, old.length - end);
      this.#own = false;
      const text = value.slice(start, value.length - end);
      if (text === '') this.#command('delete');
      else this.#command('insertText', text);
    }
    if (element.value !== value) element.value = value;
    element.setSelectionRange(caret, caret);
    this.#replaced = value;
  }

  #command(name: string, text?: string): void {
    this.#own = true;
    // eslint-disable-next-line @typescript-eslint/no-deprecated -- no other edit of a script can be undone
    document.execCommand(name, false, text);
    this.#own = false;
  }

  #edit(lineBreak: boolean): void {
    this.#note();
    this.#seq += 1;
    this.#report({
      type: 'edit',
      version: this.#version,
      seq: this.#seq,
      value: this.element.value,
      start: this.#start,
      end: this.#end,
      lineBreak,
      composing: this.#composing,
    });
  }

  readonly #onSelection = (): void => {
    const { element } = this;
    // A composition moves the caret with every step, and each step is an edit.
    if (this.#composing || !this.#hasFocus()) return;
    if (
      element.selectionStart === this.#start
      && element.selectionEnd === this.#end
    ) return;
    this.#note();
    this.#seq += 1;
    this.#report({
      type: 'select',
      version: this.#version,
      seq: this.#seq,
      start: this.#start,
      end: this.#end,
    });
  };

  readonly #onFocus = (): void => {
    if (!quiet) this.#report({ type: 'focus' });
  };

  readonly #onBlur = (): void => {
    if (!quiet) this.#report({ type: 'blur' });
  };
}
