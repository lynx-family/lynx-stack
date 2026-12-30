// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The half of the inspector that is next to the engine: it answers the calls of
// `ts/shared/inspector-calls.ts` for one card. The other half is on the page
// (`ts/cdp/`).
//
// Goal: a page without an inspector pays nothing for one. So the Worker imports
// this module when a card is first inspected (`card.ts`), and the build keeps
// it in a file of its own.
//
// A call is one entry into the card's program, made in its turn, and never
// waits. So the state an edit is answered with is the state it left: nothing of
// the card runs between the edit, its flush and the read.
//
// The engine keeps no text of a sheet, so the texts of the inspector's sheets
// are kept here, where the ranges of an edit are applied. The texts of an edit
// that is refused are not kept.

import { splitRecord } from '@lynx-js/web-core-wasm-builtins/record';
import type { InspectorHost } from '../engine-realm/card-host.js';
import {
  CDPProtocolError,
  checkObject,
  fail,
  invalid,
  NO_NODE,
  NOT_AN_ELEMENT,
} from '../shared/cdp-params.js';
import type {
  EditedStyle,
  InspectedBox,
  InspectedNode,
  InspectedStyles,
  InspectorAnswer,
  InspectorCalls,
  SourceRange,
  StyleEdit,
} from '../shared/inspector-calls.js';

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
const DOCUMENT_NODE = 9;

function offsetOf(text: string, line: number, column: number): number {
  const lines = text.split('\n');
  const row = lines[line];
  if (
    row === undefined || !Number.isInteger(column) || column < 0
    || column > row.length
  ) {
    return invalid('SourceRange out of bounds');
  }
  return lines.slice(0, line).reduce(
    (offset, before) => offset + before.length + 1,
    column,
  );
}

/** `text` with `range` replaced, and the offset the replacement starts at. */
function replaceRange(
  text: string,
  range: SourceRange,
  replacement: string,
): { text: string; start: number } {
  checkObject(range, 'range');
  const start = offsetOf(text, range.startLine, range.startColumn);
  const end = offsetOf(text, range.endLine, range.endColumn);
  if (start > end) invalid('SourceRange start exceeds end');
  return { text: text.slice(0, start) + replacement + text.slice(end), start };
}

/** The index of the style rule an edit at the offset `at` is in; 0 before the first. */
function ruleIndexAt(text: string, at: number): number {
  return Math.max(0, text.slice(0, at).split('{').length - 2);
}

export class Inspector {
  readonly #texts = new Map<number, string>();

  answer(
    { engine, flush }: InspectorHost,
    call: keyof InspectorCalls,
    args: unknown[],
  ): InspectorAnswer<unknown> {
    const calls = this.#calls(engine, flush) as unknown as Record<
      string,
      (...given: unknown[]) => unknown
    >;
    try {
      return { value: calls[call]!(...args) };
    } catch (error) {
      // An error does not keep its class or its code in a message.
      if (!(error instanceof CDPProtocolError)) throw error;
      return { refused: { message: error.message, code: error.code } };
    }
  }

