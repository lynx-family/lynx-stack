import { wasmInstance } from '../../wasm.js';
import { setElementPropertyOrAttribute } from '../utils/setElementPropertyOrAttribute.js';

import {
  AnimationOperation,
  LYNX_TAG_TO_HTML_TAG_MAP,
  LYNX_TIMING_FLAG_ATTRIBUTE,
  lynxDefaultDisplayLinearAttribute,
  lynxDefaultOverflowVisibleAttribute,
  lynxDisposedAttribute,
  lynxEnableCSSInheritanceAttribute,
  lynxEntryNameAttribute,
  uniqueIdSymbol,
} from '../../../constants.js';
import {
  __SwapElement,
  __AppendElement,
  __ElementIsEqual,
  __FirstElement,
  __GetChildren,
  __GetParent,
  __InsertElementBefore,
  __LastElement,
  __NextElement,
  __RemoveElement,
  __ReplaceElement,
  __ReplaceElements,
  __GetAttributes,
  __GetAttributeNames,
  __GetAttributeByName,
  __GetComputedStyleByKey,
  __GetID,
  __SetID,
  __GetTag,
  __GetClasses,
  __SetClasses,
  __AddClass,
  __MarkTemplateElement,
  __MarkPartElement,
  __GetElementUniqueID,
  __GetTemplateParts,
  __UpdateListCallbacks,
  __QuerySelector,
  __QuerySelectorAll,
} from './pureElementPAPIs.js';
import type {
  AddEventPAPI,
  DecoratedHTMLElement,
  ElementPAPIs,
  SetCSSIdPAPI,
  UpdateListInfoAttributeValue,
} from '../../../types/index.js';
import type { WASMJSBinding } from './WASMJSBinding.js';
import { createElementEventListenerAPIs } from './createElementEventListenerAPIs.js';
import { requestIdleCallbackImpl } from '../utils/requestIdleCallback.js';

const {
  MainThreadWasmContext,
  add_inline_style_raw_string_key,
  set_inline_styles_number_key,
  set_inline_styles_in_str,
  set_inline_styles_in_key_value_vec,
} = wasmInstance;

// List callbacks address the last submitted order. If several updates arrive
// before the microtask, only mount rows that survive at their final positions.
function mergeListUpdates(
  childCount: number,
  updates: UpdateListInfoAttributeValue[],
): UpdateListInfoAttributeValue {
  if (updates.length === 1) return updates[0]!;

  // Each entry is an original DOM index, or null for a pending insertion.
  let rows: (number | null)[] = Array.from({ length: childCount }, (_, i) => i);
  for (const { removeAction, insertAction } of updates) {
    const removed = new Set(removeAction);
    const retained = rows.filter((_, i) => !removed.has(i));
    const inserted = new Set(insertAction.map(action => action.position));
    let next = 0;
    rows = Array.from(
      { length: retained.length + inserted.size },
      (_, i) => inserted.has(i) ? null : retained[next++]!,
    );
  }
  const retained = new Set(rows);
  const removeAction: number[] = [];
  const insertAction: { position: number }[] = [];
  for (let i = 0; i < childCount; i++) {
    if (!retained.has(i)) removeAction.push(i);
  }
  rows.forEach((row, position) => {
    if (row === null) insertAction.push({ position });
  });
  return { removeAction, insertAction };
}

function dispatchLynxViewLoadEvent(
  host: HTMLElement & { url?: string },
  timing?: Record<string, number>,
) {
  host.dispatchEvent(
    new CustomEvent('load', {
      detail: {
        statusCode: 0,
        statusMessage: 'success',
        url: host.url ?? '',
        ...(timing ? { timing } : {}),
      },
      bubbles: true,
      cancelable: true,
      composed: true,
    }),
  );
}

