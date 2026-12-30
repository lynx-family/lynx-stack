/** @jsxImportSource ../../lepus */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { elementTree, nativeMethodQueue } from './utils/nativeMethod';
import { hydrate } from '../../src/snapshot/renderToOpcodes/hydrate';
import { __pendingListUpdates } from '../../src/snapshot/list/pendingListUpdates';
import { SnapshotInstance, snapshotInstanceManager } from '../../src/snapshot';
import { __root } from '../../src/root';
import { globalEnvManager } from './utils/envManager';
import { gRecycleMap, gSignMap } from '../../src/snapshot/list/list';
import { injectCalledByNative } from '../../src/snapshot/lynx/calledByNative';

const HOLE = null;
let originalLynx;

beforeEach(() => {
  originalLynx = globalThis.lynx;
  // Each test models a new MTS host lifetime, while keeping the shared PAPI mocks.
  const listeners = new Set();
  const native = {
    addEventListener: vi.fn((_type, listener) => listeners.add(listener)),
    removeEventListener: vi.fn((_type, listener) => listeners.delete(listener)),
    dispatchEvent: vi.fn(event => {
      for (const listener of [...listeners]) listener(event);
    }),
  };
  globalThis.lynx = { ...originalLynx, getNative: () => native };
  globalEnvManager.switchToMainThread();
  injectCalledByNative();
  // snapshotManager.values.clear();
  __pendingListUpdates.clearAttachedLists();
  snapshotInstanceManager.clear();
  snapshotInstanceManager.nextId = 0;
});

afterEach(() => {
  lynx.getNative().dispatchEvent({ type: '__DestroyLifetime', data: {} });
  globalThis.lynx = originalLynx;
  elementTree.clear();
});

describe('list', () => {
  const s = __SNAPSHOT__(
    <view>
      <text>Hello</text>
      {HOLE}
    </view>,
  );

  it('list top-level', async function() {
    const s1 = __SNAPSHOT__(<list>{HOLE}</list>);
    const s2 = __SNAPSHOT__(<text>World</text>);

    const a = new SnapshotInstance(s);
    a.ensureElements();

    const b = new SnapshotInstance(s1);
    const c = new SnapshotInstance(s2);

    a.insertBefore(b);
    a.insertBefore(c);

    const d1 = new SnapshotInstance(s2);
    const d2 = new SnapshotInstance(s2);
    const d3 = new SnapshotInstance(s2);
    b.insertBefore(d1);
    b.insertBefore(d2);
    b.insertBefore(d3);

    expect(a.__element_root).toMatchInlineSnapshot(`
      <view>
        <text>
          <raw-text
            text="Hello"
          />
        </text>
        <wrapper>
          <list />
          <text>
            <raw-text
              text="World"
            />
          </text>
        </wrapper>
      </view>
    `);

    expect(b.childNodes.length).toMatchInlineSnapshot(`3`);

    b.insertBefore(d3); // take no effects
    b.removeChild(d3);
    expect(b.childNodes.length).toMatchInlineSnapshot(`2`);
  });

  it('should be able to insertBefore into list snapshot instance', async function() {
    const s1 = __SNAPSHOT__(
      <view>
        <text>111</text>
        {HOLE}
      </view>,
    );
    const s11 = __SNAPSHOT__(
      <list>{HOLE}</list>,
    );
    const s2 = __SNAPSHOT__(<text>World</text>);
    const s3 = __SNAPSHOT__(
      <list-item item-key={1}>
        <text>World</text>
      </list-item>,
    );

    const a = new SnapshotInstance(s);
    a.ensureElements();

    const b = new SnapshotInstance(s1);
    const b1 = new SnapshotInstance(s11);
    const c = new SnapshotInstance(s2);

    a.insertBefore(b);
    b.insertBefore(b1);
    a.insertBefore(c);

    const d1 = new SnapshotInstance(s3);
    const d2 = new SnapshotInstance(s3);
    const d3 = new SnapshotInstance(s3);
    b1.insertBefore(d1);
    b1.insertBefore(d2);
    b1.insertBefore(d3);

    expect(a.__element_root).toMatchInlineSnapshot(`
      <view>
        <text>
          <raw-text
            text="Hello"
          />
        </text>
        <wrapper>
          <view>
            <text>
              <raw-text
                text="111"
              />
            </text>
            <wrapper>
              <list />
            </wrapper>
          </view>
          <text>
            <raw-text
              text="World"
            />
          </text>
        </wrapper>
      </view>
    `);

    expect(b1.childNodes.length).toMatchInlineSnapshot(`3`);

    b.insertBefore(d2);
    b.removeChild(d2);
    expect(b1.childNodes.length).toMatchInlineSnapshot(`2`);
  });

  it('list slot count > 1 (the wrapper should be generated)', async function() {
    const s1 = __SNAPSHOT__(
      <view>
        <text>111</text>
        {HOLE}
        {HOLE}
      </view>,
    );
    const s11 = __SNAPSHOT__(
      <list>
        {HOLE}
        <list-item></list-item>
      </list>,
    );
    const s2 = __SNAPSHOT__(<text>World</text>);

    const a = new SnapshotInstance(s);
    a.ensureElements();

    const b = new SnapshotInstance(s1);
    const b1 = new SnapshotInstance(s11);
    const c = new SnapshotInstance(s2);

    a.insertBefore(b);
    b.insertBefore(b1);
    a.insertBefore(c);

    expect(a.__element_root).toMatchInlineSnapshot(`
      <view>
        <text>
          <raw-text
            text="Hello"
          />
        </text>
        <wrapper>
          <view>
            <text>
              <raw-text
                text="111"
              />
            </text>
            <wrapper>
              <list />
            </wrapper>
          </view>
          <text>
            <raw-text
              text="World"
            />
          </text>
        </wrapper>
      </view>
    `);
  });
});

describe(`list "update-list-info"`, () => {
  const s = __SNAPSHOT__(
    <view>
      <text>Hello</text>
      {HOLE}
    </view>,
  );
  it(`"update-list-info" should work when insertBefore and removeChild`, async function() {
    const s1 = __SNAPSHOT__(
      <view>
        <text>111</text>
        {HOLE}
      </view>,
    );
    const s11 = __SNAPSHOT__(
      <list>{HOLE}</list>,
    );
    const s2 = __SNAPSHOT__(<text>World</text>);
    const s3 = __SNAPSHOT__(
      <list-item item-key={1}>
        <text>World</text>
      </list-item>,
    );
    const s4 = __SNAPSHOT__(
      <list-item item-key={4}>
        <text>Lynx</text>
      </list-item>,
    );

    const a = new SnapshotInstance(s);
    a.ensureElements();

    const b = new SnapshotInstance(s1);
    const b1 = new SnapshotInstance(s11);
    const c = new SnapshotInstance(s2);

    a.insertBefore(b);
    b.insertBefore(b1);
    a.insertBefore(c);

    const d1 = new SnapshotInstance(s3);
    const d2 = new SnapshotInstance(s3);
    const d3 = new SnapshotInstance(s3);
    b1.insertBefore(d1);
    b1.insertBefore(d2);
    b1.insertBefore(d3);

    expect(b1.childNodes.length).toMatchInlineSnapshot(`3`);

    expect(__pendingListUpdates.values).toMatchInlineSnapshot(`
      {
        "-8": [
          {
            "insertAction": [
              {
                "position": 0,
                "type": "__snapshot_a94a8_test_16",
              },
              {
                "position": 1,
                "type": "__snapshot_a94a8_test_16",
              },
              {
                "position": 2,
                "type": "__snapshot_a94a8_test_16",
              },
            ],
            "removeAction": [],
            "updateAction": [],
          },
        ],
      }
    `);

    {
      __pendingListUpdates.clearAttachedLists();
      const d4 = new SnapshotInstance(s3);
      const d5 = new SnapshotInstance(s3);
      const d6 = new SnapshotInstance(s4);
      const d7 = new SnapshotInstance(s4);
      b1.insertBefore(d4);
      b1.insertBefore(d5, d2);
      b1.insertBefore(d6, d2);
      b1.insertBefore(d7, d2);
      b1.removeChild(d2);
      expect(__pendingListUpdates.values).toMatchInlineSnapshot(`
        {
          "-8": [
            {
              "insertAction": [
                {
                  "position": 1,
                  "type": "__snapshot_a94a8_test_16",
                },
                {
                  "position": 2,
                  "type": "__snapshot_a94a8_test_17",
                },
                {
                  "position": 3,
                  "type": "__snapshot_a94a8_test_17",
                },
                {
                  "position": 5,
                  "type": "__snapshot_a94a8_test_16",
                },
              ],
              "removeAction": [
                1,
              ],
              "updateAction": [],
            },
          ],
        }
      `);
    }

    {
      __pendingListUpdates.clearAttachedLists();
      b1.insertBefore(d3); // move
      expect(__pendingListUpdates.values).toMatchInlineSnapshot(`
        {
          "-8": [
            {
              "insertAction": [
                {
                  "position": 5,
                  "type": "__snapshot_a94a8_test_16",
                },
              ],
              "removeAction": [
                4,
              ],
              "updateAction": [],
            },
          ],
        }
      `);
    }
  });

  it(`"update-list-info" should work when setAttribute`, () => {
    const s1 = __SNAPSHOT__(
      <view>
        <text>111</text>
        {HOLE}
      </view>,
    );
    const s11 = __SNAPSHOT__(
      <list>{HOLE}</list>,
    );

    const b = new SnapshotInstance(s1);
    b.ensureElements();

    const b1 = new SnapshotInstance(s11);
    b.insertBefore(b1);

    const s3 = __SNAPSHOT__(
      <list-item item-key={HOLE}>
        <text>World</text>
      </list-item>,
    );

    const d1 = new SnapshotInstance(s3);
    const d2 = new SnapshotInstance(s3);
    const d3 = new SnapshotInstance(s3);
    b1.insertBefore(d1);
    b1.insertBefore(d2);
    b1.insertBefore(d3);
    __pendingListUpdates.clearAttachedLists();

    d1.setAttribute(0, { 'item-key': 1 });
    d3.setAttribute(0, { 'item-key': 3 });
    expect(__pendingListUpdates.values).toMatchInlineSnapshot(`
      {
        "-4": [
          {
            "insertAction": [],
            "removeAction": [],
            "updateAction": [
              {
                "flush": false,
                "from": 0,
                "item-key": 1,
                "to": 0,
                "type": "__snapshot_a94a8_test_20",
              },
              {
                "flush": false,
                "from": 2,
                "item-key": 3,
                "to": 2,
                "type": "__snapshot_a94a8_test_20",
              },
            ],
          },
        ],
      }
    `);

    __pendingListUpdates.clearAttachedLists();

    const d4 = new SnapshotInstance(s3);
    const d5 = new SnapshotInstance(s3);

    b1.insertBefore(d4, d2);
    b1.insertBefore(d5, d2);
    d2.setAttribute(0, { 'item-key': 2 });

    expect(__pendingListUpdates.values).toMatchInlineSnapshot(`
      {
        "-4": [
          {
            "insertAction": [
              {
                "position": 1,
                "type": "__snapshot_a94a8_test_20",
              },
              {
                "position": 2,
                "type": "__snapshot_a94a8_test_20",
              },
            ],
            "removeAction": [],
            "updateAction": [
              {
                "flush": false,
                "from": 3,
                "item-key": 2,
                "to": 3,
                "type": "__snapshot_a94a8_test_20",
              },
            ],
          },
        ],
      }
    `);
  });
});

