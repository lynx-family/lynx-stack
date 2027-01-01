// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// What the specs of compiled cards share: `card`, a case of `tests/reactlynx/` in
// a view of 400 px by 400 px at the origin of the page, with the calls that read
// what the view draws and that scroll it. The size is the spec's and not that of
// the window, so a spec can state every box of a card in px.
//
// A node is named by a selector in the shadow root of the view. The page adds
// elements of its own inside those of the card's nodes (`l-extent` and others),
// which `children` leaves out, so that it answers the nodes the card has.
//
// When a test ends the views are removed, and the engine of each has to be freed
// once.

import type { Locator } from '@playwright/test';

import { expect } from '../../../fixtures.js';
import { test as base } from './engine-tap.js';
import { openRuntimePage } from './runtime-page.js';
import { Scrolling } from './scroll.js';
import { addView, drawn } from './view.js';

/** The place and the size of the view. */
export const STYLE =
  'position: absolute; left: 0; top: 0; width: 400px; height: 400px';

export const urlOf = (casename: string): string =>
  `/dist/${casename}.web.bundle`;

/** Left, top, width and height in units of the size of the parent. */
export type Part = [left: number, top: number, width: number, height: number];

export class CardView extends Scrolling {
  override get view(): Locator {
    return this.page.locator('#view');
  }

  /** Opens the page and shows the case `casename` at the place `style` gives it. Answers once it has its first content. */
  async show(casename: string, style = STYLE): Promise<void> {
    await openRuntimePage(this.page);
    await drawn(await addView(this.page, 'view', urlOf(casename), style));
  }

  /** The element of the node `selector`. */
  element(selector: string): Locator {
    return this.view.locator(selector).first();
  }

  /** The value of `expression` in the scope of the card. */
  run<T>(expression: string): Promise<T> {
    return this.engine.run<T>(expression, this.view);
  }

  /** Calls a UI method of a node, and answers what its callback is given. */
  invoke(selector: string, method: string, params: object): Promise<unknown> {
    return this.run(
      `new Promise((resolve) => {
        const element = __QuerySelector(__GetPageElement(), ${
        JSON.stringify(selector)
      }, {})
        __InvokeUIMethod(element, ${JSON.stringify(method)}, ${
        JSON.stringify(params)
      }, resolve)
        __FlushElementTree()
      })`,
    );
  }

  /** The value of each of the CSS properties `names` for the node `selector`. */
  styles(selector: string, names: string[]): Promise<string[]> {
    return this.element(selector).evaluate((element, names) => {
      const style = getComputedStyle(element);
      return names.map((name) => style.getPropertyValue(name));
    }, names);
  }

  /** The value of `property` for every element that draws characters, in the node `within` if there is one. */
  textStyles(property: string, within?: string): Promise<string[]> {
    return this.view.evaluate(
      ({ shadowRoot }, { property, within }) =>
        [...(within === undefined
          ? shadowRoot!
          : shadowRoot!.querySelector(within)!)
          .querySelectorAll('[l-run], [l-loose]')]
          .filter((run) => run.textContent !== '')
          .map((run) => getComputedStyle(run).getPropertyValue(property)),
      { property, within },
    );
  }

  /** Whether the node `selector` has an element that is drawn, which one with skipped contents around it is not. */
  isDrawn(selector: string): Promise<boolean> {
    return this.view.evaluate(
      ({ shadowRoot }, selector) =>
        shadowRoot!.querySelector(selector)
          ?.checkVisibility({ contentVisibilityAuto: true }) ?? false,
      selector,
    );
  }

  async expectDrawn(selector: string, is = true): Promise<void> {
    await expect.poll(() => this.isDrawn(selector), { message: selector })
      .toBe(is);
  }

  /** The element the browser scrolls for the node `selector`: its own, or the first one in it. */
  scrollerOf(selector: string): Locator {
    return this.view.locator(
      `${selector}:has(> [l-extent]), ${selector} :has(> [l-extent])`,
    ).first();
  }

  /** Scrolls the node `selector` as a script of the page does, at once. */
  async scroll(
    selector: string,
    to: { left?: number; top?: number },
  ): Promise<void> {
    await this.scrollerOf(selector).evaluate((element, to) => {
      element.scrollTo({ ...to, behavior: 'instant' });
    }, to);
  }

  /** That the scroller of `selector` comes to an offset. */
  async expectOffset(
    selector: string,
    left: number,
    top: number,
  ): Promise<void> {
    await expect.poll(() =>
      this.scrollerOf(selector).evaluate((
        { scrollLeft, scrollTop },
      ) => [scrollLeft, scrollTop])
    ).toEqual([left, top]);
  }

  /**
   * That the nodes in the scroller of `selector` come to be drawn at `parts` of
   * its box, to a thousandth of its size.
   */
  async expectParts(selector: string, parts: Part[]): Promise<void> {
    const host = this.element(selector);
    const scroller = await this.scrollerOf(selector).elementHandle();
    await expect.poll(() =>
      host.evaluate((host, scroller) => {
        const around = host.getBoundingClientRect();
        return [...scroller!.children]
          .filter((child) =>
            !child.matches('[l-extent], [l-text], [l-break], [l-hang]')
          )
          .map((child) =>
            child.hasAttribute('l-sticky') ? child.firstElementChild! : child
          )
          .map((child) => {
            const { left, top, width, height } = child.getBoundingClientRect();
            return [
              (left - around.left) / around.width,
              (top - around.top) / around.height,
              width / around.width,
              height / around.height,
              // `+ 0` makes a -0 a 0.
            ].map((part) => Math.round(part * 1000) / 1000 + 0);
          });
      }, scroller)
    ).toEqual(parts);
  }
}

export const test = base.extend<{ card: CardView }>({
  card: async ({ page, engine }, use) => {
    await use(new CardView(page, engine));
    await engine.end();
  },
});
