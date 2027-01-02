// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// What the background script asks of elements: `lynx.createSelectorQuery()`, the
// element of `lynx.getElementById()` and the component calls of lynx-core.
//
// web-core answers these with a handler for each over its DOM
// (`web-core/ts/client/mainthread/crossThreadHandlers/`). Here they are functions
// over the Element PAPI, so an element answers the background script what it
// answers the main-thread script, and a UI method takes the same way from both.
//
// The scope of a selector is web-core's: the page's element matches a selector of
// the whole page, and a component or an element that is the scope does not match.
// Two queries are answered that web-core refuses, as on native: the empty
// selector of `selectRoot()` is the scope itself, and a legacy React ref is
// looked up by its attribute. `fields()` also gives every field of native Lynx,
// where web-core gives `id`, `dataset` and `tag`.

import type { BackgroundRequests, NodeSelection } from './background-calls.js';
import { type ElementPapi, keyframeList } from './element-papi.js';
import type {
  AnimationTiming,
  ElementAnimation,
  WebCoreWasmNative,
} from './native.js';

/** web-core's `ErrorCode`. */
const SUCCESS = 0;
const UNKNOWN = 1;
const NODE_NOT_FOUND = 2;
const SELECTOR_NOT_SUPPORTED = 5;

const STATUS_TEXT: Record<number, string> = {
  [SUCCESS]: 'success',
  [NODE_NOT_FOUND]: 'node not found',
  [SELECTOR_NOT_SUPPORTED]: 'selector not supported',
};

/** web-core's `IdentifierType`. */
const ID_SELECTOR = 0;
const REF_ID = 1;
const UNIQUE_ID = 2;

/** web-core's `AnimationOperation`. */
const START = 0;
const PLAY = 1;
const PAUSE = 2;
const CANCEL = 3;
const FINISH = 4;

/** The timing of `Element.animate()` under the names of the standard, which the background script gives it by. */
function standardTiming(
  {
    duration = 'auto',
    delay = 0,
    endDelay = 0,
    iterationStart = 0,
    iterations = 1,
    direction = 'normal',
    fill = 'auto',
    easing = 'linear',
  }: Record<string, unknown> = {},
): AnimationTiming {
  return {
    duration: duration === 'auto' ? 0 : Number(duration),
    delay: Number(delay),
    endDelay: Number(endDelay),
    iterationStart: Number(iterationStart),
    iterations: Number(iterations),
    direction: String(direction),
    fill: String(fill),
    easing: String(easing),
  };
}

/** The requests of the background script that `createBackgroundQueries` answers. */
type BackgroundQueries = Pick<
  BackgroundRequests,
  | 'getFields'
  | 'getPathInfo'
  | 'invokeUIMethod'
  | 'setNativeProps'
  | 'triggerElementMethod'
  | 'selectComponent'
  | 'triggerComponentEvent'
>;