describe(`list componentAtIndex`, () => {
  const s = __SNAPSHOT__(
    <view>
      <text>Hello</text>
      {HOLE}
    </view>,
  );
  const s1 = __SNAPSHOT__(
    <view>
      <text>111</text>
      {HOLE}
    </view>,
  );
  const s11 = __SNAPSHOT__(
    <list id='list'>{HOLE}</list>,
  );

  const s3 = __SNAPSHOT__(
    <list-item item-key={HOLE}>
      <text>World</text>
    </list-item>,
  );

  it('basic componentAtIndex after insert', () => {
    const b = new SnapshotInstance(s1);
    b.ensureElements();
    const b1 = new SnapshotInstance(s11);
    b.insertBefore(b1);
    const listRef = b1.__elements[0];

    const d1 = new SnapshotInstance(s3);
    const d2 = new SnapshotInstance(s3);
    const d3 = new SnapshotInstance(s3);
    b1.insertBefore(d1);
    b1.insertBefore(d2);
    b1.insertBefore(d3);

    // initial there is no child, because "update-list-info" is not flush
    expect(() => {
      elementTree.triggerComponentAtIndex(listRef, 0);
    }).toThrowErrorMatchingInlineSnapshot(`[Error: childCtx not found]`);

    // only call componentAtIndex after flush
    __pendingListUpdates.flush();
    expect(elementTree.triggerComponentAtIndex(listRef, 0)).toMatchInlineSnapshot(`5`);
    expect(elementTree.triggerComponentAtIndex(listRef, 1)).toMatchInlineSnapshot(`8`);
    expect(elementTree.triggerComponentAtIndex(listRef, 2)).toMatchInlineSnapshot(`11`);
  });

  it('remove list si', () => {
    const a = new SnapshotInstance(s);
    a.ensureElements();

    const b = new SnapshotInstance(s1);
    a.insertBefore(b);
    const b1 = new SnapshotInstance(s11);
    b.insertBefore(b1);
    const listRef = b1.__elements[0];
    expect(() => {
      elementTree.triggerComponentAtIndex(listRef, 0);
    }).toThrowErrorMatchingInlineSnapshot(`[Error: childCtx not found]`);

    const d1 = new SnapshotInstance(s3);
    const d2 = new SnapshotInstance(s3);
    const d3 = new SnapshotInstance(s3);
    b1.insertBefore(d1);
    b1.insertBefore(d2);
    b1.insertBefore(d3);
    __pendingListUpdates.flush();

    b.removeChild(b1);
    expect(listRef.componentAtIndex()).toBe(-1);
    expect(listRef.enqueueComponent()).toBeUndefined();
    expect(listRef.componentAtIndexes()).toBeUndefined();
  });

  it('should reuse and hydrate', () => {
    const b = new SnapshotInstance(s1);
    b.ensureElements();
    const b1 = new SnapshotInstance(s11);
    b.insertBefore(b1);
    const listRef = b1.__elements[0];

    const s3 = __SNAPSHOT__(
      <list-item item-key={HOLE}>
        <text bindtap={HOLE}>
          <raw-text text={HOLE} />
        </text>
      </list-item>,
    );

    const c0 = new SnapshotInstance(s3);
    const c1 = new SnapshotInstance(s3);
    const c2 = new SnapshotInstance(s3);
    const c3 = new SnapshotInstance(s3);
    const c4 = new SnapshotInstance(s3);
    const c5 = new SnapshotInstance(s3);
    b1.insertBefore(c0);
    b1.insertBefore(c1);
    b1.insertBefore(c2);
    b1.insertBefore(c3);
    b1.insertBefore(c4);
    b1.insertBefore(c5);

    // item-key
    c0.setAttribute(0, { 'item-key': 'key-0' });
    c1.setAttribute(0, { 'item-key': 'key-1' });
    c2.setAttribute(0, { 'item-key': 'key-2' });
    c3.setAttribute(0, { 'item-key': 'key-3' });
    c4.setAttribute(0, { 'item-key': 'key-4' });
    c5.setAttribute(0, { 'item-key': 'key-5' });

    // event
    c0.setAttribute(1, 1);
    c1.setAttribute(1, 1);
    c2.setAttribute(1, 1);
    c3.setAttribute(1, 1);
    c4.setAttribute(1, 1);
    c5.setAttribute(1, 1);

    // text
    c0.setAttribute(2, '0');
    c1.setAttribute(2, '1');
    c2.setAttribute(2, '2');
    c3.setAttribute(2, '3');
    c4.setAttribute(2, '4');
    c5.setAttribute(2, '5');

    __pendingListUpdates.flush();

    {
      const component = [];
      component[0] = elementTree.triggerComponentAtIndex(listRef, 0);
      component[1] = elementTree.triggerComponentAtIndex(listRef, 1);
      component[2] = elementTree.triggerComponentAtIndex(listRef, 2);
      component[3] = elementTree.triggerComponentAtIndex(listRef, 3);

      elementTree.triggerEnqueueComponent(listRef, component[0]);
      component[4] = elementTree.triggerComponentAtIndex(listRef, 4);
      expect(component[4]).toBe(component[0]);

      elementTree.triggerEnqueueComponent(listRef, component[1]);
      component[5] = elementTree.triggerComponentAtIndex(listRef, 5);
      expect(component[5]).toBe(component[1]);

      // should ignore
      elementTree.triggerEnqueueComponent(listRef, 99999);
    }

    expect(listRef).toMatchInlineSnapshot(`
      <list
        id="list"
        update-list-info={
          [
            {
              "insertAction": [
                {
                  "item-key": "key-0",
                  "position": 0,
                  "type": "__snapshot_a94a8_test_25",
                },
                {
                  "item-key": "key-1",
                  "position": 1,
                  "type": "__snapshot_a94a8_test_25",
                },
                {
                  "item-key": "key-2",
                  "position": 2,
                  "type": "__snapshot_a94a8_test_25",
                },
                {
                  "item-key": "key-3",
                  "position": 3,
                  "type": "__snapshot_a94a8_test_25",
                },
                {
                  "item-key": "key-4",
                  "position": 4,
                  "type": "__snapshot_a94a8_test_25",
                },
                {
                  "item-key": "key-5",
                  "position": 5,
                  "type": "__snapshot_a94a8_test_25",
                },
              ],
              "removeAction": [],
              "updateAction": [],
            },
          ]
        }
      >
        <list-item
          item-key="key-4"
        >
          <text
            event={
              {
                "bindEvent:tap": "-8:1:",
              }
            }
          >
            <raw-text
              text="4"
            />
          </text>
        </list-item>
        <list-item
          item-key="key-5"
        >
          <text
            event={
              {
                "bindEvent:tap": "-9:1:",
              }
            }
          >
            <raw-text
              text="5"
            />
          </text>
        </list-item>
        <list-item
          item-key="key-2"
        >
          <text
            event={
              {
                "bindEvent:tap": "-6:1:",
              }
            }
          >
            <raw-text
              text="2"
            />
          </text>
        </list-item>
        <list-item
          item-key="key-3"
        >
          <text
            event={
              {
                "bindEvent:tap": "-7:1:",
              }
            }
          >
            <raw-text
              text="3"
            />
          </text>
        </list-item>
      </list>
    `);
  });

  const _s3 = __SNAPSHOT__(<list-item item-key={HOLE}>{HOLE}</list-item>);
  const _s4 = __SNAPSHOT__(<text>Hello</text>);
  const _s5 = __SNAPSHOT__(<text>World</text>);
  it('should reuse and hydrate - with childNodes', () => {
    const b = new SnapshotInstance(s1);
    b.ensureElements();
    const b1 = new SnapshotInstance(s11);
    b1.__slotIndex = 0;
    b.insertBefore(b1);
    const listRef = b1.__elements[0];

    const c0 = new SnapshotInstance(_s3);
    c0.__slotIndex = 0;
    const c1 = new SnapshotInstance(_s3);
    c1.__slotIndex = 0;
    const c2 = new SnapshotInstance(_s3);
    c2.__slotIndex = 0;
    b1.insertBefore(c0);
    b1.insertBefore(c1);
    b1.insertBefore(c2);

    const c0_d0 = new SnapshotInstance(_s4);
    c0_d0.__slotIndex = 0;
    const c0_d1 = new SnapshotInstance(_s5);
    c0_d1.__slotIndex = 0;
    c0.insertBefore(c0_d0);
    c0.insertBefore(c0_d1);

    const c1_d0 = new SnapshotInstance(_s4);
    c1_d0.__slotIndex = 0;
    c1.insertBefore(c1_d0);

    const c2_d0 = new SnapshotInstance(_s5);
    c2_d0.__slotIndex = 0;
    c2.insertBefore(c2_d0);

    __pendingListUpdates.flush();

    const component = [];
    component[0] = elementTree.triggerComponentAtIndex(listRef, 0);

    expect(__FirstElement(listRef)).toMatchInlineSnapshot(`
      <list-item>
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
      </list-item>
    `);

    elementTree.triggerEnqueueComponent(listRef, component[0]);
    component[1] = elementTree.triggerComponentAtIndex(listRef, 1);
    expect(component[1]).toBe(component[0]);

    expect(__FirstElement(listRef)).toMatchInlineSnapshot(`
      <list-item>
        <text>
          <raw-text
            text="Hello"
          />
        </text>
      </list-item>
    `);

    elementTree.triggerEnqueueComponent(listRef, component[1]);
    component[0] = elementTree.triggerComponentAtIndex(listRef, 0);
    expect(component[0]).toBe(component[1]);

    expect(__FirstElement(listRef)).toMatchInlineSnapshot(`
      <list-item>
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
      </list-item>
    `);

    elementTree.triggerEnqueueComponent(listRef, component[0]);
    component[2] = elementTree.triggerComponentAtIndex(listRef, 2);

    expect(__FirstElement(listRef)).toMatchInlineSnapshot(`
      <list-item>
        <text>
          <raw-text
            text="World"
          />
        </text>
      </list-item>
    `);

    elementTree.triggerEnqueueComponent(listRef, component[2]);
    component[0] = elementTree.triggerComponentAtIndex(listRef, 0);

    expect(__FirstElement(listRef)).toMatchInlineSnapshot(`
      <list-item>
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
      </list-item>
    `);
  });

  it('should reuse and hydrate - with childNodes - move', () => {
    const b = new SnapshotInstance(s1);
    b.ensureElements();
    const b1 = new SnapshotInstance(s11);
    b.insertBefore(b1);
    const listRef = b1.__elements[0];

    const s3 = __SNAPSHOT__(<list-item item-key={HOLE}>{HOLE}</list-item>);
    const s4 = __SNAPSHOT__(<text>Hello</text>);
    const s5 = __SNAPSHOT__(<text>World</text>);
    const s6 = __SNAPSHOT__(<text>!</text>);

    const c0 = new SnapshotInstance(s3);
    c0.__slotIndex = 0;
    const c1 = new SnapshotInstance(s3);
    c1.__slotIndex = 0;
    b1.insertBefore(c0);
    b1.insertBefore(c1);

    const c0_d0 = new SnapshotInstance(s4);
    c0_d0.__slotIndex = 0;
    const c0_d1 = new SnapshotInstance(s5);
    c0_d1.__slotIndex = 0;
    const c0_d2 = new SnapshotInstance(s6);
    c0_d2.__slotIndex = 0;
    const c0_d0_ = new SnapshotInstance(s4);
    c0_d0_.__slotIndex = 0;
    c0.insertBefore(c0_d0);
    c0.insertBefore(c0_d1);
    c0.insertBefore(c0_d2);
    c0.insertBefore(c0_d0_);

    const c1_d0 = new SnapshotInstance(s4);
    c1_d0.__slotIndex = 0;
    const c1_d1 = new SnapshotInstance(s5);
    c1_d1.__slotIndex = 0;
    const c1_d2 = new SnapshotInstance(s6);
    c1_d2.__slotIndex = 0;
    const c1_d0_ = new SnapshotInstance(s4);
    c1_d0_.__slotIndex = 0;
    c1.insertBefore(c1_d0);
    c1.insertBefore(c1_d2);
    c1.insertBefore(c1_d1);
    c1.insertBefore(c1_d0_);

    __pendingListUpdates.flush();

    const component = [];
    component[0] = elementTree.triggerComponentAtIndex(listRef, 0);

    expect(listRef).toMatchInlineSnapshot(`
      <list
        id="list"
        update-list-info={
          [
            {
              "insertAction": [
                {
                  "position": 0,
                  "type": "__snapshot_a94a8_test_29",
                },
                {
                  "position": 1,
                  "type": "__snapshot_a94a8_test_29",
                },
              ],
              "removeAction": [],
              "updateAction": [],
            },
          ]
        }
      >
        <list-item>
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
          <text>
            <raw-text
              text="!"
            />
          </text>
          <text>
            <raw-text
              text="Hello"
            />
          </text>
        </list-item>
      </list>
    `);

    elementTree.triggerEnqueueComponent(listRef, component[0]);
    component[1] = elementTree.triggerComponentAtIndex(listRef, 1);
    expect(component[1]).toBe(component[0]);

    expect(listRef).toMatchInlineSnapshot(`
      <list
        id="list"
        update-list-info={
          [
            {
              "insertAction": [
                {
                  "position": 0,
                  "type": "__snapshot_a94a8_test_29",
                },
                {
                  "position": 1,
                  "type": "__snapshot_a94a8_test_29",
                },
              ],
              "removeAction": [],
              "updateAction": [],
            },
          ]
        }
      >
        <list-item>
          <text>
            <raw-text
              text="Hello"
            />
          </text>
          <text>
            <raw-text
              text="!"
            />
          </text>
          <text>
            <raw-text
              text="World"
            />
          </text>
          <text>
            <raw-text
              text="Hello"
            />
          </text>
        </list-item>
      </list>
    `);

    elementTree.triggerEnqueueComponent(listRef, component[0]);
    component[0] = elementTree.triggerComponentAtIndex(listRef, 0);
    expect(component[0]).toBe(component[1]);
  });

  it('should reuse and hydrate - item removed can be reused correctly', () => {
    const b = new SnapshotInstance(s1);
    b.ensureElements();
    const b1 = new SnapshotInstance(s11);
    b.insertBefore(b1);
    const listRef = b1.__elements[0];

    const c0 = new SnapshotInstance(_s3);
    const c1 = new SnapshotInstance(_s3);
    const c2 = new SnapshotInstance(_s3);
    const c3 = new SnapshotInstance(_s3);
    const c4 = new SnapshotInstance(_s3);
    const c5 = new SnapshotInstance(_s3);

    [c0, c1, c2, c3, c4, c5].forEach(c => {
      const d0 = new SnapshotInstance(_s4);
      const d1 = new SnapshotInstance(_s4);
      const d2 = new SnapshotInstance(_s4);
      const d3 = new SnapshotInstance(_s4);

      c.insertBefore(d0);
      c.insertBefore(d1);
      c.insertBefore(d2);
      c.insertBefore(d3);
    });

    b1.insertBefore(c0);
    b1.insertBefore(c1);
    b1.insertBefore(c2);
    b1.insertBefore(c3);
    b1.insertBefore(c4);
    b1.insertBefore(c5);

    // item-key
    c0.setAttribute(0, { 'item-key': 'key-0' });
    c1.setAttribute(0, { 'item-key': 'key-1' });
    c2.setAttribute(0, { 'item-key': 'key-2' });
    c3.setAttribute(0, { 'item-key': 'key-3' });
    c4.setAttribute(0, { 'item-key': 'key-4' });
    c5.setAttribute(0, { 'item-key': 'key-5' });

    __pendingListUpdates.flush();

    const component = [];
    {
      component[0] = elementTree.triggerComponentAtIndex(listRef, 0);
      component[1] = elementTree.triggerComponentAtIndex(listRef, 1);
      component[2] = elementTree.triggerComponentAtIndex(listRef, 2);
      component[3] = elementTree.triggerComponentAtIndex(listRef, 3);

      elementTree.triggerEnqueueComponent(listRef, component[0]);
      component[4] = elementTree.triggerComponentAtIndex(listRef, 4);
      expect(component[4]).toBe(component[0]);

      elementTree.triggerEnqueueComponent(listRef, component[1]);
      component[5] = elementTree.triggerComponentAtIndex(listRef, 5);
      expect(component[5]).toBe(component[1]);

      // should ignore
      elementTree.triggerEnqueueComponent(listRef, 99999);
    }

    const [firstChild, secondChild] = c3.childNodes;
    b1.removeChild(c3);
    __pendingListUpdates.flush();
    elementTree.triggerEnqueueComponent(listRef, component[3]);

    nativeMethodQueue.clear();
    component[1] = elementTree.triggerComponentAtIndex(listRef, 1);

    // After c1 reuses c3's element, c3's children no longer need either sibling link.
    expect(component[1]).toBe(component[3]);
    expect(firstChild.parentNode).toBeNull();
    expect(firstChild.nextSibling).toBeNull();
    expect(secondChild.__previousSibling).toBeNull();

    expect(nativeMethodQueue).toMatchInlineSnapshot(`
      [
        [
          "__SetAttribute",
          [
            <list-item
              item-key="key-1"
            >
              <text>
                <raw-text
                  text="Hello"
                />
              </text>
              <text>
                <raw-text
                  text="Hello"
                />
              </text>
              <text>
                <raw-text
                  text="Hello"
                />
              </text>
              <text>
                <raw-text
                  text="Hello"
                />
              </text>
            </list-item>,
            "item-key",
            "key-1",
          ],
        ],
        [
          "__FlushElementTree",
          [
            <list-item
              item-key="key-1"
            >
              <text>
                <raw-text
                  text="Hello"
                />
              </text>
              <text>
                <raw-text
                  text="Hello"
                />
              </text>
              <text>
                <raw-text
                  text="Hello"
                />
              </text>
              <text>
                <raw-text
                  text="Hello"
                />
              </text>
            </list-item>,
            {
              "elementID": 32,
              "listID": 4,
              "operationID": undefined,
              "triggerLayout": true,
            },
          ],
        ],
      ]
    `);
  });

  it('should reuse and hydrate - with slot', () => {
    const b = new SnapshotInstance(s1);
    b.ensureElements();
    const b1 = new SnapshotInstance(s11);
    b.insertBefore(b1);
    const listRef = b1.__elements[0];

    const s3 = __SNAPSHOT__(
      <list-item item-key={HOLE}>
        {HOLE}!{HOLE}
      </list-item>,
    );
    const x = <view id='!'>{HOLE}</view>;
    const slot = __SNAPSHOT__(<view id='!'>{HOLE}</view>);
    const slotInner = __SNAPSHOT__(<text />);

    const c0 = new SnapshotInstance(s3);
    const c1 = new SnapshotInstance(s3);
    b1.insertBefore(c0);
    b1.insertBefore(c1);

    const c0_d0 = new SnapshotInstance(slot);
    c0_d0.__slotIndex = 0;
    c0_d0.insertBefore(new SnapshotInstance(slotInner));
    const c0_d1 = new SnapshotInstance(slot);
    c0_d1.__slotIndex = 1;
    c0_d1.insertBefore(new SnapshotInstance(slotInner));
    c0.insertBefore(c0_d0);
    c0.insertBefore(c0_d1);

    const c1_d0 = new SnapshotInstance(slot);
    c1_d0.insertBefore(new SnapshotInstance(slotInner));
    const c1_d1 = new SnapshotInstance(slot);
    c1_d1.insertBefore(new SnapshotInstance(slotInner));
    c1.insertBefore(c1_d0);
    c1.insertBefore(c1_d1);

    __pendingListUpdates.flush();

    const component = [];
    component[0] = elementTree.triggerComponentAtIndex(listRef, 0);
    elementTree.triggerEnqueueComponent(listRef, component[0]);
    component[1] = elementTree.triggerComponentAtIndex(listRef, 1);
    expect(component[1]).toBe(component[0]);
    elementTree.triggerEnqueueComponent(listRef, component[1]);
    component[1] = elementTree.triggerComponentAtIndex(listRef, 0);
    expect(component[0]).toBe(component[1]);

    expect(listRef).toMatchInlineSnapshot(`
      <list
        id="list"
        update-list-info={
          [
            {
              "insertAction": [
                {
                  "position": 0,
                  "type": "__snapshot_a94a8_test_33",
                },
                {
                  "position": 1,
                  "type": "__snapshot_a94a8_test_33",
                },
              ],
              "removeAction": [],
              "updateAction": [],
            },
          ]
        }
      >
        <list-item>
          <wrapper>
            <view
              id="!"
            >
              <text />
            </view>
          </wrapper>
          <raw-text
            text="!"
          />
          <wrapper>
            <view
              id="!"
            >
              <text />
            </view>
          </wrapper>
        </list-item>
      </list>
    `);
  });

  it('should handle continuous componentAtIndex on same index', () => {
    const b = new SnapshotInstance(s1);
    b.ensureElements();
    const b1 = new SnapshotInstance(s11);
    b.insertBefore(b1);
    const listRef = b1.__elements[0];

    const s3 = __SNAPSHOT__(
      <list-item item-key={HOLE}>
        <text>World</text>
      </list-item>,
    );

    const d1 = new SnapshotInstance(s3);
    const d2 = new SnapshotInstance(s3);
    const d3 = new SnapshotInstance(s3);
    b1.insertBefore(d1);
    b1.insertBefore(d2);
    b1.insertBefore(d3);

    // initial there is no child, because "update-list-info" is not flush
    expect(() => {
      elementTree.triggerComponentAtIndex(listRef, 0);
    }).toThrowErrorMatchingInlineSnapshot(`[Error: childCtx not found]`);

    // only call componentAtIndex after flush
    __pendingListUpdates.flush();
    expect(elementTree.triggerComponentAtIndex(listRef, 0)).toMatchInlineSnapshot(`5`);
    expect(elementTree.triggerComponentAtIndex(listRef, 0)).toMatchInlineSnapshot(`8`); // should return a new uiSign
  });

  it('should handle continuous componentAtIndex on same index - self reuse', () => {
    const b = new SnapshotInstance(s1);
    b.ensureElements();
    const b1 = new SnapshotInstance(s11);
    b.insertBefore(b1);
    const listRef = b1.__elements[0];

    const s3 = __SNAPSHOT__(
      <list-item item-key={HOLE}>
        <text>World</text>
      </list-item>,
    );

    const d1 = new SnapshotInstance(s3);
    const d2 = new SnapshotInstance(s3);
    const d3 = new SnapshotInstance(s3);
    b1.insertBefore(d1);
    b1.insertBefore(d2);
    b1.insertBefore(d3);

    // initial there is no child, because "update-list-info" is not flush
    expect(() => {
      elementTree.triggerComponentAtIndex(listRef, 0);
    }).toThrowErrorMatchingInlineSnapshot(`[Error: childCtx not found]`);

    // only call componentAtIndex after flush
    __pendingListUpdates.flush();
    let uiSign;
    expect(uiSign = elementTree.triggerComponentAtIndex(listRef, 0)).toMatchInlineSnapshot(`5`);
    elementTree.triggerEnqueueComponent(listRef, uiSign);
    expect(elementTree.triggerComponentAtIndex(listRef, 0)).toMatchInlineSnapshot(`5`); // should reuse self
  });

  it('should handle componentAtIndex when `enableReuseNotification` is true', () => {
    const b = new SnapshotInstance(s1);
    b.ensureElements();
    const b1 = new SnapshotInstance(s11);
    b.insertBefore(b1);
    const listRef = b1.__elements[0];

    const s3 = __SNAPSHOT__(
      <list-item item-key={HOLE}>
        <text>World</text>
      </list-item>,
    );

    const d0 = new SnapshotInstance(s3);
    const d1 = new SnapshotInstance(s3);
    const d2 = new SnapshotInstance(s3);
    const d3 = new SnapshotInstance(s3);
    const d4 = new SnapshotInstance(s3);
    const d5 = new SnapshotInstance(s3);
    d0.setAttribute(0, { 'item-key': '0' });
    d1.setAttribute(0, { 'item-key': '1' });
    d2.setAttribute(0, { 'item-key': '2' });
    d3.setAttribute(0, { 'item-key': '3' });
    d4.setAttribute(0, { 'item-key': '4' });
    d5.setAttribute(0, { 'item-key': '5' });
    b1.insertBefore(d0);
    b1.insertBefore(d1);
    b1.insertBefore(d2);
    b1.insertBefore(d3);
    b1.insertBefore(d4);
    b1.insertBefore(d5);

    __pendingListUpdates.flush();

    const fn = vi.fn();
    const __original = globalThis.__FlushElementTree;
    globalThis.__FlushElementTree = (_, options = {}) => {
      const { elementID, listReuseNotification: { itemKey } = {} } = options;
      fn(elementID, itemKey);
    };

    {
      const component = [];
      component[0] = elementTree.triggerComponentAtIndex(listRef, 0, undefined, true);
      component[1] = elementTree.triggerComponentAtIndex(listRef, 1, undefined, true);
      component[2] = elementTree.triggerComponentAtIndex(listRef, 2, undefined, true);
      component[3] = elementTree.triggerComponentAtIndex(listRef, 3, undefined, true);

      elementTree.triggerEnqueueComponent(listRef, component[0]);
      component[4] = elementTree.triggerComponentAtIndex(listRef, 4, undefined, true);
      expect(component[4]).toBe(component[0]);

      elementTree.triggerEnqueueComponent(listRef, component[1]);
      component[5] = elementTree.triggerComponentAtIndex(listRef, 5, undefined, true);
      expect(component[5]).toBe(component[1]);
    }

    globalThis.__FlushElementTree = __original;

    expect(fn.mock.calls).toMatchInlineSnapshot(`
      [
        [
          5,
          undefined,
        ],
        [
          8,
          undefined,
        ],
        [
          11,
          undefined,
        ],
        [
          14,
          undefined,
        ],
        [
          5,
          "4",
        ],
        [
          8,
          "5",
        ],
      ]
    `);
  });

  it('should handle componentAtIndex when there is `reuse-identifier`', () => {
    const b = new SnapshotInstance(s1);
    b.ensureElements();
    const b1 = new SnapshotInstance(s11);
    b.insertBefore(b1);
    const listRef = b1.__elements[0];

    const d0 = new SnapshotInstance(s3);
    const d1 = new SnapshotInstance(s3);
    const d2 = new SnapshotInstance(s3);
    const d3 = new SnapshotInstance(s3);
    const d4 = new SnapshotInstance(s3);
    const d5 = new SnapshotInstance(s3);

    d0.setAttribute(0, { 'item-key': '0', 'reuse-identifier': 'a' });
    d1.setAttribute(0, { 'item-key': '1', 'reuse-identifier': 'a' });
    d2.setAttribute(0, { 'item-key': '2', 'reuse-identifier': 'a' });
    d3.setAttribute(0, { 'item-key': '3', 'reuse-identifier': 'b' });
    d4.setAttribute(0, { 'item-key': '4', 'reuse-identifier': 'b' });
    d5.setAttribute(0, { 'item-key': '5', 'reuse-identifier': 'b' });

    b1.insertBefore(d0);
    b1.insertBefore(d1);
    b1.insertBefore(d2);
    b1.insertBefore(d3);
    b1.insertBefore(d4);
    b1.insertBefore(d5);

    __pendingListUpdates.flush();

    {
      const component = [];
      component[0] = elementTree.triggerComponentAtIndex(listRef, 0);
      component[1] = elementTree.triggerComponentAtIndex(listRef, 1);

      elementTree.triggerEnqueueComponent(listRef, component[0]);

      // 3 cannot reuse 0, but 2 can
      component[3] = elementTree.triggerComponentAtIndex(listRef, 3);
      expect(component[3]).not.toBe(component[0]);
      component[2] = elementTree.triggerComponentAtIndex(listRef, 2);
      expect(component[2]).toBe(component[0]);

      elementTree.triggerEnqueueComponent(listRef, component[3]);
      // 5 can reuse 3
      component[5] = elementTree.triggerComponentAtIndex(listRef, 5);
      expect(component[5]).toBe(component[3]);
    }

    // reuse-identifier should not be visible from element
    expect(__FirstElement(listRef)).toMatchInlineSnapshot(`
      <list-item
        item-key="2"
      >
        <text>
          <raw-text
            text="World"
          />
        </text>
      </list-item>
    `);
  });
});

