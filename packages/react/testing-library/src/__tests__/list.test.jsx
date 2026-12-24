// Copyright 2025 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { act } from 'preact/test-utils';
import { describe, expect, vi } from 'vitest';

import { Component, useState } from '@lynx-js/react';

import { render } from '..';
import { __pendingListUpdates } from '../../../runtime/lib/snapshot/list/pendingListUpdates.js';

describe('list', () => {
  it('basic', async () => {
    expect(__pendingListUpdates.values).toMatchInlineSnapshot(`{}`);
    const Comp = () => {
      const [list, setList] = useState([0, 1, 2]);
      return (
        <list>
          {list.map((item) => (
            <list-item key={item} item-key={item}>
              <text>{item}</text>
            </list-item>
          ))}
        </list>
      );
    };

    const { container } = render(<Comp />);
    expect(__pendingListUpdates.values).toMatchInlineSnapshot(`{}`);
    expect(container).toMatchInlineSnapshot(`
      <page>
        <list
          update-list-info="[{"insertAction":[{"position":0,"type":"__snapshot_d0c07_test_2","item-key":0},{"position":1,"type":"__snapshot_d0c07_test_2","item-key":1},{"position":2,"type":"__snapshot_d0c07_test_2","item-key":2}],"removeAction":[],"updateAction":[]}]"
        />
      </page>
    `);
    const list = container.firstChild;
    expect(list.props).toMatchInlineSnapshot(`undefined`);
    const uid0 = elementTree.enterListItemAtIndex(list, 0);
    expect(__pendingListUpdates.values).toMatchInlineSnapshot(`{}`);
    expect(container).toMatchInlineSnapshot(`
      <page>
        <list
          update-list-info="[{"insertAction":[{"position":0,"type":"__snapshot_d0c07_test_2","item-key":0},{"position":1,"type":"__snapshot_d0c07_test_2","item-key":1},{"position":2,"type":"__snapshot_d0c07_test_2","item-key":2}],"removeAction":[],"updateAction":[]}]"
        >
          <list-item
            item-key="0"
          >
            <text>
              0
            </text>
          </list-item>
        </list>
      </page>
    `);
    const uid1 = elementTree.enterListItemAtIndex(list, 1);
    expect(__pendingListUpdates.values).toMatchInlineSnapshot(`{}`);
    expect(container).toMatchInlineSnapshot(`
      <page>
        <list
          update-list-info="[{"insertAction":[{"position":0,"type":"__snapshot_d0c07_test_2","item-key":0},{"position":1,"type":"__snapshot_d0c07_test_2","item-key":1},{"position":2,"type":"__snapshot_d0c07_test_2","item-key":2}],"removeAction":[],"updateAction":[]}]"
        >
          <list-item
            item-key="0"
          >
            <text>
              0
            </text>
          </list-item>
          <list-item
            item-key="1"
          >
            <text>
              1
            </text>
          </list-item>
        </list>
      </page>
    `);
    expect(uid0).toMatchInlineSnapshot(`2`);
    expect(uid1).toMatchInlineSnapshot(`5`);
    elementTree.leaveListItem(list, uid0);
    expect(__pendingListUpdates.values).toMatchInlineSnapshot(`{}`);
    expect(container).toMatchInlineSnapshot(`
      <page>
        <list
          update-list-info="[{"insertAction":[{"position":0,"type":"__snapshot_d0c07_test_2","item-key":0},{"position":1,"type":"__snapshot_d0c07_test_2","item-key":1},{"position":2,"type":"__snapshot_d0c07_test_2","item-key":2}],"removeAction":[],"updateAction":[]}]"
        >
          <list-item
            item-key="0"
          >
            <text>
              0
            </text>
          </list-item>
          <list-item
            item-key="1"
          >
            <text>
              1
            </text>
          </list-item>
        </list>
      </page>
    `);
    const uid2 = elementTree.enterListItemAtIndex(list, 2);
    expect(__pendingListUpdates.values).toMatchInlineSnapshot(
      `{}`,
    );
    expect(container).toMatchInlineSnapshot(`
      <page>
        <list
          update-list-info="[{"insertAction":[{"position":0,"type":"__snapshot_d0c07_test_2","item-key":0},{"position":1,"type":"__snapshot_d0c07_test_2","item-key":1},{"position":2,"type":"__snapshot_d0c07_test_2","item-key":2}],"removeAction":[],"updateAction":[]}]"
        >
          <list-item
            item-key="2"
          >
            <text>
              2
            </text>
          </list-item>
          <list-item
            item-key="1"
          >
            <text>
              1
            </text>
          </list-item>
        </list>
      </page>
    `);
    expect(uid2).toMatchInlineSnapshot(`2`);
    expect(uid0).toBe(uid2);
  });
  it('should reuse removed list item', async () => {
    let setListVal;
    let initListVal = Array(6)
      .fill(0)
      .map((v, i) => i);

    const A = () => {
      return <text>hello</text>;
    };
    const Comp = () => {
      const [listVal, _setListVal] = useState(initListVal);
      setListVal = _setListVal;
      const showMask = true;

      return (
        <view
          style={{
            width: '100vw',
            height: '100vh',
          }}
        >
          {
            <list
              style={{
                width: '100%',
                height: '100%',
              }}
            >
              {listVal.map((v) => {
                return (
                  <list-item item-key={`${v}`} key={v} full-span>
                    <view>
                      {showMask ? <text>{v}</text> : null}
                      {showMask ? <text>{v}</text> : null}
                    </view>
                    {/* This will generate `__DynamicPartSlot` part for testing the hydration behavior of slot is as expected */}
                    <view>
                      <A />
                    </view>
                  </list-item>
                );
              })}
            </list>
          }
        </view>
      );
    };

    const { container } = render(<Comp />);
    expect(container).toMatchInlineSnapshot(`
      <page>
        <view
          style="width:100vw;height:100vh"
        >
          <list
            style="width:100%;height:100%"
            update-list-info="[{"insertAction":[{"position":0,"type":"__snapshot_d0c07_test_6","item-key":"0","full-span":true},{"position":1,"type":"__snapshot_d0c07_test_6","item-key":"1","full-span":true},{"position":2,"type":"__snapshot_d0c07_test_6","item-key":"2","full-span":true},{"position":3,"type":"__snapshot_d0c07_test_6","item-key":"3","full-span":true},{"position":4,"type":"__snapshot_d0c07_test_6","item-key":"4","full-span":true},{"position":5,"type":"__snapshot_d0c07_test_6","item-key":"5","full-span":true}],"removeAction":[],"updateAction":[]}]"
          />
        </view>
      </page>
    `);
    const list = container.firstChild.firstChild;

    const uid0 = elementTree.enterListItemAtIndex(list, 0);
    const uid1 = elementTree.enterListItemAtIndex(list, 1);
    const uid2 = elementTree.enterListItemAtIndex(list, 2);
    const uid3 = elementTree.enterListItemAtIndex(list, 3);

    const listItem3 = list.children[3];
    expect(listItem3).toMatchInlineSnapshot(`
      <list-item
        full-span="true"
        item-key="3"
      >
        <view>
          <text>
            3
          </text>
          <text>
            3
          </text>
        </view>
        <view>
          <text>
            hello
          </text>
        </view>
      </list-item>
    `);

    elementTree.leaveListItem(list, uid0);
    const uid4 = elementTree.enterListItemAtIndex(list, 4);
    expect(uid4).toBe(uid0);

    elementTree.leaveListItem(list, uid1);
    const uid5 = elementTree.enterListItemAtIndex(list, 5);
    expect(uid5).toBe(uid1);

    // Remove the element 3
    act(() => {
      setListVal(initListVal.filter((x) => x !== 3));
    });

    const __CreateElement = vi.spyOn(lynxTestingEnv.mainThread.globalThis, '__CreateElement');
    const __SetAttribute = vi.spyOn(lynxTestingEnv.mainThread.globalThis, '__SetAttribute');
    const __FlushElementTree = vi.spyOn(lynxTestingEnv.mainThread.globalThis, '__FlushElementTree');

    // Remove action is generated
    expect(JSON.parse(list.getAttribute('update-list-info'))[1].removeAction)
      .toMatchInlineSnapshot(`
      [
        3,
      ]
    `);
    // Reuse the element 3
    elementTree.leaveListItem(list, uid3);
    elementTree.enterListItemAtIndex(list, 1);

    expect(__CreateElement).toHaveBeenCalledTimes(0);
    expect(__SetAttribute).toHaveBeenCalledTimes(4);
    // The original FiberElement of element 3 is reused for
    // element 1 now
    expect(__SetAttribute.mock.calls[0][0]).toBe(listItem3);
    expect(__SetAttribute.mock.calls[0][0].$$uiSign).toBe(uid3);
    expect(listItem3).toMatchInlineSnapshot(`
      <list-item
        full-span="true"
        item-key="1"
      >
        <view>
          <text>
            1
          </text>
          <text>
            1
          </text>
        </view>
        <view>
          <text>
            hello
          </text>
        </view>
      </list-item>
    `);

    expect(__SetAttribute.mock.calls).toMatchInlineSnapshot(`
      [
        [
          <list-item
            full-span="true"
            item-key="1"
          >
            <view>
              <text>
                1
              </text>
              <text>
                1
              </text>
            </view>
            <view>
              <text>
                hello
              </text>
            </view>
          </list-item>,
          "item-key",
          "1",
        ],
        [
          <list-item
            full-span="true"
            item-key="1"
          >
            <view>
              <text>
                1
              </text>
              <text>
                1
              </text>
            </view>
            <view>
              <text>
                hello
              </text>
            </view>
          </list-item>,
          "full-span",
          true,
        ],
        [
          1,
          "text",
          1,
        ],
        [
          1,
          "text",
          1,
        ],
      ]
    `);
    expect(__FlushElementTree).toHaveBeenCalledTimes(1);
    const [[flushedElement, flushInfo]] = __FlushElementTree.mock.calls;
    expect(flushedElement).toMatchInlineSnapshot(`
      <list-item
        full-span="true"
        item-key="1"
      >
        <view>
          <text>
            1
          </text>
          <text>
            1
          </text>
        </view>
        <view>
          <text>
            hello
          </text>
        </view>
      </list-item>
    `);
    expect(flushInfo).toMatchObject({
      listID: 2,
      operationID: undefined,
      triggerLayout: true,
    });
    expect(flushInfo.elementID).toBeTypeOf('number');

    expect(list).toMatchInlineSnapshot(`
      <list
        style="width:100%;height:100%"
        update-list-info="[{"insertAction":[{"position":0,"type":"__snapshot_d0c07_test_6","item-key":"0","full-span":true},{"position":1,"type":"__snapshot_d0c07_test_6","item-key":"1","full-span":true},{"position":2,"type":"__snapshot_d0c07_test_6","item-key":"2","full-span":true},{"position":3,"type":"__snapshot_d0c07_test_6","item-key":"3","full-span":true},{"position":4,"type":"__snapshot_d0c07_test_6","item-key":"4","full-span":true},{"position":5,"type":"__snapshot_d0c07_test_6","item-key":"5","full-span":true}],"removeAction":[],"updateAction":[]},{"insertAction":[],"removeAction":[3],"updateAction":[]}]"
      >
        <list-item
          full-span="true"
          item-key="4"
        >
          <view>
            <text>
              4
            </text>
            <text>
              4
            </text>
          </view>
          <view>
            <text>
              hello
            </text>
          </view>
        </list-item>
        <list-item
          full-span="true"
          item-key="5"
        >
          <view>
            <text>
              5
            </text>
            <text>
              5
            </text>
          </view>
          <view>
            <text>
              hello
            </text>
          </view>
        </list-item>
        <list-item
          full-span="true"
          item-key="2"
        >
          <view>
            <text>
              2
            </text>
            <text>
              2
            </text>
          </view>
          <view>
            <text>
              hello
            </text>
          </view>
        </list-item>
        <list-item
          full-span="true"
          item-key="1"
        >
          <view>
            <text>
              1
            </text>
            <text>
              1
            </text>
          </view>
          <view>
            <text>
              hello
            </text>
          </view>
        </list-item>
      </list>
    `);

    expect(list).toMatchInlineSnapshot(`
      <list
        style="width:100%;height:100%"
        update-list-info="[{"insertAction":[{"position":0,"type":"__snapshot_d0c07_test_6","item-key":"0","full-span":true},{"position":1,"type":"__snapshot_d0c07_test_6","item-key":"1","full-span":true},{"position":2,"type":"__snapshot_d0c07_test_6","item-key":"2","full-span":true},{"position":3,"type":"__snapshot_d0c07_test_6","item-key":"3","full-span":true},{"position":4,"type":"__snapshot_d0c07_test_6","item-key":"4","full-span":true},{"position":5,"type":"__snapshot_d0c07_test_6","item-key":"5","full-span":true}],"removeAction":[],"updateAction":[]},{"insertAction":[],"removeAction":[3],"updateAction":[]}]"
      >
        <list-item
          full-span="true"
          item-key="4"
        >
          <view>
            <text>
              4
            </text>
            <text>
              4
            </text>
          </view>
          <view>
            <text>
              hello
            </text>
          </view>
        </list-item>
        <list-item
          full-span="true"
          item-key="5"
        >
          <view>
            <text>
              5
            </text>
            <text>
              5
            </text>
          </view>
          <view>
            <text>
              hello
            </text>
          </view>
        </list-item>
        <list-item
          full-span="true"
          item-key="2"
        >
          <view>
            <text>
              2
            </text>
            <text>
              2
            </text>
          </view>
          <view>
            <text>
              hello
            </text>
          </view>
        </list-item>
        <list-item
          full-span="true"
          item-key="1"
        >
          <view>
            <text>
              1
            </text>
            <text>
              1
            </text>
          </view>
          <view>
            <text>
              hello
            </text>
          </view>
        </list-item>
      </list>
    `);
  });

  it('should recursively destroy list', async () => {
    let setHide;
    const Comp = () => {
      const [hide, _setHide] = useState(false);
      setHide = _setHide;

      if (hide) return null;

      return (
        <view
          style={{
            width: '100vw',
            height: '100vh',
          }}
        >
          {
            <list
              style={{
                width: '100%',
                height: '100%',
              }}
            >
              {Array(6)
                .fill(0)
                .map((v, i) => i).map((v) => {
                  return (
                    <list-item item-key={`${v}`} key={v} full-span>
                      <view>
                        {'Hello'}
                      </view>
                    </list-item>
                  );
                })}
            </list>
          }
        </view>
      );
    };

    const { container } = render(<Comp />);

    const list = container.firstChild.firstChild;
    const uid0 = elementTree.enterListItemAtIndex(list, 0);

    // Hide all
    act(() => {
      setHide(true);
    });
  });
});

