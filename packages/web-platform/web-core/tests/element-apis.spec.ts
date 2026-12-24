import './jsdom.js';
import {
  beforeAll,
  beforeEach,
  describe,
  expect,
  rstest,
  test,
} from '@rstest/core';
import { createElementAPI } from '../ts/client/mainthread/elementAPIs/createElementAPI.js';
import { WASMJSBinding } from '../ts/client/mainthread/elementAPIs/WASMJSBinding.js';
import { cssIdAttribute, lynxEntryNameAttribute } from '../ts/constants.js';
import {
  createElementAPI as createServerElementAPI,
  SSRBinding,
} from '../ts/server/elementAPIs/createElementAPI.js';
import { wasmInstance } from '../ts/client/wasm.js';
import { encodeCSS } from '../ts/encode/encodeCSS.js';
import { createMainThreadGlobalAPIs } from '../ts/client/mainthread/createMainThreadGlobalAPIs.js';
import type { LynxViewInstance } from '../ts/client/mainthread/LynxViewInstance.js';
import { createTestLynxViewInstance } from './createTestLynxViewInstance.js';

const X_ELEMENT_ALIAS_CASES = [
  ['viewpager', 'x-viewpager-ng', 'x-viewpager-ng'],
  ['viewpager-item', 'x-viewpager-item-ng', 'x-viewpager-item-ng'],
  ['webview', 'x-webview', 'x-webview'],
  ['overlay', 'x-overlay-ng', 'x-overlay-ng'],
  ['refresh', 'x-refresh-view', 'x-refresh-view'],
  ['refresh-header', 'x-refresh-header', 'x-refresh-header'],
  ['blur-view', 'x-blur-view', 'x-blur-view'],
  ['scroll-coordinator', 'x-foldview-ng', 'x-foldview-ng'],
  [
    'scroll-coordinator-header',
    'x-foldview-header-ng',
    'x-foldview-header-ng',
  ],
  ['scroll-coordinator-slot', 'x-foldview-slot-ng', 'x-foldview-slot-ng'],
  [
    'scroll-coordinator-slot-drag',
    'x-foldview-slot-drag-ng',
    'x-foldview-slot-drag-ng',
  ],
  [
    'scroll-coordinator-toolbar',
    'x-foldview-toolbar-ng',
    'x-foldview-toolbar-ng',
  ],
  ['x-input-ng', 'x-input', 'x-input-ng'],
  ['x-textarea-ng', 'x-textarea', 'textarea'],
] as const;