describe('list reload', () => {
  const s1 = __SNAPSHOT__(
    <view>
      <text>111</text>
      {HOLE}
    </view>,
  );
  const s11 = __SNAPSHOT__(
    <list id='list'>{HOLE}</list>,
  );

  it('For same-type list-item with different item-key, do an insert + remove so the SDK detects it.', () => {
    const b = new SnapshotInstance(s1);
    b.ensureElements();
    const root = b.__element_root;
    const b1 = new SnapshotInstance(s11);
    b1.__slotIndex = 0;
    b.insertBefore(b1);

    const s3 = __SNAPSHOT__(
      <list-item item-key={HOLE}>
        <text>World</text>
      </list-item>,
    );

    const d1 = new SnapshotInstance(s3); // a
    d1.__slotIndex = 0;
    const d2 = new SnapshotInstance(s3); // b
    d2.__slotIndex = 0;
    const d3 = new SnapshotInstance(s3); // c
    d3.__slotIndex = 0;
    const d4 = new SnapshotInstance(s3); // d
    d4.__slotIndex = 0;

    d1.setAttribute(0, { 'item-key': 'a' });
    d2.setAttribute(0, { 'item-key': 'b' });
    d3.setAttribute(0, { 'item-key': 'c' });
    d4.setAttribute(0, { 'item-key': 'd' });
    b1.insertBefore(d1);
    b1.insertBefore(d2);
    b1.insertBefore(d3);
    b1.insertBefore(d4);

    __pendingListUpdates.flush();

    const bb = new SnapshotInstance(s1);
    {
      const bb1 = new SnapshotInstance(s11);
      bb1.__slotIndex = 0;
      bb.insertBefore(bb1);
      const d1 = new SnapshotInstance(s3); // a1
      d1.__slotIndex = 0;
      const d2 = new SnapshotInstance(s3); // b1
      d2.__slotIndex = 0;
      const d3 = new SnapshotInstance(s3); // c1
      d3.__slotIndex = 0;
      const d4 = new SnapshotInstance(s3); // d1
      d4.__slotIndex = 0;
      d1.setAttribute(0, { 'item-key': 'a1' });
      d2.setAttribute(0, { 'item-key': 'b1' });
      d3.setAttribute(0, { 'item-key': 'c1' });
      d4.setAttribute(0, { 'item-key': 'd1' });
      bb1.insertBefore(d1);
      bb1.insertBefore(d2);
      bb1.insertBefore(d3);
      bb1.insertBefore(d4);
    }

    hydrate(b, bb);
    b.unRenderElements();

    expect(root).toMatchInlineSnapshot(`
      <view>
        <text>
          <raw-text
            text="111"
          />
        </text>
        <wrapper>
          <list
            id="list"
            update-list-info={
              [
                {
                  "insertAction": [
                    {
                      "item-key": "a",
                      "position": 0,
                      "type": "__snapshot_a94a8_test_42",
                    },
                    {
                      "item-key": "b",
                      "position": 1,
                      "type": "__snapshot_a94a8_test_42",
                    },
                    {
                      "item-key": "c",
                      "position": 2,
                      "type": "__snapshot_a94a8_test_42",
                    },
                    {
                      "item-key": "d",
                      "position": 3,
                      "type": "__snapshot_a94a8_test_42",
                    },
                  ],
                  "removeAction": [],
                  "updateAction": [],
                },
                {
                  "insertAction": [
                    {
                      "item-key": "a1",
                      "position": 0,
                      "type": "__snapshot_a94a8_test_42",
                    },
                    {
                      "item-key": "b1",
                      "position": 1,
                      "type": "__snapshot_a94a8_test_42",
                    },
                    {
                      "item-key": "c1",
                      "position": 2,
                      "type": "__snapshot_a94a8_test_42",
                    },
                    {
                      "item-key": "d1",
                      "position": 3,
                      "type": "__snapshot_a94a8_test_42",
                    },
                  ],
                  "removeAction": [
                    0,
                    1,
                    2,
                    3,
                  ],
                  "updateAction": [],
                },
              ]
            }
          />
        </wrapper>
      </view>
    `);
  });

  it('list-item with same type - remove', () => {
    const b = new SnapshotInstance(s1);
    b.ensureElements();
    const root = b.__element_root;

    const b1 = new SnapshotInstance(s11);
    b1.__slotIndex = 0;
    b.insertBefore(b1);

    const s3 = __SNAPSHOT__(
      <list-item item-key={HOLE}>
        <text>World</text>
      </list-item>,
    );

    const d1 = new SnapshotInstance(s3);
    d1.__slotIndex = 0;
    const d2 = new SnapshotInstance(s3);
    d2.__slotIndex = 0;
    const d3 = new SnapshotInstance(s3);
    d3.__slotIndex = 0;
    b1.insertBefore(d1);
    b1.insertBefore(d2);
    b1.insertBefore(d3);

    __pendingListUpdates.flush();

    const bb = new SnapshotInstance(s1);
    {
      const b1 = new SnapshotInstance(s11);
      b1.__slotIndex = 0;
      bb.insertBefore(b1);

      const d1 = new SnapshotInstance(s3);
      d1.__slotIndex = 0;
      const d2 = new SnapshotInstance(s3);
      d2.__slotIndex = 0;
      b1.insertBefore(d1);
      b1.insertBefore(d2);
    }

    hydrate(b, bb);
    b.unRenderElements();

    expect(root).toMatchInlineSnapshot(`
      <view>
        <text>
          <raw-text
            text="111"
          />
        </text>
        <wrapper>
          <list
            id="list"
            update-list-info={
              [
                {
                  "insertAction": [
                    {
                      "position": 0,
                      "type": "__snapshot_a94a8_test_43",
                    },
                    {
                      "position": 1,
                      "type": "__snapshot_a94a8_test_43",
                    },
                    {
                      "position": 2,
                      "type": "__snapshot_a94a8_test_43",
                    },
                  ],
                  "removeAction": [],
                  "updateAction": [],
                },
                {
                  "insertAction": [],
                  "removeAction": [
                    2,
                  ],
                  "updateAction": [],
                },
              ]
            }
          />
        </wrapper>
      </view>
    `);

    // go back to test insert
    hydrate(bb, b);
    bb.unRenderElements();
    expect(root).toMatchInlineSnapshot(`
      <view>
        <text>
          <raw-text
            text="111"
          />
        </text>
        <wrapper>
          <list
            id="list"
            update-list-info={
              [
                {
                  "insertAction": [
                    {
                      "position": 0,
                      "type": "__snapshot_a94a8_test_43",
                    },
                    {
                      "position": 1,
                      "type": "__snapshot_a94a8_test_43",
                    },
                    {
                      "position": 2,
                      "type": "__snapshot_a94a8_test_43",
                    },
                  ],
                  "removeAction": [],
                  "updateAction": [],
                },
                {
                  "insertAction": [],
                  "removeAction": [
                    2,
                  ],
                  "updateAction": [],
                },
                {
                  "insertAction": [
                    {
                      "position": 2,
                      "type": "__snapshot_a94a8_test_43",
                    },
                  ],
                  "removeAction": [],
                  "updateAction": [],
                },
              ]
            }
          />
        </wrapper>
      </view>
    `);
  });

  it('list-item with same type - move', () => {
    const b = new SnapshotInstance(s1);
    b.ensureElements();
    const root = b.__element_root;

    const b1 = new SnapshotInstance(s11);
    b1.__slotIndex = 0;
    b.insertBefore(b1);
    const listRef = b1.__elements[0];

    const s3 = __SNAPSHOT__(
      <list-item item-key={HOLE}>
        <text>World</text>
      </list-item>,
    );

    const s4 = __SNAPSHOT__(
      <list-item item-key={HOLE}>
        <text>Hello</text>
      </list-item>,
    );

    const d1 = new SnapshotInstance(s3); // a
    d1.__slotIndex = 0;
    const d2 = new SnapshotInstance(s3); // b
    d2.__slotIndex = 0;
    const d3 = new SnapshotInstance(s4); // c
    d3.__slotIndex = 0;
    const d4 = new SnapshotInstance(s3); // d
    d4.__slotIndex = 0;

    d1.setAttribute(0, { 'item-key': 'a' });
    d2.setAttribute(0, { 'item-key': 'b' });
    d3.setAttribute(0, { 'item-key': 'c' });
    d4.setAttribute(0, { 'item-key': 'd' });
    b1.insertBefore(d1);
    b1.insertBefore(d2);
    b1.insertBefore(d3);
    b1.insertBefore(d4);

    __pendingListUpdates.flush();

    const bb = new SnapshotInstance(s1);
    const bb1 = new SnapshotInstance(s11);
    bb1.__slotIndex = 0;
    bb.insertBefore(bb1);
    {
      const d1 = new SnapshotInstance(s3); // a
      d1.__slotIndex = 0;
      const d2 = new SnapshotInstance(s4); // c
      d2.__slotIndex = 0;
      const d3 = new SnapshotInstance(s3); // b
      d3.__slotIndex = 0;
      const d4 = new SnapshotInstance(s3); // d
      d4.__slotIndex = 0;
      d1.setAttribute(0, { 'item-key': 'a' });
      d2.setAttribute(0, { 'item-key': 'c' });
      d3.setAttribute(0, { 'item-key': 'b' });
      d4.setAttribute(0, { 'item-key': 'd' });
      bb1.insertBefore(d1);
      bb1.insertBefore(d2);
      bb1.insertBefore(d3);
      bb1.insertBefore(d4);
    }

    hydrate(b, bb);
    b.unRenderElements();

    expect(root).toMatchInlineSnapshot(`
      <view>
        <text>
          <raw-text
            text="111"
          />
        </text>
        <wrapper>
          <list
            id="list"
            update-list-info={
              [
                {
                  "insertAction": [
                    {
                      "item-key": "a",
                      "position": 0,
                      "type": "__snapshot_a94a8_test_44",
                    },
                    {
                      "item-key": "b",
                      "position": 1,
                      "type": "__snapshot_a94a8_test_44",
                    },
                    {
                      "item-key": "c",
                      "position": 2,
                      "type": "__snapshot_a94a8_test_45",
                    },
                    {
                      "item-key": "d",
                      "position": 3,
                      "type": "__snapshot_a94a8_test_44",
                    },
                  ],
                  "removeAction": [],
                  "updateAction": [],
                },
                {
                  "insertAction": [
                    {
                      "item-key": "b",
                      "position": 2,
                      "type": "__snapshot_a94a8_test_44",
                    },
                  ],
                  "removeAction": [
                    1,
                  ],
                  "updateAction": [],
                },
              ]
            }
          />
        </wrapper>
      </view>
    `);
  });

  it('list-item with same type - with one list-item rendered', () => {
    const b = new SnapshotInstance(s1);
    b.ensureElements();
    const b1 = new SnapshotInstance(s11);
    b1.__slotIndex = 0;
    b.insertBefore(b1);
    const root = b.__elements[0];
    const listRef = b1.__elements[0];

    const s3 = __SNAPSHOT__(
      <list-item item-key={HOLE}>
        <text>World</text>
      </list-item>,
    );

    const d1 = new SnapshotInstance(s3);
    d1.__slotIndex = 0;
    const d2 = new SnapshotInstance(s3);
    d2.__slotIndex = 0;
    const d3 = new SnapshotInstance(s3);
    d3.__slotIndex = 0;
    b1.insertBefore(d1);
    b1.insertBefore(d2);
    b1.insertBefore(d3);

    __pendingListUpdates.flush();
    elementTree.triggerComponentAtIndex(listRef, 0);

    const bb = new SnapshotInstance(s1);
    {
      const b1 = new SnapshotInstance(s11);
      b1.__slotIndex = 0;
      bb.insertBefore(b1);

      const d1 = new SnapshotInstance(s3);
      d1.__slotIndex = 0;
      const d2 = new SnapshotInstance(s3);
      d2.__slotIndex = 0;
      const d3 = new SnapshotInstance(s3);
      d3.__slotIndex = 0;
      b1.insertBefore(d1);
      b1.insertBefore(d2);
      b1.insertBefore(d3);
    }

    hydrate(b, bb);
    b.unRenderElements();

    // The one rendered <list-item/> should be removed and reinserted
    expect(root).toMatchInlineSnapshot(`
      <view>
        <text>
          <raw-text
            text="111"
          />
        </text>
        <wrapper>
          <list
            id="list"
            update-list-info={
              [
                {
                  "insertAction": [
                    {
                      "position": 0,
                      "type": "__snapshot_a94a8_test_46",
                    },
                    {
                      "position": 1,
                      "type": "__snapshot_a94a8_test_46",
                    },
                    {
                      "position": 2,
                      "type": "__snapshot_a94a8_test_46",
                    },
                  ],
                  "removeAction": [],
                  "updateAction": [],
                },
                {
                  "insertAction": [],
                  "removeAction": [],
                  "updateAction": [],
                },
              ]
            }
          >
            <list-item>
              <text>
                <raw-text
                  text="World"
                />
              </text>
            </list-item>
          </list>
        </wrapper>
      </view>
    `);
  });

  it('list-item with same type - platformInfo change', () => {
    const b = new SnapshotInstance(s1);
    b.ensureElements();

    const b1 = new SnapshotInstance(s11);
    b1.__slotIndex = 0;
    b.insertBefore(b1);

    const root = b.__elements[0];
    const listRef = b1.__elements[0];

    const s3 = __SNAPSHOT__(
      <list-item item-key={HOLE}>
        <text>World</text>
      </list-item>,
    );

    const d1 = new SnapshotInstance(s3);
    d1.__slotIndex = 0;
    const d2 = new SnapshotInstance(s3);
    d2.__slotIndex = 0;
    const d3 = new SnapshotInstance(s3);
    d3.__slotIndex = 0;
    d1.setAttribute(0, { 'item-key': '1', 'full-span': true });
    d2.setAttribute(0, { 'item-key': '2', 'full-span': true });
    d3.setAttribute(0, { 'item-key': '3', 'full-span': true });
    b1.insertBefore(d1);
    b1.insertBefore(d2);
    b1.insertBefore(d3);

    __pendingListUpdates.flush();

    const bb = new SnapshotInstance(s1);
    {
      const b1 = new SnapshotInstance(s11);
      b1.__slotIndex = 0;
      bb.insertBefore(b1);

      const d1 = new SnapshotInstance(s3);
      d1.__slotIndex = 0;
      const d2 = new SnapshotInstance(s3);
      d2.__slotIndex = 0;
      const d3 = new SnapshotInstance(s3);
      d3.__slotIndex = 0;
      d1.setAttribute(0, { 'item-key': '1', 'full-span': true });
      d2.setAttribute(0, { 'item-key': '2', 'full-span': false });
      d3.setAttribute(0, { 'item-key': '3', 'full-span': true });
      b1.insertBefore(d1);
      b1.insertBefore(d2);
      b1.insertBefore(d3);
    }

    hydrate(b, bb);
    b.unRenderElements();

    expect(root).toMatchInlineSnapshot(`
      <view>
        <text>
          <raw-text
            text="111"
          />
        </text>
        <wrapper>
          <list
            id="list"
            update-list-info={
              [
                {
                  "insertAction": [
                    {
                      "full-span": true,
                      "item-key": "1",
                      "position": 0,
                      "type": "__snapshot_a94a8_test_47",
                    },
                    {
                      "full-span": true,
                      "item-key": "2",
                      "position": 1,
                      "type": "__snapshot_a94a8_test_47",
                    },
                    {
                      "full-span": true,
                      "item-key": "3",
                      "position": 2,
                      "type": "__snapshot_a94a8_test_47",
                    },
                  ],
                  "removeAction": [],
                  "updateAction": [],
                },
                {
                  "insertAction": [],
                  "removeAction": [],
                  "updateAction": [
                    {
                      "flush": false,
                      "from": 1,
                      "full-span": false,
                      "item-key": "2",
                      "to": 1,
                      "type": "__snapshot_a94a8_test_47",
                    },
                  ],
                },
              ]
            }
          />
        </wrapper>
      </view>
    `);
  });

  it('list-item with different type', () => {
    const b = new SnapshotInstance(s1);
    b.ensureElements();
    const b1 = new SnapshotInstance(s11);
    b1.__slotIndex = 0;
    b.insertBefore(b1);
    const root = b.__elements[0];
    const listRef = b1.__elements[0];

    const s3 = __SNAPSHOT__(
      <list-item item-key={HOLE}>
        <text>World</text>
      </list-item>,
    );

    const s3_alt = __SNAPSHOT__(
      <list-item item-key={HOLE}>
        <text>W0r1d</text>
      </list-item>,
    );

    const d1 = new SnapshotInstance(s3);
    d1.__slotIndex = 0;
    const d2 = new SnapshotInstance(s3);
    d2.__slotIndex = 0;
    const d3 = new SnapshotInstance(s3);
    d3.__slotIndex = 0;
    const d4 = new SnapshotInstance(s3);
    d4.__slotIndex = 0;
    b1.insertBefore(d1);
    b1.insertBefore(d2);
    b1.insertBefore(d3);
    b1.insertBefore(d4);

    __pendingListUpdates.flush();
    const uiSign0 = elementTree.triggerComponentAtIndex(listRef, 0);
    elementTree.triggerComponentAtIndex(listRef, 1); // make a rendered list-item
    const uiSign2 = elementTree.triggerComponentAtIndex(listRef, 2);
    elementTree.triggerEnqueueComponent(listRef, uiSign2); // make a rendered list-item which is enqueued

    const listID = __GetElementUniqueID(listRef);
    const signMap = gSignMap[listID];
    const recycleMap = gRecycleMap[listID];
    const recycleSignMap = recycleMap.get(s3);

    expect(signMap.get(__GetElementUniqueID(d1.__element_root))).toBe(d1);
    expect(signMap.get(__GetElementUniqueID(d2.__element_root))).toBe(d2);
    expect(signMap.get(__GetElementUniqueID(d3.__element_root))).toBe(d3);
    expect(recycleSignMap.get(__GetElementUniqueID(d3.__element_root))).toBe(d3);

    const bb = new SnapshotInstance(s1);
    const bb1 = new SnapshotInstance(s11);
    bb1.__slotIndex = 0;
    bb.insertBefore(bb1);
    const d1_ = new SnapshotInstance(s3_alt);
    d1_.__slotIndex = 0;
    const d2_ = new SnapshotInstance(s3);
    d2_.__slotIndex = 0;
    const d3_ = new SnapshotInstance(s3);
    d3_.__slotIndex = 0;
    const d4_ = new SnapshotInstance(s3);
    d4_.__slotIndex = 0;
    bb1.insertBefore(d1_);
    bb1.insertBefore(d2_);
    bb1.insertBefore(d3_);
    bb1.insertBefore(d4_);

    hydrate(b, bb);
    b.unRenderElements();

    // Should only update `list-item` in the recycling pool
    // Should not add the on-screen `list-item` to the recycling pool,
    expect([...recycleSignMap.keys()]).toStrictEqual([__GetElementUniqueID(d3.__element_root)]);
    expect(recycleSignMap.get(__GetElementUniqueID(d3.__element_root))).not.toBe(d3);

    // The one rendered <list-item/> should be removed
    expect(root).toMatchInlineSnapshot(`
      <view>
        <text>
          <raw-text
            text="111"
          />
        </text>
        <wrapper>
          <list
            id="list"
            update-list-info={
              [
                {
                  "insertAction": [
                    {
                      "position": 0,
                      "type": "__snapshot_a94a8_test_48",
                    },
                    {
                      "position": 1,
                      "type": "__snapshot_a94a8_test_48",
                    },
                    {
                      "position": 2,
                      "type": "__snapshot_a94a8_test_48",
                    },
                    {
                      "position": 3,
                      "type": "__snapshot_a94a8_test_48",
                    },
                  ],
                  "removeAction": [],
                  "updateAction": [],
                },
                {
                  "insertAction": [
                    {
                      "position": 0,
                      "type": "__snapshot_a94a8_test_49",
                    },
                  ],
                  "removeAction": [
                    3,
                  ],
                  "updateAction": [],
                },
              ]
            }
          >
            <list-item>
              <text>
                <raw-text
                  text="World"
                />
              </text>
            </list-item>
            <list-item>
              <text>
                <raw-text
                  text="World"
                />
              </text>
            </list-item>
            <list-item>
              <text>
                <raw-text
                  text="World"
                />
              </text>
            </list-item>
          </list>
        </wrapper>
      </view>
    `);

    // simulate behaviors of Lynx Engine
    {
      // a enqueueComponent should be triggered because the removeAction above
      elementTree.triggerEnqueueComponent(listRef, uiSign0);
      // and a componentAtIndex should be triggered because of the insertAction above
      elementTree.triggerComponentAtIndex(listRef, 0);
    }
    // the pool should have two items now
    expect(root).toMatchInlineSnapshot(`
      <view>
        <text>
          <raw-text
            text="111"
          />
        </text>
        <wrapper>
          <list
            id="list"
            update-list-info={
              [
                {
                  "insertAction": [
                    {
                      "position": 0,
                      "type": "__snapshot_a94a8_test_48",
                    },
                    {
                      "position": 1,
                      "type": "__snapshot_a94a8_test_48",
                    },
                    {
                      "position": 2,
                      "type": "__snapshot_a94a8_test_48",
                    },
                    {
                      "position": 3,
                      "type": "__snapshot_a94a8_test_48",
                    },
                  ],
                  "removeAction": [],
                  "updateAction": [],
                },
                {
                  "insertAction": [
                    {
                      "position": 0,
                      "type": "__snapshot_a94a8_test_49",
                    },
                  ],
                  "removeAction": [
                    3,
                  ],
                  "updateAction": [],
                },
              ]
            }
          >
            <list-item>
              <text>
                <raw-text
                  text="World"
                />
              </text>
            </list-item>
            <list-item>
              <text>
                <raw-text
                  text="World"
                />
              </text>
            </list-item>
            <list-item>
              <text>
                <raw-text
                  text="World"
                />
              </text>
            </list-item>
            <list-item>
              <text>
                <raw-text
                  text="W0r1d"
                />
              </text>
            </list-item>
          </list>
        </wrapper>
      </view>
    `);

    expect(signMap.get(__GetElementUniqueID(d1_.__element_root))).toBe(d1_);
    expect(signMap.get(__GetElementUniqueID(d1.__element_root))).toBe(d2_); // note: d1 is reused by d2_
    expect(signMap.get(__GetElementUniqueID(d2_.__element_root))).toBe(d2_);
    expect(signMap.get(__GetElementUniqueID(d3_.__element_root))).toBe(d3_);
    // d1 was enqueued as well, so it should be in the recycling pool
    expect([...recycleSignMap.keys()]).toStrictEqual([
      __GetElementUniqueID(d3.__element_root),
      __GetElementUniqueID(d1.__element_root),
    ]);
  });
});