describe('list - deferred <list-item/> should render as normal', () => {
  it('basic', async () => {
    function App() {
      return (
        <list
          custom-list-name='list-container'
          style='height: 700rpx; width: 700rpx; background-color: #f0f0f0;'
        >
          <list-item item-key='x' defer>
            <view style='height: 50rpx; width: 600rpx; background-color: red;' />
          </list-item>

          {Array.from({ length: 3 }).map((_, index) => (
            <list-item item-key={`${index}`} key={index} defer>
              <view style='height: 50rpx; width: 600rpx; background-color: #fff; border-bottom: 1px solid #ccc;'>
                <text style='padding: 10rpx;'>Item {index + 1}</text>
              </view>
            </list-item>
          ))}
        </list>
      );
    }

    const { container } = render(<App />);
    expect(container).toMatchInlineSnapshot(`
      <page>
        <list
          custom-list-name="list-container"
          style="height: 700rpx; width: 700rpx; background-color: #f0f0f0;"
          update-list-info="[{"insertAction":[{"position":0,"type":"__snapshot_d0c07_test_13","item-key":"x"},{"position":1,"type":"__snapshot_d0c07_test_15","item-key":"0"},{"position":2,"type":"__snapshot_d0c07_test_15","item-key":"1"},{"position":3,"type":"__snapshot_d0c07_test_15","item-key":"2"}],"removeAction":[],"updateAction":[]}]"
        />
      </page>
    `);

    const list = container.firstChild;

    const p = [
      elementTree.enterListItemAtIndex(list, 0),
      elementTree.enterListItemAtIndex(list, 1),
      elementTree.enterListItemAtIndex(list, 2),
      elementTree.enterListItemAtIndex(list, 3),
    ];

    expect(p[0].then).toBeTypeOf('function');
    expect(p[1].then).toBeTypeOf('function');
    expect(p[2].then).toBeTypeOf('function');
    expect(p[3].then).toBeTypeOf('function');

    expect(container).toMatchInlineSnapshot(`
      <page>
        <list
          custom-list-name="list-container"
          style="height: 700rpx; width: 700rpx; background-color: #f0f0f0;"
          update-list-info="[{"insertAction":[{"position":0,"type":"__snapshot_d0c07_test_13","item-key":"x"},{"position":1,"type":"__snapshot_d0c07_test_15","item-key":"0"},{"position":2,"type":"__snapshot_d0c07_test_15","item-key":"1"},{"position":3,"type":"__snapshot_d0c07_test_15","item-key":"2"}],"removeAction":[],"updateAction":[]}]"
        />
      </page>
    `);

    await Promise.all(p);

    expect(container).toMatchInlineSnapshot(`
      <page>
        <list
          custom-list-name="list-container"
          style="height: 700rpx; width: 700rpx; background-color: #f0f0f0;"
          update-list-info="[{"insertAction":[{"position":0,"type":"__snapshot_d0c07_test_13","item-key":"x"},{"position":1,"type":"__snapshot_d0c07_test_15","item-key":"0"},{"position":2,"type":"__snapshot_d0c07_test_15","item-key":"1"},{"position":3,"type":"__snapshot_d0c07_test_15","item-key":"2"}],"removeAction":[],"updateAction":[]}]"
        >
          <list-item
            item-key="x"
          >
            <view
              style="height: 50rpx; width: 600rpx; background-color: red;"
            />
          </list-item>
          <list-item
            item-key="0"
          >
            <view
              style="height: 50rpx; width: 600rpx; background-color: #fff; border-bottom: 1px solid #ccc;"
            >
              <text
                style="padding: 10rpx;"
              >
                Item 
                <wrapper>
                  1
                </wrapper>
              </text>
            </view>
          </list-item>
          <list-item
            item-key="1"
          >
            <view
              style="height: 50rpx; width: 600rpx; background-color: #fff; border-bottom: 1px solid #ccc;"
            >
              <text
                style="padding: 10rpx;"
              >
                Item 
                <wrapper>
                  2
                </wrapper>
              </text>
            </view>
          </list-item>
          <list-item
            item-key="2"
          >
            <view
              style="height: 50rpx; width: 600rpx; background-color: #fff; border-bottom: 1px solid #ccc;"
            >
              <text
                style="padding: 10rpx;"
              >
                Item 
                <wrapper>
                  3
                </wrapper>
              </text>
            </view>
          </list-item>
        </list>
      </page>
    `);
  });

  it('switch from defer={false} to defer={true} and backwards', async () => {
    let _setDefers;

    class C extends Component {
      componentWillUnmount() {
        this.props.onUnmount?.();
      }

      render() {
        this.props.onRender?.();
        return null;
      }
    }

    const unmounts = [vi.fn(), vi.fn(), vi.fn()];
    const renders = [vi.fn(), vi.fn(), vi.fn()];

    function App() {
      const [defers, setDefers] = useState([true, true, false]);
      _setDefers = setDefers;

      return (
        <list
          custom-list-name='list-container'
          style='height: 700rpx; width: 700rpx; background-color: #f0f0f0;'
        >
          <list-item item-key='x' defer>
            <view style='height: 50rpx; width: 600rpx; background-color: red;' />
          </list-item>

          {Array.from({ length: 3 }).map((_, index) => (
            <list-item item-key={`${index}`} key={index} defer={defers[index]}>
              <view style='height: 50rpx; width: 600rpx; background-color: #fff; border-bottom: 1px solid #ccc;'>
                <text style='padding: 10rpx;'>Item {index + 1}</text>
                <C onUnmount={unmounts[index]} onRender={renders[index]} />
              </view>
            </list-item>
          ))}
        </list>
      );
    }

    const { container } = render(<App />);

    expect(container).toMatchInlineSnapshot(`
      <page>
        <list
          custom-list-name="list-container"
          style="height: 700rpx; width: 700rpx; background-color: #f0f0f0;"
          update-list-info="[{"insertAction":[{"position":0,"type":"__snapshot_d0c07_test_18","item-key":"x"},{"position":1,"type":"__snapshot_d0c07_test_20","item-key":"0"},{"position":2,"type":"__snapshot_d0c07_test_20","item-key":"1"},{"position":3,"type":"__snapshot_d0c07_test_20","item-key":"2"}],"removeAction":[],"updateAction":[]}]"
        />
      </page>
    `);

    expect(renders[2]).toHaveBeenCalledTimes(1);

    act(() => {
      _setDefers([true, true, true]);
    });

    expect(renders[0]).toHaveBeenCalledTimes(0);
    expect(renders[2]).toHaveBeenCalledTimes(2);
    expect(unmounts[2]).toHaveBeenCalledTimes(0); // should not unmount, because it will be a pure waste

    act(() => {
      _setDefers([false, true, true]);
    });

    expect(renders[0]).toHaveBeenCalledTimes(1); // change from defer={true} to defer={false} should render the component
  });

  it('should unmount when reused', async () => {
    class U extends Component {
      componentWillUnmount() {
        this.props.onUnmount?.();
      }
      render() {
        return null;
      }
    }

    const unmounts = [vi.fn(), vi.fn(), vi.fn()];

    function App() {
      return (
        <list
          custom-list-name='list-container'
          style='height: 700rpx; width: 700rpx; background-color: #f0f0f0;'
        >
          {Array.from({ length: 3 }).map((_, index) => (
            <list-item item-key={`${index}`} key={index} defer={{ unmountRecycled: true }}>
              <view style='height: 50rpx; width: 600rpx; background-color: #fff; border-bottom: 1px solid #ccc;'>
                <text style='padding: 10rpx;'>Item {index + 1}</text>
              </view>
              <U onUnmount={unmounts[index]} />
            </list-item>
          ))}
        </list>
      );
    }

    const { container } = render(<App />);
    expect(container).toMatchInlineSnapshot(`
      <page>
        <list
          custom-list-name="list-container"
          style="height: 700rpx; width: 700rpx; background-color: #f0f0f0;"
          update-list-info="[{"insertAction":[{"position":0,"type":"__snapshot_d0c07_test_23","item-key":"0"},{"position":1,"type":"__snapshot_d0c07_test_23","item-key":"1"},{"position":2,"type":"__snapshot_d0c07_test_23","item-key":"2"}],"removeAction":[],"updateAction":[]}]"
        />
      </page>
    `);

    const list = container.firstChild;

    const p = [
      elementTree.enterListItemAtIndex(list, 0),
      elementTree.enterListItemAtIndex(list, 1),
    ];

    expect(p[0].then).toBeTypeOf('function');
    expect(p[1].then).toBeTypeOf('function');

    expect(container).toMatchInlineSnapshot(`
      <page>
        <list
          custom-list-name="list-container"
          style="height: 700rpx; width: 700rpx; background-color: #f0f0f0;"
          update-list-info="[{"insertAction":[{"position":0,"type":"__snapshot_d0c07_test_23","item-key":"0"},{"position":1,"type":"__snapshot_d0c07_test_23","item-key":"1"},{"position":2,"type":"__snapshot_d0c07_test_23","item-key":"2"}],"removeAction":[],"updateAction":[]}]"
        />
      </page>
    `);

    await Promise.all(p);

    elementTree.leaveListItem(list, await p[0]);
    p[2] = elementTree.enterListItemAtIndex(list, 2);

    await Promise.all(p);

    expect(unmounts[0]).toHaveBeenCalledTimes(1);

    expect(container).toMatchInlineSnapshot(`
      <page>
        <list
          custom-list-name="list-container"
          style="height: 700rpx; width: 700rpx; background-color: #f0f0f0;"
          update-list-info="[{"insertAction":[{"position":0,"type":"__snapshot_d0c07_test_23","item-key":"0"},{"position":1,"type":"__snapshot_d0c07_test_23","item-key":"1"},{"position":2,"type":"__snapshot_d0c07_test_23","item-key":"2"}],"removeAction":[],"updateAction":[]}]"
        >
          <list-item
            item-key="2"
          >
            <view
              style="height: 50rpx; width: 600rpx; background-color: #fff; border-bottom: 1px solid #ccc;"
            >
              <text
                style="padding: 10rpx;"
              >
                Item 
                <wrapper>
                  3
                </wrapper>
              </text>
            </view>
          </list-item>
          <list-item
            item-key="1"
          >
            <view
              style="height: 50rpx; width: 600rpx; background-color: #fff; border-bottom: 1px solid #ccc;"
            >
              <text
                style="padding: 10rpx;"
              >
                Item 
                <wrapper>
                  2
                </wrapper>
              </text>
            </view>
          </list-item>
        </list>
      </page>
    `);
  });

  it('spread props inside list-item should not trigger redundant snapshot patch', () => {
    vi.spyOn(lynxTestingEnv.backgroundThread.lynxCoreInject.tt, 'OnLifecycleEvent');
    const onLifecycleEventCalls = lynxTestingEnv.backgroundThread.lynxCoreInject.tt.OnLifecycleEvent.mock.calls;
    vi.spyOn(lynx.getNativeApp(), 'callLepusMethod');
    const callLepusMethodCalls = lynx.getNativeApp().callLepusMethod.mock.calls;

    const useThemeColor = () => 'red';
    const ThemedView = (props) => {
      const { style, ...otherProps } = props;
      const { children, ...restProps } = otherProps;
      const backgroundColor = useThemeColor();

      return (
        <view style={{ backgroundColor, ...style }} {...restProps}>
          {children}
        </view>
      );
    };

    const Comp = () => {
      const [list, setList] = useState([0, 1, 2]);
      return (
        <list>
          {list.map((item) => (
            <list-item key={item} item-key={item}>
              <ThemedView style={{ margin: '12px' }}>
                <text>{item}</text>
              </ThemedView>
            </list-item>
          ))}
        </list>
      );
    };

    render(<Comp />, {
      enableMainThread: true,
      enableBackgroundThread: true,
    });

    expect(onLifecycleEventCalls).toMatchInlineSnapshot(`
      [
        [
          [
            "rLynxFirstScreen",
            {
              "firstScreenEventIdSwap": {},
              "root": "{"id":-1,"type":"root","children":[{"id":-2,"type":"__snapshot_d0c07_test_26","children":[{"id":-3,"type":"__snapshot_d0c07_test_27","values":[{"item-key":0}],"children":[{"id":-4,"type":"__snapshot_d0c07_test_25","values":[{"style":{"backgroundColor":"red","margin":"12px"}}],"children":[{"id":-5,"type":"__snapshot_d0c07_test_28","children":[{"id":-6,"type":null,"values":[0]}]}]}],"__listItemPlatformInfo":{"item-key":0}},{"id":-7,"type":"__snapshot_d0c07_test_27","values":[{"item-key":1}],"children":[{"id":-8,"type":"__snapshot_d0c07_test_25","values":[{"style":{"backgroundColor":"red","margin":"12px"}}],"children":[{"id":-9,"type":"__snapshot_d0c07_test_28","children":[{"id":-10,"type":null,"values":[1]}]}]}],"__listItemPlatformInfo":{"item-key":1}},{"id":-11,"type":"__snapshot_d0c07_test_27","values":[{"item-key":2}],"children":[{"id":-12,"type":"__snapshot_d0c07_test_25","values":[{"style":{"backgroundColor":"red","margin":"12px"}}],"children":[{"id":-13,"type":"__snapshot_d0c07_test_28","children":[{"id":-14,"type":null,"values":[2]}]}]}],"__listItemPlatformInfo":{"item-key":2}}]}]}",
            },
          ],
        ],
      ]
    `);
    expect(onLifecycleEventCalls[0][0][0]).toBe('rLynxFirstScreen');
    expect(onLifecycleEventCalls[0][0][1]['root'].includes('__spread')).toBe(false);

    expect(callLepusMethodCalls).toMatchInlineSnapshot(`
      [
        [
          "rLynxChange",
          {
            "data": "{"patchList":[{"snapshotPatch":[],"id":2}]}",
            "patchOptions": {
              "isHydration": true,
              "pipelineOptions": {
                "dsl": "reactLynx",
                "needTimestamps": true,
                "pipelineID": "pipelineID",
                "pipelineOrigin": "reactLynxHydrate",
                "stage": "hydrate",
              },
              "reloadVersion": 0,
            },
          },
          [Function],
        ],
      ]
    `);
    expect(callLepusMethodCalls[0][0]).toBe('rLynxChange');
    expect(JSON.parse(callLepusMethodCalls[0][1]['data']).patchList[0].snapshotPatch.length).toBe(0);
  });
});