describe('Element APIs', () => {
  let lynxViewDom: HTMLElement;
  let rootDom: ShadowRoot;
  let mtsGlobalThis: ReturnType<typeof createElementAPI>;
  let mtsBinding: WASMJSBinding;
  beforeEach(() => {
    rstest.resetAllMocks();
    lynxViewDom = document.createElement('div') as unknown as HTMLElement;
    rootDom = lynxViewDom.attachShadow({ mode: 'open' });

    mtsBinding = new WASMJSBinding(createTestLynxViewInstance(rootDom));
    mtsGlobalThis = createElementAPI(
      rootDom,
      mtsBinding,
      true,
      true,
      true,
    );
  });
  test('mounts only surviving list items when two flushes precede the microtask', async () => {
    const api = mtsGlobalThis;
    const a = api.__CreateElement('list-item', 0);
    const b = api.__CreateElement('list-item', 0);
    const rows = [a, b];
    const mount = rstest.fn((_list: HTMLElement, _id: number, index: number) =>
      api.__GetElementUniqueID(rows[index]!)
    );
    const recycle = rstest.fn();
    const list = api.__CreateList(0, mount, recycle);
    api.__SetAttribute(list, 'update-list-info', {
      insertAction: [{ position: 0 }, { position: 1 }],
      removeAction: [],
    });
    api.__FlushElementTree();
    rows.shift();
    api.__SetAttribute(list, 'update-list-info', {
      insertAction: [],
      removeAction: [0],
    });
    api.__FlushElementTree();
    expect(mount).not.toHaveBeenCalled();
    await Promise.resolve();
    expect([...list.children]).toEqual([b]);
    expect(list.firstElementChild).toBe(b);
    expect(mount).toHaveBeenCalledTimes(1);
    expect(recycle).not.toHaveBeenCalled();
  });

  test('merges removals and insertions against the correct list and final callback', async () => {
    const api = mtsGlobalThis;
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(id => {
      const row = api.__CreateElement('list-item', 0);
      row.id = id;
      return row;
    });
    const recycle = rstest.fn();
    const list = api.__CreateList(0, rstest.fn(), recycle);
    list.append(a!, b!, c!);
    // [a,b,c] -> [b,x,c] -> [d,c,b]. The temporary x never mounts.
    api.__SetAttribute(list, 'update-list-info', {
      removeAction: [0],
      insertAction: [{ position: 1 }],
    });
    const other = api.__CreateList(0, rstest.fn(), rstest.fn());
    const otherRow = api.__CreateElement('list-item', 0);
    other.append(otherRow);
    api.__SetAttribute(other, 'update-list-info', {
      removeAction: [0],
      insertAction: [],
    });
    api.__SetAttribute(list, 'update-list-info', {
      removeAction: [0, 1],
      insertAction: [{ position: 0 }, { position: 2 }],
    });
    const mount = rstest.fn((_list: HTMLElement, _id: number, index: number) =>
      api.__GetElementUniqueID([d, c, b][index]!)
    );
    api.__UpdateListCallbacks(list, mount, recycle);
    await Promise.resolve();
    expect([...list.children].map(row => row.id)).toEqual(['d', 'c', 'b']);
    expect(mount.mock.calls.map(call => call[2])).toEqual([0, 2]);
    expect(recycle.mock.calls.map(call => call[2])).toEqual([
      api.__GetElementUniqueID(a!),
      api.__GetElementUniqueID(b!),
    ]);
    expect(other.children).toHaveLength(0);
  });

  test.each([true, false, undefined])(
    'creates a page with CSS inheritance config %s',
    (enabled) => {
      const api = createElementAPI(
        rootDom,
        mtsBinding,
        true,
        true,
        false,
        false,
        false,
        false,
        false,
        enabled,
      );
      const page = api.__CreatePage('0', 0);
      expect(page.getAttribute('lynx-enable-css-inheritance')).toBe(
        enabled ? 'true' : null,
      );
    },
  );
  test('#commonEventHandler should filter out -1 uniqueId', () => {
    mtsBinding.wasmContext = Object.assign(mtsBinding.wasmContext || {}, {
      common_event_handler: rstest.fn(),
    }) as any;
    mtsBinding.addEventListener('touchstart');

    const node1 = mtsGlobalThis.__CreateView(0);
    const node2 = document.createElement('div') as any;
    node1.appendChild(node2);
    rootDom.appendChild(node1);

    const event = document.createEvent('Event') as any;
    event.initEvent('touchstart', true, true);
    event.touches = [];
    event.targetTouches = [];
    event.changedTouches = [];
    node2.dispatchEvent(event);

    expect(mtsBinding.wasmContext!.common_event_handler).toHaveBeenCalled();
    const calls =
      (mtsBinding.wasmContext!.common_event_handler as any).mock.calls;
    const bubblePath = calls[0][1] as Uint32Array;

    // Check that -1 (4294967295 in Uint32Array) is NOT in the bubblePath
    for (let i = 0; i < bubblePath.length; i++) {
      expect(bubblePath[i] !== 4294967295).toBe(true);
    }
  });

  test('#commonEventHandler should not crash on invalid uniqueId', () => {
    // We send an event with a bubblePath containing a non-existent uniqueId
    const invalidUniqueId = 999999;
    const event = document.createEvent('Event') as any;
    event.initEvent('touchstart', true, true);

    // Create cross thread event manually for the test
    const eventObject = { type: 'touchstart', detail: {} } as any;

    expect(() => {
      mtsBinding.wasmContext!.common_event_handler(
        eventObject,
        new Uint32Array([invalidUniqueId]),
        'touchstart',
        true,
      );
    }).not.toThrow();
  });

  test('#commonEventHandler should not crash on empty path', () => {
    // We send an event with a bubblePath containing a non-existent uniqueId
    const event = document.createEvent('Event') as any;
    event.initEvent('touchstart', true, true);

    // Create cross thread event manually for the test
    const eventObject = { type: 'touchstart', detail: {} } as any;

    expect(() => {
      mtsBinding.wasmContext!.common_event_handler(
        eventObject,
        new Uint32Array([]),
        'touchstart',
        true,
      );
    }).not.toThrow();
  });

  test('createElementView', () => {
    const element = mtsGlobalThis.__CreateElement('view', 0);
    expect(mtsGlobalThis.__GetTag(element)).toBe('view');
  });

  test('gesture detector PAPIs are supported as no-ops', () => {
    const element = mtsGlobalThis.__CreateElement('view', 0);

    expect(() => {
      mtsGlobalThis.__SetGestureDetector(
        element,
        1,
        0,
        { callbacks: [] },
        { waitFor: [], simultaneous: [], continueWith: [] },
      );
      mtsGlobalThis.__RemoveGestureDetector(element, 1);
    }).not.toThrow();
  });

  test('createElement maps input to x-input', () => {
    // `input` is created as the `x-input` custom element so Lynx event
    // forwarding wires up (matches native behavior on web).
    const element = mtsGlobalThis.__CreateElement('input', 0);
    expect(element.tagName.toLowerCase()).toBe('x-input');
  });

  test('createElement maps textarea to x-textarea', () => {
    // `textarea` must be created as the `x-textarea` custom element, otherwise
    // a bare <textarea> is created and input/focus/blur never bridge to the
    // framework thread.
    const element = mtsGlobalThis.__CreateElement('textarea', 0);
    expect(element.tagName.toLowerCase()).toBe('x-textarea');
    expect(mtsGlobalThis.__GetTag(element)).toBe('textarea');
  });

  test.each(X_ELEMENT_ALIAS_CASES)(
    '__CreateElement maps %s to <%s>',
    (lynxTag, htmlTag, canonicalLynxTag) => {
      const element = mtsGlobalThis.__CreateElement(lynxTag, 0);

      expect(element.tagName.toLowerCase()).toBe(htmlTag);
      expect(mtsGlobalThis.__GetTag(element)).toBe(canonicalLynxTag);
    },
  );

  test('createCrossThreadEvent properly sets touch detail x and y', async () => {
    const { createCrossThreadEvent } = await import(
      '../ts/client/mainthread/elementAPIs/createCrossThreadEvent.js'
    );
    const touchEvent = new Event('touchstart') as any;
    touchEvent.touches = [{ clientX: 100, clientY: 200 }];
    touchEvent.targetTouches = [];
    touchEvent.changedTouches = [];

    const lynxEvent = createCrossThreadEvent(touchEvent, 0, 0);
    expect(lynxEvent.type).toBe('touchstart');
    expect(lynxEvent.detail).toEqual({ x: 100, y: 200 });
  });

  test('createCrossThreadEvent clone touches for untrusted events', async () => {
    const { createCrossThreadEvent } = await import(
      '../ts/client/mainthread/elementAPIs/createCrossThreadEvent.js'
    );
    const touchEvent = new Event('touchstart') as any;
    touchEvent.touches = [{
      clientX: 100,
      clientY: 200,
      nested: { ignored: true },
    }];
    touchEvent.targetTouches = [{ identifier: 1, target: {} }];
    touchEvent.changedTouches = [{ pageX: 10, preventDefault: () => {} }];

    const lynxEvent = createCrossThreadEvent(touchEvent, 0, 0);
    // Touches with numeric clientX/Y gain lynx-view-relative `x/y`; touches
    // without them are passed through unchanged.
    expect(lynxEvent.touches).toEqual([{
      clientX: 100,
      clientY: 200,
      x: 100,
      y: 200,
    }]);
    expect(lynxEvent.targetTouches).toEqual([{ identifier: 1 }]);
    expect(lynxEvent.changedTouches).toEqual([{ pageX: 10 }]);
  });

  test('createCrossThreadEvent sets empty detail if no touches', async () => {
    const { createCrossThreadEvent } = await import(
      '../ts/client/mainthread/elementAPIs/createCrossThreadEvent.js'
    );
    const touchEvent = new Event('touchstart') as any;
    touchEvent.touches = [];
    touchEvent.targetTouches = [];
    touchEvent.changedTouches = [];

    const lynxEvent = createCrossThreadEvent(touchEvent, 0, 0);
    expect(lynxEvent.type).toBe('touchstart');
    expect(lynxEvent.detail).toEqual({});
  });

  test('createCrossThreadEvent shifts layoutchange detail by lynx-view offset', async () => {
    const { createCrossThreadEvent } = await import(
      '../ts/client/mainthread/elementAPIs/createCrossThreadEvent.js'
    );
    const layoutchange = new CustomEvent('layoutchange', {
      detail: {
        left: 250,
        top: 250,
        right: 350,
        bottom: 350,
        width: 100,
        height: 100,
        id: 'inner',
      },
    });
    const lynxEvent = createCrossThreadEvent(layoutchange as any, 200, 200);
    expect(lynxEvent.detail).toEqual({
      left: 50,
      top: 50,
      right: 150,
      bottom: 150,
      width: 100,
      height: 100,
      id: 'inner',
    });
  });

  // `MouseEvent` and `DOMRect` aren't exposed on globalThis in this jsdom
  // setup (see tests/jsdom.ts). Build event/rect-shaped plain objects
  // instead — the code under test only reads named properties.
  const makeMouseLikeEvent = (
    type: string,
    init: Record<string, number>,
  ): any => {
    const event = new Event(type) as any;
    for (const [k, v] of Object.entries(init)) event[k] = v;
    return event;
  };
  const makeRect = (left: number, top: number, w: number, h: number): any => ({
    left,
    top,
    right: left + w,
    bottom: top + h,
    width: w,
    height: h,
    x: left,
    y: top,
    toJSON: () => ({}),
  });

  test('createCrossThreadEvent shifts click detail while keeping top-level viewport coords', async () => {
    const { createCrossThreadEvent } = await import(
      '../ts/client/mainthread/elementAPIs/createCrossThreadEvent.js'
    );
    const click = makeMouseLikeEvent('click', {
      clientX: 300,
      clientY: 300,
      pageX: 300,
      pageY: 300,
    });
    const lynxEvent = createCrossThreadEvent(click, 200, 200);
    expect(lynxEvent.detail).toEqual({ x: 100, y: 100 });
    expect((lynxEvent as any).clientX).toBe(300);
    expect((lynxEvent as any).clientY).toBe(300);
    expect((lynxEvent as any).pageX).toBe(300);
    expect((lynxEvent as any).pageY).toBe(300);
  });

  test.each([
    'mousedown',
    'mouseup',
    'mousemove',
    'mouseenter',
    'mouseleave',
    'mouseover',
    'mouseout',
  ])(
    'createCrossThreadEvent subtracts the lynx-view offset from %s client coordinates',
    async (type) => {
      const { createCrossThreadEvent } = await import(
        '../ts/client/mainthread/elementAPIs/createCrossThreadEvent.js'
      );
      const mouseEvent = makeMouseLikeEvent(type, {
        clientX: 280,
        clientY: 260,
        pageX: 310,
        pageY: 320,
        button: 0,
        buttons: 1,
      });
      const lynxEvent = createCrossThreadEvent(mouseEvent, 200, 150);
      expect(lynxEvent).toMatchObject({
        type,
        x: 80,
        y: 110,
        clientX: 80,
        clientY: 110,
        pageX: 310,
        pageY: 320,
        button: 0,
        buttons: 1,
      });
      // Normalization must not mutate the browser event.
      expect(mouseEvent.clientX).toBe(280);
      expect(mouseEvent.clientY).toBe(260);
      expect(mouseEvent.pageX).toBe(310);
      expect(mouseEvent.pageY).toBe(320);
    },
  );

  test('BoundingClientRectService caches the parent rect and invalidates on lynx-view transitionend', async () => {
    const { BoundingClientRectService } = await import(
      '../ts/client/mainthread/BoundingClientRectService.js'
    );
    const parent = document.createElement('div');
    document.body.appendChild(parent);
    let currentRect = makeRect(100, 100, 500, 500);
    parent.getBoundingClientRect = () => currentRect;

    const service = new BoundingClientRectService(parent);
    expect(service.getLynxViewRect().left).toBe(100);
    // Second read within the same idle window reuses the cache even if
    // the underlying rect would have moved.
    currentRect = makeRect(999, 999, 500, 500);
    expect(service.getLynxViewRect().left).toBe(100);
    // `transitionend` dispatched directly on the host re-measures.
    parent.dispatchEvent(new Event('transitionend'));
    expect(service.getLynxViewRect().left).toBe(999);
    // Bubbled `transitionend` from a descendant must not invalidate.
    const child = document.createElement('div');
    parent.appendChild(child);
    currentRect = makeRect(7, 7, 500, 500);
    child.dispatchEvent(new Event('transitionend', { bubbles: true }));
    expect(service.getLynxViewRect().left).toBe(999);
    service.dispose();
    document.body.removeChild(parent);
  });

  test('createInvokeUIMethod returns lynx-view-relative boundingClientRect', async () => {
    const { createInvokeUIMethod } = await import(
      '../ts/client/mainthread/elementAPIs/createInvokeUIMethod.js'
    );
    const fakeService = {
      getLynxViewRect: () => makeRect(200, 200, 500, 500),
    };
    const invoke = createInvokeUIMethod(fakeService as any);
    const element = document.createElement('div');
    element.id = 'target';
    element.getBoundingClientRect = () => makeRect(250, 250, 100, 100);
    let received: { code: number; data: any } | undefined;
    invoke(element, 'boundingClientRect', {}, (res) => {
      received = res;
    });
    expect(received).toEqual({
      code: 0,
      data: {
        id: 'target',
        left: 50,
        top: 50,
        right: 150,
        bottom: 150,
        width: 100,
        height: 100,
      },
    });
  });

  test('createInvokeUIMethod dispatches DOM methods and reports unknown methods', async () => {
    const { createInvokeUIMethod } = await import(
      '../ts/client/mainthread/elementAPIs/createInvokeUIMethod.js'
    );
    const invoke = createInvokeUIMethod({
      getLynxViewRect: () => new DOMRect(0, 0, 0, 0),
    } as any);
    const element = document.createElement('div') as any;
    let scrollIntoViewArg: unknown;
    element.scrollIntoView = (arg: unknown) => {
      scrollIntoViewArg = arg;
      return 'ok';
    };
    let received: { code: number; data: any } | undefined;
    invoke(element, 'scrollIntoView', { block: 'start' }, (res) => {
      received = res;
    });
    expect(scrollIntoViewArg).toEqual({ block: 'start' });
    expect(received?.code).toBe(0);
    expect(received?.data).toBe('ok');

    let missing: { code: number; data: any } | undefined;
    invoke(element, 'thereIsNoSuchMethod', {}, (res) => {
      missing = res;
    });
    // ErrorCode.METHOD_NOT_FOUND - exact code value not asserted, but it
    // must not be ErrorCode.SUCCESS (0).
    expect(missing?.code).not.toBe(0);
  });

  test('createCrossThreadEvent forwards keyboard properties for keydown', async () => {
    const { createCrossThreadEvent } = await import(
      '../ts/client/mainthread/elementAPIs/createCrossThreadEvent.js'
    );
    const keyEvent = new KeyboardEvent('keydown', {
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      shiftKey: false,
      altKey: false,
      ctrlKey: true,
      metaKey: false,
    }) as any;

    const lynxEvent = createCrossThreadEvent(keyEvent, 0, 0);
    expect(lynxEvent.type).toBe('keydown');
    expect(lynxEvent.key).toBe('Enter');
    expect(lynxEvent.code).toBe('Enter');
    expect(lynxEvent.keyCode).toBe(13);
    expect(lynxEvent.ctrlKey).toBe(true);
    expect(lynxEvent.shiftKey).toBe(false);
  });

  test('createCrossThreadEvent forwards keyboard properties for keyup', async () => {
    const { createCrossThreadEvent } = await import(
      '../ts/client/mainthread/elementAPIs/createCrossThreadEvent.js'
    );
    const keyEvent = new KeyboardEvent('keyup', {
      key: 'a',
      code: 'KeyA',
      shiftKey: true,
    }) as any;

    const lynxEvent = createCrossThreadEvent(keyEvent, 0, 0);
    expect(lynxEvent.type).toBe('keyup');
    expect(lynxEvent.key).toBe('a');
    expect(lynxEvent.code).toBe('KeyA');
    expect(lynxEvent.shiftKey).toBe(true);
  });

  test('__CreateComponent', () => {
    const ret = mtsGlobalThis.__CreateComponent(
      0,
      'id',
      0,
      'test_entry',
      'name',
      'path',
      {},
      {},
    );
    mtsGlobalThis.__UpdateComponentID(ret, 'id');
    expect(mtsGlobalThis.__GetComponentID(ret)).toBe('id');
    expect(mtsGlobalThis.__GetAttributeByName(ret, 'name')).toBe('name');
  });

  test('__GetComputedStyleByKey returns the computed value', () => {
    const view = mtsGlobalThis.__CreateView(0);
    rootDom.appendChild(view);
    mtsGlobalThis.__SetInlineStyles(view, 'color:red;margin-top:10px;');

    expect(mtsGlobalThis.__GetComputedStyleByKey(view, 'color')).toBe(
      'rgb(255, 0, 0)',
    );
    expect(mtsGlobalThis.__GetComputedStyleByKey(view, 'margin-top')).toBe(
      '10px',
    );
    expect(mtsGlobalThis.__GetComputedStyleByKey(view, 'not-a-property')).toBe(
      '',
    );
    // The style name must be in kebab-case, so camelCase resolves to nothing.
    expect(mtsGlobalThis.__GetComputedStyleByKey(view, 'marginTop')).toBe('');
  });

  test('__GetComputedStyleByKey falls back to an empty string', () => {
    // An element owned by a document with no browsing context has no
    // defaultView, so there is no window to resolve computed styles against.
    const detached = document.implementation.createHTMLDocument()
      .createElement('div') as unknown as Parameters<
        typeof mtsGlobalThis.__GetComputedStyleByKey
      >[0];

    expect(mtsGlobalThis.__GetComputedStyleByKey(detached, 'color')).toBe('');
  });

  test('__CreateComponent drops __Card__ entryName', () => {
    const ret = mtsGlobalThis.__CreateComponent(
      0,
      'id',
      0,
      '__Card__',
      'name',
      'path',
      {},
      {},
    );
    expect(mtsGlobalThis.__GetAttributeByName(ret, lynxEntryNameAttribute))
      .toBe(null);
  });

  test('client component_css_id properly cascades to child element', () => {
    const root = mtsGlobalThis.__CreatePage('page', 0);
    const comp = mtsGlobalThis.__CreateComponent(
      0,
      'comp1',
      42,
      'test_entry',
      'test_name',
      'path',
      {},
      {},
    );
    const compId = mtsGlobalThis.__GetElementUniqueID(comp);
    const childView = mtsGlobalThis.__CreateElement('view', compId);
    mtsGlobalThis.__AppendElement(comp, childView);
    mtsGlobalThis.__AppendElement(root, comp);
    mtsGlobalThis.__FlushElementTree();
    expect(rootDom.querySelector(`[${cssIdAttribute}="42"]`)).not.toBeNull();
  });

  test('__CreateView', () => {
    const ret = mtsGlobalThis.__CreateView(0);
    expect(mtsGlobalThis.__GetTag(ret)).toBe('view');
  });

  test('__CreatePage tag reverse mapping', () => {
    const ret = mtsGlobalThis.__CreatePage('test', 0);
    // Even though it uses 'div' under the hood, __GetTag should reverse-map to 'page'
    expect(mtsGlobalThis.__GetTag(ret)).toBe('page');
  });

  test('__CreateScrollView', () => {
    const ret = mtsGlobalThis.__CreateScrollView(0);
    expect(mtsGlobalThis.__GetTag(ret)).toBe('scroll-view');
  });

  test('create-scroll-view-with-set-attribute', () => {
    let root = mtsGlobalThis.__CreatePage('page', 0);
    let ret = mtsGlobalThis.__CreateScrollView(0);
    mtsGlobalThis.__SetAttribute(ret, 'scroll-x', true);
    mtsGlobalThis.__AppendElement(root, ret);
    mtsGlobalThis.__FlushElementTree();
    expect(mtsGlobalThis.__GetAttributeByName(ret, 'scroll-x')).toBe('true');
    expect(rootDom.querySelector('scroll-view')?.getAttribute('scroll-x')).toBe(
      'true',
    );
  });

  test('__SetID', () => {
    let root = mtsGlobalThis.__CreatePage('page', 0);
    let ret = mtsGlobalThis.__CreateView(0);
    mtsGlobalThis.__SetID(ret, 'target');
    mtsGlobalThis.__AppendElement(root, ret);
    mtsGlobalThis.__FlushElementTree();
    expect(rootDom.querySelector('#target')).not.toBeNull();
  });

  test('__SetID to remove id', () => {
    let root = mtsGlobalThis.__CreatePage('page', 0);
    let ret = mtsGlobalThis.__CreateView(0);
    mtsGlobalThis.__SetID(ret, 'target');
    mtsGlobalThis.__AppendElement(root, ret);
    mtsGlobalThis.__FlushElementTree();
    expect(mtsGlobalThis.__GetAttributeByName(ret, 'id')).toBe('target');
    expect(rootDom.querySelector('#target')).not.toBeNull();
    mtsGlobalThis.__SetID(ret, null);
    expect(mtsGlobalThis.__GetAttributeByName(ret, 'id')).toBe(null);
    expect(rootDom.querySelector('#target')).toBeNull();
  });

  test('__CreateText', () => {
    const ret = mtsGlobalThis.__CreateText(0);
    expect(mtsGlobalThis.__GetTag(ret)).toBe('text');
  });

  test('__CreateImage', () => {
    const ret = mtsGlobalThis.__CreateImage(0);
    expect(mtsGlobalThis.__GetTag(ret)).toBe('image');
  });

  test('__CreateRawText', () => {
    const ret = mtsGlobalThis.__CreateRawText('content');
    expect(mtsGlobalThis.__GetTag(ret)).toBe('raw-text');
    expect(mtsGlobalThis.__GetAttributeByName(ret, 'text')).toBe('content');
  });

  test('__CreateWrapperElement', () => {
    const ret = mtsGlobalThis.__CreateWrapperElement(0);
    expect(mtsGlobalThis.__GetTag(ret)).toBe('wrapper');
  });

  test('__AppendElement-children-count', () => {
    let ret = mtsGlobalThis.__CreateView(0);
    let child_0 = mtsGlobalThis.__CreateView(0);
    let child_1 = mtsGlobalThis.__CreateView(0);
    mtsGlobalThis.__AppendElement(ret, child_0);
    mtsGlobalThis.__AppendElement(ret, child_1);
    expect(mtsGlobalThis.__GetChildren(ret).length).toBe(2);
  });

  test('__AppendElement-__RemoveElement', () => {
    let ret = mtsGlobalThis.__CreateView(0);
    let child_0 = mtsGlobalThis.__CreateView(0);
    let child_1 = mtsGlobalThis.__CreateView(0);
    mtsGlobalThis.__AppendElement(ret, child_0);
    mtsGlobalThis.__AppendElement(ret, child_1);
    mtsGlobalThis.__RemoveElement(ret, child_0);
    expect(mtsGlobalThis.__GetChildren(ret).length).toBe(1);
  });

  test('__InsertElementBefore', () => {
    let ret = mtsGlobalThis.__CreateView(0);
    let child_0 = mtsGlobalThis.__CreateView(0);
    let child_1 = mtsGlobalThis.__CreateImage(0);
    let child_2 = mtsGlobalThis.__CreateText(0);
    mtsGlobalThis.__InsertElementBefore(ret, child_0, null);
    mtsGlobalThis.__InsertElementBefore(ret, child_1, child_0);
    mtsGlobalThis.__InsertElementBefore(ret, child_2, child_1);
    const children = mtsGlobalThis.__GetChildren(ret);
    expect(children.length).toBe(3);
    expect(mtsGlobalThis.__GetTag(children[0]!)).toBe('text');
    expect(mtsGlobalThis.__GetTag(children[1]!)).toBe('image');
  });

  test('__FirstElement', () => {
    let root = mtsGlobalThis.__CreateView(0);
    let ret0 = mtsGlobalThis.__FirstElement(root);
    let child_0 = mtsGlobalThis.__CreateView(0);
    let child_1 = mtsGlobalThis.__CreateImage(0);
    let child_2 = mtsGlobalThis.__CreateText(0);
    mtsGlobalThis.__InsertElementBefore(root, child_0, null);
    mtsGlobalThis.__InsertElementBefore(root, child_1, child_0);
    mtsGlobalThis.__InsertElementBefore(root, child_2, child_1);
    let ret1 = mtsGlobalThis.__FirstElement(root);
    expect(ret0).toBeFalsy();
    expect(mtsGlobalThis.__GetTag(ret1!)).toBe('text');
  });

  test('__LastElement', () => {
    let root = mtsGlobalThis.__CreateView(0);
    let ret0 = mtsGlobalThis.__LastElement(root);
    let child_0 = mtsGlobalThis.__CreateView(0);
    let child_1 = mtsGlobalThis.__CreateImage(0);
    let child_2 = mtsGlobalThis.__CreateText(0);
    mtsGlobalThis.__InsertElementBefore(root, child_0, null);
    mtsGlobalThis.__InsertElementBefore(root, child_1, child_0);
    mtsGlobalThis.__InsertElementBefore(root, child_2, child_1);
    let ret1 = mtsGlobalThis.__LastElement(root);
    expect(ret0).toBeFalsy();
    expect(mtsGlobalThis.__GetTag(ret1!)).toBe('view');
  });

  test('__NextElement', () => {
    let root = mtsGlobalThis.__CreateView(0);
    let ret0 = mtsGlobalThis.__NextElement(root);
    let child_0 = mtsGlobalThis.__CreateView(0);
    let child_1 = mtsGlobalThis.__CreateImage(0);
    let child_2 = mtsGlobalThis.__CreateText(0);
    mtsGlobalThis.__InsertElementBefore(root, child_0, null);
    mtsGlobalThis.__InsertElementBefore(root, child_1, child_0);
    mtsGlobalThis.__InsertElementBefore(root, child_2, child_1);
    let ret1 = mtsGlobalThis.__NextElement(mtsGlobalThis.__FirstElement(root)!);
    expect(ret0).toBeFalsy();
    expect(mtsGlobalThis.__GetTag(ret1!)).toBe('image');
  });

  test('__ReplaceElement', () => {
    let root = mtsGlobalThis.__CreatePage('page', 0);
    let ret0 = mtsGlobalThis.__NextElement(root);
    let child_0 = mtsGlobalThis.__CreateView(0);
    let child_1 = mtsGlobalThis.__CreateImage(0);
    let child_2 = mtsGlobalThis.__CreateText(0);
    let child_3 = mtsGlobalThis.__CreateScrollView(0);
    mtsGlobalThis.__InsertElementBefore(root, child_0, null);
    mtsGlobalThis.__InsertElementBefore(root, child_1, child_0);
    mtsGlobalThis.__InsertElementBefore(root, child_2, child_1);
    mtsGlobalThis.__ReplaceElement(child_3, child_1);
    let ret1 = mtsGlobalThis.__NextElement(mtsGlobalThis.__FirstElement(root)!);
    mtsGlobalThis.__FlushElementTree();
    expect(ret0).toBeFalsy();
    expect(mtsGlobalThis.__GetTag(ret1!)).toBe('scroll-view');
  });

  test('__SwapElement', () => {
    let root = mtsGlobalThis.__CreateView(0);
    let ret = root;
    let ret0 = mtsGlobalThis.__NextElement(root);
    let child_0 = mtsGlobalThis.__CreateView(0);
    let child_1 = mtsGlobalThis.__CreateImage(0);
    let child_2 = mtsGlobalThis.__CreateText(0);
    mtsGlobalThis.__AppendElement(root, child_0);
    mtsGlobalThis.__AppendElement(root, child_1);
    mtsGlobalThis.__AppendElement(root, child_2);
    mtsGlobalThis.__SwapElement(child_0, child_1);
    const children = mtsGlobalThis.__GetChildren(ret);
    expect(ret0).toBeFalsy();
    expect(mtsGlobalThis.__GetTag(children[0]!)).toBe('image');
    expect(mtsGlobalThis.__GetTag(children[1]!)).toBe('view');
  });

  test('__GetParent', () => {
    let root = mtsGlobalThis.__CreateView(0);
    let ret0 = mtsGlobalThis.__NextElement(root);
    let child_0 = mtsGlobalThis.__CreateView(0);
    let child_1 = mtsGlobalThis.__CreateImage(0);
    let child_2 = mtsGlobalThis.__CreateText(0);
    mtsGlobalThis.__AppendElement(root, child_0);
    mtsGlobalThis.__AppendElement(root, child_1);
    mtsGlobalThis.__AppendElement(root, child_2);
    let ret1 = mtsGlobalThis.__GetParent(child_0);
    expect(ret1).toBeTruthy();
  });

  test('__GetChildren', () => {
    let root = mtsGlobalThis.__CreateView(0);
    let ret0 = mtsGlobalThis.__NextElement(root);
    let child_0 = mtsGlobalThis.__CreateView(0);
    let child_1 = mtsGlobalThis.__CreateImage(0);
    let child_2 = mtsGlobalThis.__CreateText(0);
    mtsGlobalThis.__AppendElement(root, child_0);
    mtsGlobalThis.__AppendElement(root, child_1);
    mtsGlobalThis.__AppendElement(root, child_2);
    let ret1 = mtsGlobalThis.__GetChildren(root);
    expect(ret0).toBeFalsy();
    expect(Array.isArray(ret1)).toBe(true);
    expect(ret1?.length).toBe(3);
  });

  test('__ElementIsEqual', () => {
    let node1 = mtsGlobalThis.__CreateView(0);
    let node2 = mtsGlobalThis.__CreateView(0);
    let node3 = node1;
    let ret0 = mtsGlobalThis.__ElementIsEqual(node1, node2);
    let ret1 = mtsGlobalThis.__ElementIsEqual(node1, node3);
    let ret2 = mtsGlobalThis.__ElementIsEqual(node1, null);
    expect(ret0).toBe(false);
    expect(ret1).toBe(true);
    expect(ret2).toBe(false);
  });

  test('__GetElementUniqueID', () => {
    let node1 = mtsGlobalThis.__CreateView(0);
    let node2 = mtsGlobalThis.__CreateView(0);
    let ret0 = mtsGlobalThis.__GetElementUniqueID(node1);
    let ret1 = mtsGlobalThis.__GetElementUniqueID(node2);
    expect(ret0 + 1).toBe(ret1);
  });

  test('__GetAttributes', () => {
    let node1 = mtsGlobalThis.__CreateText(0);
    mtsGlobalThis.__SetAttribute(node1, 'test', 'test-value');
    let attr_map = mtsGlobalThis.__GetAttributes(node1);
    expect(attr_map['test']).toEqual('test-value');
    let page = mtsGlobalThis.__CreatePage('page', 0);
    mtsGlobalThis.__AppendElement(page, node1);
    mtsGlobalThis.__FlushElementTree();
    expect(rootDom.querySelector('[test="test-value"]')).not.toBeNull();
  });

  test('__GetAttributeNames', () => {
    let node1 = mtsGlobalThis.__CreateText(0);
    mtsGlobalThis.__SetAttribute(node1, 'test', 'test-value');
    expect(mtsGlobalThis.__GetAttributeNames(node1)).toContain('test');
  });

  test('__GetAttributeByName', () => {
    const page = mtsGlobalThis.__CreatePage('page', 0);
    mtsGlobalThis.__SetAttribute(page, 'test-attr', 'val');
    mtsGlobalThis.__FlushElementTree();
    expect(mtsGlobalThis.__GetAttributeByName(page, 'test-attr')).toBe('val');
    expect(
      rootDom.querySelector('[test-attr="val"]'),
    ).not.toBeNull();
  });

  test('__SetDataset', () => {
    let root = mtsGlobalThis.__CreatePage('page', 0);
    let node1 = mtsGlobalThis.__CreateText(0);
    mtsGlobalThis.__SetDataset(node1, { 'test': 'test-value' });
    let ret_0 = mtsGlobalThis.__GetDataset(node1);
    mtsGlobalThis.__AddDataset(node1, 'test1', 'test-value1');
    let ret_2 = mtsGlobalThis.__GetDataByKey(node1, 'test1');
    mtsGlobalThis.__AppendElement(root, node1);
    mtsGlobalThis.__AppendElement(root, node1);
    mtsGlobalThis.__FlushElementTree();
    expect(ret_0).toEqual({ 'test': 'test-value' });
    expect(ret_2).toBe('test-value1');
    expect(rootDom.querySelector('[data-test="test-value"]')).not.toBeNull();
    expect(rootDom.querySelector('[data-test1="test-value1"]')).not.toBeNull();
  });

  test('__GetClasses', () => {
    let root = mtsGlobalThis.__CreatePage('page', 0);
    let node1 = mtsGlobalThis.__CreateText(0);
    mtsGlobalThis.__AddClass(node1, 'a');
    mtsGlobalThis.__AddClass(node1, 'b');
    mtsGlobalThis.__AddClass(node1, 'c');
    let class_1 = mtsGlobalThis.__GetClasses(node1);
    expect(class_1.length).toBe(3);
    expect(class_1).toStrictEqual(['a', 'b', 'c']);
    mtsGlobalThis.__AppendElement(root, node1);
    mtsGlobalThis.__FlushElementTree();
    expect(rootDom.querySelector('[class="a b c"]')).not.toBeNull();
    mtsGlobalThis.__SetClasses(node1, 'c b a');
    let class_2 = mtsGlobalThis.__GetClasses(node1);
    mtsGlobalThis.__FlushElementTree();
    expect(class_2.length).toBe(3);
    expect(class_2).toStrictEqual(['c', 'b', 'a']);
  });

  test('__UpdateComponentID', () => {
    let e1 = mtsGlobalThis.__CreateComponent(
      0,
      'id1',
      0,
      'test_entry',
      'name',
      'path',
      {},
      {},
    );
    let e2 = mtsGlobalThis.__CreateComponent(
      0,
      'id2',
      0,
      'test_entry',
      'name',
      'path',
      {},
      {},
    );
    mtsGlobalThis.__UpdateComponentID(e1, 'id2');
    mtsGlobalThis.__UpdateComponentID(e2, 'id1');
    expect(mtsGlobalThis.__GetComponentID(e1)).toBe('id2');
    expect(mtsGlobalThis.__GetComponentID(e2)).toBe('id1');
  });

  test('__SetInlineStyles', () => {
    const root = mtsGlobalThis.__CreatePage('page', 0);
    let target = mtsGlobalThis.__CreateView(0);
    mtsGlobalThis.__SetID(target, 'target');
    mtsGlobalThis.__SetInlineStyles(target, undefined);
    mtsGlobalThis.__SetInlineStyles(target, {
      'margin': '10px',
      'marginTop': '20px',
      'marginLeft': '30px',
      'marginRight': '20px',
      'marginBottom': '10px',
    });
    mtsGlobalThis.__AppendElement(root, target);
    mtsGlobalThis.__FlushElementTree();
    const targetDom = rootDom.querySelector('#target') as HTMLElement;
    const targetStyle = targetDom.getAttribute('style');
    expect(targetStyle).toContain('20px');
    expect(targetStyle).toContain('30px');
    expect(targetStyle).toContain('10px');
  });
  test('__SetInlineStyles with rpx', () => {
    const root = mtsGlobalThis.__CreatePage('page', 0);
    let target = mtsGlobalThis.__CreateView(0);
    mtsGlobalThis.__SetID(target, 'target');
    mtsGlobalThis.__SetInlineStyles(target, 'margin: 10rpx; width: 50.5rpx;');
    mtsGlobalThis.__AppendElement(root, target);
    mtsGlobalThis.__FlushElementTree();
    const targetDom = rootDom.querySelector('#target') as HTMLElement;
    const targetStyle = targetDom.getAttribute('style');
    expect(targetStyle).toContain('calc(10 * var(--rpx-unit))');
    expect(targetStyle).toContain('calc(50.5 * var(--rpx-unit))');
  });

  test('__SetInlineStyles with ppx', () => {
    const root = mtsGlobalThis.__CreatePage('page', 0);
    let target = mtsGlobalThis.__CreateView(0);
    mtsGlobalThis.__SetID(target, 'target');
    mtsGlobalThis.__SetInlineStyles(target, 'margin: 10ppx; width: 50.5ppx;');
    mtsGlobalThis.__AppendElement(root, target);
    mtsGlobalThis.__FlushElementTree();
    const targetDom = rootDom.querySelector('#target') as HTMLElement;
    const targetStyle = targetDom.getAttribute('style');
    expect(targetStyle).toContain('calc(10 * var(--ppx-unit))');
    expect(targetStyle).toContain('calc(50.5 * var(--ppx-unit))');
  });

  test('__SetInlineStyles with vw and vh when enabled', () => {
    const mtsGlobalThisUnits = createElementAPI(
      rootDom,
      mtsBinding,
      true,
      true,
      true,
      true, // transformVW
      true, // transformVH
    );
    const root = mtsGlobalThisUnits.__CreatePage('page', 0);
    let target = mtsGlobalThisUnits.__CreateView(0);
    mtsGlobalThisUnits.__SetID(target, 'target');
    mtsGlobalThisUnits.__SetInlineStyles(target, 'width: 50vw; height: 100vh;');
    mtsGlobalThisUnits.__AppendElement(root, target);
    mtsGlobalThisUnits.__FlushElementTree();
    const targetDom = rootDom.querySelector('#target') as HTMLElement;
    const targetStyle = targetDom.getAttribute('style');
    expect(targetStyle).toContain('calc(50 * var(--vw-unit))');
    expect(targetStyle).toContain('calc(100 * var(--vh-unit))');
  });

  test('__SetInlineStyles with object and vw/vh when enabled', () => {
    const mtsGlobalThisUnits = createElementAPI(
      rootDom,
      mtsBinding,
      true,
      true,
      true,
      true, // transformVW
      true, // transformVH
    );
    const root = mtsGlobalThisUnits.__CreatePage('page', 0);
    let target = mtsGlobalThisUnits.__CreateView(0);
    mtsGlobalThisUnits.__SetID(target, 'target');
    mtsGlobalThisUnits.__SetInlineStyles(target, {
      width: '50vw',
      height: '100vh',
    });
    mtsGlobalThisUnits.__AppendElement(root, target);
    mtsGlobalThisUnits.__FlushElementTree();
    const targetDom = rootDom.querySelector('#target') as HTMLElement;
    const targetStyle = targetDom.getAttribute('style');
    expect(targetStyle).toBe(
      'width:calc(50 * var(--vw-unit));height:calc(100 * var(--vh-unit));',
    );
  });

  test('__SetAttribute style with rpx, ppx, vw, vh', () => {
    const mtsGlobalThisUnits = createElementAPI(
      rootDom,
      mtsBinding,
      true,
      true,
      true,
      true, // transformVW
      true, // transformVH
    );
    const root = mtsGlobalThisUnits.__CreatePage('page', 0);
    let target = mtsGlobalThisUnits.__CreateView(0);
    mtsGlobalThisUnits.__SetID(target, 'target');
    mtsGlobalThisUnits.__SetAttribute(
      target,
      'style',
      'width: 50vw; height: 100vh; margin: 10rpx; padding: 5ppx;',
    );
    mtsGlobalThisUnits.__AppendElement(root, target);
    mtsGlobalThisUnits.__FlushElementTree();
    const targetDom = rootDom.querySelector('#target') as HTMLElement;
    const targetStyle = targetDom.getAttribute('style');
    expect(targetStyle).toBe(
      'width: 50vw; height: 100vh; margin: 10rpx; padding: 5ppx;',
    );
  });

  test('__SetInlineStyles with sp when enabled', () => {
    const mtsGlobalThisUnits = createElementAPI(
      rootDom,
      mtsBinding,
      true,
      true,
      true,
      false, // transformVW
      false, // transformVH
      false, // transformREM
      true, // transformSP
    );
    const root = mtsGlobalThisUnits.__CreatePage('page', 0);
    const stringTarget = mtsGlobalThisUnits.__CreateView(0);
    mtsGlobalThisUnits.__SetID(stringTarget, 'string-target');
    mtsGlobalThisUnits.__SetInlineStyles(
      stringTarget,
      'font-size: 16sp; width: 50vw;',
    );
    mtsGlobalThisUnits.__AppendElement(root, stringTarget);
    const objectTarget = mtsGlobalThisUnits.__CreateView(0);
    mtsGlobalThisUnits.__SetID(objectTarget, 'object-target');
    mtsGlobalThisUnits.__SetInlineStyles(objectTarget, {
      fontSize: '16sp',
      lineHeight: '20.5sp',
    });
    mtsGlobalThisUnits.__AppendElement(root, objectTarget);
    mtsGlobalThisUnits.__FlushElementTree();
    expect(
      rootDom.querySelector('#string-target')!.getAttribute('style'),
    ).toBe('font-size:calc(16 * var(--sp-unit));width:50vw;');
    expect(
      rootDom.querySelector('#object-target')!.getAttribute('style'),
    ).toBe(
      'font-size:calc(16 * var(--sp-unit));line-height:calc(20.5 * var(--sp-unit));',
    );
  });

  test('__SetInlineStyles keeps sp when disabled', () => {
    const root = mtsGlobalThis.__CreatePage('page', 0);
    const target = mtsGlobalThis.__CreateView(0);
    mtsGlobalThis.__SetID(target, 'target');
    mtsGlobalThis.__SetInlineStyles(target, { fontSize: '16sp' });
    mtsGlobalThis.__AppendElement(root, target);
    mtsGlobalThis.__FlushElementTree();
    expect(rootDom.querySelector('#target')!.getAttribute('style'))
      .toBe('font-size:16sp;');
  });

  test('__GetConfig__AddConfig', () => {
    let root = mtsGlobalThis.__CreatePage('page', 0);
    mtsGlobalThis.__AddConfig(root, 'key1', 'value1');
    mtsGlobalThis.__AddConfig(root, 'key2', 'value2');
    mtsGlobalThis.__AddConfig(root, 'key3', 'value3');
    mtsGlobalThis.__FlushElementTree();
    let config = mtsGlobalThis.__GetConfig(root);
    expect(config['key1']).toBe('value1');
    expect(config['key2']).toBe('value2');
    expect(config['key3']).toBe('value3');
  });

  test('__AddInlineStyle', () => {
    let root = mtsGlobalThis.__CreatePage('page', 0);
    mtsGlobalThis.__AddInlineStyle(root, 26, '80px');
    mtsGlobalThis.__FlushElementTree();
    expect(root.style.height).toBe('80px');
  });

  test('__AddInlineStyle_key_is_name', () => {
    let root = mtsGlobalThis.__CreatePage('page', 0);
    mtsGlobalThis.__AddInlineStyle(root, 'height', '80px');
    mtsGlobalThis.__FlushElementTree();
    expect(root.style.height).toBe('80px');
  });

  test('__AddInlineStyle_raw_string', () => {
    let root = mtsGlobalThis.__CreatePage('page', 0);
    mtsGlobalThis.__SetInlineStyles(root, 'height:80px');
    mtsGlobalThis.__FlushElementTree();
    expect(root.style.height).toBe('80px');
  });

  test('complicated_dom_tree_opt', () => {
    let root = mtsGlobalThis.__CreatePage('page', 0);

    let view_0 = mtsGlobalThis.__CreateView(0);
    let view_1 = mtsGlobalThis.__CreateView(0);
    let view_2 = mtsGlobalThis.__CreateView(0);
    mtsGlobalThis.__ReplaceElements(root, [view_0, view_1, view_2]!, null);

    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)![0]!,
        view_0,
      ),
    ).toBe(true);
    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)![1]!,
        view_1,
      ),
    ).toBe(true);
    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)![2]!,
        view_2,
      ),
    ).toBe(true);
    let view_3 = mtsGlobalThis.__CreateView(0);
    let view_4 = mtsGlobalThis.__CreateView(0);
    let view_5 = mtsGlobalThis.__CreateView(0);
    mtsGlobalThis.__ReplaceElements(root, [view_3, view_4, view_5]!, [
      view_0,
      view_1,
      view_2,
    ]);

    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)![0]!,
        view_3,
      ),
    ).toBe(true);
    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)![1]!,
        view_4,
      ),
    ).toBe(true);
    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)![2]!,
        view_5,
      ),
    ).toBe(true);
    mtsGlobalThis.__FlushElementTree();

    mtsGlobalThis.__ReplaceElements(root, [view_0, view_1, view_2]!, [
      view_3,
      view_4,
      view_5,
    ]);
    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)![0]!,
        view_0,
      ),
    ).toBe(true);
    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)![1]!,
        view_1,
      ),
    ).toBe(true);
    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)![2]!,
        view_2,
      ),
    ).toBe(true);
    expect(mtsGlobalThis.__GetChildren(root)!.length).toBe(3);

    mtsGlobalThis.__ReplaceElements(root, [view_0, view_1, view_2]!, [
      view_0,
      view_1,
      view_2,
    ]);
    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)![0]!,
        view_0,
      ),
    ).toBe(true);
    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)![1]!,
        view_1,
      ),
    ).toBe(true);
    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)![2]!,
        view_2,
      ),
    ).toBe(true);
    expect(mtsGlobalThis.__GetChildren(root)!.length).toBe(3);

    mtsGlobalThis.__ReplaceElements(root, [view_0, view_1, view_2]!, [
      view_0,
      view_1,
      view_2,
    ]);
    mtsGlobalThis.__ReplaceElements(root, [view_0, view_1, view_2]!, [
      view_0,
      view_1,
      view_2,
    ]);
    mtsGlobalThis.__ReplaceElements(root, [view_0, view_1, view_2]!, [
      view_0,
      view_1,
      view_2,
    ]);

    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)![0]!,
        view_0,
      ),
    ).toBe(true);
    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)![1]!,
        view_1,
      ),
    ).toBe(true);
    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)![2]!,
        view_2,
      ),
    ).toBe(true);
    mtsGlobalThis.__FlushElementTree();
  });

  test('__ReplaceElements', () => {
    let root = mtsGlobalThis.__CreatePage('page', 0);
    let view_0 = mtsGlobalThis.__CreateView(0);
    let view_1 = mtsGlobalThis.__CreateView(0);
    let view_2 = mtsGlobalThis.__CreateView(0);
    mtsGlobalThis.__ReplaceElements(root, [view_0, view_1, view_2]!, null);
    expect(mtsGlobalThis.__GetChildren(root)!.length).toBe(3);
    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)![0]!,
        view_0,
      ),
    ).toBe(true);
    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)![1]!,
        view_1,
      ),
    ).toBe(true);
    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)![2]!,
        view_2,
      ),
    ).toBe(true);
    mtsGlobalThis.__ReplaceElements(root, [view_2, view_1, view_0]!, [
      view_0,
      view_1,
      view_2,
    ]);
    expect(mtsGlobalThis.__GetChildren(root)!.length).toBe(3);
    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)![0]!,
        view_2,
      ),
    ).toBe(true);
    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)![1]!,
        view_1,
      ),
    ).toBe(true);
    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)![2]!,
        view_0,
      ),
    ).toBe(true);
    mtsGlobalThis.__FlushElementTree();
  });

  test('__ReplaceElements_2', () => {
    let res = true;
    let root = mtsGlobalThis.__CreatePage('page', 0);
    let view_0 = mtsGlobalThis.__CreateView(0);
    let view_1 = mtsGlobalThis.__CreateView(0);
    let view_2 = mtsGlobalThis.__CreateView(0);
    mtsGlobalThis.__ReplaceElements(root, [view_0, view_1, view_2]!, null);
    expect(mtsGlobalThis.__GetChildren(root)!.length).toBe(3);
    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)![0]!,
        view_0,
      ),
    ).toBe(true);
    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)![1]!,
        view_1,
      ),
    ).toBe(true);
    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)![2]!,
        view_2,
      ),
    ).toBe(true);
    mtsGlobalThis.__FlushElementTree();

    let view_3 = mtsGlobalThis.__CreateView(0);
    let view_4 = mtsGlobalThis.__CreateView(0);
    mtsGlobalThis.__ReplaceElements(root, [view_0, view_1, view_3, view_4]!, [
      view_0,
      view_1,
    ]);
    expect(mtsGlobalThis.__GetChildren(root)!.length).toBe(5);
    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)![0]!,
        view_0,
      ),
    ).toBe(true);
    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)![1]!,
        view_1,
      ),
    ).toBe(true);
    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)![2]!,
        view_3,
      ),
    ).toBe(true);
    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)![3]!,
        view_4,
      ),
    ).toBe(true);
    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)![4]!,
        view_2,
      ),
    ).toBe(true);
    mtsGlobalThis.__FlushElementTree();

    let view_5 = mtsGlobalThis.__CreateView(0);
    mtsGlobalThis.__ReplaceElements(root, [view_5]!, null);
    mtsGlobalThis.__FlushElementTree();
    expect(mtsGlobalThis.__GetChildren(root)!.length).toBe(6);
    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)![5]!,
        view_5,
      ),
    ).toBe(true);

    let view_6 = mtsGlobalThis.__CreateView(0);
    mtsGlobalThis.__ReplaceElements(root, [view_6], [view_3]);
    mtsGlobalThis.__FlushElementTree();

    expect(mtsGlobalThis.__GetChildren(root)!.length).toBe(6);
    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)![2]!,
        view_6,
      ),
    ).toBe(true);
    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)![3]!,
        view_4,
      ),
    ).toBe(true);
  });

  test('__ReplaceElements_3', () => {
    let root = mtsGlobalThis.__CreatePage('page', 0);
    let view_0 = mtsGlobalThis.__CreateView(0);
    let view_1 = mtsGlobalThis.__CreateView(0);
    let view_2 = mtsGlobalThis.__CreateView(0);
    let view_3 = mtsGlobalThis.__CreateView(0);
    let view_4 = mtsGlobalThis.__CreateView(0);
    mtsGlobalThis.__ReplaceElements(
      root,
      [view_0, view_1, view_2, view_3, view_4]!,
      null,
    );
    mtsGlobalThis.__FlushElementTree();
    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)![0]!,
        view_0,
      ),
    ).toBe(true);
    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)![1]!,
        view_1,
      ),
    ).toBe(true);
    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)![2]!,
        view_2,
      ),
    ).toBe(true);
    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)![3]!,
        view_3,
      ),
    ).toBe(true);
    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)![4]!,
        view_4,
      ),
    ).toBe(true);

    mtsGlobalThis.__ReplaceElements(root, [view_1, view_0, view_2]!, [
      view_0,
      view_1,
      view_2,
    ]);
    mtsGlobalThis.__FlushElementTree();
    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)![0]!,
        view_1,
      ),
    ).toBe(true);
    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)![1]!,
        view_0,
      ),
    ).toBe(true);
    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)![2]!,
        view_2,
      ),
    ).toBe(true);
    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)![3]!,
        view_3,
      ),
    ).toBe(true);
    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)![4]!,
        view_4,
      ),
    ).toBe(true);

    mtsGlobalThis.__ReplaceElements(root, [view_1, view_0, view_3, view_2]!, [
      view_1,
      view_0,
      view_2,
      view_3,
    ]);
    mtsGlobalThis.__FlushElementTree();
    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)![0]!,
        view_1,
      ),
    ).toBe(true);
    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)![1]!,
        view_0,
      ),
    ).toBe(true);
    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)![2]!,
        view_3,
      ),
    ).toBe(true);
    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)![3]!,
        view_2,
      ),
    ).toBe(true);
    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)![4]!,
        view_4,
      ),
    ).toBe(true);

    let view_5 = mtsGlobalThis.__CreateView(0);
    mtsGlobalThis.__ReplaceElements(root, [view_5]!, null);
    mtsGlobalThis.__FlushElementTree();
    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)![5]!,
        view_5,
      ),
    ).toBe(true);

    mtsGlobalThis.__ReplaceElements(
      root,
      [view_1, view_3, view_2, view_0, view_4]!,
      [view_1, view_0, view_3, view_2, view_4]!,
    );
    expect(
      mtsGlobalThis.__GetChildren(root),
    ).toStrictEqual([
      view_1,
      view_3,
      view_2,
      view_0,
      view_4,
      view_5,
    ]);
  });

  test('with_querySelector', () => {
    let page = mtsGlobalThis.__CreatePage('0', 0);
    let parent = mtsGlobalThis.__CreateComponent(
      0,
      'id1',
      0,
      'test_entry',
      'name',
      'path',
      {},
      {},
    );
    mtsGlobalThis.__AppendElement(page, parent);
    let child_0 = mtsGlobalThis.__CreateView(0);
    let child_1 = mtsGlobalThis.__CreateView(0);
    let child_component = mtsGlobalThis.__CreateComponent(
      mtsGlobalThis.__GetElementUniqueID(parent),
      'id2',
      0,
      'test_entry',
      'name',
      'path',
      {},
      {},
    );
    let child_2 = mtsGlobalThis.__CreateView(0);
    mtsGlobalThis.__AppendElement(parent, child_0);
    mtsGlobalThis.__AppendElement(parent, child_1);
    mtsGlobalThis.__AppendElement(parent, child_component);
    mtsGlobalThis.__AppendElement(child_component, child_2);
    mtsGlobalThis.__SetID(child_1, 'node_id');
    mtsGlobalThis.__SetID(child_2, 'node_id_2');

    mtsGlobalThis.__FlushElementTree();
    let ret_node = rootDom.querySelector('#node_id');
    let ret_id = ret_node?.getAttribute('id');

    let ret_u = rootDom.querySelector('#node_id_u');

    let ret_child = rootDom.querySelector('#node_id_2');
    let ret_child_id = ret_child?.getAttribute('id');

    expect(ret_id).toBe('node_id');
    expect(ret_u).toBe(null);
    expect(ret_child_id).toBe('node_id_2');
  });

  test('__setAttribute_null_value', () => {
    const ret = mtsGlobalThis.__CreatePage('page', 0);
    mtsGlobalThis.__SetAttribute(ret, 'test-attr', 'val');
    mtsGlobalThis.__SetAttribute(ret, 'test-attr', null);
    mtsGlobalThis.__FlushElementTree();
    expect(rootDom.querySelector('[test-attr="val"]')).toBeNull();
  });

  test('__ReplaceElements should accept not array', () => {
    let root = mtsGlobalThis.__CreatePage('page', 0);
    let ret0 = mtsGlobalThis.__NextElement(root);
    let child_0 = mtsGlobalThis.__CreateView(0);
    let child_1 = mtsGlobalThis.__CreateImage(0);
    let child_2 = mtsGlobalThis.__CreateText(0);
    let child_3 = mtsGlobalThis.__CreateScrollView(0);
    mtsGlobalThis.__InsertElementBefore(root, child_0, null);
    mtsGlobalThis.__InsertElementBefore(root, child_1, child_0);
    mtsGlobalThis.__InsertElementBefore(root, child_2, child_1);
    mtsGlobalThis.__AppendElement(root, child_3);
    mtsGlobalThis.__ReplaceElements(
      mtsGlobalThis.__GetParent(child_3)!,
      child_3,
      child_1,
    );
    mtsGlobalThis.__FlushElementTree();
    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)[0]!,
        child_2,
      ),
    ).toBe(true);
    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)[1]!,
        child_3,
      ),
    ).toBe(true);
    expect(
      mtsGlobalThis.__ElementIsEqual(
        mtsGlobalThis.__GetChildren(root)[2]!,
        child_0,
      ),
    ).toBe(true);
    let ret1 = mtsGlobalThis.__NextElement(mtsGlobalThis.__FirstElement(root)!);
    mtsGlobalThis.__ReplaceElements(
      mtsGlobalThis.__GetParent(child_1)!,
      child_1,
      child_1,
    );
    mtsGlobalThis.__ReplaceElements(
      mtsGlobalThis.__GetParent(child_1)!,
      child_1,
      child_1,
    );
    expect(ret0).toBeFalsy();
    expect(mtsGlobalThis.__GetTag(ret1!)).toBe('scroll-view');
  });

  test('create element infer css id from parent component id', () => {
    const root = mtsGlobalThis.__CreatePage('page', 0);
    const parentComponent = mtsGlobalThis.__CreateComponent(
      0,
      'id',
      100, // cssid
      'test_entry',
      'name',
      'path',
      {},
      {},
    );
    const parentComponentUniqueId = mtsGlobalThis.__GetElementUniqueID(
      parentComponent,
    );
    const view = mtsGlobalThis.__CreateText(parentComponentUniqueId);

    mtsGlobalThis.__AppendElement(root, view);
    mtsGlobalThis.__SetID(view, 'target');
    mtsGlobalThis.__AppendElement(root, parentComponent);
    mtsGlobalThis.__FlushElementTree();
    expect(rootDom.querySelector('#target')?.getAttribute(cssIdAttribute)).toBe(
      '100',
    );
  });

  test('create element wont infer for cssid 0', () => {
    const root = mtsGlobalThis.__CreatePage('page', 0);
    const parentComponent = mtsGlobalThis.__CreateComponent(
      0,
      'id',
      0, // cssid
      'test_entry',
      'name',
      'path',
      {},
      {},
    );
    const parentComponentUniqueId = mtsGlobalThis.__GetElementUniqueID(
      parentComponent,
    );
    const view = mtsGlobalThis.__CreateText(parentComponentUniqueId);

    mtsGlobalThis.__AppendElement(root, view);
    mtsGlobalThis.__SetID(view, 'target');
    mtsGlobalThis.__AppendElement(root, parentComponent);
    mtsGlobalThis.__FlushElementTree();
    expect(rootDom.querySelector('#target')?.hasAttribute(cssIdAttribute)).toBe(
      false,
    );
  });

  test('__GetElementUniqueID for incorrect fiber object', () => {
    const root = mtsGlobalThis.__CreatePage('page', 0);
    const parentComponent = mtsGlobalThis.__CreateComponent(
      0,
      'id',
      0, // cssid
      'test_entry',
      'name',
      'path',
      {},
      {},
    );
    const list = mtsGlobalThis.__CreateList(
      0,
      () => {},
      () => {},
    );
    mtsGlobalThis.__FlushElementTree();
    const rootId = mtsGlobalThis.__GetElementUniqueID(root);
    const parentComponentId = mtsGlobalThis.__GetElementUniqueID(
      parentComponent,
    );
    const listId = mtsGlobalThis.__GetElementUniqueID(list);
    // @ts-expect-error
    const nul = mtsGlobalThis.__GetElementUniqueID(null);
    // @ts-expect-error
    const undef = mtsGlobalThis.__GetElementUniqueID(undefined);
    const randomObject = mtsGlobalThis.__GetElementUniqueID({} as any);
    expect(rootId).toBeGreaterThanOrEqual(0);
    expect(parentComponentId).toBeGreaterThanOrEqual(0);
    expect(listId).toBeGreaterThanOrEqual(0);
    expect(nul).toBe(-1);
    expect(undef).toBe(-1);
    expect(randomObject).toBe(-1);
  });

  test('__AddInlineStyle_value_number_0', () => {
    const root = mtsGlobalThis.__CreatePage('page', 0);
    const view = mtsGlobalThis.__CreateView(0);
    mtsGlobalThis.__AddInlineStyle(root, 24, 'flex'); // display: flex
    mtsGlobalThis.__AddInlineStyle(view, 51, 0); // flex-shrink:0;
    mtsGlobalThis.__SetID(view, 'target');
    mtsGlobalThis.__AppendElement(root, view);
    mtsGlobalThis.__FlushElementTree();
    const inlineStyle = rootDom.querySelector('#target')?.getAttribute('style');
    expect(inlineStyle).toContain('flex-shrink');
  });

  test('event upper case `Tap` works', () => {
    rstest.spyOn(mtsBinding, 'addEventListener');
    rstest.spyOn(mtsBinding, 'publishEvent');
    let page = mtsGlobalThis.__CreatePage('0', 0);
    let parent = mtsGlobalThis.__CreateComponent(
      0,
      'id1',
      0,
      'test_entry',
      'name',
      'path',
      {},
      {},
    );
    let parentUid = mtsGlobalThis.__GetElementUniqueID(parent);
    let child = mtsGlobalThis.__CreateView(parentUid);
    mtsGlobalThis.__AppendElement(page, parent);
    mtsGlobalThis.__AppendElement(parent, child);
    mtsGlobalThis.__SetID(parent, 'parent_id');
    mtsGlobalThis.__SetID(child, 'child_id');
    mtsGlobalThis.__AddEvent(child, 'bindEvent', 'Tap', 'hname');
    mtsGlobalThis.__FlushElementTree();
    rootDom.querySelector('#child_id')?.dispatchEvent(
      new window.Event('click'),
    );
    expect(mtsBinding.addEventListener).toBeCalledTimes(1);
    expect(mtsBinding.addEventListener).toBeCalledWith('tap');
    expect(mtsBinding.publishEvent).toBeCalledTimes(1);
  });

  test.each(['bindevent', 'global-bindevent'])(
    '%s on a page child publishes a page event',
    (eventType) => {
      const page = mtsGlobalThis.__CreatePage('0', 0);
      const child = mtsGlobalThis.__CreateView(
        mtsGlobalThis.__GetElementUniqueID(page),
      );
      mtsGlobalThis.__AppendElement(page, child);
      mtsGlobalThis.__AddEvent(child, eventType, 'tap', 'handler');
      mtsGlobalThis.__FlushElementTree();

      child.dispatchEvent(new window.Event('click', { bubbles: true }));

      const { backgroundThread } = mtsBinding.lynxViewInstance;
      expect(backgroundThread.publishEvent).toHaveBeenCalledWith(
        'handler',
        expect.any(Object),
      );
      expect(backgroundThread.publicComponentEvent).not.toHaveBeenCalled();
    },
  );

  test('publicComponentEvent', () => {
    rstest.spyOn(mtsBinding, 'addEventListener');
    rstest.spyOn(mtsBinding, 'publishEvent');
    let page = mtsGlobalThis.__CreatePage('0', 0);
    let parent = mtsGlobalThis.__CreateComponent(
      0,
      'id1',
      0,
      'test_entry',
      'name',
      'path',
      {},
      {},
    );
    let parentUid = mtsGlobalThis.__GetElementUniqueID(parent);
    let child = mtsGlobalThis.__CreateView(parentUid);
    mtsGlobalThis.__AppendElement(page, parent);
    mtsGlobalThis.__AppendElement(parent, child);
    mtsGlobalThis.__SetID(parent, 'parent_id');
    mtsGlobalThis.__SetID(child, 'child_id');
    mtsGlobalThis.__AddEvent(child, 'bindEvent', 'tap', 'hname');
    mtsGlobalThis.__SetInlineStyles(parent, {
      'display': 'flex',
    });
    mtsGlobalThis.__SetInlineStyles(child, {
      'width': '100px',
      'height': '100px',
    });
    mtsGlobalThis.__FlushElementTree();
    rootDom.querySelector('#child_id')?.dispatchEvent(
      new window.Event('click'),
    );
    expect(mtsBinding.addEventListener).toBeCalledTimes(1);
    expect(mtsBinding.addEventListener).toBeCalledWith('tap');
    expect(mtsBinding.publishEvent).toBeCalledTimes(1);
    expect(mtsBinding.publishEvent).toBeCalledWith(
      'hname',
      'id1',
      expect.objectContaining({
        currentTarget: expect.objectContaining({
          id: 'child_id',
          dataset: expect.any(Object),
          uid: expect.any(Number),
        }),
        target: expect.objectContaining({
          id: 'child_id',
          dataset: expect.any(Object),
          uid: expect.any(Number),
        }),
      }),
      expect.any(Number),
      undefined,
      expect.any(Number),
      undefined,
    );
  });

  test('cross-thread event errors do not escape the wasm boundary', () => {
    const publishError = new DOMException(
      'The object could not be cloned.',
      'DataCloneError',
    );
    mtsBinding.lynxViewInstance.backgroundThread.publishEvent = rstest.fn(
      () => {
        throw publishError;
      },
    );

    const page = mtsGlobalThis.__CreatePage('0', 0);
    const target = mtsGlobalThis.__CreateView(0);
    mtsGlobalThis.__AppendElement(page, target);
    mtsGlobalThis.__SetID(target, 'publish-error-target');
    mtsGlobalThis.__AddEvent(target, 'bindEvent', 'tap', 'handler');
    mtsGlobalThis.__FlushElementTree();

    expect(() => {
      rootDom.querySelector('#publish-error-target')?.dispatchEvent(
        new window.Event('click'),
      );
    }).not.toThrow();
    expect(() => mtsGlobalThis.__CreateView(0)).not.toThrow();
  });

  test('worklet errors do not escape the wasm boundary', () => {
    const workletError = {
      name: 'TypeError',
      message: 'worklet failed',
      stack: 'TypeError: worklet failed\n    at worklet.js:1:1',
    };
    mtsBinding = new WASMJSBinding(
      createTestLynxViewInstance(rootDom, {
        runWorklet: () => {
          throw workletError;
        },
      } as any),
    );
    mtsGlobalThis = createElementAPI(
      rootDom,
      mtsBinding,
      true,
      true,
      true,
    );

    const page = mtsGlobalThis.__CreatePage('0', 0);
    const target = mtsGlobalThis.__CreateView(0);
    mtsGlobalThis.__AppendElement(page, target);
    mtsGlobalThis.__SetID(target, 'worklet-error-target');
    mtsGlobalThis.__AddEvent(
      target,
      'bindEvent',
      'tap',
      { value: 'worklet' } as any,
    );
    mtsGlobalThis.__FlushElementTree();

    expect(() => {
      rootDom.querySelector('#worklet-error-target')?.dispatchEvent(
        new window.Event('click'),
      );
    }).not.toThrow();
    expect(() => mtsGlobalThis.__CreateView(0)).not.toThrow();
  });

  test('event with bubbles: false should not bubble to parent', () => {
    rstest.spyOn(mtsBinding, 'addEventListener');
    rstest.spyOn(mtsBinding, 'publishEvent');
    let page = mtsGlobalThis.__CreatePage('0', 0);
    let parent = mtsGlobalThis.__CreateComponent(
      0,
      'id1',
      0,
      'test_entry',
      'name',
      'path',
      {},
      {},
    );
    let parentUid = mtsGlobalThis.__GetElementUniqueID(parent);
    let child = mtsGlobalThis.__CreateView(parentUid);
    mtsGlobalThis.__AppendElement(page, parent);
    mtsGlobalThis.__AppendElement(parent, child);
    mtsGlobalThis.__SetID(parent, 'parent_id');
    mtsGlobalThis.__SetID(child, 'child_id');
    mtsGlobalThis.__AddEvent(parent, 'bindEvent', 'tap', 'parent_hname');
    mtsGlobalThis.__AddEvent(child, 'bindEvent', 'tap', 'child_hname');
    mtsGlobalThis.__FlushElementTree();
    const event = new window.Event('click', { bubbles: false });
    rootDom.querySelector('#child_id')?.dispatchEvent(event);
    expect(mtsBinding.addEventListener).toBeCalledWith('tap');
    expect(mtsBinding.publishEvent).toBeCalledTimes(1);
    expect(mtsBinding.publishEvent).toBeCalledWith(
      'child_hname',
      'id1',
      expect.any(Object),
      expect.any(Number),
      undefined,
      expect.any(Number),
      undefined,
    );
  });

  test('__UpdateComponentInfo', () => {
    let ele = mtsGlobalThis.__CreateComponent(
      0,
      'id1',
      0,
      'test_entry',
      'name1',
      'path',
      {},
      {},
    );
    mtsGlobalThis.__UpdateComponentInfo(ele, {
      componentID: 'id2',
      cssID: 8,
      name: 'name2',
    });
    const id = mtsGlobalThis.__GetComponentID(ele);
    const cssID = mtsGlobalThis.__GetAttributeByName(ele, cssIdAttribute);
    const name = mtsGlobalThis.__GetAttributeByName(ele, 'name');
    expect(id).toBe('id2');
    expect(cssID).toBeNull();
    expect(name).toBe('name2');
  });

  test('__UpdateComponentInfo updates componentCSSID', () => {
    const root = mtsGlobalThis.__CreatePage('page', 0);
    const comp = mtsGlobalThis.__CreateComponent(
      0,
      'comp1',
      42,
      'test_entry',
      'test_name',
      'path',
      {},
      {},
    );

    mtsGlobalThis.__UpdateComponentInfo(comp, {
      componentID: 'comp1_new',
      cssID: 43,
      entry: 'new_entry',
      name: 'new_name',
    });

    const compId = mtsGlobalThis.__GetElementUniqueID(comp);
    const childView = mtsGlobalThis.__CreateElement('view', compId);
    mtsGlobalThis.__AppendElement(comp, childView);
    mtsGlobalThis.__AppendElement(root, comp);
    mtsGlobalThis.__FlushElementTree();

    expect(rootDom.querySelector(`[${cssIdAttribute}="43"]`)).not.toBeNull();

    // the component itself also gets the attributes updated
    expect(comp.getAttribute('name')).toBe('new_name');
    expect(comp.getAttribute('l-e-name')).toBe('new_entry');
    expect(mtsGlobalThis.__GetComponentID(comp)).toBe('comp1_new');
  });

  test('__MarkTemplate_and_Get_Parts', () => {
    /*
     * <view template> <!-- grand parent template -->
     *   <view part>
     *    <view template> <!-- target template -->
     *     <view> <!-- normal node -->
     *       <view part id="target"> <!-- target part -->
     *        <view template> <!-- sub template -->
     *         <view part> <!-- sub part, should be able to "get part" from the target -->
     *         </view>
     *       </view>
     *      </view>
     *     </view>
     *   </view>
     * </view>
     */
    const root = mtsGlobalThis.__CreatePage('page', 0);
    const grandParentTemplate = mtsGlobalThis.__CreateView(0);
    mtsGlobalThis.__MarkTemplateElement(grandParentTemplate);
    let view = mtsGlobalThis.__CreateView(0);
    mtsGlobalThis.__MarkPartElement(view, 'grandParentPart');
    mtsGlobalThis.__AppendElement(grandParentTemplate, view);
    const targetTemplate = mtsGlobalThis.__CreateView(0);
    mtsGlobalThis.__MarkTemplateElement(targetTemplate);
    mtsGlobalThis.__AppendElement(view, targetTemplate);
    view = mtsGlobalThis.__CreateView(0);
    mtsGlobalThis.__AppendElement(targetTemplate, view);
    const targetPart = mtsGlobalThis.__CreateView(0);
    mtsGlobalThis.__MarkPartElement(targetPart, 'targetPart');
    mtsGlobalThis.__AppendElement(view, targetPart);
    const subTemplate = mtsGlobalThis.__CreateView(0);
    mtsGlobalThis.__MarkTemplateElement(subTemplate);
    mtsGlobalThis.__AppendElement(targetPart, subTemplate);
    const subPart = mtsGlobalThis.__CreateView(0);
    mtsGlobalThis.__MarkPartElement(subPart, 'subPart');
    mtsGlobalThis.__AppendElement(subTemplate, subPart);
    mtsGlobalThis.__FlushElementTree();
    const targetPartLength = Object.keys(
      mtsGlobalThis.__GetTemplateParts(targetTemplate)!,
    ).length;
    const targetPartExist =
      mtsGlobalThis.__GetTemplateParts(targetTemplate)!['targetPart']
        === targetPart;
    expect(targetPartLength).toBe(1);
    expect(targetPartExist).toBe(true);
  });

  test('should optimize event enable/disable for whitelisted events', () => {
    const root = mtsGlobalThis.__CreatePage('page', 0);
    const element = mtsGlobalThis.__CreateScrollView(0);
    mtsGlobalThis.__AppendElement(root, element);

    const enableSpy = rstest.spyOn(mtsBinding, 'enableElementEvent');
    const disableSpy = rstest.spyOn(mtsBinding, 'disableElementEvent');

    mtsGlobalThis.__AddEvent(element, 'bindEvent', 'input', 'handler1');
    expect(enableSpy).toHaveBeenCalledTimes(1);
    expect(enableSpy).toHaveBeenCalledWith(expect.anything(), 'input');
    enableSpy.mockClear();

    mtsGlobalThis.__AddEvent(element, 'bindEvent', 'input', 'handler2');
    expect(enableSpy).not.toHaveBeenCalled();

    // 3. Remove first scroll listener (by setting null/undefined or however removal works)
    // __AddEvent doesn't explicitly support removal in the type signature shown in createElementAPI ??
    // Actually createElementAPI.__AddEvent just calls __wasm_add_event_bts.
    // To remove, we usually pass null/undefined as identifier?
    // Looking at createElementAPI.ts: if frameworkCrossThreadIdentifier == null, it calls with undefined.
    // But how to remove?
    // In Rust: replace_framework_cross_thread_event_handler takes Option<String>.
    // If we call __AddEvent with null identifier?

    // Let's check createElementAPI.ts again.
    // if (frameworkCrossThreadIdentifier == null) { wasmContext.__wasm_add_event_bts(..., undefined); ... }
    // So passing null/undefined removes it?
    // Wait, the Rust side: `replace_framework_cross_thread_event_handler` puts the new identifier.
    // If new identifier is None (from undefined), it removes.
    // But we need to target the *specific* event name.

    // Warning: `AddEventPAPI` signature usually implies adding.
    // "replace_framework_cross_thread_event_handler" suggests we REPLACE the handler for (event_name, event_type).
    // So there is only ONE "bindEvent" handler for "lynxscroll" at a time?
    // Use `event_apis.rs`: `framework_cross_thread_identifier: FnvHashMap<String, String>` where key is like "bind", "capture-bind".
    // So YES, for a given (event_name, type="bindEvent"), there is only ONE handler identifier.

    // So my test step 2 "Add second scroll listener" actually REPLACES the first one.
    // Rust logic:
    // Old: Some("handler1"), New: Some("handler2").
    // match (Some, Some) => nothing.
    // Correct.

    // 4. Remove listener.
    // Call __AddEvent with null identifier.
    mtsGlobalThis.__AddEvent(element, 'bindEvent', 'input', null as any);

    // Rust logic:
    // Old: Some("handler2"), New: None.
    // match (Some, None) => should_disable = true.
    expect(disableSpy).toHaveBeenCalledWith(expect.anything(), 'input');
  });

  test('should preserve reactive event calls until a custom element upgrades', async () => {
    const calls: string[] = [];
    const element = document.createElement('x-deferred-reactive-event');
    const elementRef = new WeakRef(element);

    mtsBinding.enableElementEvent(elementRef, 'selectionchange');
    mtsBinding.disableElementEvent(elementRef, 'selectionchange');
    customElements.define(
      'x-deferred-reactive-event',
      class extends HTMLElement {
        enableEvent(eventName: string) {
          calls.push(`enable:${eventName}`);
        }

        disableEvent(eventName: string) {
          calls.push(`disable:${eventName}`);
        }
      },
    );
    await customElements.whenDefined('x-deferred-reactive-event');

    expect(calls).toEqual([
      'enable:selectionchange',
      'disable:selectionchange',
    ]);
  });

  test('should handle worklet events enable/disable', () => {
    const root = mtsGlobalThis.__CreatePage('page', 0);
    const element = mtsGlobalThis.__CreateView(0);
    mtsGlobalThis.__AppendElement(root, element);

    const enableSpy = rstest.spyOn(mtsBinding, 'enableElementEvent');
    const disableSpy = rstest.spyOn(mtsBinding, 'disableElementEvent');

    // Test add_run_worklet_event
    mtsGlobalThis.__AddEvent(
      element,
      'bindevent',
      'input',
      { name: 'worklet-handler' } as any,
    );
    expect(enableSpy).toHaveBeenCalledTimes(1);
    expect(enableSpy).toHaveBeenCalledWith(expect.anything(), 'input');
    enableSpy.mockClear();

    // Test get_events including worklet events
    const events = mtsGlobalThis.__GetEvents(element);
    // Assuming EventInfo struct matches JS object: { event_name, event_type, event_handler }
    // We check if we can find the added event
    const found = events.some((e: any) =>
      e.event_name === 'input' && e.event_type === 'bindevent'
    );
    expect(found).toBe(true);

    // Test removal (disable)
    mtsGlobalThis.__AddEvent(element, 'bindevent', 'input', null as any);
    expect(disableSpy).toHaveBeenCalledTimes(1);
    expect(disableSpy).toHaveBeenCalledWith(expect.anything(), 'input');
  });

  test('should handle global-bind events for cross-thread handlers', () => {
    const root = mtsGlobalThis.__CreatePage('page', 0);
    const element1 = mtsGlobalThis.__CreateView(0);
    const element2 = mtsGlobalThis.__CreateView(0);
    mtsGlobalThis.__AppendElement(root, element1);
    mtsGlobalThis.__AppendElement(root, element2);
    mtsGlobalThis.__SetID(element1, 'global_bind_target');
    mtsGlobalThis.__SetID(element2, 'global_bind_watcher');
    mtsGlobalThis.__FlushElementTree();

    const publishSpy = rstest.spyOn(mtsBinding, 'publishEvent');

    // Register global-bind on element2
    mtsGlobalThis.__AddEvent(
      element2,
      'global-bindevent',
      'tap',
      'global-handler',
    );

    // Get events should include global-bindevent
    const events = mtsGlobalThis.__GetEvents(element2);
    const found = events.some((e: any) =>
      e.event_name === 'tap' && e.event_type === 'global-bindevent'
    );
    expect(found).toBe(true);

    // Simulate event on element1
    rootDom.querySelector('#global_bind_target')?.dispatchEvent(
      new window.Event('click', { bubbles: true }),
    );

    expect(publishSpy).toHaveBeenCalledTimes(1);
    expect(publishSpy).toHaveBeenCalledWith(
      'global-handler',
      undefined,
      expect.any(Object),
      expect.any(Number),
      undefined,
      expect.any(Number),
      undefined,
    );

    // Unregister global-bindevent
    mtsGlobalThis.__AddEvent(element2, 'global-bindevent', 'tap', null as any);
    publishSpy.mockClear();

    // Simulate event on element1 again, should not broadcast
    rootDom.querySelector('#global_bind_target')?.dispatchEvent(
      new window.Event('click', { bubbles: true }),
    );
    expect(publishSpy).toHaveBeenCalledTimes(0);
  });

  test('should handle global-bind events for run-worklet handlers', () => {
    const root = mtsGlobalThis.__CreatePage('page', 0);
    const element1 = mtsGlobalThis.__CreateView(0);
    const element2 = mtsGlobalThis.__CreateView(0);
    mtsGlobalThis.__AppendElement(root, element1);
    mtsGlobalThis.__AppendElement(root, element2);
    mtsGlobalThis.__SetID(element1, 'global_bind_target_worklet');
    mtsGlobalThis.__SetID(element2, 'global_bind_watcher_worklet');
    mtsGlobalThis.__FlushElementTree();

    const runWorkletSpy = rstest.spyOn(mtsBinding, 'runWorklet');

    // Register global-bind on element2
    mtsGlobalThis.__AddEvent(
      element2,
      'global-bindevent',
      'tap',
      { name: 'worklet-handler' } as any,
    );

    // Get events should include global-bindevent
    const events = mtsGlobalThis.__GetEvents(element2);
    const found = events.some((e: any) =>
      e.event_name === 'tap' && e.event_type === 'global-bindevent'
    );
    expect(found).toBe(true);

    // Simulate event on element1
    rootDom.querySelector('#global_bind_target_worklet')?.dispatchEvent(
      new window.Event('click', { bubbles: true }),
    );

    expect(runWorkletSpy).toHaveBeenCalledTimes(1);
    expect(runWorkletSpy).toHaveBeenCalledWith(
      { name: 'worklet-handler' },
      expect.any(Object),
      expect.any(Number),
      undefined,
      expect.any(Number),
      undefined,
    );

    // Unregister global-bindevent
    mtsGlobalThis.__AddEvent(element2, 'global-bindevent', 'tap', null as any);
    runWorkletSpy.mockClear();

    // Simulate event on element1 again, should not broadcast
    rootDom.querySelector('#global_bind_target_worklet')?.dispatchEvent(
      new window.Event('click', { bubbles: true }),
    );
    expect(runWorkletSpy).toHaveBeenCalledTimes(0);
  });

  test('getClassList', () => {
    const root = mtsGlobalThis.__CreatePage('page', 0);
    const element = mtsGlobalThis.__CreateView(0);
    mtsGlobalThis.__AddClass(element, 'foo');
    mtsGlobalThis.__AddClass(element, 'bar');
    mtsGlobalThis.__AppendElement(root, element);

    const spy = rstest.spyOn(mtsBinding, 'getClassList');
    const classes = mtsBinding.getClassList(new WeakRef(element));

    expect(spy).toHaveBeenCalledWith(expect.any(WeakRef));
    expect(classes).toEqual(expect.arrayContaining(['foo', 'bar']));
    expect(classes.length).toBe(2);
  });

  describe('Server Element APIs SSR Propagation', () => {
    test('gesture detector PAPIs are supported as no-ops in SSR', () => {
      const binding: SSRBinding = { ssrResult: '' };
      const config = {
        enableCSSSelector: true,
        defaultOverflowVisible: false,
        defaultDisplayLinear: true,
        transformVW: false,
        transformVH: false,
        transformREM: false,
        transformSP: false,
      };
      const { globalThisAPIs: api } = createServerElementAPI(
        binding,
        undefined,
        '',
        config,
      );
      const element = api.__CreateElement('view', 0);

      expect(() => {
        api.__SetGestureDetector(
          element,
          1,
          0,
          { callbacks: [] },
          { waitFor: [], simultaneous: [], continueWith: [] },
        );
        api.__RemoveGestureDetector(element, 1);
      }).not.toThrow();
    });

    test('ssr __SetInlineStyles and __SetAttribute style transformations', () => {
      const binding: SSRBinding = { ssrResult: '' };
      const config = {
        enableCSSSelector: true,
        defaultOverflowVisible: false,
        defaultDisplayLinear: true,
        transformVW: true,
        transformVH: true,
      };
      const { globalThisAPIs: api, wasmContext: wasmCtx } =
        createServerElementAPI(binding, undefined, '', config);

      const root = api.__CreatePage('page', 0);

      const view1 = api.__CreateElement('view', api.__GetElementUniqueID(root));
      api.__SetAttribute(
        view1,
        'style',
        'width: 50vw; height: 100vh; margin: 10rpx;',
      );
      api.__AppendElement(root, view1);

      const view2 = api.__CreateElement('view', api.__GetElementUniqueID(root));
      api.__SetInlineStyles(
        view2,
        'width: 50vw; height: 100vh; margin: 10rpx;',
      );
      api.__AppendElement(root, view2);

      const view3 = api.__CreateElement('view', api.__GetElementUniqueID(root));
      api.__SetInlineStyles(view3, {
        width: '50vw',
        height: '100vh',
        margin: '10rpx',
      });
      api.__AppendElement(root, view3);

      api.__FlushElementTree();

      const html1 = wasmCtx.generate_html(api.__GetElementUniqueID(view1));
      expect(html1).toContain('calc(50 * var(--vw-unit))');
      expect(html1).toContain('calc(100 * var(--vh-unit))');
      expect(html1).toContain('calc(10 * var(--rpx-unit))');

      const html2 = wasmCtx.generate_html(api.__GetElementUniqueID(view2));
      expect(html2).toContain('calc(50 * var(--vw-unit))');
      expect(html2).toContain('calc(100 * var(--vh-unit))');
      expect(html2).toContain('calc(10 * var(--rpx-unit))');

      const html3 = wasmCtx.generate_html(true);
      expect(html3).toContain(
        'style="width:calc(50 * var(--vw-unit));height:calc(100 * var(--vh-unit));margin:calc(10 * var(--rpx-unit));"',
      );

      const view4 = api.__CreateElement('view', api.__GetElementUniqueID(root));
      api.__SetAttribute(
        view4,
        'style',
        'width: 50vw; height: 100vh; margin: 10rpx;',
      );
      api.__AppendElement(root, view4);
      api.__FlushElementTree();

      const html4 = wasmCtx.generate_html(api.__GetElementUniqueID(view4));
      expect(html4).toContain('calc(50 * var(--vw-unit))');
      expect(html4).toContain('calc(100 * var(--vh-unit))');
      expect(html4).toContain('calc(10 * var(--rpx-unit))');
    });

    test('ssr inline styles transform sp when enabled', () => {
      const binding: SSRBinding = { ssrResult: '' };
      const config = {
        enableCSSSelector: true,
        defaultOverflowVisible: false,
        defaultDisplayLinear: true,
        transformVW: false,
        transformVH: false,
        transformREM: false,
        transformSP: true,
      };
      const { globalThisAPIs: api, wasmContext: wasmCtx } =
        createServerElementAPI(binding, undefined, '', config);

      const root = api.__CreatePage('page', 0);

      const view1 = api.__CreateElement('view', api.__GetElementUniqueID(root));
      api.__SetAttribute(view1, 'style', 'font-size: 16sp;');
      api.__AppendElement(root, view1);

      const view2 = api.__CreateElement('view', api.__GetElementUniqueID(root));
      api.__SetInlineStyles(view2, 'font-size: 16sp;');
      api.__AppendElement(root, view2);

      const view3 = api.__CreateElement('view', api.__GetElementUniqueID(root));
      api.__SetInlineStyles(view3, { fontSize: '16sp' });
      api.__AppendElement(root, view3);

      api.__FlushElementTree();

      for (const view of [view1, view2, view3]) {
        expect(wasmCtx.generate_html(api.__GetElementUniqueID(view)))
          .toContain('font-size:calc(16 * var(--sp-unit));');
      }
    });

    test('ssr __GetComputedStyleByKey returns an empty string', () => {
      const binding: SSRBinding = { ssrResult: '' };
      const config = {
        enableCSSSelector: true,
        defaultOverflowVisible: false,
        defaultDisplayLinear: true,
      };
      const { globalThisAPIs: api } = createServerElementAPI(
        binding,
        undefined,
        '',
        config,
      );

      const root = api.__CreatePage('page', 0);
      const view = api.__CreateElement('view', api.__GetElementUniqueID(root));
      api.__SetInlineStyles(view, 'color: red;');
      api.__AppendElement(root, view);

      // SSR has neither layout nor cascade resolution.
      expect(api.__GetComputedStyleByKey(view, 'color')).toBe('');
    });

    test('create element infer css id from parent component in SSR', () => {
      const binding: SSRBinding = {
        ssrResult: '',
      };
      const config = {
        enableCSSSelector: true,
        defaultOverflowVisible: false,
        defaultDisplayLinear: true,
      };
      const { globalThisAPIs: api, wasmContext: wasmCtx } =
        createServerElementAPI(
          binding,
          undefined,
          '',
          config,
        );

      const root = api.__CreatePage('page', 0);
      const parentComponent = api.__CreateComponent(
        api.__GetElementUniqueID(root),
        'id',
        100,
        'test_entry',
        'name',
      );
      const parentComponentUniqueId = api.__GetElementUniqueID(parentComponent);
      const view = api.__CreateElement('view', parentComponentUniqueId);

      api.__AppendElement(parentComponent, view);
      api.__AppendElement(root, parentComponent);

      const viewUid = api.__GetElementUniqueID(view);
      const html = wasmCtx.generate_html(viewUid);

      expect(html).toContain('l-css-id="100"');
    });

    test('create element wont infer css id if parent css id is 0 in SSR', () => {
      const binding: SSRBinding = {
        ssrResult: '',
      };
      const config = {
        enableCSSSelector: true,
        defaultOverflowVisible: false,
        defaultDisplayLinear: true,
      };
      const { globalThisAPIs: api, wasmContext: wasmCtx } =
        createServerElementAPI(
          binding,
          undefined,
          '',
          config,
        );

      const root = api.__CreatePage('page', 0);
      const parentComponent = api.__CreateComponent(
        api.__GetElementUniqueID(root),
        'id',
        0,
        'test_entry',
        'name',
      );
      const parentComponentUniqueId = api.__GetElementUniqueID(parentComponent);
      const view = api.__CreateElement('view', parentComponentUniqueId);

      api.__AppendElement(parentComponent, view);
      api.__AppendElement(root, parentComponent);

      const viewUid = api.__GetElementUniqueID(view);
      const html = wasmCtx.generate_html(viewUid);
    });
  });

  test('push_style_sheet', () => {
    const { StyleSheetResource } = wasmInstance;
    const encodedRawStyleInfo = encodeCSS({
      '0': [
        {
          type: 'StyleRule',
          selectorText: { value: '.test' },
          style: [{ name: 'color', value: 'red' }],
          variables: {},
        },
      ],
    });
    const encodedStyleInfo = wasmInstance.decode_style_info(
      encodedRawStyleInfo,
      undefined,
      true,
    );
    const resource = new StyleSheetResource(encodedStyleInfo, document);
    mtsBinding.wasmContext!.push_style_sheet(resource);

    const page = mtsGlobalThis.__CreatePage('page', 0);
    const view = mtsGlobalThis.__CreateView(0);
    mtsGlobalThis.__AddClass(view, 'test');
    mtsGlobalThis.__AppendElement(page, view);
    mtsGlobalThis.__FlushElementTree();

    const styleElement = rootDom.querySelector('style');
    expect(styleElement).not.toBeNull();
    expect(styleElement!.textContent).toContain('.test');
    expect(styleElement!.textContent).toContain('color:red');
  });

  test('push_style_sheet from a decoded style sheet', () => {
    const { StyleSheetResource } = wasmInstance;
    const styleSheet = wasmInstance.decode_style_sheet(
      encodeCSS(
        {
          '0': [
            {
              type: 'FontFaceRule',
              style: [{ name: 'font-family', value: 'demo' }],
            },
            {
              type: 'StyleRule',
              selectorText: { value: '.test' },
              style: [{ name: 'color', value: 'red' }],
              variables: {},
            },
          ],
        } as Parameters<typeof encodeCSS>[0],
      ),
      undefined,
      true,
      false,
      false,
      false,
      false,
    );
    expect(styleSheet.cssOgMap).toBeUndefined();
    const resource = StyleSheetResource.fromDecodedStyleSheet(
      styleSheet.styleContent,
      styleSheet.fontFaceContent,
      styleSheet.cssOgMap,
      document,
    );
    mtsBinding.wasmContext!.push_style_sheet(resource);

    const styleText = Array.from(
      rootDom.querySelectorAll('style'),
      style => style.textContent,
    );
    expect(styleText).toContain(styleSheet.styleContent);
    expect(styleSheet.styleContent).toContain('.test');
    expect(styleSheet.styleContent).toContain('color:red');
    const fontFace = rootDom.host.querySelector('style');
    expect(fontFace!.textContent).toBe(styleSheet.fontFaceContent);
    expect(styleSheet.fontFaceContent).toContain('@font-face');
  });

  test('decode_style_sheet keeps the CSS OG map without CSS selectors', () => {
    const styleSheet = wasmInstance.decode_style_sheet(
      encodeCSS({
        '0': [
          {
            type: 'StyleRule',
            selectorText: { value: '.test' },
            style: [{ name: 'color', value: 'red' }],
            variables: {},
          },
        ],
      }),
      undefined,
      false,
      false,
      false,
      false,
      false,
    );
    expect(styleSheet.cssOgMap).toBeInstanceOf(Uint8Array);
    expect(styleSheet.cssOgMap!.byteLength).toBeGreaterThan(0);
    // The single class selector goes to the map instead of the style content.
    expect(styleSheet.styleContent).not.toContain('.test');
  });

  describe('replace_style_sheet', () => {
    const lazyEntry = 'https://example.com/lazy.web.bundle';
    const createStyleSheet = (
      backgroundColor: string,
      enableCSSSelector: boolean,
      entryName?: string,
    ) =>
      new wasmInstance.StyleSheetResource(
        wasmInstance.decode_style_info(
          encodeCSS({
            '0': [
              {
                type: 'StyleRule',
                selectorText: { value: '.test' },
                style: [{ name: 'background-color', value: backgroundColor }],
                variables: {},
              },
            ],
          }),
          entryName,
          enableCSSSelector,
        ),
        document,
      );
    const testStyles = (root: ShadowRoot) =>
      Array.from(root.querySelectorAll('style'), style => ({
        name: style.getAttribute('name'),
        text: style.textContent ?? '',
      })).filter(style => style.text.includes('.test'));

    test('replaces the card style sheet', () => {
      mtsBinding.wasmContext!.push_style_sheet(createStyleSheet('red', true));
      mtsBinding.wasmContext!.replace_style_sheet(
        createStyleSheet('blue', true),
      );

      const styles = testStyles(rootDom);
      expect(styles).toHaveLength(1);
      expect(styles[0]!.text).toContain('background-color:blue');
      expect(styles[0]!.text).not.toContain('red');
    });

    test('only replaces the style sheet of the given entry', () => {
      mtsBinding.wasmContext!.push_style_sheet(createStyleSheet('red', true));
      mtsBinding.wasmContext!.push_style_sheet(
        createStyleSheet('green', true, lazyEntry),
        lazyEntry,
      );
      mtsBinding.wasmContext!.replace_style_sheet(
        createStyleSheet('blue', true, lazyEntry),
        lazyEntry,
      );

      const styles = testStyles(rootDom);
      expect(styles).toHaveLength(2);
      expect(styles.find(style => style.name === null)!.text).toContain(
        'background-color:red',
      );
      const lazyStyle = styles.find(style => style.name === lazyEntry)!;
      expect(lazyStyle.text).toContain('background-color:blue');
      expect(lazyStyle.text).toContain(`[l-e-name="${lazyEntry}"]`);
      expect(lazyStyle.text).not.toContain('green');
    });

    test('recomputes the entry\'s elements without CSS selectors', () => {
      // jsdom has no `sheet` for a `<style>` in a shadow root, so the
      // per-element rules cannot be read here. `update_css_og_style` reads
      // the classes of each element it recomputes, which shows the elements
      // it visited.
      const binding = new WASMJSBinding(createTestLynxViewInstance(rootDom));
      const api = createElementAPI(rootDom, binding, false, true, true);
      binding.wasmContext!.push_style_sheet(createStyleSheet('red', false));
      const page = api.__CreatePage('page', 0);
      const view = api.__CreateView(0);
      api.__AddClass(view, 'test');
      api.__AppendElement(page, view);
      api.__FlushElementTree();
      const getClassList = rstest.spyOn(binding, 'getClassList');
      const visited = () =>
        getClassList.mock.calls.map(([element]) =>
          (element as WeakRef<HTMLElement>).deref()
        );

      binding.wasmContext!.replace_style_sheet(
        createStyleSheet('blue', false, lazyEntry),
        lazyEntry,
      );
      expect(visited()).not.toContain(view);

      binding.wasmContext!.replace_style_sheet(createStyleSheet('blue', false));
      expect(visited()).toContain(view);
    });
  });

  test('__LoadLepusChunk with dynamicComponentEntry', () => {
    const originalCancelAnimationFrame = globalThis.cancelAnimationFrame;
    globalThis.cancelAnimationFrame = rstest.fn();

    const lynxViewInstance = {
      templateUrl: 'app.js',
      globalprops: {},
      systemInfo: {},
      backgroundThread: {
        markTiming: rstest.fn(),
        jsContext: { dispatchEvent: rstest.fn() },
      },
      lepusCodeUrls: new Map([
        ['app.js', { 'chunk.js': 'app-chunk.js' }],
        ['dynamic.js', { 'chunk.js': 'dynamic-chunk.js' }],
      ]),
      getBundleSourceURL: (url: string) => new URL(url, location.href).href,
      mtsRealm: { loadScriptSync: rstest.fn() },
      i18nManager: { _I18nResourceTranslation: rstest.fn() },
    } as unknown as LynxViewInstance;

    const apis = createMainThreadGlobalAPIs(lynxViewInstance);

    // Testing default fallback
    const result1 = apis.__LoadLepusChunk('chunk.js');
    expect(result1).toBe(true);
    expect(lynxViewInstance.mtsRealm!.loadScriptSync).toHaveBeenCalledWith(
      'app-chunk.js',
      'http://localhost/app.js/chunk.js',
    );

    // Testing dynamicComponentEntry
    const result2 = apis.__LoadLepusChunk('chunk.js', {
      dynamicComponentEntry: 'dynamic.js',
    });
    expect(result2).toBe(true);
    expect(lynxViewInstance.mtsRealm!.loadScriptSync).toHaveBeenCalledWith(
      'dynamic-chunk.js',
      'http://localhost/dynamic.js/chunk.js',
    );

    // Testing non-existing code url (should fallback to path)
    const result3 = apis.__LoadLepusChunk('other.js', {
      dynamicComponentEntry: 'dynamic.js',
    });
    expect(result3).toBe(true);
    expect(lynxViewInstance.mtsRealm!.loadScriptSync).toHaveBeenCalledWith(
      'other.js',
    );
  });

  test('lynx.loadScript preserves the external bundle source URL', () => {
    const bundleURL = 'https://cdn.example.com/remotes/catalog.web.bundle';
    const loadScriptSync = rstest.fn();
    const lynxViewInstance = {
      templateUrl: 'app.js',
      globalprops: {},
      systemInfo: {},
      backgroundThread: {
        markTiming: rstest.fn(),
        jsContext: { dispatchEvent: rstest.fn() },
      },
      lepusCodeUrls: new Map([
        [bundleURL, { catalog: 'blob:https://host.example/catalog' }],
      ]),
      getBundleSourceURL: (url: string) => new URL(url, location.href).href,
      mtsRealm: { loadScriptSync },
      i18nManager: { _I18nResourceTranslation: rstest.fn() },
    } as unknown as LynxViewInstance;

    createMainThreadGlobalAPIs(lynxViewInstance).lynx.loadScript('catalog', {
      bundleName: bundleURL,
    });

    expect(loadScriptSync).toHaveBeenCalledWith(
      'blob:https://host.example/catalog',
      bundleURL,
    );
  });

  test('lynx.loadLazyBundle loads a dynamic component', async () => {
    const exports = { ids: ['catalog'], modules: {} };
    const queryComponent = rstest.fn(async () => exports);
    const lynxViewInstance = {
      templateUrl: 'app.js',
      globalprops: {},
      systemInfo: {},
      backgroundThread: {
        markTiming: rstest.fn(),
        jsContext: { dispatchEvent: rstest.fn() },
      },
      queryComponent,
      i18nManager: { _I18nResourceTranslation: rstest.fn() },
    } as unknown as LynxViewInstance;

    await expect(
      createMainThreadGlobalAPIs(lynxViewInstance).lynx.loadLazyBundle(
        'catalog.bundle',
      ),
    ).resolves.toBe(exports);
    expect(queryComponent).toHaveBeenCalledWith('catalog.bundle');
  });
});