describe('list hydrate', () => {
  it('should not modify values of old ctx', () => {
    const s1 = __SNAPSHOT__(<view attr={HOLE} />);

    const b = new SnapshotInstance(s1);
    b.ensureElements();
    b.setAttribute(0, '111');
    expect(b.__element_root).toMatchInlineSnapshot(`
      <view
        attr="111"
      />
    `);

    const bb = new SnapshotInstance(s1);
    bb.ensureElements();
    bb.setAttribute(0, '222');
    expect(bb.__element_root).toMatchInlineSnapshot(`
      <view
        attr="222"
      />
    `);

    hydrate(b, bb);
    expect(b.__values).toMatchInlineSnapshot(`
      [
        "111",
      ]
    `);
    expect(b.__element_root).toMatchInlineSnapshot(`
      <view
        attr="222"
      />
    `);
  });
});

describe('list bug', () => {
  const s = __SNAPSHOT__(
    <view>
      <text>Hello</text>
      {HOLE}
    </view>,
  );

  it(`"update-list-info" should have full "updateAction" under some condition`, async function() {
    SystemInfo.lynxSdkVersion = '2.16';

    const s1 = __SNAPSHOT__(
      <view>
        <text>111</text>
        {HOLE}
      </view>,
    );
    const s11 = __SNAPSHOT__(
      <list custom-list-name='list-container'>{HOLE}</list>,
    );
    const s2 = __SNAPSHOT__(<text>World</text>);
    const s3 = __SNAPSHOT__(
      <list-item item-key={1}>
        <text>World</text>
      </list-item>,
    );

    const a = new SnapshotInstance(s);
    a.ensureElements();

    const b = new SnapshotInstance(s1);
    const b1 = new SnapshotInstance(s11);

    b.insertBefore(b1);

    const c = new SnapshotInstance(s2);

    a.insertBefore(b);
    a.insertBefore(c);

    const d1 = new SnapshotInstance(s3);
    const d2 = new SnapshotInstance(s3);
    const d3 = new SnapshotInstance(s3);
    b1.insertBefore(d1);
    b1.insertBefore(d2);
    b1.insertBefore(d3);

    expect(b1.childNodes.length).toMatchInlineSnapshot(`3`);

    expect(__pendingListUpdates.values).toMatchInlineSnapshot(`
      {
        "-7": [
          {
            "insertAction": [
              {
                "position": 0,
                "type": "__snapshot_a94a8_test_55",
              },
              {
                "position": 1,
                "type": "__snapshot_a94a8_test_55",
              },
              {
                "position": 2,
                "type": "__snapshot_a94a8_test_55",
              },
            ],
            "removeAction": [],
            "updateAction": [
              {
                "flush": false,
                "from": 0,
                "to": 0,
                "type": "__snapshot_a94a8_test_55",
              },
              {
                "flush": false,
                "from": 1,
                "to": 1,
                "type": "__snapshot_a94a8_test_55",
              },
              {
                "flush": false,
                "from": 2,
                "to": 2,
                "type": "__snapshot_a94a8_test_55",
              },
            ],
          },
        ],
      }
    `);

    {
      __pendingListUpdates.clearAttachedLists();
      b1.insertBefore(d3); // move
      expect(__pendingListUpdates.values).toMatchInlineSnapshot(`
        {
          "-7": [
            {
              "insertAction": [
                {
                  "position": 2,
                  "type": "__snapshot_a94a8_test_55",
                },
              ],
              "removeAction": [
                2,
              ],
              "updateAction": [
                {
                  "flush": false,
                  "from": 0,
                  "to": 0,
                  "type": "__snapshot_a94a8_test_55",
                },
                {
                  "flush": false,
                  "from": 1,
                  "to": 1,
                  "type": "__snapshot_a94a8_test_55",
                },
                {
                  "flush": false,
                  "from": 2,
                  "to": 2,
                  "type": "__snapshot_a94a8_test_55",
                },
              ],
            },
          ],
        }
      `);
    }

    {
      __pendingListUpdates.clearAttachedLists();
      b1.removeChild(d3); // move
      expect(__pendingListUpdates.values).toMatchInlineSnapshot(`
        {
          "-7": [
            {
              "insertAction": [],
              "removeAction": [
                2,
              ],
              "updateAction": [
                {
                  "flush": false,
                  "from": 0,
                  "to": 0,
                  "type": "__snapshot_a94a8_test_55",
                },
                {
                  "flush": false,
                  "from": 1,
                  "to": 1,
                  "type": "__snapshot_a94a8_test_55",
                },
              ],
            },
          ],
        }
      `);
    }

    SystemInfo.lynxSdkVersion = undefined;
  });
});