test('should replace a keyed list in a dynamic slot without corrupting the slot index', async () => {
  // https://github.com/lynx-family/lynx-stack/issues/2273
  let setListKey;
  const Comp = () => {
    const [listKey, _setListKey] = useState('before');
    setListKey = _setListKey;

    return (
      <view>
        <text>header</text>
        <list key={listKey} custom-list-name='list-container'>
          <list-item item-key='bottom' estimated-height-px={20}>
            <text>{listKey}</text>
          </list-item>
        </list>
        <text>footer</text>
      </view>
    );
  };

  const { container } = render(<Comp />);
  const initialList = container.querySelector('list');

  expect(initialList).not.toBeNull();
  expect(() => {
    act(() => {
      setListKey('after');
    });
  }).not.toThrow();

  const nextList = container.querySelector('list');
  expect(nextList).not.toBe(initialList);

  const uid = elementTree.enterListItemAtIndex(nextList, 0);
  await uid;

  expect(container.querySelectorAll('view > wrapper > list')).toHaveLength(1);
  expect(nextList.getAttribute('custom-list-name')).toBe('list-container');
  expect(nextList.querySelector('list-item').getAttribute('item-key')).toBe('bottom');
  expect(nextList.querySelector('list-item').getAttribute('estimated-height-px')).toBe('20');
  expect(container.textContent).toBe('headerafterfooter');
});