  #calls(
    engine: InspectorHost['engine'],
    flush: InspectorHost['flush'],
  ): InspectorCalls {
    /** Refuses what is no element; the engine throws for the number of a node that is gone. */
    const checkElement = (node: number): void => {
      let type;
      try {
        type = engine.nodeType(node);
      } catch {
        return fail(NO_NODE);
      }
      if (type !== ELEMENT_NODE) fail(NOT_AN_ELEMENT);
    };

    const describe = (
      node: number,
      depth: number,
      pierce: boolean,
    ): InspectedNode => {
      const type = engine.nodeType(node);
      const element = type === ELEMENT_NODE;
      const children = engine.childNodeIds(node);
      const shadowRoot = element && pierce
        ? engine.shadowRoot(node)
        : undefined;
      return {
        node,
        type,
        name: element ? engine.tagName(node) : '',
        text: type === TEXT_NODE ? engine.nodeText(node) ?? '' : '',
        attributes: element
          ? splitRecord(engine.attributeNames(node)).flatMap((name) => [
            name,
            engine.getAttribute(node, name) ?? '',
          ])
          : [],
        childCount: children.length,
        ...(depth === 0 ? {} : {
          children: Array.from(
            children,
            (child) => describe(child, depth - 1, pierce),
          ),
        }),
        ...(shadowRoot === undefined ? {} : {
          shadowRoot: describe(shadowRoot, depth, pierce),
        }),
      };
    };

    /** `node` and what it is inside of, the host after its shadow root, to the document or the end of a detached tree. */
    const ancestry = (node: number): number[] => {
      const nodes = [];
      for (
        let at: number | undefined = node;
        at !== undefined;
        at = engine.shadowHost(at) ?? engine.parentNode(at)
      ) nodes.push(at);
      return nodes;
    };

    const box = (node: number): InspectedBox => {
      checkElement(node);
      let numbers;
      try {
        numbers = engine.boxModel(node);
      } catch (error) {
        numbers = (error as Error).message;
      }
      return {
        numbers,
        wire: engine.wireId(node),
        name: engine.tagName(node),
        connected: engine.nodeType(ancestry(node).at(-1)!) === DOCUMENT_NODE,
      };
    };

    const styles = (node: number): InspectedStyles => {
      checkElement(node);
      return {
        inline: engine.getAttribute(node, 'style') ?? '',
        matched: engine.matchedStyles(node),
      };
    };

    const setSheetText = (sheet: number, text: string): void => {
      engine.replaceInspectorSheet(sheet, text);
      flush();
      this.#texts.set(sheet, text);
    };

    /** The text of `target` now, which is refused when there is none. */
    const textOf = (target: StyleEdit['target']): string => {
      if ('sheet' in target) return this.#texts.get(target.sheet) ?? '';
      checkElement(target.node);
      return engine.getAttribute(target.node, 'style') ?? '';
    };

    const edit = (
      target: StyleEdit['target'],
      text: string,
      at: number,
    ): EditedStyle => {
      if ('sheet' in target) {
        const { sheet } = target;
        setSheetText(sheet, text);
        return {
          rule: engine.inspectorSheetRule(sheet, ruleIndexAt(text, at)),
        };
      }
      const { node } = target;
      // The attribute, whose text the engine keeps as written.
      if (text.trim() === '') engine.removeAttribute(node, 'style');
      else engine.setAttribute(node, 'style', text);
      flush();
      return { element: styles(node) };
    };

    return {
      tree: (depth, pierce) => describe(engine.createPage(), depth, pierce),
      locate(wires, inShadow) {
        for (const wire of wires) {
          const node = engine.nodeOf(wire);
          if (node === undefined) continue;
          return inShadow
            ? node
            : ancestry(node).reduce(
              (found, above) => engine.shadowHost(above) ?? found,
              node,
            );
        }
        return undefined;
      },
      box,
      computedStyle(node) {
        checkElement(node);
        return engine.getComputedStyleMap(node, '', 1);
      },
      styles,
      createSheet: () => {
        const sheet = engine.createInspectorSheet('');
        flush();
        this.#texts.set(sheet, '');
        return sheet;
      },
      setSheetText,
      removeSheets: (sheets) => {
        for (const sheet of sheets) {
          engine.removeInspectorSheet(sheet);
          this.#texts.delete(sheet);
        }
        flush();
      },
      editStyles(edits) {
        const texts = new Map<string, string>();
        const planned = edits.map(({ target, range, text }) => {
          const key = JSON.stringify(target);
          const next = replaceRange(
            texts.get(key) ?? textOf(target),
            range,
            text,
          );
          texts.set(key, next.text);
          return () => edit(target, next.text, next.start);
        });
        return planned.map((apply) => apply());
      },
    };
  }
}