describe('list-item JSXSpread', () => {
  const s1 = __SNAPSHOT__(
    <view>
      <text>111</text>
      {HOLE}
    </view>,
  );
  const s11 = __SNAPSHOT__(
    <list id='list'>{HOLE}</list>,
  );

  it('list-item with same type - platformInfo change', () => {
    const b = new SnapshotInstance(s1);
    b.ensureElements();

    const b1 = new SnapshotInstance(s11);
    b1.__slotIndex = 0;
    b.insertBefore(b1);

    const root = b.__elements[0];
    const listRef = b1.__elements[0];

    const s3 = __SNAPSHOT__(
      <list-item {...HOLE}>
        <text>World</text>
      </list-item>,
    );

    {
      const d1 = new SnapshotInstance(s3);
      d1.__slotIndex = 0;
      const d2 = new SnapshotInstance(s3);
      d2.__slotIndex = 0;
      const d3 = new SnapshotInstance(s3);
      d3.__slotIndex = 0;
      b1.insertBefore(d1);
      b1.insertBefore(d2);
      b1.insertBefore(d3);

      d1.setAttribute(0, { 'item-key': '1', 'full-span': true, 'recyclable': true });
      d2.setAttribute(0, { 'item-key': '2', 'full-span': true, 'recyclable': true });
      d3.setAttribute(0, { 'item-key': '3', 'full-span': true, 'recyclable': true });
    }

    __pendingListUpdates.flush();

    const bb = new SnapshotInstance(s1);

    const bb1 = new SnapshotInstance(s11);
    bb1.__slotIndex = 0;
    bb.insertBefore(bb1);

    const d1 = new SnapshotInstance(s3);
    d1.__slotIndex = 0;
    const d2 = new SnapshotInstance(s3);
    d2.__slotIndex = 0;
    const d3 = new SnapshotInstance(s3);
    d3.__slotIndex = 0;
    bb1.insertBefore(d1);
    bb1.insertBefore(d2);
    bb1.insertBefore(d3);

    d1.setAttribute(0, { 'item-key': '1', 'full-span': true, 'recyclable': false });
    d2.setAttribute(0, { 'item-key': '2', 'full-span': false, 'recyclable': false });
    d3.setAttribute(0, { 'item-key': '3', 'full-span': true, 'recyclable': false });

    hydrate(b, bb);
    b.unRenderElements();

    expect(root).toMatchInlineSnapshot(`
      <view>
        <text>
          <raw-text
            text="111"
          />
        </text>
        <wrapper>
          <list
            id="list"
            update-list-info={
              [
                {
                  "insertAction": [
                    {
                      "full-span": true,
                      "item-key": "1",
                      "position": 0,
                      "recyclable": true,
                      "type": "__snapshot_a94a8_test_58",
                    },
                    {
                      "full-span": true,
                      "item-key": "2",
                      "position": 1,
                      "recyclable": true,
                      "type": "__snapshot_a94a8_test_58",
                    },
                    {
                      "full-span": true,
                      "item-key": "3",
                      "position": 2,
                      "recyclable": true,
                      "type": "__snapshot_a94a8_test_58",
                    },
                  ],
                  "removeAction": [],
                  "updateAction": [],
                },
                {
                  "insertAction": [],
                  "removeAction": [],
                  "updateAction": [
                    {
                      "flush": false,
                      "from": 0,
                      "full-span": true,
                      "item-key": "1",
                      "recyclable": false,
                      "to": 0,
                      "type": "__snapshot_a94a8_test_58",
                    },
                    {
                      "flush": false,
                      "from": 1,
                      "full-span": false,
                      "item-key": "2",
                      "recyclable": false,
                      "to": 1,
                      "type": "__snapshot_a94a8_test_58",
                    },
                    {
                      "flush": false,
                      "from": 2,
                      "full-span": true,
                      "item-key": "3",
                      "recyclable": false,
                      "to": 2,
                      "type": "__snapshot_a94a8_test_58",
                    },
                  ],
                },
              ]
            }
          />
        </wrapper>
      </view>
    `);

    elementTree.triggerComponentAtIndex(listRef, 0);
    d1.setAttribute(0, { 'item-key': '1', 'full-span': true, 'sticky-top': 100 });
    expect(root).toMatchInlineSnapshot(`
      <view>
        <text>
          <raw-text
            text="111"
          />
        </text>
        <wrapper>
          <list
            id="list"
            update-list-info={
              [
                {
                  "insertAction": [
                    {
                      "full-span": true,
                      "item-key": "1",
                      "position": 0,
                      "recyclable": true,
                      "type": "__snapshot_a94a8_test_58",
                    },
                    {
                      "full-span": true,
                      "item-key": "2",
                      "position": 1,
                      "recyclable": true,
                      "type": "__snapshot_a94a8_test_58",
                    },
                    {
                      "full-span": true,
                      "item-key": "3",
                      "position": 2,
                      "recyclable": true,
                      "type": "__snapshot_a94a8_test_58",
                    },
                  ],
                  "removeAction": [],
                  "updateAction": [],
                },
                {
                  "insertAction": [],
                  "removeAction": [],
                  "updateAction": [
                    {
                      "flush": false,
                      "from": 0,
                      "full-span": true,
                      "item-key": "1",
                      "recyclable": false,
                      "to": 0,
                      "type": "__snapshot_a94a8_test_58",
                    },
                    {
                      "flush": false,
                      "from": 1,
                      "full-span": false,
                      "item-key": "2",
                      "recyclable": false,
                      "to": 1,
                      "type": "__snapshot_a94a8_test_58",
                    },
                    {
                      "flush": false,
                      "from": 2,
                      "full-span": true,
                      "item-key": "3",
                      "recyclable": false,
                      "to": 2,
                      "type": "__snapshot_a94a8_test_58",
                    },
                  ],
                },
              ]
            }
          >
            <list-item
              full-span={true}
              item-key="1"
              sticky-top={100}
            >
              <text>
                <raw-text
                  text="World"
                />
              </text>
            </list-item>
          </list>
        </wrapper>
      </view>
    `);

    d1.setAttribute(0, { 'item-key': '1', 'full-span': true });
    expect(root).toMatchInlineSnapshot(`
      <view>
        <text>
          <raw-text
            text="111"
          />
        </text>
        <wrapper>
          <list
            id="list"
            update-list-info={
              [
                {
                  "insertAction": [
                    {
                      "full-span": true,
                      "item-key": "1",
                      "position": 0,
                      "recyclable": true,
                      "type": "__snapshot_a94a8_test_58",
                    },
                    {
                      "full-span": true,
                      "item-key": "2",
                      "position": 1,
                      "recyclable": true,
                      "type": "__snapshot_a94a8_test_58",
                    },
                    {
                      "full-span": true,
                      "item-key": "3",
                      "position": 2,
                      "recyclable": true,
                      "type": "__snapshot_a94a8_test_58",
                    },
                  ],
                  "removeAction": [],
                  "updateAction": [],
                },
                {
                  "insertAction": [],
                  "removeAction": [],
                  "updateAction": [
                    {
                      "flush": false,
                      "from": 0,
                      "full-span": true,
                      "item-key": "1",
                      "recyclable": false,
                      "to": 0,
                      "type": "__snapshot_a94a8_test_58",
                    },
                    {
                      "flush": false,
                      "from": 1,
                      "full-span": false,
                      "item-key": "2",
                      "recyclable": false,
                      "to": 1,
                      "type": "__snapshot_a94a8_test_58",
                    },
                    {
                      "flush": false,
                      "from": 2,
                      "full-span": true,
                      "item-key": "3",
                      "recyclable": false,
                      "to": 2,
                      "type": "__snapshot_a94a8_test_58",
                    },
                  ],
                },
              ]
            }
          >
            <list-item
              full-span={true}
              item-key="1"
              sticky-top={100}
            >
              <text>
                <raw-text
                  text="World"
                />
              </text>
            </list-item>
          </list>
        </wrapper>
      </view>
    `);
  });
});

describe('list-item with platform info attributes', () => {
  const s1 = __SNAPSHOT__(
    <view>
      <text>111</text>
      {HOLE}
    </view>,
  );
  const s11 = __SNAPSHOT__(
    <list id='list'>{HOLE}</list>,
  );

  const s3 = __SNAPSHOT__(
    <list-item
      item-key={HOLE}
      reuse-identifier={HOLE}
      full-span={HOLE}
      sticky-top={HOLE}
      sticky-bottom={HOLE}
      estimated-height={HOLE}
      estimated-height-px={HOLE}
      estimated-main-axis-size-px={HOLE}
      recyclable={HOLE}
    >
      <text>World</text>
    </list-item>,
  );

  it('basic list-item with platform info attributes', () => {
    const b = new SnapshotInstance(s1);
    b.ensureElements();

    const b1 = new SnapshotInstance(s11);
    b.insertBefore(b1);

    const root = b.__elements[0];
    const listRef = b1.__elements[0];

    {
      const d0 = new SnapshotInstance(s3);
      const d1 = new SnapshotInstance(s3);
      const d2 = new SnapshotInstance(s3);
      b1.insertBefore(d0);
      b1.insertBefore(d1);
      b1.insertBefore(d2);

      d0.setAttribute(0, {
        'item-key': 'list-item-0',
        'reuse-identifier': 'A',
        'full-span': true,
        'sticky-top': true,
        'sticky-bottom': false,
        'estimated-height': 100,
        'estimated-height-px': 100,
        'estimated-main-axis-size-px': 100,
        'recyclable': false,
      });
      d1.setAttribute(0, {
        'item-key': 'list-item-1',
        'reuse-identifier': 'A',
        'full-span': false,
        'sticky-top': false,
        'sticky-bottom': false,
        'estimated-height': 100,
        'estimated-height-px': 100,
        'estimated-main-axis-size-px': 100,
        'recyclable': true,
      });
      d2.setAttribute(0, {
        'item-key': 'list-item-2',
        'reuse-identifier': 'A',
        'full-span': true,
        'sticky-top': false,
        'sticky-bottom': true,
        'estimated-height': 100,
        'estimated-height-px': 100,
        'estimated-main-axis-size-px': 100,
        'recyclable': false,
      });
    }

    __pendingListUpdates.flush();

    expect(root).toMatchInlineSnapshot(`
      <view>
        <text>
          <raw-text
            text="111"
          />
        </text>
        <wrapper>
          <list
            id="list"
            update-list-info={
              [
                {
                  "insertAction": [
                    {
                      "estimated-height": 100,
                      "estimated-height-px": 100,
                      "estimated-main-axis-size-px": 100,
                      "full-span": true,
                      "item-key": "list-item-0",
                      "position": 0,
                      "recyclable": false,
                      "reuse-identifier": "A",
                      "sticky-bottom": false,
                      "sticky-top": true,
                      "type": "__snapshot_a94a8_test_61",
                    },
                    {
                      "estimated-height": 100,
                      "estimated-height-px": 100,
                      "estimated-main-axis-size-px": 100,
                      "full-span": false,
                      "item-key": "list-item-1",
                      "position": 1,
                      "recyclable": true,
                      "reuse-identifier": "A",
                      "sticky-bottom": false,
                      "sticky-top": false,
                      "type": "__snapshot_a94a8_test_61",
                    },
                    {
                      "estimated-height": 100,
                      "estimated-height-px": 100,
                      "estimated-main-axis-size-px": 100,
                      "full-span": true,
                      "item-key": "list-item-2",
                      "position": 2,
                      "recyclable": false,
                      "reuse-identifier": "A",
                      "sticky-bottom": true,
                      "sticky-top": false,
                      "type": "__snapshot_a94a8_test_61",
                    },
                  ],
                  "removeAction": [],
                  "updateAction": [],
                },
              ]
            }
          />
        </wrapper>
      </view>
    `);

    {
      elementTree.triggerComponentAtIndex(listRef, 0);
      elementTree.triggerComponentAtIndex(listRef, 1);
      elementTree.triggerComponentAtIndex(listRef, 2);
    }

    // All virtual attributes: recyclable and reuse-identifier should not be set to list-item element.
    expect(listRef).toMatchInlineSnapshot(`
      <list
        id="list"
        update-list-info={
          [
            {
              "insertAction": [
                {
                  "estimated-height": 100,
                  "estimated-height-px": 100,
                  "estimated-main-axis-size-px": 100,
                  "full-span": true,
                  "item-key": "list-item-0",
                  "position": 0,
                  "recyclable": false,
                  "reuse-identifier": "A",
                  "sticky-bottom": false,
                  "sticky-top": true,
                  "type": "__snapshot_a94a8_test_61",
                },
                {
                  "estimated-height": 100,
                  "estimated-height-px": 100,
                  "estimated-main-axis-size-px": 100,
                  "full-span": false,
                  "item-key": "list-item-1",
                  "position": 1,
                  "recyclable": true,
                  "reuse-identifier": "A",
                  "sticky-bottom": false,
                  "sticky-top": false,
                  "type": "__snapshot_a94a8_test_61",
                },
                {
                  "estimated-height": 100,
                  "estimated-height-px": 100,
                  "estimated-main-axis-size-px": 100,
                  "full-span": true,
                  "item-key": "list-item-2",
                  "position": 2,
                  "recyclable": false,
                  "reuse-identifier": "A",
                  "sticky-bottom": true,
                  "sticky-top": false,
                  "type": "__snapshot_a94a8_test_61",
                },
              ],
              "removeAction": [],
              "updateAction": [],
            },
          ]
        }
      >
        <list-item
          estimated-height={100}
          estimated-height-px={100}
          estimated-main-axis-size-px={100}
          full-span={true}
          item-key="list-item-0"
          sticky-bottom={false}
          sticky-top={true}
        >
          <text>
            <raw-text
              text="World"
            />
          </text>
        </list-item>
        <list-item
          estimated-height={100}
          estimated-height-px={100}
          estimated-main-axis-size-px={100}
          full-span={false}
          item-key="list-item-1"
          sticky-bottom={false}
          sticky-top={false}
        >
          <text>
            <raw-text
              text="World"
            />
          </text>
        </list-item>
        <list-item
          estimated-height={100}
          estimated-height-px={100}
          estimated-main-axis-size-px={100}
          full-span={true}
          item-key="list-item-2"
          sticky-bottom={true}
          sticky-top={false}
        >
          <text>
            <raw-text
              text="World"
            />
          </text>
        </list-item>
      </list>
    `);
  });

  function createListWithItems(...platformInfos) {
    const list = new SnapshotInstance(s11);
    list.ensureElements();
    for (const info of platformInfos) {
      const item = new SnapshotInstance(s3);
      item.setAttribute(0, info);
      list.insertBefore(item);
    }
    // Flush the initial list so the next batch produces incremental updates for existing items.
    __pendingListUpdates.flush();
    return list;
  }

  function flushListUpdate(list) {
    __pendingListUpdates.flush();
    return __GetAttributeByName(list.__element_root, 'update-list-info').at(-1);
  }

  it('skips the platform info update for an item removed in the same batch', () => {
    const list = createListWithItems(
      { 'item-key': 'A', 'full-span': false },
      { 'item-key': 'B' },
    );
    const [a] = list.childNodes;

    // [A, B] -> [B]. Change A's full-span attribute and then remove A in the same batch.
    a.setAttribute(0, { 'item-key': 'A', 'full-span': true });
    list.removeChild(a);

    expect(flushListUpdate(list)).toEqual({
      removeAction: [0],
      insertAction: [],
      // Before the fix, this update changed the item-key at index 0 from B back to A.
      // updateAction: [{ from: 0, to: 0, flush: false, type: s3, 'item-key': 'A', 'full-span': true }]
      updateAction: [],
    });
  });

  it('uses the latest full-span value when reinserting an item at the end', () => {
    const list = createListWithItems(
      { 'item-key': 'A', 'full-span': false },
      { 'item-key': 'B' },
    );
    const [a] = list.childNodes;

    // [A, B] -> [B, A]. Move A first, then change full-span. The insertion should carry the latest value.
    list.insertBefore(a);
    a.setAttribute(0, { 'item-key': 'A', 'full-span': true });

    expect(flushListUpdate(list)).toEqual({
      removeAction: [0],
      insertAction: [
        { position: 1, type: s3, 'item-key': 'A', 'full-span': true },
      ],
      updateAction: [],
    });
  });

  it('updates only the retained item when a reorder changes both estimated sizes', () => {
    const taskInfo = (id, size) => ({
      'item-key': `task:${id}`,
      'estimated-main-axis-size-px': size,
    });
    const list = createListWithItems(
      taskInfo('06', 82),
      taskInfo('07', 96),
      { 'item-key': 'feed:header' },
    );
    const oldKeys = list.childNodes.map(child => child.__listItemPlatformInfo['item-key']);
    const [task06, task07] = list.childNodes;

    // [06, 07, header] -> [07, 06, header]. Change 07's estimated height before moving it ahead of 06.
    task07.setAttribute(0, taskInfo('07', 82));
    list.insertBefore(task07, task06);
    task06.setAttribute(0, taskInfo('06', 96));

    // Replay the native operations in order. Removals use old indices. Inserts and updates use new indices.
    const updateListInfo = flushListUpdate(list);
    const finalKeys = oldKeys.filter((_, index) => !updateListInfo.removeAction.includes(index));
    for (const { position, 'item-key': key } of updateListInfo.insertAction) {
      finalKeys.splice(position, 0, key);
    }
    for (const { from, 'item-key': key } of updateListInfo.updateAction) {
      finalKeys[from] = key;
    }

    // Before the fix, a redundant update overwrote feed:header at index 2 with task:07,
    // resulting in a duplicate item-key in ['task:07', 'task:06', 'task:07'].
    expect(finalKeys).toEqual(['task:07', 'task:06', 'feed:header']);

    // The insertion carries 07's new estimated height. Only 06 needs a separate update.
    expect(updateListInfo).toEqual({
      removeAction: [1],
      insertAction: [{ position: 0, type: s3, ...taskInfo('07', 82) }],
      updateAction: [
        { from: 1, to: 1, flush: false, type: s3, ...taskInfo('06', 96) },
      ],
    });
  });
});

