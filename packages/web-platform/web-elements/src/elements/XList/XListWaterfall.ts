/*
// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
*/
import {
  genDomGetter,
  registerAttributeHandler,
  type AttributeReactiveClass,
  registerEventEnableStatusChangeHandler,
} from '../../element-reactive/index.js';
import type { XList } from './XList.js';

const WATERFALL_SLOT = 'waterfall-slot';
const WATERFALL_STYLE = 'waterfall-style';

export class XListWaterfall
  implements InstanceType<AttributeReactiveClass<typeof HTMLElement>>
{
  static observedAttributes = ['list-type'];

  #dom: XList;
  #getListContainer = genDomGetter(() => this.#dom.shadowRoot!, '#content');
  #getLowerThresholdObserver = genDomGetter(
    () => this.#dom.shadowRoot!,
    'div[part="lower-threshold-observer"]',
  );

  #resizeObserver?: ResizeObserver;
  /**
   * Layout sizes of list items, as reported by the ResizeObserver.
   * Unlike getBoundingClientRect(), they ignore ancestor transforms such as
   * `transform: scale()`, so they match the unscaled coordinates that
   * `top`/`left` are written in.
   */
  #itemSizes = new WeakMap<Element, ResizeObserverSize>();
  #childrenObserver: MutationObserver | undefined;

  @registerEventEnableStatusChangeHandler('scrolltolower')
  _handleXEnableHeaderOffsetEvent(enableScrollToLower: boolean) {
    enableScrollToLower
      ? this.#dom.setAttribute('x-enable-scrolltolower-event', '')
      : this.#dom.removeAttribute('x-enable-scrolltolower-event'); // css needs this;

    if (enableScrollToLower) {
      const lower = this.#getLowerThresholdObserver();
      const scrollOrientation = this.#dom.getAttribute('scroll-orientation')
        || 'vertical';
      const listContent = this.#getListContainer();

      // under waterfall, and when the list-item does not have a specified height, obtaining the correct scrollable value takes some time.
      setTimeout(() => {
        if (scrollOrientation === 'vertical') {
          lower.style.setProperty(
            'top',
            // Firefox cannot trigger the bottom IntersectionObserver
            `${String(listContent.scrollHeight - 1)}px`,
            'important',
          );
          // Firefox needs this
          lower.style.setProperty(
            'bottom',
            'unset',
            'important',
          );
        } else {
          lower.style.setProperty(
            'left',
            // Firefox cannot trigger the bottom IntersectionObserver
            `${String(listContent.scrollWidth - 1)}px`,
            'important',
          );
          // Firefox needs this
          lower.style.setProperty(
            'right',
            'unset',
            'important',
          );
        }
      }, 100);
    }
  }

  #createWaterfallContainer = () => {
    const waterfallSlot = document.createElement('slot');
    waterfallSlot.setAttribute('name', `${WATERFALL_SLOT}`);
    this.#dom.shadowRoot?.querySelector('[part=upper-threshold-observer]')
      ?.insertAdjacentElement('afterend', waterfallSlot);
  };

  #layoutListItem = () => {
    const spanCount = parseFloat(
      this.#dom.getAttribute('span-count')
        || this.#dom.getAttribute('column-count')
        || '',
    ) || 1;
    const isScrollVertical = (this.#dom.getAttribute('scroll-orientation')
      || 'vertical') === 'vertical';
    const measurements = new Array(spanCount).fill(0);

    for (let i = 0; i < this.#dom.children.length; i++) {
      const listItem = this.#dom.children[i] as Element;
      const mainAxisGap = getComputedStyle(listItem).getPropertyValue(
        '--list-main-axis-gap',
      );
      const crossAxisGap = getComputedStyle(listItem).getPropertyValue(
        '--list-cross-axis-gap',
      );

      const size = this.#itemSizes.get(listItem);
      const increasedMeasurement = (isScrollVertical
        ? size?.blockSize ?? (listItem as HTMLElement).offsetHeight
        : size?.inlineSize ?? (listItem as HTMLElement).offsetWidth)
        + parseFloat(mainAxisGap);

      if (listItem.getAttribute('full-span') !== null) {
        let longestMeasurement = measurements[0];
        // Find the longest track.
        for (let j = 1; j < spanCount; j++) {
          if (measurements[j] > longestMeasurement) {
            longestMeasurement = measurements[j];
          }
        }
        for (let j = 0; j < spanCount; j++) {
          measurements[j] = longestMeasurement + increasedMeasurement;
        }
        if (isScrollVertical) {
          listItem.setAttribute(
            `${WATERFALL_STYLE}-left`,
            '0',
          );
          listItem.setAttribute(
            `${WATERFALL_STYLE}-top`,
            `${longestMeasurement}px`,
          );
        } else {
          listItem.setAttribute(
            `${WATERFALL_STYLE}-left`,
            `${longestMeasurement}px`,
          );
          listItem.setAttribute(
            `${WATERFALL_STYLE}-top`,
            '0',
          );
        }
      } else {
        let shortestIndex = 0;
        let shortestMeasurement = measurements[0];

        // Find the shortest track.
        for (let j = 1; j < spanCount; j++) {
          if (measurements[j] < shortestMeasurement) {
            shortestIndex = j;
            shortestMeasurement = measurements[j];
          }
        }

        const crossOffset =
          `calc(${shortestIndex} * (100% - ${crossAxisGap} * (${spanCount} - 1))/ ${spanCount} + ${
            Math.max(0, shortestIndex)
          } * ${crossAxisGap})`;
        if (isScrollVertical) {
          listItem.setAttribute(
            `${WATERFALL_STYLE}-left`,
            crossOffset,
          );
          listItem.setAttribute(
            `${WATERFALL_STYLE}-top`,
            `${shortestMeasurement}px`,
          );
        } else {
          listItem.setAttribute(
            `${WATERFALL_STYLE}-left`,
            `${shortestMeasurement}px`,
          );
          listItem.setAttribute(
            `${WATERFALL_STYLE}-top`,
            crossOffset,
          );
        }

        measurements[shortestIndex] += increasedMeasurement;
      }
    }

    for (let i = 0; i < this.#dom.children.length; i++) {
      const listItem = this.#dom.children[i] as HTMLElement;
      listItem.style.setProperty(
        'left',
        listItem.getAttribute(`${WATERFALL_STYLE}-left`),
      );
      listItem.style.setProperty(
        'top',
        listItem.getAttribute(`${WATERFALL_STYLE}-top`),
      );
      listItem.setAttribute('slot', WATERFALL_SLOT);
    }
  };

  constructor(dom: XList) {
    this.#dom = dom;
  }

  #resizeObserverInit = () => {
    this.#resizeObserver?.disconnect();
    this.#resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const size = entry.borderBoxSize?.[0];
        if (size) {
          this.#itemSizes.set(entry.target, size);
        }
      }
      // may cause: Resizeobserver loop completed with undelivered notifications
      // https://developer.mozilla.org/en-US/docs/Web/API/ResizeObserver#observation_errors
      requestAnimationFrame(() => {
        this.#layoutListItem();
      });
    });
    Array.from(this.#dom.children).forEach(element => {
      this.#resizeObserver?.observe(element, { box: 'border-box' });
    });
  };

  @registerAttributeHandler('list-type', true)
  _handlerListType(newVal: string | null) {
    if (newVal === 'waterfall') {
      this.#createWaterfallContainer();

      if (!this.#resizeObserver) {
        this.#resizeObserverInit();
      }

      if (!this.#childrenObserver) {
        this.#childrenObserver = new MutationObserver(
          (mutationList: MutationRecord[]) => {
            const mutation = mutationList?.[0]!;

            if (mutation?.type === 'childList') {
              this.#resizeObserverInit();
            }
          },
        );
        this.#childrenObserver.observe(this.#dom, {
          childList: true,
        });
      }
    } else {
      this.#resizeObserver?.disconnect();
      this.#resizeObserver = undefined;
      this.#childrenObserver?.disconnect();
      this.#childrenObserver = undefined;
      for (let i = 0; i < this.#dom.children.length; i++) {
        const listItem = this.#dom.children[i] as HTMLElement;
        listItem.removeAttribute('slot');
      }
      this.#dom.shadowRoot?.querySelector(`slot[name=${WATERFALL_SLOT}]`)
        ?.remove();
    }
  }
}