test('should not update a shown nested list-item when reusing an outer list-item', () => {
  const Comp = () => (
    <list>
      {[0, 1].map((row) => (
        <list-item key={row} item-key={`row-${row}`} reuse-identifier='row'>
          <list>
            <list-item item-key={`cell-${row}`}>
              <text>{`cell-${row}`}</text>
            </list-item>
          </list>
        </list-item>
      ))}
    </list>
  );

  const show = (list, index) => elementTree.enterListItemAtIndex(list, index);
  const recycle = (list, sign) => elementTree.leaveListItem(list, sign);
  const element = (sign) => elementTree.__GetElementByUniqueId(sign);
  const text = (sign) => element(sign).textContent;
  const itemKey = (sign) => element(sign).getAttribute('item-key');
  const innerListOf = (rowSign) => element(rowSign).querySelector('list');

  const { container } = render(<Comp />);
  const outerList = container.firstChild;

  // row-0: firstRow > firstInnerList > firstCell
  const firstRow = show(outerList, 0);
  const firstInnerList = innerListOf(firstRow);
  const firstCell = show(firstInnerList, 0);
  expect(itemKey(firstRow)).toBe('row-0');
  expect(text(firstCell)).toBe('cell-0');

  // row-1 reuses firstRow and firstInnerList; firstCell goes to the pool of firstInnerList
  recycle(outerList, firstRow);
  expect(show(outerList, 1)).toBe(firstRow);
  expect(itemKey(firstRow)).toBe('row-1');
  expect(innerListOf(firstRow)).toBe(firstInnerList);
  recycle(firstInnerList, firstCell);

  // row-0 comes back on a new row with a new nested list
  const secondRow = show(outerList, 0);
  expect(secondRow).not.toBe(firstRow);
  expect(itemKey(secondRow)).toBe('row-0');
  const secondCell = show(innerListOf(secondRow), 0);
  expect(text(secondCell)).toBe('cell-0');

  // row-1 reuses firstCell for cell-1
  expect(show(firstInnerList, 0)).toBe(firstCell);
  expect(text(firstCell)).toBe('cell-1');
  expect(text(secondCell)).toBe('cell-0');
});