describe('list componentAtIndexes', () => {
  const s0 = __SNAPSHOT__(
    <view>
      <text>111</text>
      {HOLE}
    </view>,
  );
  const s01 = __SNAPSHOT__(
    <list id='list'>{HOLE}</list>,
  );

  const s1 = __SNAPSHOT__(
    <list-item item-key={HOLE}>
      <text>World</text>
    </list-item>,
  );

  it('basic componentAtIndexes with async flush', () => {
    const b = new SnapshotInstance(s0);
    b.ensureElements();
    const b1 = new SnapshotInstance(s01);
    b.insertBefore(b1);
    const listRef = b1.__elements[0];

    const d0 = new SnapshotInstance(s1);
    const d1 = new SnapshotInstance(s1);
    const d2 = new SnapshotInstance(s1);
    d0.setAttribute(0, { 'item-key': 'list-item-0' });
    d1.setAttribute(0, { 'item-key': 'list-item-1' });
    d2.setAttribute(0, { 'item-key': 'list-item-2' });
    b1.insertBefore(d0);
    b1.insertBefore(d1);
    b1.insertBefore(d2);
    __pendingListUpdates.flush();

    const fn = vi.fn();
    const __original = globalThis.__FlushElementTree;
    globalThis.__FlushElementTree = (_, options = {}) => {
      fn(options);
    };

    {
      const cellIndexes = [0, 1, 2];
      const operationIDs = [0, 1, 2];
      const enableReuseNotification = false;
      const asyncFlush = true;
      elementTree.triggerComponentAtIndexes(listRef, cellIndexes, operationIDs, enableReuseNotification, asyncFlush);
    }

    globalThis.__FlushElementTree = __original;
    expect(fn.mock.calls).toMatchInlineSnapshot(`
      [
        [
          {
            "asyncFlush": true,
          },
        ],
        [
          {
            "asyncFlush": true,
          },
        ],
        [
          {
            "asyncFlush": true,
          },
        ],
        [
          {
            "elementIDs": [
              5,
              8,
              11,
            ],
            "listID": 4,
            "operationIDs": [
              0,
              1,
              2,
            ],
            "triggerLayout": true,
          },
        ],
      ]
    `);

    {
      const cellIndexes = [3];
      const operationIDs = [3];
      const enableReuseNotification = false;
      const asyncFlush = true;
      expect(() => {
        elementTree.triggerComponentAtIndexes(listRef, cellIndexes, operationIDs, enableReuseNotification, asyncFlush);
      }).toThrowErrorMatchingInlineSnapshot(`[Error: childCtx not found]`);
    }
  });

  it('basic componentAtIndexes with no async flush', () => {
    const b = new SnapshotInstance(s0);
    b.ensureElements();
    const b1 = new SnapshotInstance(s01);
    b.insertBefore(b1);
    const listRef = b1.__elements[0];

    const d0 = new SnapshotInstance(s1);
    const d1 = new SnapshotInstance(s1);
    const d2 = new SnapshotInstance(s1);
    d0.setAttribute(0, { 'item-key': 'list-item-0' });
    d1.setAttribute(0, { 'item-key': 'list-item-1' });
    d2.setAttribute(0, { 'item-key': 'list-item-2' });
    b1.insertBefore(d0);
    b1.insertBefore(d1);
    b1.insertBefore(d2);
    __pendingListUpdates.flush();

    const fn = vi.fn();
    const __original = globalThis.__FlushElementTree;
    globalThis.__FlushElementTree = (_, options = {}) => {
      fn(options);
    };

    {
      const cellIndexes = [0, 1, 2];
      const enableReuseNotification = false;
      const asyncFlush = false;
      elementTree.triggerComponentAtIndexes(listRef, cellIndexes, [11, 22, 33], enableReuseNotification, asyncFlush);
    }

    globalThis.__FlushElementTree = __original;
    expect(fn.mock.calls).toMatchInlineSnapshot(`
      [
        [
          {
            "elementIDs": [
              5,
              8,
              11,
            ],
            "listID": 4,
            "operationIDs": [
              11,
              22,
              33,
            ],
            "triggerLayout": true,
          },
        ],
      ]
    `);
  });

  it('basic componentAtIndexes with async flush and `enableReuseNotification` is true', () => {
    const b = new SnapshotInstance(s0);
    b.ensureElements();
    const b1 = new SnapshotInstance(s01);
    b.insertBefore(b1);
    const listRef = b1.__elements[0];
    const d0 = new SnapshotInstance(s1);
    const d1 = new SnapshotInstance(s1);
    const d2 = new SnapshotInstance(s1);
    const d3 = new SnapshotInstance(s1);
    const d4 = new SnapshotInstance(s1);
    const d5 = new SnapshotInstance(s1);
    d0.setAttribute(0, { 'item-key': 'list-item-0' });
    d1.setAttribute(0, { 'item-key': 'list-item-1' });
    d2.setAttribute(0, { 'item-key': 'list-item-2' });
    d3.setAttribute(0, { 'item-key': 'list-item-3' });
    d4.setAttribute(0, { 'item-key': 'list-item-4' });
    d5.setAttribute(0, { 'item-key': 'list-item-5' });
    b1.insertBefore(d0);
    b1.insertBefore(d1);
    b1.insertBefore(d2);
    b1.insertBefore(d3);
    b1.insertBefore(d4);
    b1.insertBefore(d5);
    __pendingListUpdates.flush();

    {
      const component = [];
      component[0] = elementTree.triggerComponentAtIndex(listRef, 0);
      component[1] = elementTree.triggerComponentAtIndex(listRef, 1);
      component[2] = elementTree.triggerComponentAtIndex(listRef, 2);
      elementTree.triggerEnqueueComponent(listRef, component[0]);
      elementTree.triggerEnqueueComponent(listRef, component[1]);
      elementTree.triggerEnqueueComponent(listRef, component[2]);
    }

    const fn = vi.fn();
    const __original = globalThis.__FlushElementTree;
    globalThis.__FlushElementTree = (_, options = {}) => {
      const { listReuseNotification } = options;
      if (listReuseNotification !== undefined) {
        listReuseNotification['listElement'] = undefined;
      }
      fn(options);
    };

    {
      const cellIndexes = [3, 4, 5];
      const operationIDs = [3, 4, 5];
      const enableReuseNotification = true;
      const asyncFlush = true;
      elementTree.triggerComponentAtIndexes(listRef, cellIndexes, operationIDs, enableReuseNotification, asyncFlush);
    }

    globalThis.__FlushElementTree = __original;
    expect(fn.mock.calls).toMatchInlineSnapshot(`
      [
        [
          {
            "asyncFlush": true,
            "listReuseNotification": {
              "itemKey": "list-item-3",
              "listElement": undefined,
            },
          },
        ],
        [
          {
            "asyncFlush": true,
            "listReuseNotification": {
              "itemKey": "list-item-4",
              "listElement": undefined,
            },
          },
        ],
        [
          {
            "asyncFlush": true,
            "listReuseNotification": {
              "itemKey": "list-item-5",
              "listElement": undefined,
            },
          },
        ],
        [
          {
            "elementIDs": [
              5,
              8,
              11,
            ],
            "listID": 4,
            "operationIDs": [
              3,
              4,
              5,
            ],
            "triggerLayout": true,
          },
        ],
      ]
    `);
  });

  it('should handle continuous componentAtIndexes on same index - self reuse', () => {
    const b = new SnapshotInstance(s0);
    b.ensureElements();
    const b1 = new SnapshotInstance(s01);
    b.insertBefore(b1);
    const listRef = b1.__elements[0];
    const d0 = new SnapshotInstance(s1);
    const d1 = new SnapshotInstance(s1);
    const d2 = new SnapshotInstance(s1);
    d0.setAttribute(0, { 'item-key': 'list-item-0' });
    d1.setAttribute(0, { 'item-key': 'list-item-1' });
    d2.setAttribute(0, { 'item-key': 'list-item-2' });
    b1.insertBefore(d0);
    b1.insertBefore(d1);
    b1.insertBefore(d2);
    __pendingListUpdates.flush();

    {
      const component = [];
      component[0] = elementTree.triggerComponentAtIndex(listRef, 0);
      component[1] = elementTree.triggerComponentAtIndex(listRef, 1);
      component[2] = elementTree.triggerComponentAtIndex(listRef, 2);
      elementTree.triggerEnqueueComponent(listRef, component[0]);
      elementTree.triggerEnqueueComponent(listRef, component[1]);
      elementTree.triggerEnqueueComponent(listRef, component[2]);
    }

    const fn = vi.fn();
    const __original = globalThis.__FlushElementTree;
    globalThis.__FlushElementTree = (_, options = {}) => {
      fn(options);
    };

    {
      const cellIndexes = [0, 1, 2];
      const operationIDs = [0, 1, 2];
      const enableReuseNotification = false;
      const asyncFlush = true;
      elementTree.triggerComponentAtIndexes(listRef, cellIndexes, operationIDs, enableReuseNotification, asyncFlush);
    }

    globalThis.__FlushElementTree = __original;
    expect(fn.mock.calls).toMatchInlineSnapshot(`
      [
        [
          {
            "asyncFlush": true,
          },
        ],
        [
          {
            "asyncFlush": true,
          },
        ],
        [
          {
            "asyncFlush": true,
          },
        ],
        [
          {
            "elementIDs": [
              5,
              8,
              11,
            ],
            "listID": 4,
            "operationIDs": [
              0,
              1,
              2,
            ],
            "triggerLayout": true,
          },
        ],
      ]
    `);
  });

  it('should update signMap before __FlushElementTree', () => {
    const b = new SnapshotInstance(s0);
    b.ensureElements();
    const b1 = new SnapshotInstance(s01);
    b.insertBefore(b1);
    const listRef = b1.__elements[0];
    const d0 = new SnapshotInstance(s1);
    const d1 = new SnapshotInstance(s1);
    const d2 = new SnapshotInstance(s1);
    d0.setAttribute(0, { 'item-key': 'list-item-0' });
    d1.setAttribute(0, { 'item-key': 'list-item-1' });
    d2.setAttribute(0, { 'item-key': 'list-item-2' });
    b1.insertBefore(d0);
    b1.insertBefore(d1);
    b1.insertBefore(d2);
    __pendingListUpdates.flush();

    const listID = __GetElementUniqueID(listRef);
    const signMap = gSignMap[listID];
    const recycleMap = gRecycleMap[listID];

    {
      const flushElementTreeSpy = vi.spyOn(globalThis, '__FlushElementTree');
      const signMapSetSpy = vi.spyOn(signMap, 'set');

      const component = [];
      component[0] = elementTree.triggerComponentAtIndex(listRef, 0);
      component[1] = elementTree.triggerComponentAtIndex(listRef, 1);
      elementTree.triggerEnqueueComponent(listRef, component[0]);
      elementTree.triggerEnqueueComponent(listRef, component[1]);
      // no reuse occurs
      expect(signMapSetSpy).toHaveBeenCalled();
      expect(flushElementTreeSpy).toHaveBeenCalled();
      expect(signMapSetSpy.mock.invocationCallOrder[0])
        .toBeLessThan(flushElementTreeSpy.mock.invocationCallOrder[0]);

      flushElementTreeSpy.mockRestore();
      signMapSetSpy.mockRestore();
    }

    // re-spy
    const flushElementTreeSpy = vi.spyOn(globalThis, '__FlushElementTree');
    const signMapSetSpy = vi.spyOn(signMap, 'set');
    const recycleSignMap = recycleMap.get(s1);
    expect(Array.from(recycleSignMap.keys()).length).toBe(2);
    // reuse occurs
    elementTree.triggerComponentAtIndex(listRef, 2);
    expect(signMapSetSpy).toHaveBeenCalled();
    expect(flushElementTreeSpy).toHaveBeenCalled();
    expect(signMapSetSpy.mock.invocationCallOrder[0])
      .toBeLessThan(flushElementTreeSpy.mock.invocationCallOrder[0]);

    flushElementTreeSpy.mockRestore();
    signMapSetSpy.mockRestore();
  });
});

describe('list-item with "defer" attribute', () => {
  beforeEach(() => {
    globalEnvManager.resetEnv();
    elementTree.clear();
    vi.useFakeTimers();
  });

  it('basic deferred <list-item/>', async () => {
    const _F1 = vi.fn();

    const jsx = (
      <list id='list' custom-list-name='list-container'>
        <list-item item-key='1' defer>
          <_F1 />
        </list-item>
      </list>
    );
    const child = __SNAPSHOT__(<text>Hello World</text>);

    __root.__jsx = jsx;

    renderPage();

    expect(_F1).toBeCalledTimes(0);
    expect(__root.__element_root).toMatchInlineSnapshot(`
      <page
        cssId="default-entry-from-native:0"
      >
        <list
          custom-list-name="list-container"
          id="list"
          update-list-info={
            [
              {
                "insertAction": [
                  {
                    "item-key": "1",
                    "position": 0,
                    "type": "__snapshot_a94a8_test_66",
                  },
                ],
                "removeAction": [],
                "updateAction": [],
              },
            ]
          }
        />
      </page>
    `);

    __pendingListUpdates.flush();

    const listRef = elementTree.getElementById('list');
    elementTree.triggerComponentAtIndex(listRef, 0);

    const p = __root.__firstChild.__firstChild.__extraProps['isReady'];
    __root.__firstChild.__firstChild.__extraProps['isReady'] = 1;
    __root.__firstChild.__firstChild.insertBefore(new SnapshotInstance(child));
    const uiSign = await p;

    expect(uiSign).toBeTypeOf('number');
    expect(__root.__element_root).toMatchInlineSnapshot(`
      <page
        cssId="default-entry-from-native:0"
      >
        <list
          custom-list-name="list-container"
          id="list"
          update-list-info={
            [
              {
                "insertAction": [
                  {
                    "item-key": "1",
                    "position": 0,
                    "type": "__snapshot_a94a8_test_66",
                  },
                ],
                "removeAction": [],
                "updateAction": [],
              },
            ]
          }
        >
          <list-item
            item-key="1"
          >
            <text>
              <raw-text
                text="Hello World"
              />
            </text>
          </list-item>
        </list>
      </page>
    `);
  });

  it('basic deferred <list-item/> - componentAtIndex continuously should throw', async () => {
    const _F1 = vi.fn();

    const jsx = (
      <list id='list' custom-list-name='list-container'>
        <list-item item-key='1' defer>
          <_F1 />
        </list-item>
      </list>
    );
    __root.__jsx = jsx;

    renderPage();
    __pendingListUpdates.flush();

    const listRef = elementTree.getElementById('list');
    elementTree.triggerComponentAtIndex(listRef, 0, 11);
    expect(() => elementTree.triggerComponentAtIndex(listRef, 0, 22)).toThrowErrorMatchingInlineSnapshot(
      `[Error: componentAtIndex was called on a pending deferred list item]`,
    );
  });

  it('basic deferred <list-item/> - componentAtIndexes', async () => {
    const _F1 = vi.fn();

    const jsx = (
      <list id='list' custom-list-name='list-container'>
        <list-item item-key='0'>
          <_F1 />
        </list-item>
        <list-item item-key='1' defer>
          <_F1 />
        </list-item>
        <list-item item-key='2' defer>
          <_F1 />
        </list-item>
      </list>
    );
    __root.__jsx = jsx;

    renderPage();
    __pendingListUpdates.flush();

    const listRef = elementTree.getElementById('list');
    const __FlushElementTree = vi.fn();
    vi.stubGlobal('__FlushElementTree', __FlushElementTree);
    elementTree.triggerComponentAtIndexes(listRef, [0, 1, 2], [11, 22, 33], false, true);

    // a list-item which is not deferred should trigger two flush
    expect(__FlushElementTree.mock.calls).toMatchInlineSnapshot(`
      [
        [
          <list-item
            item-key="0"
          />,
          {
            "asyncFlush": true,
          },
        ],
        [
          <list
            custom-list-name="list-container"
            id="list"
            update-list-info={
              [
                {
                  "insertAction": [
                    {
                      "item-key": "0",
                      "position": 0,
                      "type": "__snapshot_a94a8_test_71",
                    },
                    {
                      "item-key": "1",
                      "position": 1,
                      "type": "__snapshot_a94a8_test_72",
                    },
                    {
                      "item-key": "2",
                      "position": 2,
                      "type": "__snapshot_a94a8_test_73",
                    },
                  ],
                  "removeAction": [],
                  "updateAction": [],
                },
              ]
            }
          >
            <list-item
              item-key="0"
            />
          </list>,
          {
            "elementIDs": [
              2,
              -1,
              -1,
            ],
            "listID": 1,
            "operationIDs": [
              11,
              22,
              33,
            ],
            "triggerLayout": true,
          },
        ],
      ]
    `);
    __FlushElementTree.mockClear();

    const ps = __root.__firstChild.childNodes.map(c => c.__extraProps?.['isReady']);

    __root.__firstChild.childNodes[1].__extraProps['isReady'] = 1;
    __root.__firstChild.childNodes[2].__extraProps['isReady'] = 1;

    await Promise.all(ps);
    expect(__FlushElementTree.mock.calls).toMatchInlineSnapshot(`
      [
        [
          <list-item
            item-key="1"
          />,
          {
            "elementID": 3,
            "listID": 1,
            "operationID": 22,
            "triggerLayout": true,
          },
        ],
        [
          <list-item
            item-key="2"
          />,
          {
            "elementID": 4,
            "listID": 1,
            "operationID": 33,
            "triggerLayout": true,
          },
        ],
        [
          <list
            custom-list-name="list-container"
            id="list"
            update-list-info={
              [
                {
                  "insertAction": [
                    {
                      "item-key": "0",
                      "position": 0,
                      "type": "__snapshot_a94a8_test_71",
                    },
                    {
                      "item-key": "1",
                      "position": 1,
                      "type": "__snapshot_a94a8_test_72",
                    },
                    {
                      "item-key": "2",
                      "position": 2,
                      "type": "__snapshot_a94a8_test_73",
                    },
                  ],
                  "removeAction": [],
                  "updateAction": [],
                },
              ]
            }
          >
            <list-item
              item-key="0"
            />
            <list-item
              item-key="1"
            />
            <list-item
              item-key="2"
            />
          </list>,
          {
            "elementIDs": [
              2,
              3,
              4,
            ],
            "listID": 1,
            "operationIDs": [
              11,
              22,
              33,
            ],
            "triggerLayout": true,
          },
        ],
      ]
    `);
  });

  it('basic deferred <list-item/> - should unmount when reused', async () => {
    const _F1 = vi.fn();

    const child = __SNAPSHOT__(<text>Hello World</text>);
    const jsx = (
      <list id='list' custom-list-name='list-container'>
        {[0, 1, 2].map((v) => (
          <list-item item-key={`${v}`} defer>
            <_F1 />
          </list-item>
        ))}
      </list>
    );

    __root.__jsx = jsx;

    renderPage();

    expect(_F1).toBeCalledTimes(0);
    expect(__root.__element_root).toMatchInlineSnapshot(`
      <page
        cssId="default-entry-from-native:0"
      >
        <list
          custom-list-name="list-container"
          id="list"
          update-list-info={
            [
              {
                "insertAction": [
                  {
                    "item-key": "0",
                    "position": 0,
                    "type": "__snapshot_a94a8_test_76",
                  },
                  {
                    "item-key": "1",
                    "position": 1,
                    "type": "__snapshot_a94a8_test_76",
                  },
                  {
                    "item-key": "2",
                    "position": 2,
                    "type": "__snapshot_a94a8_test_76",
                  },
                ],
                "removeAction": [],
                "updateAction": [],
              },
            ]
          }
        />
      </page>
    `);

    __pendingListUpdates.flush();

    const listRef = elementTree.getElementById('list');
    elementTree.triggerComponentAtIndex(listRef, 0);

    const p = __root.__firstChild.__firstChild.__extraProps['isReady'];
    __root.__firstChild.__firstChild.__extraProps['isReady'] = 1;
    __root.__firstChild.__firstChild.insertBefore(new SnapshotInstance(child));
    const uiSign = await p;

    expect(uiSign).toBeTypeOf('number');
    expect(__root.__element_root).toMatchInlineSnapshot(`
      <page
        cssId="default-entry-from-native:0"
      >
        <list
          custom-list-name="list-container"
          id="list"
          update-list-info={
            [
              {
                "insertAction": [
                  {
                    "item-key": "0",
                    "position": 0,
                    "type": "__snapshot_a94a8_test_76",
                  },
                  {
                    "item-key": "1",
                    "position": 1,
                    "type": "__snapshot_a94a8_test_76",
                  },
                  {
                    "item-key": "2",
                    "position": 2,
                    "type": "__snapshot_a94a8_test_76",
                  },
                ],
                "removeAction": [],
                "updateAction": [],
              },
            ]
          }
        >
          <list-item
            item-key="0"
          >
            <text>
              <raw-text
                text="Hello World"
              />
            </text>
          </list-item>
        </list>
      </page>
    `);

    elementTree.triggerEnqueueComponent(listRef, uiSign);

    {
      globalThis.__OnLifecycleEvent.mockClear();
      elementTree.triggerComponentAtIndex(listRef, 1);
      const item = __root.__firstChild.__firstChild.__nextSibling;
      const p = item.__extraProps['isReady'];
      item.__extraProps['isReady'] = 1;
      item.insertBefore(new SnapshotInstance(child));
      const uiSign2 = await p;

      expect(uiSign2).toBeTypeOf('number');
      expect(uiSign2).toBe(uiSign);
      expect(__root.__element_root).toMatchInlineSnapshot(`
        <page
          cssId="default-entry-from-native:0"
        >
          <list
            custom-list-name="list-container"
            id="list"
            update-list-info={
              [
                {
                  "insertAction": [
                    {
                      "item-key": "0",
                      "position": 0,
                      "type": "__snapshot_a94a8_test_76",
                    },
                    {
                      "item-key": "1",
                      "position": 1,
                      "type": "__snapshot_a94a8_test_76",
                    },
                    {
                      "item-key": "2",
                      "position": 2,
                      "type": "__snapshot_a94a8_test_76",
                    },
                  ],
                  "removeAction": [],
                  "updateAction": [],
                },
              ]
            }
          >
            <list-item
              item-key="1"
            >
              <text>
                <raw-text
                  text="Hello World"
                />
              </text>
            </list-item>
          </list>
        </page>
      `);

      expect(globalThis.__OnLifecycleEvent.mock.calls).toMatchInlineSnapshot(`
        [
          [
            [
              "rLynxPublishEvent",
              {
                "data": {},
                "handlerName": "-7:__extraProps:onComponentAtIndex",
              },
            ],
          ],
          [
            [
              "rLynxPublishEvent",
              {
                "data": {},
                "handlerName": "-5:__extraProps:onRecycleComponent",
              },
            ],
          ],
        ]
      `);
    }
  });

  it('should throw without custom-list-name="list-container"', async () => {
    const _F1 = vi.fn();

    const jsx = (
      <list id='list'>
        {[0, 1, 2].map((v) => (
          <list-item item-key={`${v}`} defer>
            <_F1 />
          </list-item>
        ))}
      </list>
    );

    __root.__jsx = jsx;

    renderPage();

    expect(_F1).toBeCalledTimes(0);

    __pendingListUpdates.flush();

    const listRef = elementTree.getElementById('list');
    expect(() => elementTree.triggerComponentAtIndex(listRef, 0)).toThrowErrorMatchingInlineSnapshot(
      `[Error: Unsupported: \`<list-item/>\` with \`defer={true}\` must be used with \`<list custom-list-name="list-container"/>\`]`,
    );
  });
});