/** Makes what answers the background script of one card about its elements. */
export function createBackgroundQueries(
  {
    animateElement,
    childElementIds,
    dispatchCustomEvent,
    supportsStyleProperty,
  }: Pick<
    WebCoreWasmNative,
    | 'animateElement'
    | 'childElementIds'
    | 'dispatchCustomEvent'
    | 'supportsStyleProperty'
  >,
  papi: ElementPapi,
): BackgroundQueries {
  const {
    __WebCoreWasmElementByComponentId: elementByComponentId,
    __WebCoreWasmElementByUniqueId: elementByUniqueId,
    __WebCoreWasmQueryElements: queryElements,
  } = papi;

  /** The elements of a selection. A first match that is not there is `NODE_NOT_FOUND`, and a list may be empty. */
  function select(
    { type, identifier, componentId, firstOnly, rootUniqueId }: NodeSelection,
  ): { code: number; elements: object[] } {
    const failed = (code: number) => ({ code, elements: [] });
    const scope = rootUniqueId
      ? elementByUniqueId(rootUniqueId)
      : componentId
      ? elementByComponentId(componentId)
      : papi.__GetPageElement();
    if (scope === undefined) return failed(NODE_NOT_FOUND);
    let elements: object[];
    if (type === UNIQUE_ID) {
      const element = elementByUniqueId(Number(identifier));
      elements = element === undefined ? [] : [element];
    } else if (identifier === '') {
      elements = [scope];
    } else {
      const selector = type === REF_ID
        ? `[react-ref=${JSON.stringify(identifier)}]`
        : identifier;
      const inclusive = rootUniqueId || componentId ? 0 : 1;
      try {
        elements = queryElements(scope, selector, firstOnly ? 1 : 0, inclusive);
      } catch {
        return failed(SELECTOR_NOT_SUPPORTED);
      }
    }
    return elements.length === 0 && (firstOnly || type === UNIQUE_ID)
      ? failed(NODE_NOT_FOUND)
      : { code: SUCCESS, elements };
  }

  /** The element's place among the element children of its parent, 0 without one. */
  function indexOf(element: object): number {
    const parent = papi.__GetParent(element);
    return parent === null ? 0 : childElementIds(
      papi.__GetElementUniqueID(parent),
    ).indexOf(papi.__GetElementUniqueID(element));
  }

  const fieldReaders: Record<string, (element: object) => unknown> = {
    id: (element) => papi.__GetID(element) ?? '',
    dataset: papi.__GetDataset,
    dataSet: papi.__GetDataset,
    tag: papi.__GetTag,
    unique_id: papi.__GetElementUniqueID,
    name: (element) => papi.__GetAttributeByName(element, 'name') ?? '',
    class: papi.__GetClasses,
    index: indexOf,
    attribute: (element) =>
      Object.fromEntries(
        Object.entries(papi.__GetAttributes(element)).filter(([name]) =>
          !['id', 'class', 'style'].includes(name) && !name.startsWith('data-')
        ),
      ),
  };

  const getFields: BackgroundRequests['getFields'] = (nodes, fields) => {
    const { code, elements } = select(nodes);
    const data = elements.map((element) =>
      Object.fromEntries(
        fields.filter((field) => Object.hasOwn(fieldReaders, field))
          .map((field) => [field, fieldReaders[field]!(element)]),
      )
    );
    return {
      data: nodes.firstOnly ? data[0] ?? null : data,
      status: { code, data: STATUS_TEXT[code]! },
    };
  };

  /** web-core answers one path, the last match's. */
  const getPathInfo: BackgroundRequests['getPathInfo'] = (nodes) => {
    const { code, elements } = select(nodes);
    const last = elements.at(-1);
    if (last === undefined) return { code: code || UNKNOWN, data: undefined };
    const path: Record<string, unknown>[] = [];
    for (
      let element: object | null = last;
      element !== null;
      element = papi.__GetParent(element)
    ) {
      path.push({
        tag: papi.__GetTag(element),
        id: papi.__GetID(element) || undefined,
        class: papi.__GetAttributeByName(element, 'class') || undefined,
        dataSet: papi.__GetDataset(element),
        index: indexOf(element),
      });
    }
    return { code, data: { path } };
  };

  const invokeUIMethod: BackgroundRequests['invokeUIMethod'] = async (
    node,
    method,
    params,
  ) => {
    const { code, elements: [element] } = select(node);
    return element === undefined
      ? { code, data: undefined }
      : await new Promise((resolve) => {
        papi.__InvokeUIMethod(element, method, params, resolve);
      });
  };

  /** A name CSS has is set as a style and any other as an attribute. The text of a `text` is its `raw-text`'s. */
  const setNativeProps: BackgroundRequests['setNativeProps'] = (
    nodes,
    props,
  ) => {
    for (const selected of select(nodes).elements) {
      for (const [name, value] of Object.entries(props)) {
        let element = selected;
        if (name === 'text' && papi.__GetTag(element) === 'text') {
          const first = papi.__FirstElement(element);
          if (first !== null && papi.__GetTag(first) === 'raw-text') {
            element = first;
          }
        }
        if (supportsStyleProperty(name)) {
          papi.__AddInlineStyle(element, name, value);
        } else papi.__SetAttribute(element, name, value);
      }
    }
    papi.__FlushElementTree();
  };

  /**
   * The animations the background script started, by the name lynx-core gave each.
   * The main thread's are apart (`__ElementAnimate`), as in web-core: each thread
   * numbers its names from 0. A START does not end the animation of that name.
   */
  const animations = new Map<string, ElementAnimation>();

  const triggerElementMethod: BackgroundRequests['triggerElementMethod'] = (
    ...[method, selector, options]
  ) => {
    const find = () =>
      select({
        type: ID_SELECTOR,
        identifier: selector,
        componentId: '',
        firstOnly: true,
        rootUniqueId: undefined,
      }).elements[0];
    if (method === 'setProperty') {
      const element = find();
      if (element === undefined) return;
      for (const [name, value] of Object.entries(options)) {
        papi.__AddInlineStyle(element, name, value);
      }
      return;
    }
    const { operation, id, keyframes, timingOptions } = options;
    const current = animations.get(id);
    switch (operation) {
      case START: {
        animations.delete(id);
        const element = find();
        if (element === undefined) return;
        animations.set(
          id,
          animateElement(
            papi.__GetElementUniqueID(element),
            keyframeList(keyframes),
            standardTiming(timingOptions),
          ),
        );
        return;
      }
      case PLAY:
        current?.play();
        return;
      case PAUSE:
        current?.pause();
        return;
      case CANCEL:
        current?.cancel();
        animations.delete(id);
        return;
      case FINISH:
        current?.finish();
        animations.delete(id);
        return;
    }
  };

  const selectComponent: BackgroundRequests['selectComponent'] = (
    componentId,
    idSelector,
    single,
  ) => {
    const last = select({
      type: ID_SELECTOR,
      identifier: idSelector,
      // The id ReactLynx gives the page.
      componentId: componentId === 'card' ? '0' : componentId,
      firstOnly: single,
      rootUniqueId: undefined,
    }).elements.at(-1);
    return last === undefined ? [] : [papi.__GetComponentID(last)];
  };

  const triggerComponentEvent: BackgroundRequests['triggerComponentEvent'] = (
    name,
    { componentId, eventOption, eventDetail },
  ) => {
    const element = elementByComponentId(componentId);
    if (element === undefined) return;
    dispatchCustomEvent(
      papi.__GetElementUniqueID(element),
      name,
      Boolean(eventOption.bubbles),
      eventDetail,
    );
  };

  return {
    getFields,
    getPathInfo,
    invokeUIMethod,
    setNativeProps,
    triggerElementMethod,
    selectComponent,
    triggerComponentEvent,
  };
}
