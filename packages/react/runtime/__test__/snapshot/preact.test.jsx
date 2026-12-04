import { backgroundSnapshotDocument } from '../../src/snapshot/snapshot/backgroundSnapshot.js';
import { cloneElement, Component, render } from 'preact';
import { Suspense, lazy } from 'preact/compat';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { SnapshotOperation } from '../../src/snapshot/lifecycle/patch/snapshotPatch';
import { runWithForce } from '../../src/snapshot/lynx/tt';
import {
  SnapshotInstance,
  setupPage,
  snapshotInstanceManager,
  traverseSnapshotInstance,
  backgroundSnapshotInstanceManager,
  BackgroundSnapshotInstance,
  hydrate,
} from '../../src/snapshot';
import { backgroundSnapshotInstanceToJSON, snapshotInstanceToJSON } from './utils/debug.js';
import { globalEnvManager } from './utils/envManager';
import { elementTree } from './utils/nativeMethod';

function randomize(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    let j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function collectRawText(root) {
  const collect = [];
  traverseSnapshotInstance(root, si => {
    if (si.type === null) {
      collect.push(si.__values[0]);
    }
  });
  return collect;
}

function collectRawText2(root) {
  const collect = [];

  function traverseFiberElement(fiberElement, callback) {
    const c = fiberElement.children;
    callback(fiberElement);
    if (c) {
      for (const vv of c) {
        traverseFiberElement(vv, callback);
      }
    }
  }

  traverseFiberElement(root, e => {
    if (e.type === 'raw-text') {
      collect.push(e.props.text);
    }
  });
  return collect;
}

function collectSnapshotPatchOps(patch) {
  const ops = [];
  for (let i = 0; i < patch.length;) {
    const op = patch[i++];
    ops.push(op);
    switch (op) {
      case SnapshotOperation.CreateElement:
        i += 2;
        break;
      case SnapshotOperation.InsertBefore:
        i += 4;
        break;
      case SnapshotOperation.RemoveChild:
        i += 2;
        break;
      case SnapshotOperation.SetAttribute:
        i += 3;
        break;
      case SnapshotOperation.SetAttributes:
        i += 2;
        break;
      case SnapshotOperation.nodesRefInsertBefore:
        i += 3;
        break;
      case SnapshotOperation.nodesRefRemoveChild:
        i += 2;
        break;
      case SnapshotOperation.DEV_ONLY_AddSnapshot:
        i += 2;
        break;
      case SnapshotOperation.DEV_ONLY_SetSnapshotEntryName:
        i += 2;
        break;
      default:
        throw new Error(`Unknown snapshot patch op: ${op}`);
    }
  }
  return ops;
}

describe('document', () => {
  /** @type {SnapshotInstance} */
  let scratch;

  let preToJSON;
  beforeAll(() => {
    globalEnvManager.switchToMainThread();
    setupPage(__CreatePage('0', 0));

    preToJSON = SnapshotInstance.prototype.toJSON;
    SnapshotInstance.prototype.toJSON = snapshotInstanceToJSON;
  });

  afterAll(() => {
    SnapshotInstance.prototype.toJSON = preToJSON;
  });

  beforeEach(() => {
    snapshotInstanceManager.clear();
    scratch = new SnapshotInstance('root');
  });

  afterEach(() => {
    render(null, scratch);
    elementTree.clear();
    snapshotInstanceManager.clear();
  });

  it('basic - diff', async function() {
    scratch.ensureElements();
    render(
      <view>
        <text>!!!</text>
        <text>{'Hello'}</text>
        <raw-text text={'World'.toLowerCase()} />
      </view>,
      scratch,
    );
    expect(scratch.__element_root).toMatchInlineSnapshot(`
      <page
        cssId="default-entry-from-native:0"
      >
        <view>
          <text>
            <raw-text
              text="!!!"
            />
          </text>
          <text>
            <raw-text
              text="Hello"
            />
          </text>
          <raw-text
            text="world"
          />
        </view>
      </page>
    `);

    expect([...snapshotInstanceManager.values.keys()]).toMatchInlineSnapshot(`
      [
        -3,
        -4,
        -5,
      ]
    `);

    render(
      <image>
        <text>Hello World</text>
        <text>{'Hello'}</text>
        <text>{'World'}</text>
      </image>,
      scratch,
    );
    expect(scratch.__element_root).toMatchInlineSnapshot(`
      <page
        cssId="default-entry-from-native:0"
      >
        <image>
          <text>
            <raw-text
              text="Hello World"
            />
          </text>
          <text>
            <raw-text
              text="Hello"
            />
          </text>
          <text>
            <raw-text
              text="World"
            />
          </text>
        </image>
      </page>
    `);
    expect(scratch).toMatchInlineSnapshot(`
      <root>
        <__snapshot_a94a8_test_2>
          "Hello"
          "World"
        </__snapshot_a94a8_test_2>
      </root>
    `);
    expect([...snapshotInstanceManager.values.keys()]).toMatchInlineSnapshot(`
      [
        -3,
        -6,
        -7,
        -8,
      ]
    `);
  });

  it('basic - update raw-text', async function() {
    scratch.ensureElements();
    const jsx = t => <text>{t}</text>;

    render(jsx('Hello!'), scratch);
    expect(scratch.__element_root).toMatchInlineSnapshot(`
      <page
        cssId="default-entry-from-native:0"
      >
        <text>
          <raw-text
            text="Hello!"
          />
        </text>
      </page>
    `);
    render(jsx('Hello!!'), scratch);
    expect(scratch.__element_root).toMatchInlineSnapshot(`
      <page
        cssId="default-entry-from-native:0"
      >
        <text>
          <raw-text
            text="Hello!!"
          />
        </text>
      </page>
    `);
  });

  it('shuffle', async function() {
    scratch.ensureElements();

    const jsx = items => (
      <view>
        <view></view>
        {items.map(key => (
          <view key={key}>
            <text>{key}</text>
          </view>
        ))}
      </view>
    );

    const a = Array.from({ length: 20 }).map((_, i) => `${i}`);

    for (let i = 0; i < 100; i++) {
      const aa = randomize(a);
      render(jsx(aa), scratch);
      const aaa = collectRawText2(scratch.__element_root);
      expect(aa).toStrictEqual(aaa);
    }
  });

  it('real world complex jsx - ResultCell', () => {
    function ResultCell({ result, desc, text, idx = 0 }) {
      /* v8 ignore start */
      return (
        <view class='result-root'>
          {desc && (
            <view class='result-cell'>
              <text class='desc'>{desc}</text>
            </view>
          )}
          <view class='result-cell'>
            {result
              ? (
                <view class='succ'>
                  <text lynx-test-tag={'result' + idx}>{text ? text : 'Succ'}</text>
                </view>
              )
              : (
                <view class='err'>
                  <text lynx-test-tag={'result' + idx}>{text ? text : 'Err'}</text>
                </view>
              )}
          </view>
        </view>
      );
      /* v8 ignore stop */
    }

    scratch.ensureElements();
    render(<ResultCell desc='This is a description' />, scratch);
    expect(scratch.__element_root).toMatchInlineSnapshot(`
      <page
        cssId="default-entry-from-native:0"
      >
        <view
          class="result-root"
        >
          <wrapper>
            <view
              class="result-cell"
            >
              <text
                class="desc"
              >
                <raw-text
                  text="This is a description"
                />
              </text>
            </view>
          </wrapper>
          <view
            class="result-cell"
          >
            <view
              class="err"
            >
              <text
                lynx-test-tag="result0"
              >
                <raw-text
                  text="Err"
                />
              </text>
            </view>
          </view>
        </view>
      </page>
    `);
  });
});

describe('document - background', () => {
  /** @type {BackgroundSnapshotInstance} */
  let scratch;

  beforeAll(() => {
    globalEnvManager.switchToMainThread();
    setupPage(__CreatePage('0', 0));

    BackgroundSnapshotInstance.prototype.toJSON = backgroundSnapshotInstanceToJSON;
  });

  afterAll(() => {
    delete BackgroundSnapshotInstance.prototype.toJSON;
  });

  beforeEach(() => {
    scratch = backgroundSnapshotDocument.createElement('root');
  });

  afterEach(() => {
    render(null, scratch);
    elementTree.clear();
    backgroundSnapshotInstanceManager.clear();
  });

  it('basic - diff', async function() {
    render(
      <view>
        <text>!!!</text>
        <text>{'Hello'}</text>
        <raw-text text={'World'.toLowerCase()} />
      </view>,
      scratch,
    );
    expect(scratch).toMatchInlineSnapshot(`
      <root>
        <__snapshot_a94a8_test_10
          0="world"
        >
          "Hello"
        </__snapshot_a94a8_test_10>
      </root>
    `);

    expect([...backgroundSnapshotInstanceManager.values.keys()]).toMatchInlineSnapshot(`
      [
        1,
        2,
        3,
      ]
    `);

    render(
      <image>
        <text>Hello World</text>
        <text>{'Hello'}</text>
        <text>{'World'}</text>
      </image>,
      scratch,
    );
    expect(scratch).toMatchInlineSnapshot(`
      <root>
        <__snapshot_a94a8_test_11>
          "Hello"
          "World"
        </__snapshot_a94a8_test_11>
      </root>
    `);
    expect([...backgroundSnapshotInstanceManager.values.keys()]).toMatchInlineSnapshot(`
        [
          1,
          2,
          3,
          4,
          5,
          6,
        ]
      `);
    expect(backgroundSnapshotDocument.pending.removals).toMatchInlineSnapshot(`
      [
        2,
      ]
    `);
  });

  it('basic - update raw-text', async function() {
    const jsx = t => <text>{t}</text>;

    render(jsx('Hello!'), scratch);
    expect(scratch).toMatchInlineSnapshot(`
      <root>
        <__snapshot_a94a8_test_12>
          "Hello!"
        </__snapshot_a94a8_test_12>
      </root>
    `);
    render(jsx('Hello!!'), scratch);
    expect(scratch).toMatchInlineSnapshot(`
      <root>
        <__snapshot_a94a8_test_12>
          "Hello!!"
        </__snapshot_a94a8_test_12>
      </root>
    `);
  });

  it('shuffle', async function() {
    // scratch.ensureElements();

    const jsx = items => (
      <view>
        <view>header</view>
        {items.map(key => (
          <view key={key}>
            <text>{key}</text>
          </view>
        ))}
      </view>
    );

    const a = Array.from({ length: 20 }).map((_, i) => `${i}`);

    for (let i = 0; i < 100; i++) {
      const aa = randomize(a);
      render(jsx(aa), scratch);
      const aaa = collectRawText(scratch);
      expect(aa).toStrictEqual(aaa);
    }
  });

  it('move previous head node into other position during shuffle', async function() {
    // scratch.ensureElements();

    const jsx = items => (
      <view>
        <view>header</view>
        {items.map(key => (
          <view key={key}>
            <text>{key}</text>
          </view>
        ))}
      </view>
    );
    const a = [1, 2, 3, 4];
    render(jsx(a), scratch);
    const aa = [2, 1, 3, 4];
    render(jsx(aa), scratch);
    const aaa = collectRawText(scratch);
    expect(aa).toStrictEqual(aaa);
  });

  const jsx = t => <text className={t}>Hello World</text>;
  it('basic - update removeAttribute', async function() {
    BackgroundSnapshotInstance.prototype.toJSON = backgroundSnapshotInstanceToJSON;

    render(jsx('Hello'), scratch);
    expect(scratch).toMatchInlineSnapshot(`
      <root>
        <__snapshot_a94a8_test_17
          0="Hello"
        />
      </root>
    `);
    render(jsx(null), scratch);
    expect(scratch).toMatchInlineSnapshot(`
      <root>
        <__snapshot_a94a8_test_17
          0={null}
        />
      </root>
    `);

    delete BackgroundSnapshotInstance.prototype.toJSON;
  });

  it('basic - update event', async function() {
    BackgroundSnapshotInstance.prototype.toJSON = backgroundSnapshotInstanceToJSON;

    render(jsx(vi.fn()), scratch);
    expect(scratch).toMatchInlineSnapshot(`
      <root>
        <__snapshot_a94a8_test_17
          0={[MockFunction spy]}
        />
      </root>
    `);

    backgroundSnapshotDocument.pending.patch = [];
    render(jsx(vi.fn()), scratch);
    expect(scratch).toMatchInlineSnapshot(`
      <root>
        <__snapshot_a94a8_test_17
          0={[MockFunction spy]}
        />
      </root>
    `);
    expect(backgroundSnapshotDocument.takePatch()).toMatchInlineSnapshot(`[]`);
    backgroundSnapshotDocument.pending.patch = undefined;

    delete BackgroundSnapshotInstance.prototype.toJSON;
  });

  it('runWithForce', async function() {
    BackgroundSnapshotInstance.prototype.toJSON = backgroundSnapshotInstanceToJSON;

    let f = vi.fn();
    const data = {};
    class Pure extends Component {
      shouldComponentUpdate() {
        f();
        return false;
      }
      render() {
        return JSON.stringify(data);
      }
    }

    class App extends Component {
      render() {
        return [JSON.stringify(data), <Pure />];
      }
    }

    render(<App />, scratch);
    expect(scratch).toMatchInlineSnapshot(`
      <root>
        "{}"
        "{}"
      </root>
    `);
    data.someThing = 1;
    runWithForce(() => render(<App />, scratch));
    expect(scratch).toMatchInlineSnapshot(`
      <root>
        "{"someThing":1}"
        "{"someThing":1}"
      </root>
    `);
    expect(f).toBeCalledTimes(0);

    // render again to make sure vnode tree is not broken
    data.someThing = 2;
    render(<App />, scratch);
    expect(scratch).toMatchInlineSnapshot(`
      <root>
        "{"someThing":2}"
        "{"someThing":1}"
      </root>
    `);

    delete BackgroundSnapshotInstance.prototype.toJSON;
  });

  it('lazy', async function() {
    BackgroundSnapshotInstance.prototype.toJSON = backgroundSnapshotInstanceToJSON;
    let txt = 'foo';
    let txt2 = 'bar';

    const C = () => {
      return <view className={txt2} />;
    };

    globalEnvManager.switchToBackground();

    const D = lazy(() => Promise.resolve({ default: C }));
    render(
      <Suspense fallback={<text>{txt}</text>}>
        <D />
      </Suspense>,
      scratch,
    );
    expect(scratch).toMatchInlineSnapshot(`<root />`);

    await Promise.resolve();
    expect(scratch).toMatchInlineSnapshot(`
      <root>
        <__snapshot_a94a8_test_19>
          "foo"
        </__snapshot_a94a8_test_19>
      </root>
    `);

    await Promise.resolve();
    expect(scratch).toMatchInlineSnapshot(`
      <root>
        <__snapshot_a94a8_test_18
          0="bar"
        />
      </root>
    `);
    delete BackgroundSnapshotInstance.prototype.toJSON;
  });

  it('extraProps - should set __extraProps', () => {
    render(cloneElement(<view />, { x: 1 }), scratch);
    expect(scratch.__firstChild.__extraProps).toMatchInlineSnapshot(`
      {
        "x": 1,
      }
    `);
  });

  it('listItemPlatformInfo marker - should set snapshot field', () => {
    const platformInfo = { 'item-key': 'item-0', 'full-span': true };
    const directPlatformInfo = { 'item-key': 'direct' };
    const spreadPlatformInfo = { 'item-key': 'spread', className: 'ignored', __spread: true };
    const primitivePlatformInfo = 'primitive-key';
    const backgroundNextId = backgroundSnapshotInstanceManager.nextId;

    try {
      const mainThreadItem = new SnapshotInstance('list-item', -10_000);
      mainThreadItem.setAttribute('values', [platformInfo]);
      mainThreadItem.setAttribute('__listItemPlatformInfoIndex', 0);
      expect(mainThreadItem.__listItemPlatformInfo).toEqual(platformInfo);
      expect(JSON.parse(JSON.stringify(mainThreadItem)).__listItemPlatformInfo).toEqual(platformInfo);

      const mainThreadItemWithIndexedValue = new SnapshotInstance('list-item', -10_001);
      mainThreadItemWithIndexedValue.setAttribute('__listItemPlatformInfoIndex', 0);
      mainThreadItemWithIndexedValue.setAttribute(0, platformInfo);
      expect(mainThreadItemWithIndexedValue.__listItemPlatformInfo).toEqual(platformInfo);

      const mainThreadItemWithDirectInfo = new SnapshotInstance('list-item', -10_002);
      mainThreadItemWithDirectInfo.setAttribute('__listItemPlatformInfo', directPlatformInfo);
      expect(mainThreadItemWithDirectInfo.__listItemPlatformInfo).toEqual(directPlatformInfo);

      const mainThreadItemWithSpread = new SnapshotInstance('list-item', -10_003);
      mainThreadItemWithSpread.setAttribute('__listItemPlatformInfoIndex', 0);
      mainThreadItemWithSpread.setAttribute('values', [spreadPlatformInfo]);
      expect(mainThreadItemWithSpread.__listItemPlatformInfo).toEqual({ 'item-key': 'spread' });
      expect(JSON.parse(JSON.stringify(mainThreadItemWithSpread)).__listItemPlatformInfo).toEqual({
        'item-key': 'spread',
      });

      const mainThreadItemWithPrimitiveSpread = new SnapshotInstance('list-item', -10_004);
      mainThreadItemWithPrimitiveSpread.__values = [primitivePlatformInfo];
      mainThreadItemWithPrimitiveSpread.setAttribute('__listItemPlatformInfoIndex', 0);
      expect(mainThreadItemWithPrimitiveSpread.__listItemPlatformInfo).toEqual(primitivePlatformInfo);
      expect(JSON.parse(JSON.stringify(mainThreadItemWithPrimitiveSpread)).__listItemPlatformInfo).toEqual(
        primitivePlatformInfo,
      );

      const backgroundItem = backgroundSnapshotDocument.createElement('list-item');
      backgroundItem.setAttribute('__listItemPlatformInfoIndex', 0);
      backgroundItem.setAttribute('values', [platformInfo]);
      expect(backgroundItem.__listItemPlatformInfo).toEqual(platformInfo);
      expect(backgroundItem.__extraProps?.__listItemPlatformInfoIndex).toBeUndefined();

      const backgroundItemWithIndexedValue = backgroundSnapshotDocument.createElement('list-item');
      backgroundItemWithIndexedValue.setAttribute('__listItemPlatformInfoIndex', 0);
      backgroundItemWithIndexedValue.setAttribute(0, platformInfo);
      expect(backgroundItemWithIndexedValue.__listItemPlatformInfo).toEqual(platformInfo);

      const backgroundItemWithSpread = backgroundSnapshotDocument.createElement('list-item');
      backgroundItemWithSpread.setAttribute('__listItemPlatformInfoIndex', 0);
      backgroundItemWithSpread.setAttribute('values', [spreadPlatformInfo]);
      expect(backgroundItemWithSpread.__listItemPlatformInfo).toEqual({ 'item-key': 'spread' });
      expect(backgroundItemWithSpread.__extraProps?.__listItemPlatformInfoIndex).toBeUndefined();

      const backgroundItemWithPrimitiveSpread = backgroundSnapshotDocument.createElement('list-item');
      backgroundItemWithPrimitiveSpread.setAttribute(0, primitivePlatformInfo);
      backgroundItemWithPrimitiveSpread.setAttribute('__listItemPlatformInfoIndex', 0);
      expect(backgroundItemWithPrimitiveSpread.__listItemPlatformInfo).toEqual(primitivePlatformInfo);
      expect(backgroundItemWithPrimitiveSpread.__extraProps?.__listItemPlatformInfoIndex).toBeUndefined();

      const backgroundItemWithDirectInfo = backgroundSnapshotDocument.createElement('list-item');
      backgroundItemWithDirectInfo.setAttribute('__listItemPlatformInfo', directPlatformInfo);
      expect(backgroundItemWithDirectInfo.__listItemPlatformInfo).toEqual(directPlatformInfo);
      expect(backgroundItemWithDirectInfo.__extraProps?.__listItemPlatformInfo).toBeUndefined();
    } finally {
      snapshotInstanceManager.values.delete(-10_000);
      snapshotInstanceManager.values.delete(-10_001);
      snapshotInstanceManager.values.delete(-10_002);
      snapshotInstanceManager.values.delete(-10_003);
      snapshotInstanceManager.values.delete(-10_004);
      backgroundSnapshotInstanceManager.nextId = backgroundNextId - 1;
    }
  });

  it('hydrate list children should align by listItemPlatformInfo item-key', () => {
    const backgroundNextId = backgroundSnapshotInstanceManager.nextId;
    const before = {
      id: -1,
      type: 'list',
      children: [
        {
          id: -2,
          type: 'list-item',
          values: [{ 'item-key': 'before-0' }],
          __listItemPlatformInfo: { 'item-key': 'before-0' },
        },
        {
          id: -3,
          type: 'list-item',
          values: [{ 'item-key': 'before-1' }],
          __listItemPlatformInfo: { 'item-key': 'before-1' },
        },
      ],
    };
    try {
      const after = backgroundSnapshotDocument.createElement('list');
      const first = backgroundSnapshotDocument.createElement('list-item');
      first.setAttribute('values', [{ 'item-key': 'after-0', className: 'ignored', __spread: true }]);
      first.setAttribute('__listItemPlatformInfoIndex', 0);
      const second = backgroundSnapshotDocument.createElement('list-item');
      second.setAttribute('values', [{ 'item-key': 'after-1', className: 'ignored', __spread: true }]);
      second.setAttribute('__listItemPlatformInfoIndex', 0);
      after.insertBefore(first);
      after.insertBefore(second);

      const ops = collectSnapshotPatchOps(hydrate(before, after));
      expect(ops.filter(op => op === SnapshotOperation.RemoveChild)).toHaveLength(2);
      expect(ops.filter(op => op === SnapshotOperation.CreateElement)).toHaveLength(2);
      expect(ops.filter(op => op === SnapshotOperation.InsertBefore)).toHaveLength(2);
      expect(ops.filter(op => op === SnapshotOperation.SetAttribute)).toHaveLength(0);
    } finally {
      backgroundSnapshotInstanceManager.nextId = backgroundNextId - 1;
    }
  });
});

describe('document - dual-runtime', () => {
  it('should work with hydrate', () => {
    const jsx = t => (
      <view>
        <text>Hello</text>
        {t.split('').map(key => cloneElement(<text key={key}>{key}</text>, { k: key }))}
      </view>
    );

    const root = new SnapshotInstance('root');
    const backgroundRoot = backgroundSnapshotDocument.createElement('root');
    const mainDocument = root.ownerDocument;
    expect(mainDocument).not.toBe(backgroundRoot.ownerDocument);

    render(jsx('World'), root);
    expect(root.childNodes[0]).toBeInstanceOf(SnapshotInstance);
    expect(root.ownerDocument).toBe(mainDocument);
    expect(root.childNodes[0].ownerDocument).toBe(mainDocument);
    render(jsx('World'), backgroundRoot);
    expect(backgroundRoot.childNodes[0]).toBeInstanceOf(BackgroundSnapshotInstance);
    render(jsx('W0rld_'), backgroundRoot);

    BackgroundSnapshotInstance.prototype.toJSON = backgroundSnapshotInstanceToJSON;
    expect(backgroundRoot).toMatchInlineSnapshot(`
      <root>
        <__snapshot_a94a8_test_21>
          <__snapshot_a94a8_test_22>
            "W"
          </__snapshot_a94a8_test_22>
          <__snapshot_a94a8_test_22>
            "0"
          </__snapshot_a94a8_test_22>
          <__snapshot_a94a8_test_22>
            "r"
          </__snapshot_a94a8_test_22>
          <__snapshot_a94a8_test_22>
            "l"
          </__snapshot_a94a8_test_22>
          <__snapshot_a94a8_test_22>
            "d"
          </__snapshot_a94a8_test_22>
          <__snapshot_a94a8_test_22>
            "_"
          </__snapshot_a94a8_test_22>
        </__snapshot_a94a8_test_21>
      </root>
    `);
    delete BackgroundSnapshotInstance.prototype.toJSON;

    expect(hydrate(JSON.parse(JSON.stringify(root)), backgroundRoot)).toMatchInlineSnapshot(`
      [
        3,
        -64,
        "k",
        "0",
        3,
        -65,
        0,
        "0",
        0,
        "__snapshot_a94a8_test_22",
        91,
        3,
        91,
        "k",
        "_",
        0,
        null,
        92,
        4,
        92,
        [
          "_",
        ],
        1,
        91,
        92,
        undefined,
        0,
        1,
        -61,
        91,
        undefined,
        0,
      ]
    `);

    expect(backgroundSnapshotDocument.takePatch()).toMatchInlineSnapshot(`[]`); // empty before init
    backgroundSnapshotDocument.pending.patch = [];
    render(jsx('W1rld'), backgroundRoot);
    expect(backgroundSnapshotDocument.takePatch()).toMatchInlineSnapshot(`
      [
        2,
        -61,
        -64,
        2,
        -61,
        91,
        0,
        "__snapshot_a94a8_test_22",
        93,
        3,
        93,
        "k",
        "1",
        0,
        null,
        94,
        3,
        94,
        0,
        "1",
        1,
        93,
        94,
        undefined,
        0,
        1,
        -61,
        93,
        -66,
        0,
      ]
    `);

    backgroundSnapshotInstanceManager.getValueBySign(`${backgroundRoot.__firstChild.__firstChild.__id}:__extraProps:k`);
    expect(() => {
      backgroundSnapshotInstanceManager.getValueBySign(
        `${backgroundRoot.__firstChild.__firstChild.__id}:__extraProps:`,
      );
    }).toThrowErrorMatchingInlineSnapshot(`[Error: unreachable]`);
  });

  it('should not emit patch about `undefined` not being `null`', () => {
    const jsx = t => (
      <view>
        <text>Hello</text>
        <text>
          <raw-text text={t} />
        </text>
      </view>
    );

    const root = new SnapshotInstance('root');
    render(jsx(undefined), root);

    const backgroundRoot = backgroundSnapshotDocument.createElement('root');
    render(jsx(undefined), backgroundRoot);

    BackgroundSnapshotInstance.prototype.toJSON = backgroundSnapshotInstanceToJSON;
    expect(backgroundRoot).toMatchInlineSnapshot(`
      <root>
        <__snapshot_a94a8_test_23 />
      </root>
    `);
    delete BackgroundSnapshotInstance.prototype.toJSON;

    expect(hydrate(JSON.parse(JSON.stringify(root)), backgroundRoot)).toMatchInlineSnapshot(`[]`);
  });
});