describe('nested list', () => {
  const s = __SNAPSHOT__(
    <view>
      <text>Hello</text>
      {HOLE}
    </view>,
  );

  it('nested list should work', () => {
    const s1 = __SNAPSHOT__(
      <view>
        <text>s1</text>
        {HOLE}
      </view>,
    );
    const s11 = __SNAPSHOT__(
      <list>{HOLE}</list>,
    );
    const s2 = __SNAPSHOT__(
      <list-item>
        <text>s2</text>
        {HOLE}
      </list-item>,
    );
    const s21 = __SNAPSHOT__(
      <list>{HOLE}</list>,
    );
    const s3 = __SNAPSHOT__(
      <list-item>
        <text>s3</text>
      </list-item>,
    );

    const a = new SnapshotInstance(s);

    const b = new SnapshotInstance(s1);
    a.insertBefore(b);

    const b1 = new SnapshotInstance(s11);
    b.insertBefore(b1);

    b.ensureElements();
    const parentListRef = b1.__elements[0];

    const c1 = new SnapshotInstance(s2);
    const c11 = new SnapshotInstance(s21);
    const c2 = new SnapshotInstance(s2);
    const c21 = new SnapshotInstance(s21);
    const c3 = new SnapshotInstance(s2);
    const c31 = new SnapshotInstance(s21);
    c1.insertBefore(c11);
    c2.insertBefore(c21);
    c3.insertBefore(c31);
    b1.insertBefore(c1);
    b1.insertBefore(c2);
    b1.insertBefore(c3);

    const d1 = new SnapshotInstance(s3);
    c11.insertBefore(d1);

    const d2 = new SnapshotInstance(s3);
    c21.insertBefore(d2);

    const d3 = new SnapshotInstance(s3);
    c31.insertBefore(d3);

    expect(__pendingListUpdates.values).toMatchInlineSnapshot(`
      {
        "-10": [
          {
            "insertAction": [
              {
                "position": 0,
                "type": "__snapshot_a94a8_test_84",
              },
            ],
            "removeAction": [],
            "updateAction": [],
          },
        ],
        "-12": [
          {
            "insertAction": [
              {
                "position": 0,
                "type": "__snapshot_a94a8_test_84",
              },
            ],
            "removeAction": [],
            "updateAction": [],
          },
        ],
        "-14": [
          {
            "insertAction": [
              {
                "position": 0,
                "type": "__snapshot_a94a8_test_84",
              },
            ],
            "removeAction": [],
            "updateAction": [],
          },
        ],
        "-8": [
          {
            "insertAction": [
              {
                "position": 0,
                "type": "__snapshot_a94a8_test_82",
              },
              {
                "position": 1,
                "type": "__snapshot_a94a8_test_82",
              },
              {
                "position": 2,
                "type": "__snapshot_a94a8_test_82",
              },
            ],
            "removeAction": [],
            "updateAction": [],
          },
        ],
      }
    `);
    expect(parentListRef).toMatchInlineSnapshot(`<list />`);

    __pendingListUpdates.flush();
    // children list should not be cleared
    expect(__pendingListUpdates.values).toMatchInlineSnapshot(`
      {
        "-10": [
          {
            "insertAction": [
              {
                "position": 0,
                "type": "__snapshot_a94a8_test_84",
              },
            ],
            "removeAction": [],
            "updateAction": [],
          },
        ],
        "-12": [
          {
            "insertAction": [
              {
                "position": 0,
                "type": "__snapshot_a94a8_test_84",
              },
            ],
            "removeAction": [],
            "updateAction": [],
          },
        ],
        "-14": [
          {
            "insertAction": [
              {
                "position": 0,
                "type": "__snapshot_a94a8_test_84",
              },
            ],
            "removeAction": [],
            "updateAction": [],
          },
        ],
      }
    `);

    expect(elementTree.triggerComponentAtIndex(parentListRef, 0)).toMatchInlineSnapshot(`5`);
    expect(elementTree.triggerComponentAtIndex(parentListRef, 1)).toMatchInlineSnapshot(`10`);
    expect(elementTree.triggerComponentAtIndex(parentListRef, 2)).toMatchInlineSnapshot(`15`);

    __pendingListUpdates.flush();
    // all lists should be cleared
    expect(__pendingListUpdates.values).toMatchInlineSnapshot(`{}`);

    const childListRef1 = c11.__elements[0];
    const childListRef2 = c21.__elements[0];
    const childListRef3 = c31.__elements[0];
    expect(elementTree.triggerComponentAtIndex(childListRef1, 0)).toMatchInlineSnapshot(`20`);
    expect(elementTree.triggerComponentAtIndex(childListRef2, 0)).toMatchInlineSnapshot(`23`);
    expect(elementTree.triggerComponentAtIndex(childListRef3, 0)).toMatchInlineSnapshot(`26`);

    expect(elementTree).toMatchInlineSnapshot(`
      "<view>
        <text>
          <raw-text
            text="s1"
          />
        </text>
        <wrapper>
          <list
            update-list-info={
              Array [
                Object {
                  "insertAction": Array [
                    Object {
                      "position": 0,
                      "type": "__snapshot_a94a8_test_82",
                    },
                    Object {
                      "position": 1,
                      "type": "__snapshot_a94a8_test_82",
                    },
                    Object {
                      "position": 2,
                      "type": "__snapshot_a94a8_test_82",
                    },
                  ],
                  "removeAction": Array [],
                  "updateAction": Array [],
                },
              ]
            }
          >
            <list-item>
              <text>
                <raw-text
                  text="s2"
                />
              </text>
              <wrapper>
                <list
                  update-list-info={
                    Array [
                      Object {
                        "insertAction": Array [
                          Object {
                            "position": 0,
                            "type": "__snapshot_a94a8_test_84",
                          },
                        ],
                        "removeAction": Array [],
                        "updateAction": Array [],
                      },
                    ]
                  }
                >
                  <list-item>
                    <text>
                      <raw-text
                        text="s3"
                      />
                    </text>
                  </list-item>
                </list>
              </wrapper>
            </list-item>
            <list-item>
              <text>
                <raw-text
                  text="s2"
                />
              </text>
              <wrapper>
                <list
                  update-list-info={
                    Array [
                      Object {
                        "insertAction": Array [
                          Object {
                            "position": 0,
                            "type": "__snapshot_a94a8_test_84",
                          },
                        ],
                        "removeAction": Array [],
                        "updateAction": Array [],
                      },
                    ]
                  }
                >
                  <list-item>
                    <text>
                      <raw-text
                        text="s3"
                      />
                    </text>
                  </list-item>
                </list>
              </wrapper>
            </list-item>
            <list-item>
              <text>
                <raw-text
                  text="s2"
                />
              </text>
              <wrapper>
                <list
                  update-list-info={
                    Array [
                      Object {
                        "insertAction": Array [
                          Object {
                            "position": 0,
                            "type": "__snapshot_a94a8_test_84",
                          },
                        ],
                        "removeAction": Array [],
                        "updateAction": Array [],
                      },
                    ]
                  }
                >
                  <list-item>
                    <text>
                      <raw-text
                        text="s3"
                      />
                    </text>
                  </list-item>
                </list>
              </wrapper>
            </list-item>
          </list>
        </wrapper>
      </view>"
    `);
  });

  it('should record lazily created nested lists', () => {
    const s1 = __SNAPSHOT__(
      <view>
        <text>s1</text>
        {HOLE}
      </view>,
    );
    const s11 = __SNAPSHOT__(
      <list>{HOLE}</list>,
    );
    const s2 = __SNAPSHOT__(
      <list-item>
        <text>s2</text>
        {HOLE}
      </list-item>,
    );
    const s21 = __SNAPSHOT__(
      <list>{HOLE}</list>,
    );
    const s3 = __SNAPSHOT__(
      <list-item>
        <text>s3</text>
      </list-item>,
    );

    const a = new SnapshotInstance(s);
    const b = new SnapshotInstance(s1);
    a.insertBefore(b);
    const b1 = new SnapshotInstance(s11);
    b.insertBefore(b1);
    b.ensureElements();
    const parentListRef = b1.__elements[0];

    const c1 = new SnapshotInstance(s2);
    const c11 = new SnapshotInstance(s21);
    c1.insertBefore(c11);
    const c2 = new SnapshotInstance(s2);
    const c21 = new SnapshotInstance(s21);
    c2.insertBefore(c21);
    const c3 = new SnapshotInstance(s2);
    const c31 = new SnapshotInstance(s21);
    c3.insertBefore(c31);
    b1.insertBefore(c1);
    b1.insertBefore(c2);
    b1.insertBefore(c3);

    const d1 = new SnapshotInstance(s3);
    c11.insertBefore(d1);

    const d2 = new SnapshotInstance(s3);
    c21.insertBefore(d2);

    const d3 = new SnapshotInstance(s3);
    c31.insertBefore(d3);
    __pendingListUpdates.flush();

    expect(__pendingListUpdates.values).toMatchInlineSnapshot(`
      {
        "-10": [
          {
            "insertAction": [
              {
                "position": 0,
                "type": "__snapshot_a94a8_test_89",
              },
            ],
            "removeAction": [],
            "updateAction": [],
          },
        ],
        "-12": [
          {
            "insertAction": [
              {
                "position": 0,
                "type": "__snapshot_a94a8_test_89",
              },
            ],
            "removeAction": [],
            "updateAction": [],
          },
        ],
        "-14": [
          {
            "insertAction": [
              {
                "position": 0,
                "type": "__snapshot_a94a8_test_89",
              },
            ],
            "removeAction": [],
            "updateAction": [],
          },
        ],
      }
    `);

    elementTree.triggerComponentAtIndex(parentListRef, 0);
    elementTree.triggerComponentAtIndex(parentListRef, 1);
    // enqueue c1
    elementTree.triggerEnqueueComponent(parentListRef, 0);
    // c3 reuse c1
    elementTree.triggerComponentAtIndex(parentListRef, 2);
    // c1 re-create
    elementTree.triggerComponentAtIndex(parentListRef, 0);
    // should have 4 list-item now
    expect(parentListRef).toMatchInlineSnapshot(`
      <list
        update-list-info={
          [
            {
              "insertAction": [
                {
                  "position": 0,
                  "type": "__snapshot_a94a8_test_87",
                },
                {
                  "position": 1,
                  "type": "__snapshot_a94a8_test_87",
                },
                {
                  "position": 2,
                  "type": "__snapshot_a94a8_test_87",
                },
              ],
              "removeAction": [],
              "updateAction": [],
            },
          ]
        }
      >
        <list-item>
          <text>
            <raw-text
              text="s2"
            />
          </text>
          <wrapper>
            <list
              update-list-info={
                [
                  {
                    "insertAction": [
                      {
                        "position": 0,
                        "type": "__snapshot_a94a8_test_89",
                      },
                    ],
                    "removeAction": [],
                    "updateAction": [],
                  },
                ]
              }
            />
          </wrapper>
        </list-item>
        <list-item>
          <text>
            <raw-text
              text="s2"
            />
          </text>
          <wrapper>
            <list
              update-list-info={
                [
                  {
                    "insertAction": [
                      {
                        "position": 0,
                        "type": "__snapshot_a94a8_test_89",
                      },
                    ],
                    "removeAction": [],
                    "updateAction": [],
                  },
                ]
              }
            />
          </wrapper>
        </list-item>
        <list-item>
          <text>
            <raw-text
              text="s2"
            />
          </text>
          <wrapper>
            <list
              update-list-info={
                [
                  {
                    "insertAction": [
                      {
                        "position": 0,
                        "type": "__snapshot_a94a8_test_89",
                      },
                    ],
                    "removeAction": [],
                    "updateAction": [],
                  },
                ]
              }
            />
          </wrapper>
        </list-item>
        <list-item>
          <text>
            <raw-text
              text="s2"
            />
          </text>
          <wrapper>
            <list
              update-list-info={
                [
                  {
                    "insertAction": [
                      {
                        "position": 0,
                        "type": "__snapshot_a94a8_test_89",
                      },
                    ],
                    "removeAction": [
                      0,
                    ],
                    "updateAction": [],
                  },
                ]
              }
            />
          </wrapper>
        </list-item>
      </list>
    `);
  });

  it('should clear attached lists & should flush during ensureElements', () => {
    const s1 = __SNAPSHOT__(
      <view>
        <text>s1</text>
        {HOLE}
      </view>,
    );
    const s11 = __SNAPSHOT__(
      <list>{HOLE}</list>,
    );
    const s2 = __SNAPSHOT__(
      <list-item>
        <text>s2</text>
        {HOLE}
      </list-item>,
    );
    const s21 = __SNAPSHOT__(
      <list>{HOLE}</list>,
    );
    const s3 = __SNAPSHOT__(
      <list-item>
        <text>s3</text>
      </list-item>,
    );

    const a = new SnapshotInstance(s);

    const b = new SnapshotInstance(s1);
    a.insertBefore(b);
    b.ensureElements();
    const b1 = new SnapshotInstance(s11);
    b.insertBefore(b1);

    const c1 = new SnapshotInstance(s2);
    const c11 = new SnapshotInstance(s21);
    c1.insertBefore(c11);
    const c2 = new SnapshotInstance(s2);
    const c21 = new SnapshotInstance(s21);
    c2.insertBefore(c21);
    const c3 = new SnapshotInstance(s2);
    const c31 = new SnapshotInstance(s21);
    c3.insertBefore(c31);
    b1.insertBefore(c1);
    b1.insertBefore(c2);
    b1.insertBefore(c3);

    const d1 = new SnapshotInstance(s3);
    c11.insertBefore(d1);

    const d2 = new SnapshotInstance(s3);
    c21.insertBefore(d2);

    const d3 = new SnapshotInstance(s3);
    c31.insertBefore(d3);

    expect(Object.keys(__pendingListUpdates.values).length).toBe(4);

    __pendingListUpdates.clearAttachedLists();
    // should only clear the parent list
    expect(Object.keys(__pendingListUpdates.values).length).toBe(3);

    // list-item will recursively ensureElements
    // if a list-item contains a nested list as its child,
    // that nested list should be flushed during ensureElements
    c1.ensureElements();
    expect(Object.keys(__pendingListUpdates.values).length).toBe(2);
  });
});

