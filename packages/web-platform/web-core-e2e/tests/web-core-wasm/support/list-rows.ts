// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// The rows of a list, which are not all on the page: the card builds a row as it
// comes near the window, and only a built row has an element. How many there are
// and where each one is, the engine alone knows. `listRows` asks it, through an
// `Engine` of its glue over the pointer `tap` has, and gives each row the element
// that draws it, if there is one.

import type { EngineTap } from './engine-tap.js';
import type { CardView } from './card-view.js';
import type { Engine } from '../../../../web-core-wasm/ts/engine/web_core_wasm.js';

type Box = [left: number, top: number, width: number, height: number];

export interface Row {
  /** Where the engine has the row against the box of the list, as it is scrolled. */
  laidOut: Box;
  /** Where the element of the row is drawn. */
  drawn: Box | undefined;
  /** The height of the element `#cell-<number of the row>` in it. */
  cell: number | undefined;
}

/** Where a row is: as it is drawn, or as it is laid out if nothing draws it. */
export const boxOf = ({ drawn, laidOut }: Row): Box => drawn ?? laidOut;

interface EngineRows {
  box: string;
  rows: { rect: string; unbuilt: boolean }[];
}

const ask = async (
  engine: EngineTap,
  card: number,
  selector: string,
): Promise<EngineRows> =>
  engine.worker.evaluate(async ([card, selector]) => {
    const { instance, pointer } = tap.engineOf(card)!;
    // The glue the Worker has loaded for the instance, which is given in the query.
    const glue = performance.getEntriesByType('resource').find(({ name }) =>
      name.endsWith(`?instance=${String(instance + 1)}`)
    )!;
    const module = await import(glue.name) as { Engine: typeof Engine };
    const engine = Object.assign(
      Object.create(module.Engine.prototype) as Engine,
      { __wbg_ptr: pointer },
    );
    const id = tap.run(
      card,
      `__GetElementUniqueID(__QuerySelector(__GetPageElement(), ${
        JSON.stringify(selector)
      }, {}))`,
    ) as number;
    // A copy, because the memory it is a view of may move with the next call.
    const rows = new Float64Array(engine.childElementIds(id).slice().buffer);
    return {
      box: engine.laidOutRect(id)!,
      rows: [...rows].map((row) => ({
        rect: engine.laidOutRect(row)!,
        unbuilt: typeof engine.getAttribute(row, 'l-list-placeholder')
          === 'string',
      })),
    };
  }, [card, selector] as const);

/**
 * The rows of the list `selector` in its order, or none while the page has not
 * applied what the engine has. A caller polls.
 */
export async function listRows(
  card: CardView,
  selector: string,
): Promise<Row[]> {
  const { engine, view } = card;
  const { box, rows } = await ask(engine, await engine.cardOf(view), selector);
  return card.element(selector).evaluate((list, { box, rows }) => {
    /** The numbers of a record: fields of `<length>:<characters>`, of which the first is no number. */
    const rectOf = (record: string): Box => {
      const fields: number[] = [];
      while (record !== '') {
        const colon = record.indexOf(':');
        const end = colon + 1 + Number(record.slice(0, colon));
        fields.push(Number(record.slice(colon + 1, end)));
        record = record.slice(end);
      }
      return fields.slice(1) as Box;
    };
    const elements = [...list.children]
      .filter((child) => !child.hasAttribute('l-extent'))
      .map((child) =>
        child.hasAttribute('l-sticky') ? child.firstElementChild! : child
      );
    const built = rows.filter(({ unbuilt }) => !unbuilt);
    if (built.length !== elements.length) return [];
    const elementOf = new Map(built.map((row, at) => [row, elements[at]!]));
    const [x, y] = rectOf(box);
    const around = list.getBoundingClientRect();
    return rows.map((row, at): Row => {
      const [left, top, width, height] = rectOf(row.rect);
      const laidOut: Box = [
        left - x - list.scrollLeft,
        top - y - list.scrollTop,
        width,
        height,
      ];
      const element = elementOf.get(row);
      if (element === undefined) {
        return { laidOut, drawn: undefined, cell: undefined };
      }
      const rect = element.getBoundingClientRect();
      return {
        laidOut,
        drawn: [
          rect.left - around.left,
          rect.top - around.top,
          rect.width,
          rect.height,
        ],
        cell: element.querySelector<HTMLElement>(`#cell-${at}`)?.offsetHeight,
      };
    });
  }, { box, rows });
}