test('replaces the status of a recycled inner card after removing and reinserting its outer row', () => {
  function Rewards({ version }) {
    const claimable = version === 0;
    const rowKey = `row-${version}`;
    return (
      <list>
        {version !== null && (
          <list-item key={rowKey} item-key={rowKey} reuse-identifier='reward-row'>
            <list>
              {[0, 1].map(index => {
                const itemKey = `reward-${version}-${index}`;
                return (
                  <list-item key={itemKey} item-key={itemKey} reuse-identifier='reward-card'>
                    <view key={claimable ? 'claim' : 'locked'}>
                      <text>{(claimable ? 108 : 1888) + index}</text>
                      {claimable ? <text>Claim</text> : <text>Locked</text>}
                    </view>
                  </list-item>
                );
              })}
            </list>
          </list-item>
        )}
      </list>
    );
  }

  const { container, rerender } = render(<Rewards version={0} />, { enableMainThread: true });
  const outer = container.firstChild;
  const rowSign = elementTree.enterListItemAtIndex(outer, 0);
  const inner = outer.querySelector('list');

  // Scroll from 108 to 109 and back, leaving only 109 in the inner list's recycle pool.
  const firstSign = elementTree.enterListItemAtIndex(inner, 0);
  const secondSign = elementTree.enterListItemAtIndex(inner, 1);
  elementTree.leaveListItem(inner, firstSign);
  expect(elementTree.enterListItemAtIndex(inner, 0)).toBe(firstSign);
  elementTree.leaveListItem(inner, secondSign);
  const card = elementTree.__GetElementByUniqueId(secondSign);
  expect(card.textContent).toBe('109Claim');

  // Remove the row in a separate commit so the new row can reuse it and its inner list.
  rerender(<Rewards version={null} />);
  expect(JSON.parse(outer.getAttribute('update-list-info')).at(-1).removeAction).toEqual([0]);
  elementTree.leaveListItem(outer, rowSign);
  rerender(<Rewards version={1} />);
  expect(elementTree.enterListItemAtIndex(outer, 0)).toBe(rowSign);
  expect(outer.querySelector('list')).toBe(inner);

  // On the same card, $0 updates the amount and $1 must replace the old status text.
  expect(elementTree.enterListItemAtIndex(inner, 0)).toBe(secondSign);
  expect(card.textContent).toBe('1888Locked');
});
