// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Reports to the engine what the user selected in the texts of a view.
//
// The browser selects, in the runs it drew (`SetText`), and the engine hears
// of it afterwards, as with scrolling: it holds the document's selection, so
// the shared text component makes `selectionchange` from it and answers
// `getSelectedText`. The runs are not the text's source (a line break has no
// character, a cut text ends in an ellipsis), so a place is sent as a run and
// an offset in it, and the engine, which laid the run out, converts it. A loose
// text (`SetLooseText`) is one run of all its characters.
//
// A document has one selection in one text. One that ends in another text, or
// outside the view, is therefore none, which is also what each of web-core's
// texts makes of it. The document outside is not told about nodes in a shadow
// root, so the composed range is read, with its direction.

import {
  LOOSE_TEXT_ATTRIBUTE,
  TEXT_LAYER_ATTRIBUTE,
  TEXT_RUN_ATTRIBUTE,
} from '../engine-layout.ts';
import type { SelectionMessage, TextPosition } from './protocol.ts';

export type SelectionReport = (selected: SelectionMessage['selected']) => void;

interface Ends {
  anchor: [Node, number];
  focus: [Node, number];
}

/** The text host `node` is in. */
function hostOf(node: Node): Element | null {
  const element = node instanceof Element ? node : node.parentElement;
  const layer = element?.closest(`[${TEXT_LAYER_ATTRIBUTE}]`)
    ?? element?.querySelector(`:scope > [${TEXT_LAYER_ATTRIBUTE}]`);
  return layer?.parentElement ?? element?.closest(`[${LOOSE_TEXT_ATTRIBUTE}]`)
    ?? null;
}

function positionIn(host: Element, node: Node, offset: number): TextPosition {
  const before = document.createRange();
  before.setStart(host, 0);
  before.setEnd(node, offset);
  if (host.hasAttribute(LOOSE_TEXT_ATTRIBUTE)) {
    return { run: 0, offset: before.toString().length };
  }
  const runs = [...host.querySelectorAll(`[${TEXT_RUN_ATTRIBUTE}]`)];
  if (node.nodeType === Node.TEXT_NODE) {
    return { run: runs.findIndex((run) => run.contains(node)), offset };
  }
  const run = runs.findLastIndex((each) =>
    before.comparePoint(each.firstChild ?? each, each.textContent!.length) <= 0
  );
  return run === -1
    ? { run: 0, offset: 0 }
    : { run, offset: runs[run]!.textContent!.length };
}

export class SelectionSync {
  readonly #root: ShadowRoot;
  readonly #idOf: (host: Element) => number | null;
  readonly #post: SelectionReport;
  #last = '';

  constructor(
    root: ShadowRoot,
    idOf: (host: Element) => number | null,
    post: SelectionReport,
  ) {
    this.#root = root;
    this.#idOf = idOf;
    this.#post = post;
    document.addEventListener('selectionchange', this.#changed);
  }

  dispose(): void {
    document.removeEventListener('selectionchange', this.#changed);
  }

  readonly #changed = (): void => {
    const selected = this.#selected();
    const signature = selected === undefined ? '' : JSON.stringify(selected);
    if (signature === this.#last) return;
    this.#last = signature;
    this.#post(selected);
  };

  #selected(): SelectionMessage['selected'] {
    const ends = this.#ends();
    if (
      ends === undefined || !this.#root.contains(ends.anchor[0])
      || !this.#root.contains(ends.focus[0])
    ) return undefined;
    const host = hostOf(ends.anchor[0]);
    if (host === null || host !== hostOf(ends.focus[0])) return undefined;
    const target = this.#idOf(host);
    if (target === null) return undefined;
    return {
      target,
      anchor: positionIn(host, ...ends.anchor),
      focus: positionIn(host, ...ends.focus),
    };
  }

  #ends(): Ends | undefined {
    const selection = document.getSelection();
    if (selection === null || selection.rangeCount === 0) return undefined;
    const [range] = selection.getComposedRanges({ shadowRoots: [this.#root] });
    if (range === undefined || range.collapsed) return undefined;
    const start: [Node, number] = [range.startContainer, range.startOffset];
    const end: [Node, number] = [range.endContainer, range.endOffset];
    return selection.direction === 'backward'
      ? { anchor: end, focus: start }
      : { anchor: start, focus: end };
  }
}