export function createElementAPI(
  rootDom: ShadowRoot,
  mtsBinding: WASMJSBinding,
  config_enable_css_selector: boolean,
  config_default_display_linear: boolean,
  config_default_overflow_visible: boolean,
  transform_vw: boolean,
  transform_vh: boolean,
  transform_rem: boolean,
  transform_sp: boolean,
  config_enable_css_inheritance = false,
): ElementPAPIs {
  let wasmContext = new MainThreadWasmContext(
    rootDom,
    mtsBinding,
    config_enable_css_selector,
  );
  let page: DecoratedHTMLElement | undefined = undefined;
  const pendingListUpdates = new WeakMap<
    HTMLElement,
    UpdateListInfoAttributeValue[]
  >();
  const timingFlags: string[] = [];
  let disposed = false;

  mtsBinding.wasmContext = wasmContext;
  mtsBinding.disposeWasmContext = () => {
    if (disposed) return;
    disposed = true;
    if (wasmContext) {
      wasmContext.free();
      // @ts-expect-error It's better to throw an Error than triggering an use-after-free of rust struct
      wasmContext = null;
    }
    page = undefined;
    timingFlags.length = 0;
  };

  const __SetCSSId: SetCSSIdPAPI = (elements, cssId, entryName) => {
    const uniqueIds = elements.map(
      (element) => {
        return (element as DecoratedHTMLElement)[uniqueIdSymbol];
      },
    );
    return wasmContext.set_css_id(
      new Uint32Array(uniqueIds),
      cssId ?? 0,
      entryName,
    );
  };
  const __AddEvent: AddEventPAPI = (
    element,
    eventType,
    eventName,
    frameworkCrossThreadIdentifier,
  ) => {
    const uniqueId = (element as DecoratedHTMLElement)[uniqueIdSymbol];
    if (typeof frameworkCrossThreadIdentifier === 'string') {
      wasmContext.add_cross_thread_event(
        uniqueId,
        eventType,
        eventName,
        frameworkCrossThreadIdentifier,
      );
    } else if (frameworkCrossThreadIdentifier == null) {
      wasmContext.add_cross_thread_event(
        uniqueId,
        eventType,
        eventName,
        undefined,
      );
      wasmContext.add_run_worklet_event(
        uniqueId,
        eventType,
        eventName,
        undefined,
      );
    } else if (typeof frameworkCrossThreadIdentifier === 'object') {
      wasmContext.add_run_worklet_event(
        uniqueId,
        eventType,
        eventName,
        frameworkCrossThreadIdentifier,
      );
    }
    if (eventName === 'uiappear' || eventName === 'uidisappear') {
      const element = wasmContext.get_dom_by_unique_id(uniqueId)?.deref() as
        | HTMLElement
        | undefined;
      if (element) {
        mtsBinding.markExposureRelatedElementByUniqueId(
          element,
          frameworkCrossThreadIdentifier != null,
        );
      }
    }
  };
  const { __AddEventListener, __RemoveEventListener, __RemoveEventListeners } =
    createElementEventListenerAPIs(mtsBinding);
  return {
    __AddEventListener,
    __RemoveEventListener,
    __RemoveEventListeners,
    __CreateView(parentComponentUniqueId: number) {
      const dom = document.createElement('x-view') as DecoratedHTMLElement;
      dom[uniqueIdSymbol] = wasmContext.create_element_common(
        parentComponentUniqueId,
        dom,
        new WeakRef(dom),
      );
      return dom;
    },
    __CreateText(parentComponentUniqueId) {
      const dom = document.createElement('x-text') as DecoratedHTMLElement;
      dom[uniqueIdSymbol] = wasmContext.create_element_common(
        parentComponentUniqueId,
        dom,
        new WeakRef(dom),
      );
      return dom;
    },
    __CreateImage(parentComponentUniqueId) {
      const dom = document.createElement('x-image') as DecoratedHTMLElement;
      dom[uniqueIdSymbol] = wasmContext.create_element_common(
        parentComponentUniqueId,
        dom,
        new WeakRef(dom),
      );
      return dom;
    },
    __CreateFrame(parentComponentUniqueId) {
      const dom = document.createElement(
        LYNX_TAG_TO_HTML_TAG_MAP['frame']!,
      ) as DecoratedHTMLElement;
      dom[uniqueIdSymbol] = wasmContext.create_element_common(
        parentComponentUniqueId,
        dom,
        new WeakRef(dom),
      );
      return dom;
    },
    __CreateRawText(text) {
      const dom = document.createElement('raw-text') as DecoratedHTMLElement;
      dom.setAttribute('text', text);
      dom[uniqueIdSymbol] = wasmContext.create_element_common(
        -1,
        dom,
        new WeakRef(dom),
      );
      return dom;
    },
    __CreateScrollView(parentComponentUniqueId) {
      const dom = document.createElement('scroll-view') as DecoratedHTMLElement;

      dom[uniqueIdSymbol] = wasmContext.create_element_common(
        parentComponentUniqueId,
        dom,
        new WeakRef(dom),
      );
      return dom;
    },
    __CreateElement(tagName, parentComponentUniqueId) {
      const dom = document.createElement(
        LYNX_TAG_TO_HTML_TAG_MAP[tagName] ?? tagName,
      ) as DecoratedHTMLElement;
      dom[uniqueIdSymbol] = wasmContext.create_element_common(
        parentComponentUniqueId,
        dom,
        new WeakRef(dom),
      );
      return dom;
    },
    __CreateComponent(
      parentComponentUniqueId,
      componentID,
      componentCSSID,
      entryName,
      name,
    ) {
      const dom = document.createElement('x-view') as DecoratedHTMLElement;
      dom[uniqueIdSymbol] = wasmContext.create_element_common(
        parentComponentUniqueId,
        dom,
        new WeakRef(dom),
        componentCSSID,
        componentID,
      );
      if (entryName && entryName !== '__Card__') {
        dom.setAttribute(lynxEntryNameAttribute, entryName);
      }
      if (name) {
        dom.setAttribute('name', name);
      }
      return dom;
    },
    __CreateWrapperElement(parentComponentUniqueId) {
      const dom = document.createElement(
        'lynx-wrapper',
      ) as DecoratedHTMLElement;
      dom[uniqueIdSymbol] = wasmContext.create_element_common(
        parentComponentUniqueId,
        dom,
        new WeakRef(dom),
      );
      return dom;
    },
    __CreateList(parentComponentUniqueId, componentAtIndex, enqueueComponent) {
      const dom = document.createElement('x-list') as DecoratedHTMLElement;
      dom.componentAtIndex = componentAtIndex;
      dom.enqueueComponent = enqueueComponent;
      dom[uniqueIdSymbol] = wasmContext.create_element_common(
        parentComponentUniqueId,
        dom,
        new WeakRef(dom),
      );
      return dom;
    },
    __CreatePage(componentID, componentCSSID) {
      if (page) return page;
      const dom = document.createElement(
        'div',
      ) as HTMLElement as DecoratedHTMLElement;
      dom[uniqueIdSymbol] = wasmContext.create_element_common(
        0,
        dom,
        new WeakRef(dom),
        componentCSSID,
        componentID,
      );
      wasmContext.set_page_element_unique_id(dom[uniqueIdSymbol]);
      if (config_default_overflow_visible) {
        dom.setAttribute(lynxDefaultOverflowVisibleAttribute, 'true');
      }
      if (!config_default_display_linear) {
        dom.setAttribute(lynxDefaultDisplayLinearAttribute, 'false');
      }
      dom.setAttribute('part', 'page');
      if (config_enable_css_inheritance) {
        dom.setAttribute(lynxEnableCSSInheritanceAttribute, 'true');
      }
      page = dom;
      return dom;
    },
    __SetClasses: config_enable_css_selector
      ? __SetClasses
      : ((element, classname) => {
        __SetClasses(element, classname);
        const uniqueId = (element as DecoratedHTMLElement)[uniqueIdSymbol];
        wasmContext.update_css_og_style(
          uniqueId,
          element.getAttribute(lynxEntryNameAttribute),
        );
      }),
    __SetCSSId,
    __AddInlineStyle: (
      element,
      key,
      value,
    ) => {
      let valStr: string | null = null;
      if (value != null) {
        valStr = value.toString();
      }
      if (typeof key === 'number') {
        return set_inline_styles_number_key(
          element,
          key,
          valStr,
        );
      } else {
        return add_inline_style_raw_string_key(
          element,
          key.toString(),
          valStr,
        );
      }
    },
    __SetInlineStyles: (
      element,
      value,
    ) => {
      if (!value) {
        element.removeAttribute('style');
      } else {
        if (typeof value === 'string') {
          if (
            !set_inline_styles_in_str(
              element,
              value,
              transform_vw,
              transform_vh,
              transform_rem,
              transform_sp,
            )
          ) {
            element.setAttribute('style', value);
          }
        } else if (!value) {
          element.removeAttribute('style');
        } else {
          const vec: string[] = [];
          for (const [k, v] of Object.entries(value)) {
            if (v != null) {
              vec.push(k, v.toString());
            }
          }
          set_inline_styles_in_key_value_vec(
            element,
            vec,
            transform_vw,
            transform_vh,
            transform_rem,
            transform_sp,
          );
        }
      }
    },
    __AddConfig: (element, type, value) => {
      const uniqueId = (element as DecoratedHTMLElement)[uniqueIdSymbol];
      const config = wasmContext.get_config(uniqueId);
      // @ts-ignore
      config[type] = value;
    },
    __UpdateComponentInfo: (element, componentInfo) => {
      const uniqueId = (element as DecoratedHTMLElement)[uniqueIdSymbol];
      const { componentID, cssID, entry, name } = componentInfo;
      if (name) {
        element.setAttribute('name', name);
      } else {
        element.removeAttribute('name');
      }
      wasmContext.update_component_id(
        uniqueId,
        componentID,
      );
      if (cssID !== undefined) {
        wasmContext.update_component_css_id(uniqueId, cssID);
        if (entry) {
          element.setAttribute(lynxEntryNameAttribute, entry);
        }
      }
    },
    __UpdateComponentID: (element, componentID) => {
      const uniqueId = (element as DecoratedHTMLElement)[uniqueIdSymbol];
      wasmContext.update_component_id(uniqueId, componentID);
    },
    __GetConfig: (element) => {
      const uniqueId = (element as DecoratedHTMLElement)[uniqueIdSymbol];
      return wasmContext.get_config(uniqueId) as any;
    },
    __SetConfig: (element, config) => {
      const uniqueId = (element as DecoratedHTMLElement)[uniqueIdSymbol];
      wasmContext.set_config(uniqueId, config);
    },
    __GetElementConfig: (element) => {
      const uniqueId = (element as DecoratedHTMLElement)[uniqueIdSymbol];
      return wasmContext.get_element_config(uniqueId) as any;
    },
    __GetComponentID: (element) => {
      const uniqueId = (element as DecoratedHTMLElement)[uniqueIdSymbol];
      return wasmContext.get_component_id(uniqueId);
    },
    __SetDataset: (element, dataset) => {
      const uniqueId = (element as DecoratedHTMLElement)[uniqueIdSymbol];
      wasmContext.set_dataset(uniqueId, element, dataset);
    },
    __AddDataset: (element, key, value) => {
      const uniqueId = (element as DecoratedHTMLElement)[uniqueIdSymbol];
      if (value) {
        element.setAttribute(
          `data-${key}`,
          typeof value === 'object' ? JSON.stringify(value) : value.toString(),
        );
      } else {
        element.removeAttribute(`data-${key}`);
      }
      wasmContext.add_dataset(uniqueId, key, value);
    },
    __GetDataset: (element) => {
      const uniqueId = (element as DecoratedHTMLElement)[uniqueIdSymbol];
      return Object.assign(
        Object.create(null),
        wasmContext.get_dataset(uniqueId) as any,
      );
    },
    __GetDataByKey: (element, key) => {
      const uniqueId = (element as DecoratedHTMLElement)[uniqueIdSymbol];
      return wasmContext.get_data_by_key(uniqueId, key);
    },
    __SetAttribute(element, name, value) {
      if (name === 'update-list-info') {
        const update = value as UpdateListInfoAttributeValue;
        const pending = pendingListUpdates.get(element);
        if (pending) {
          pending.push(update);
          return;
        }
        const updates = [update];
        pendingListUpdates.set(element, updates);
        queueMicrotask(() => {
          pendingListUpdates.delete(element);
          if (disposed) return;
          const { insertAction, removeAction } = mergeListUpdates(
            element.children.length,
            updates,
          );
          const componentAtIndex =
            (element as DecoratedHTMLElement).componentAtIndex;
          const enqueueComponent =
            (element as DecoratedHTMLElement).enqueueComponent;
          const uniqueId = __GetElementUniqueID(element);

          removeAction.forEach((position, i) => {
            const removedEle = element.children[position - i] as HTMLElement;
            if (removedEle) {
              const sign = __GetElementUniqueID(removedEle);
              enqueueComponent?.(element, uniqueId, sign);
              element.removeChild(removedEle);
            }
          });
          for (const action of insertAction) {
            const childSign = componentAtIndex?.(
              element,
              uniqueId,
              action.position,
              0,
              false,
            ) as number | undefined;
            if (typeof childSign === 'number') {
              const childElement = wasmContext.get_dom_by_unique_id(childSign)
                ?.deref() as HTMLElement | undefined;
              if (childElement) {
                const referenceNode = element.children[action.position];
                if (referenceNode !== childElement) {
                  element.insertBefore(childElement, referenceNode || null);
                }
              }
            }
          }
        });
      } else {
        setElementPropertyOrAttribute(element, name, value);
        if (name === 'exposure-id') {
          if (value != null) {
            mtsBinding.markExposureRelatedElementByUniqueId(
              element as HTMLElement,
              true,
            );
          } else {
            mtsBinding.markExposureRelatedElementByUniqueId(
              element as HTMLElement,
              false,
            );
          }
        } else if (name === LYNX_TIMING_FLAG_ATTRIBUTE) {
          timingFlags.push(String(value));
        }
      }
    },
    __AddEvent,
    __GetEvent: (element, eventType, eventName) => {
      const uniqueId = (element as DecoratedHTMLElement)[uniqueIdSymbol];
      return wasmContext.get_event(uniqueId, eventType, eventName);
    },
    __GetEvents: (element) => {
      const uniqueId = (element as DecoratedHTMLElement)[uniqueIdSymbol];
      return wasmContext.get_events(uniqueId) as any;
    },
    __SetEvents: (element, events) => {
      for (const event of events) {
        __AddEvent(
          element,
          event.type,
          event.name,
          event.function,
        );
      }
    },
    __GetPageElement: () => page,
    __AppendElement,
    __ElementIsEqual,
    __FirstElement,
    __GetChildren,
    __GetParent,
    __InsertElementBefore,
    __LastElement,
    __NextElement,
    __RemoveElement,
    __ReplaceElement,
    __GetAttributes,
    __GetAttributeNames,
    __GetAttributeByName,
    __GetComputedStyleByKey,
    __ReplaceElements,
    __GetID,
    __SetID,
    __GetTag,
    __AddClass: config_enable_css_selector
      ? __AddClass
      : ((element, className) => {
        __AddClass(element, className);
        const uniqueId = __GetElementUniqueID(element);
        const entryName = element.getAttribute(lynxEntryNameAttribute);
        wasmContext.update_css_og_style(uniqueId, entryName);
      }),
    __GetClasses,
    __MarkTemplateElement,
    __MarkPartElement,
    __GetTemplateParts,
    __GetElementUniqueID,
    __UpdateListCallbacks,
    __SwapElement,
    __ElementAnimate: (() => {
      const animationMap = new Map<string, Animation>();
      const mapTimingOptions = (
        options?: Record<string, string | number>,
      ): KeyframeAnimationOptions | undefined => {
        if (!options) return undefined;
        const result: KeyframeAnimationOptions = {};
        if ('duration' in options) {
          result.duration = Number(options['duration']);
        }
        if ('delay' in options) result.delay = Number(options['delay']);
        if ('direction' in options) {
          result.direction = options['direction'] as PlaybackDirection;
        }
        if ('iterationCount' in options) {
          result.iterations = options['iterationCount'] === 'infinite'
            ? Infinity
            : Number(options['iterationCount']);
        }
        if ('fillMode' in options) {
          result.fill = options['fillMode'] as FillMode;
        }
        if ('timingFunction' in options) {
          result.easing = options['timingFunction'] as string;
        }
        return result;
      };
      return (element: HTMLElement, args: any) => {
        const [operation, name] = args;
        switch (operation) {
          case AnimationOperation.START: {
            const keyframes = args[2];
            const options = args[3];
            animationMap.get(name)?.cancel();
            const animation = element.animate(
              keyframes as Keyframe[],
              mapTimingOptions(options),
            );
            animation.oncancel = animation.onfinish = () => {
              if (animationMap.get(name) === animation) {
                animationMap.delete(name);
              }
            };
            animationMap.set(name, animation);
            break;
          }
          case AnimationOperation.PLAY:
            animationMap.get(name)?.play();
            break;
          case AnimationOperation.PAUSE:
            animationMap.get(name)?.pause();
            break;
          case AnimationOperation.CANCEL:
            animationMap.get(name)?.cancel();
            animationMap.delete(name);
            break;
          case AnimationOperation.FINISH:
            animationMap.get(name)?.finish();
            break;
        }
      };
    })(),
    __InvokeUIMethod: mtsBinding.lynxViewInstance.invokeUIMethod,
    __QuerySelector,
    __QuerySelectorAll,
    // Gesture recognition is not implemented on web yet. Keep these PAPIs as
    // no-ops so ReactLynx bundles using `main-thread:gesture` can still render.
    __SetGestureDetector: () => undefined,
    __RemoveGestureDetector: () => undefined,
    __FlushElementTree: (_, options) => {
      const pipelineId = options?.pipelineOptions?.pipelineID;
      const backgroundThread = mtsBinding.lynxViewInstance.backgroundThread;
      if (
        page && !page.parentNode
        && page.getAttribute(lynxDisposedAttribute) !== ''
      ) {
        backgroundThread.markTiming('dispatch_start', pipelineId);
        backgroundThread.jsContext.dispatchEvent({
          type: '__OnNativeAppReady',
          data: undefined,
        });
        backgroundThread.markTiming('layout_start', pipelineId);
        backgroundThread.markTiming('ui_operation_flush_start', pipelineId);
        rootDom.appendChild(page);
        (rootDom.host as HTMLElement).style.display = 'flex';
        backgroundThread.markTiming('ui_operation_flush_end', pipelineId);
        backgroundThread.markTiming('layout_end', pipelineId);
        backgroundThread.markTiming('dispatch_end', pipelineId);
        backgroundThread.flushTimingInfo();
        dispatchLynxViewLoadEvent(
          rootDom.host as HTMLElement & { url?: string },
          backgroundThread.setupTiming
            ? { ...backgroundThread.setupTiming }
            : undefined,
        );
      }
      const timingFlagsAll = page?.parentNode
        ? timingFlags.concat(wasmContext.take_timing_flags())
        : undefined;
      requestIdleCallbackImpl(() => {
        if (disposed) return;
        if (timingFlagsAll) {
          mtsBinding.postTimingFlags(
            timingFlagsAll,
            pipelineId,
          );
        }
        wasmContext.gc();
      });
      if (timingFlagsAll) {
        timingFlags.length = 0;
      }
      const enabledExposureElements = [
        ...mtsBinding.toBeEnabledElement,
      ];
      mtsBinding.toBeEnabledElement.clear();
      const disabledExposureElements = [
        ...mtsBinding.toBeDisabledElement,
      ];
      mtsBinding.toBeDisabledElement.clear();
      mtsBinding?.updateExposureStatus(
        enabledExposureElements,
        disabledExposureElements,
      );
    },
  };
}