describe('update-list-info diagnostics', () => {
  const s1 = __SNAPSHOT__(
    <view>
      <text>111</text>
      {HOLE}
    </view>,
  );
  const s11 = __SNAPSHOT__(
    <list>{HOLE}</list>,
  );

  function createEmptyListHydrationPair() {
    const before = new SnapshotInstance(s1);
    before.ensureElements();
    const beforeList = new SnapshotInstance(s11);
    beforeList.__slotIndex = 0;
    before.insertBefore(beforeList);
    __pendingListUpdates.flush();

    const after = new SnapshotInstance(s1);
    const afterList = new SnapshotInstance(s11);
    afterList.__slotIndex = 0;
    after.insertBefore(afterList);

    return { after, before };
  }

  it('flush & hydrate', () => {
    const b = new SnapshotInstance(s1);
    b.ensureElements();
    const b1 = new SnapshotInstance(s11);
    b1.__slotIndex = 0;
    b.insertBefore(b1);

    const s3 = __SNAPSHOT__(
      <list-item item-key={HOLE}>
        <text>World</text>
      </list-item>,
    );

    const d1 = new SnapshotInstance(s3);
    d1.__slotIndex = 0;
    const d2 = new SnapshotInstance(s3);
    d2.__slotIndex = 0;
    const d3 = new SnapshotInstance(s3);
    d3.__slotIndex = 0;

    b1.insertBefore(d1);
    b1.insertBefore(d2);
    b1.insertBefore(d3);

    console.alog.mockClear();
    __pendingListUpdates.flush();

    const bb = new SnapshotInstance(s1);
    const bb1 = new SnapshotInstance(s11);
    bb1.__slotIndex = 0;
    bb.insertBefore(bb1);
    {
      const d1 = new SnapshotInstance(s3);
      d1.__slotIndex = 0;
      const d2 = new SnapshotInstance(s3);
      d2.__slotIndex = 0;
      bb1.insertBefore(d1);
      bb1.insertBefore(d2);
    }

    hydrate(b, bb);

    expect(lynx.performance.profileStart).toHaveBeenCalled();
    expect(lynx.performance.profileStart.mock.calls).toMatchInlineSnapshot(`
      [
        [
          "ReactLynx::listFlush::updateListInfo",
          {
            "args": {
              "list id": "4",
              "update list info": "{"insertAction":[{"position":0,"type":"__snapshot_a94a8_test_97"},{"position":1,"type":"__snapshot_a94a8_test_97"},{"position":2,"type":"__snapshot_a94a8_test_97"}],"removeAction":[],"updateAction":[]}",
            },
          },
        ],
        [
          "ReactLynx::listHydrate::updateListInfo",
          {
            "args": {
              "list id": "4",
              "update list info": "{"insertAction":[],"removeAction":[2],"updateAction":[]}",
            },
          },
        ],
      ]
    `);

    expect(console.alog).toHaveBeenCalledTimes(2);
    const flushAlogPrefix = '[ReactLynxDebug] ReactLynx::listFlush::updateListInfo:\n';
    const flushAlogMessage = console.alog.mock.calls[0][0];
    expect(flushAlogMessage.startsWith(flushAlogPrefix)).toBe(true);
    expect(JSON.parse(flushAlogMessage.slice(flushAlogPrefix.length))).toEqual({
      listID: 4,
      updateListInfo: {
        insertAction: [
          { position: 0, type: s3 },
          { position: 1, type: s3 },
          { position: 2, type: s3 },
        ],
        removeAction: [],
        updateAction: [],
      },
    });

    const hydrateAlogPrefix = '[ReactLynxDebug] ReactLynx::listHydrate::updateListInfo:\n';
    const hydrateAlogMessage = console.alog.mock.calls[1][0];
    expect(hydrateAlogMessage.startsWith(hydrateAlogPrefix)).toBe(true);
    expect(JSON.parse(hydrateAlogMessage.slice(hydrateAlogPrefix.length))).toEqual({
      listID: 4,
      updateListInfo: {
        insertAction: [],
        removeAction: [2],
        updateAction: [],
      },
    });
  });

  it('skips alog when disabled or undefined', () => {
    const originalAlogFlag = globalThis.__ALOG__;
    try {
      for (const alogFlag of [false, undefined]) {
        globalThis.__ALOG__ = alogFlag;
        console.alog.mockClear();
        const { after, before } = createEmptyListHydrationPair();

        hydrate(before, after);

        expect(console.alog).not.toHaveBeenCalled();
      }
    } finally {
      globalThis.__ALOG__ = originalAlogFlag;
    }
  });

  it('keeps alog optional', () => {
    const originalAlog = console.alog;
    console.alog = undefined;
    try {
      const { after, before } = createEmptyListHydrationPair();
      expect(() => hydrate(before, after)).not.toThrow();
    } finally {
      console.alog = originalAlog;
    }
  });
});

describe('clear __UpdateListCallbacks', () => {
  it('should register __DestroyLifetime listener and clear callbacks when triggered', () => {
    const s1 = __SNAPSHOT__(
      <view>
        <text>test</text>
        {HOLE}
      </view>,
    );
    const s11 = __SNAPSHOT__(
      <list>{HOLE}</list>,
    );

    const a = new SnapshotInstance(s1);
    a.ensureElements();
    const a1 = new SnapshotInstance(s11);
    a1.__slotIndex = 0;
    a.insertBefore(a1);

    expect(lynx.getNative().addEventListener).toHaveBeenCalledWith(
      '__DestroyLifetime',
      expect.any(Function),
    );

    const listElement = a1.__elements[0];
    expect(listElement.componentAtIndex).not.toBeNull();
    expect(listElement.enqueueComponent).not.toBeNull();
    expect(listElement.componentAtIndexes).not.toBeNull();

    lynx.getNative().dispatchEvent({ type: '__DestroyLifetime', data: {} });

    expect(listElement.componentAtIndex).toBeNull();
    expect(listElement.enqueueComponent).toBeNull();
    expect(listElement.componentAtIndexes).toBeNull();
  });

  it('should unsubscribe list cleanup while retaining the Runtime host listener', () => {
    const s0 = __SNAPSHOT__(
      <view>
        {HOLE}
      </view>,
    );
    const s1 = __SNAPSHOT__(
      <view>
        <text>test</text>
        {HOLE}
      </view>,
    );
    const s11 = __SNAPSHOT__(
      <list>{HOLE}</list>,
    );

    const root = new SnapshotInstance(s0);
    root.ensureElements();

    const a = new SnapshotInstance(s1);
    root.insertBefore(a);
    const a1 = new SnapshotInstance(s11);
    a1.__slotIndex = 0;
    a.insertBefore(a1);

    expect(lynx.getNative().addEventListener).toHaveBeenCalledWith(
      '__DestroyLifetime',
      expect.any(Function),
    );

    const listElement = a1.__elements[0];
    expect(listElement.componentAtIndex).not.toBeNull();
    expect(listElement.enqueueComponent).not.toBeNull();
    expect(listElement.componentAtIndexes).not.toBeNull();

    root.removeChild(a);

    expect(lynx.getNative().removeEventListener).not.toHaveBeenCalled();
    lynx.getNative().dispatchEvent({ type: '__DestroyLifetime', data: {} });

    expect(listElement.componentAtIndex()).toBe(-1);
    expect(listElement.enqueueComponent()).toBeUndefined();
    expect(listElement.componentAtIndexes()).toBeUndefined();
  });
});

describe('destroy list after element transfer', () => {
  it('does not destroy a list after its elements are transferred', () => {
    const parentSnapshot = __SNAPSHOT__(<view>{HOLE}</view>);
    const childSnapshot = __SNAPSHOT__(<view>{HOLE}</view>);
    const listSnapshot = __SNAPSHOT__(<list>{HOLE}</list>);

    const parent = new SnapshotInstance(parentSnapshot, 101);
    const child = new SnapshotInstance(childSnapshot, 102);
    const list = new SnapshotInstance(listSnapshot, 103);
    parent.ensureElements();
    parent.insertBefore(child);
    child.insertBefore(list);

    const listElement = list.__elements[0];
    const listID = __GetElementUniqueID(listElement);

    const renderedOwner = parent.takeElements();
    const transferredChild = renderedOwner.childNodes[0];
    const transferredList = transferredChild.childNodes[0];

    expect(list.__elements).toBeUndefined();
    expect(transferredList.__elements[0]).toBe(listElement);
    expect(() => parent.removeChild(child)).not.toThrow();
    expect(gSignMap[listID]).toBeDefined();
    expect(gRecycleMap[listID]).toBeDefined();

    renderedOwner.removeChild(transferredChild);
    expect(gSignMap[listID]).toBeUndefined();
    expect(gRecycleMap[listID]).toBeUndefined();
  });
});

describe('nested list element ownership after outer row reuse', () => {
  function createRows() {
    const listSnapshot = __SNAPSHOT__(<list>{HOLE}</list>);
    const rowSnapshot = __SNAPSHOT__(<list-item item-key={HOLE} reuse-identifier='row'>{HOLE}</list-item>);
    const cellSnapshot = __SNAPSHOT__(
      <list-item item-key={HOLE}>
        <raw-text text={HOLE} />
      </list-item>,
    );
    const outer = new SnapshotInstance(listSnapshot);
    const rows = [0, 1].map((index) => {
      const row = new SnapshotInstance(rowSnapshot);
      row.setAttribute(0, { 'item-key': `row-${index}` });
      const inner = new SnapshotInstance(listSnapshot);
      const cell = new SnapshotInstance(cellSnapshot);
      cell.setAttribute(0, { 'item-key': `cell-${index}` });
      cell.setAttribute(1, `cell-${index}`);
      inner.insertBefore(cell);
      row.insertBefore(inner);
      outer.insertBefore(row);
      return { inner, cell };
    });
    outer.ensureElements();
    return { outerList: outer.__element_root, row0: rows[0], row1: rows[1] };
  }

  const show = (list, index) => elementTree.triggerComponentAtIndex(list, index);
  const recycle = (list, sign) => elementTree.triggerEnqueueComponent(list, sign);
  const text = (element) => __GetAttributeByName(element.children[0], 'text');

  it('redirects the old recycle-pool entry to the copy that keeps the old element', () => {
    const { outerList, row0, row1 } = createRows();
    const cell0Instance = row0.cell;
    const oldRowSign = show(outerList, 0);
    const oldInnerList = row0.inner.__element_root;
    const oldCellSign = show(oldInnerList, 0);
    const oldCellElement = cell0Instance.__element_root;
    expect(text(oldCellElement)).toBe('cell-0');

    recycle(outerList, oldRowSign);
    expect(show(outerList, 1)).toBe(oldRowSign);
    expect(row1.inner.__element_root).toBe(oldInnerList);
    recycle(oldInnerList, oldCellSign);
    const oldCellPool = gRecycleMap[__GetElementUniqueID(oldInnerList)].get(cell0Instance.type);
    expect(oldCellPool.get(oldCellSign)).toBe(cell0Instance);
    expect(cell0Instance.__element_root).toBe(oldCellElement);

    expect(show(outerList, 0)).not.toBe(oldRowSign);
    expect(row0.inner.__element_root).not.toBe(oldInnerList);
    const newCellSign = show(row0.inner.__element_root, 0);
    const newCellElement = cell0Instance.__element_root;
    expect(newCellSign).toBe(__GetElementUniqueID(newCellElement));
    expect(newCellSign).not.toBe(oldCellSign);
    expect(newCellElement).not.toBe(oldCellElement);
    expect(text(newCellElement)).toBe('cell-0');

    const recycledCellInstance = oldCellPool.get(oldCellSign);
    expect(
      recycledCellInstance === cell0Instance,
      'the old recycle-pool entry must stop pointing at the logical cell that now owns a new element',
    ).toBe(false);
    expect(recycledCellInstance.__element_root).toBe(oldCellElement);
    expect(cell0Instance.__element_root).toBe(newCellElement);

    expect(show(oldInnerList, 0)).toBe(oldCellSign);
    expect(row1.cell.__element_root).toBe(oldCellElement);
    expect(text(oldCellElement)).toBe('cell-1');
    expect(cell0Instance.__element_root).toBe(newCellElement);
    expect(text(newCellElement)).toBe('cell-0');
  });

  it('uses the redirected sign-map entry when the old cell is enqueued after element transfer', () => {
    const { outerList, row0, row1 } = createRows();
    const cell0Instance = row0.cell;
    const oldRowSign = show(outerList, 0);
    const oldInnerList = row0.inner.__element_root;
    const oldCellSign = show(oldInnerList, 0);
    const oldCellElement = cell0Instance.__element_root;
    const oldSignMap = gSignMap[__GetElementUniqueID(oldInnerList)];
    expect(oldSignMap.get(oldCellSign)).toBe(cell0Instance);

    recycle(outerList, oldRowSign);
    expect(show(outerList, 1)).toBe(oldRowSign);
    expect(row1.inner.__element_root).toBe(oldInnerList);
    expect(show(outerList, 0)).not.toBe(oldRowSign);
    const newCellSign = show(row0.inner.__element_root, 0);
    const newCellElement = cell0Instance.__element_root;
    expect(newCellSign).toBe(__GetElementUniqueID(newCellElement));
    expect(newCellSign).not.toBe(oldCellSign);

    const transferredCellInstance = oldSignMap.get(oldCellSign);
    expect(
      transferredCellInstance === cell0Instance,
      'a delayed enqueue must find the copy holding the old element in the old sign map',
    ).toBe(false);
    expect(transferredCellInstance.__element_root).toBe(oldCellElement);
    expect(cell0Instance.__element_root).toBe(newCellElement);

    recycle(oldInnerList, oldCellSign);
    const recycledInstances = [...gRecycleMap[__GetElementUniqueID(oldInnerList)].values()]
      .flatMap(pool => [...pool.values()]);
    expect(recycledInstances).toContain(transferredCellInstance);
    expect(recycledInstances).not.toContain(cell0Instance);
    expect(transferredCellInstance.__element_root).toBe(oldCellElement);
    expect(cell0Instance.__element_root).toBe(newCellElement);
    expect(text(newCellElement)).toBe('cell-0');
  });

  it('removes the old status when the inner item is enqueued after its deleted row is reused', () => {
    const listSnapshot = __SNAPSHOT__(<list>{HOLE}</list>);
    const rowSnapshot = __SNAPSHOT__(<list-item item-key={HOLE}>{HOLE}</list-item>);
    const cellSnapshot = __SNAPSHOT__(
      <list-item item-key={HOLE} reuse-identifier='card'>
        <text>{HOLE}</text>
        {HOLE}
      </list-item>,
    );
    const claimSnapshot = __SNAPSHOT__(<text>Claim</text>);
    const outer = new SnapshotInstance(listSnapshot);
    function insertRow(version) {
      const row = new SnapshotInstance(rowSnapshot);
      row.setAttribute(0, { 'item-key': `row-${version}` });
      const inner = new SnapshotInstance(listSnapshot);
      const cells = [0, 1].map(index => {
        const cell = new SnapshotInstance(cellSnapshot);
        cell.setAttribute(0, { 'item-key': `card-${version}-${index}`, 'reuse-identifier': 'card' });
        // The amount changes in $0. Slot $1 becomes empty, so reuse must remove the old claim text.
        cell.insertBefore(cell.ownerDocument.createTextNode((version === 0 ? 108 : 1888) + index));
        if (version === 0) {
          const claim = new SnapshotInstance(claimSnapshot);
          claim.__slotIndex = 1;
          cell.insertBefore(claim);
        }
        inner.insertBefore(cell);
        return cell;
      });
      row.insertBefore(inner);
      outer.insertBefore(row);
      return { row, inner, cells };
    }

    const old = insertRow(0);
    const host = new SnapshotInstance('wrapper');
    host.insertBefore(outer);
    host.ensureElements();
    const outerList = outer.__element_root;
    const rowSign = show(outerList, 0);
    const innerList = old.inner.__element_root;
    const innerID = __GetElementUniqueID(innerList);
    const cellSign = show(innerList, 0);
    const [amountNode, claimNode] = old.cells[0].childNodes;
    const [amount, status] = old.cells[0].__element_root.children;
    expect(status.children.map(text)).toEqual(['Claim']);

    outer.removeChild(old.row);
    __pendingListUpdates.flush();
    recycle(outerList, rowSign);
    const next = insertRow(1);
    __pendingListUpdates.flush();
    expect(show(outerList, 0)).toBe(rowSign);
    expect(next.inner.__element_root).toBe(innerList);

    // Detach both cards from the old list and from each other.
    expect(old.cells[0].parentNode).toBeNull();
    expect(old.cells[0].nextSibling).toBeNull();
    expect(old.cells[1].parentNode).toBeNull();
    expect(old.cells[1].__previousSibling).toBeNull();

    expect(amountNode.nextSibling === claimNode, 'hydration must still reach $1 from $0').toBe(true);
    expect(
      [amountNode, claimNode].every(node => node.parentNode === null),
      'both slots must release the old card',
    ).toBe(true);
    expect(claimNode.__previousSibling === null, 'the status must release its previous sibling').toBe(true);

    recycle(innerList, cellSign);
    expect(show(innerList, 0)).toBe(cellSign);
    expect(text(amount)).toBe(1888);
    expect(status.children).toHaveLength(0);

    // When the outer list is destroyed, the new owner of the inner list must clear both maps.
    host.removeChild(outer);
    expect(gSignMap[innerID]).toBeUndefined();
    expect(gRecycleMap[innerID]).toBeUndefined();
  });
});

describe('list worklet ref lifecycle', () => {
  it('unrefs worklet refs when a list child is logically removed', () => {
    const listSnapshot = __SNAPSHOT__(<list>{HOLE}</list>);
    const itemSnapshot = __SNAPSHOT__(<list-item />);
    const list = new SnapshotInstance(listSnapshot);
    const item = new SnapshotInstance(itemSnapshot);
    const replacement = new SnapshotInstance(itemSnapshot);
    const workletRef = { _wvid: 1 };
    const updateWorkletRef = vi.fn();
    const previousWorkletImpl = globalThis.lynxWorkletImpl;

    globalThis.lynxWorkletImpl = {
      ...previousWorkletImpl,
      _refImpl: {
        ...previousWorkletImpl?._refImpl,
        updateWorkletRef,
      },
    };

    try {
      item.__worklet_ref_set = new Set([workletRef]);
      __pendingListUpdates.runWithoutUpdates(() => {
        list.insertBefore(item);
        list.removeChild(item);
      });

      expect(updateWorkletRef).toHaveBeenCalledTimes(1);
      expect(updateWorkletRef).toHaveBeenCalledWith(workletRef, null);

      // A recycled native element may still be hydrated later.
      hydrate(item, replacement);
      expect(updateWorkletRef).toHaveBeenCalledTimes(1);
    } finally {
      globalThis.lynxWorkletImpl = previousWorkletImpl;
    }
  });
});
