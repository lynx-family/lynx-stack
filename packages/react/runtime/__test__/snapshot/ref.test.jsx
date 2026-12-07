import { backgroundSnapshotDocument } from '../../src/snapshot/snapshot/backgroundSnapshot.js';
/*
// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
*/
import { render } from 'preact';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { RefProxy, runDelayedUiOps } from '../../src/snapshot/lifecycle/ref/delay';
import { destroyBackground } from '../../src/snapshot/lifecycle/destroy';
import { reloadBackground } from '../../src/snapshot/lifecycle/reload';

import { Component, createPortal, createRef, useState } from '../../src/index';
import { clearCommitTaskId, replaceCommitHook } from '../../src/snapshot/lifecycle/patch/commit';
import { injectUpdateMainThread } from '../../src/snapshot/lifecycle/patch/updateMainThread';
import { __pendingListUpdates } from '../../src/snapshot/list/pendingListUpdates';
import { __root } from '../../src/root';
import { setupPage } from '../../src/snapshot';
import { globalEnvManager } from './utils/envManager';
import { elementTree, waitSchedule } from './utils/nativeMethod';

beforeAll(() => {
  setupPage(__CreatePage('0', 0));

  replaceCommitHook();
  injectUpdateMainThread();
});

beforeEach(() => {
  globalEnvManager.resetEnv();
  clearCommitTaskId();
});

afterEach(() => {
  vi.restoreAllMocks();

  globalEnvManager.resetEnv();
  elementTree.clear();
  __pendingListUpdates.clear();
});

describe('component ref', () => {
  it('basic', async function() {
    const ref1 = vi.fn();
    const ref2 = createRef();

    class Child extends Component {
      x = 'x';
      render() {
        return <view />;
      }
    }

    class Comp extends Component {
      x = 'x';
      render() {
        return this.props.show && (
          <view>
            <Child ref={ref1} />
            <Child ref={ref2} />
          </view>
        );
      }
    }

    globalEnvManager.switchToBackground();
    render(<Comp show={true} />, __root);
    expect(ref1).toBeCalledWith(expect.objectContaining({
      x: 'x',
    }));
    expect(ref2.current).toHaveProperty('x', 'x');
    ref1.mockClear();

    render(<Comp show={false} />, __root);
    expect(ref1).toBeCalledWith(null);
    // TODO: check the behavior to this failed test
    // expect(ref2.current).toBe(null);
  });
});

describe('element ref', () => {
  it('basic', async function() {
    const ref1 = vi.fn();
    const ref2 = createRef();

    class Comp extends Component {
      x = 'x';
      render() {
        return (
          <view>
            <view ref={ref1} />
            <view ref={ref2} />
          </view>
        );
      }
    }

    // main thread render
    {
      __root.__jsx = <Comp />;
      renderPage();
      expect(__root.__element_root).toMatchInlineSnapshot(`
        <page
          cssId="default-entry-from-native:0"
        >
          <view>
            <view
              react-ref--2-0={1}
            />
            <view
              react-ref--2-1={1}
            />
          </view>
        </page>
      `);
      expect(globalThis.__OnLifecycleEvent.mock.calls[0]).toMatchInlineSnapshot(`
        [
          [
            "rLynxFirstScreen",
            {
              "firstScreenEventIdSwap": {},
              "root": "{"id":-1,"type":"root","children":[{"id":-2,"type":"__snapshot_a94a8_test_3","values":["react-ref--2-0","react-ref--2-1"]}]}",
            },
          ],
        ]
      `);
    }

    // background render
    {
      globalEnvManager.switchToBackground();
      render(<Comp />, __root);

      expect(ref1.mock.calls).toMatchInlineSnapshot(`
        [
          [
            RefProxy {
              "refAttr": [
                2,
                0,
              ],
              "task": undefined,
            },
          ],
        ]
      `);
      expect(ref2.current).toMatchInlineSnapshot(`
        RefProxy {
          "refAttr": [
            2,
            1,
          ],
          "task": undefined,
        }
      `);
    }
  });

  it('should trigger ref when insert node', async function() {
    const ref1 = vi.fn();
    const ref2 = createRef();

    class Comp extends Component {
      x = 'x';
      render() {
        return this.props.show && (
          <view>
            <view ref={ref1} />
            <view ref={ref2} />
          </view>
        );
      }
    }

    // main thread render
    {
      __root.__jsx = <Comp show={false} />;
      renderPage();
    }

    // background render
    {
      globalEnvManager.switchToBackground();
      render(<Comp show={false} />, __root);
    }

    // hydrate
    {
      // LifecycleConstant.firstScreen
      lynx.getApp().OnLifecycleEvent(...globalThis.__OnLifecycleEvent.mock.calls[0]);

      // rLynxChange
      globalEnvManager.switchToMainThread();
      globalThis.__OnLifecycleEvent.mockClear();
      const rLynxChange = lynx.getNativeApp().callLepusMethod.mock.calls[0];
      globalThis[rLynxChange[0]](rLynxChange[1]);
      expect(globalThis.__OnLifecycleEvent).not.toBeCalled();
    }

    // insert node
    {
      globalEnvManager.switchToBackground();
      lynx.getNativeApp().callLepusMethod.mockClear();
      render(<Comp show={true} />, __root);
      expect(lynx.getNativeApp().callLepusMethod).toHaveBeenCalledTimes(1);
      expect(lynx.getNativeApp().callLepusMethod.mock.calls[0][1].data).toMatchInlineSnapshot(
        `"{"patchList":[{"id":3,"snapshotPatch":[0,"__snapshot_a94a8_test_4",2,4,2,[1,1],1,-1,2,null,0]}]}"`,
      );
    }

    // rLynxChange
    {
      globalEnvManager.switchToMainThread();
      const rLynxChange = lynx.getNativeApp().callLepusMethod.mock.calls[0];
      globalThis[rLynxChange[0]](rLynxChange[1]);
      rLynxChange[2]();
    }

    // ref
    {
      globalEnvManager.switchToBackground();
      expect(ref1.mock.calls).toMatchInlineSnapshot(`
        [
          [
            RefProxy {
              "refAttr": [
                2,
                0,
              ],
              "task": undefined,
            },
          ],
        ]
      `);
      expect(ref2).toMatchInlineSnapshot(`
        {
          "current": RefProxy {
            "refAttr": [
              2,
              1,
            ],
            "task": undefined,
          },
        }
      `);
    }
  });

  it('should trigger ref when remove node', async function() {
    const ref1 = vi.fn();
    const ref2 = createRef();

    class Comp extends Component {
      x = 'x';
      render() {
        return this.props.show && (
          <view>
            <view ref={ref1} />
            <view ref={ref2} />
          </view>
        );
      }
    }

    // main thread render
    {
      __root.__jsx = <Comp show={true} />;
      renderPage();
    }

    // background render
    {
      globalEnvManager.switchToBackground();
      render(<Comp show={true} />, __root);
    }

    // hydrate
    {
      // LifecycleConstant.firstScreen
      lynx.getApp().OnLifecycleEvent(...globalThis.__OnLifecycleEvent.mock.calls[0]);

      // rLynxChange
      globalEnvManager.switchToMainThread();
      globalThis.__OnLifecycleEvent.mockClear();
      const rLynxChange = lynx.getNativeApp().callLepusMethod.mock.calls[0];
      globalThis[rLynxChange[0]](rLynxChange[1]);
      expect(globalThis.__OnLifecycleEvent).not.toBeCalled();
    }

    // remove node
    {
      ref1.mockClear();
      globalEnvManager.switchToBackground();
      lynx.getNativeApp().callLepusMethod.mockClear();
      render(<Comp show={false} />, __root);
      expect(lynx.getNativeApp().callLepusMethod).toHaveBeenCalledTimes(1);
      expect(lynx.getNativeApp().callLepusMethod.mock.calls[0][1].data).toMatchInlineSnapshot(
        `"{"patchList":[{"id":3,"snapshotPatch":[2,-1,-2]}]}"`,
      );
    }

    // ref patch
    {
      globalEnvManager.switchToBackground();
      expect(ref1.mock.calls).toMatchInlineSnapshot(`
        [
          [
            null,
          ],
        ]
      `);
      expect(ref2.current).toBeNull();
    }
  });

  it('should trigger ref when remove node with cleanup function', async function() {
    const cleanup = vi.fn();
    const ref1 = vi.fn(() => {
      return cleanup;
    });

    class Comp extends Component {
      x = 'x';
      render() {
        return this.props.show && (
          <view>
            <view ref={ref1} />
          </view>
        );
      }
    }

    // main thread render
    {
      __root.__jsx = <Comp show={true} />;
      renderPage();
    }

    // background render
    {
      globalEnvManager.switchToBackground();
      render(<Comp show={true} />, __root);
    }

    // hydrate
    {
      // LifecycleConstant.firstScreen
      lynx.getApp().OnLifecycleEvent(...globalThis.__OnLifecycleEvent.mock.calls[0]);

      // rLynxChange
      globalEnvManager.switchToMainThread();
      globalThis.__OnLifecycleEvent.mockClear();
      const rLynxChange = lynx.getNativeApp().callLepusMethod.mock.calls[0];
      globalThis[rLynxChange[0]](rLynxChange[1]);
      expect(globalThis.__OnLifecycleEvent).not.toBeCalled();
    }

    // remove node
    {
      ref1.mockClear();
      globalEnvManager.switchToBackground();
      lynx.getNativeApp().callLepusMethod.mockClear();
      render(<Comp show={false} />, __root);
      expect(lynx.getNativeApp().callLepusMethod).toHaveBeenCalledTimes(1);
      expect(lynx.getNativeApp().callLepusMethod.mock.calls[0][1].data).toMatchInlineSnapshot(
        `"{"patchList":[{"id":3,"snapshotPatch":[2,-1,-2]}]}"`,
      );
    }

    // ref patch
    {
      globalEnvManager.switchToBackground();
      expect(ref1).not.toBeCalled();
      expect(cleanup.mock.calls).toMatchInlineSnapshot(`
        [
          [],
        ]
      `);
    }
  });

  it('should trigger ref when ref and unref deeply', async () => {
    const ref1 = [vi.fn(), vi.fn(), vi.fn()];
    const ref2 = vi.fn();
    let _setShow;

    function ComponentWithRef({ index }) {
      return <view ref={ref1[index]} />;
    }

    function App() {
      const [show, setShow] = useState(true);
      _setShow = setShow;
      return (
        show && (
          <view ref={ref2}>
            {[0, 1, 2].map(i => {
              return <ComponentWithRef index={i} />;
            })}
          </view>
        )
      );
    }

    // main thread render
    {
      __root.__jsx = <App />;
      renderPage();
    }

    // background render
    {
      globalEnvManager.switchToBackground();
      render(<App />, __root);
    }

    // hydrate
    {
      // LifecycleConstant.firstScreen
      lynx.getApp().OnLifecycleEvent(...globalThis.__OnLifecycleEvent.mock.calls[0]);

      // rLynxChange
      globalEnvManager.switchToMainThread();
      globalThis.__OnLifecycleEvent.mockClear();
      const rLynxChange = lynx.getNativeApp().callLepusMethod.mock.calls[0];
      globalThis[rLynxChange[0]](rLynxChange[1]);
    }

    ref1.forEach(ref => {
      expect(ref).toHaveBeenCalledWith(expect.objectContaining({
        refAttr: expect.any(Array),
      }));
    });
    expect(ref2).toHaveBeenCalledWith(expect.objectContaining({
      refAttr: expect.any(Array),
    }));
    ref1.forEach(ref => ref.mockClear());
    ref2.mockClear();

    // remove node
    {
      globalEnvManager.switchToBackground();
      lynx.getNativeApp().callLepusMethod.mockClear();
      _setShow(false);
      await waitSchedule();
    }

    // ref check
    {
      globalEnvManager.switchToBackground();
      ref1.forEach(ref => expect(ref).toHaveBeenCalledWith(null));
      expect(ref2).toHaveBeenCalledWith(null);
    }
  });

  it('should trigger ref when ref is null in the first screen', async function() {
    const ref1 = createRef();
    const ref2 = createRef();
    const ref3 = vi.fn();

    class Comp extends Component {
      x = 'x';
      render() {
        return (
          <view>
            <view ref={this.props.switch ? ref1 : null} />
            <view ref={this.props.switch ? null : ref2} />
            <view ref={this.props.switch ? null : ref3} />
          </view>
        );
      }
    }

    // main thread render
    {
      __root.__jsx = <Comp switch={true} />;
      renderPage();
      expect(__root.__element_root).toMatchInlineSnapshot(`
        <page
          cssId="default-entry-from-native:0"
        >
          <view>
            <view
              react-ref--2-0={1}
            />
            <view
              react-ref--2-1={1}
            />
            <view
              react-ref--2-2={1}
            />
          </view>
        </page>
      `);
      expect(globalThis.__OnLifecycleEvent.mock.calls[0]).toMatchInlineSnapshot(`
        [
          [
            "rLynxFirstScreen",
            {
              "firstScreenEventIdSwap": {},
              "root": "{"id":-1,"type":"root","children":[{"id":-2,"type":"__snapshot_a94a8_test_9","values":["react-ref--2-0","react-ref--2-1","react-ref--2-2"]}]}",
            },
          ],
        ]
      `);
    }

    // background render
    {
      globalEnvManager.switchToBackground();
      render(<Comp switch={false} />, __root);
      lynx.getNativeApp().callLepusMethod.mockClear();

      expect(ref1.current).toBeNull();
      expect(ref2.current).toMatchInlineSnapshot(`
        RefProxy {
          "refAttr": [
            2,
            1,
          ],
          "task": undefined,
        }
      `);
      expect(ref3.mock.calls).toMatchInlineSnapshot(`
        [
          [
            RefProxy {
              "refAttr": [
                2,
                2,
              ],
              "task": undefined,
            },
          ],
        ]
      `);
    }

    // hydrate
    {
      // LifecycleConstant.firstScreen
      lynx.getApp().OnLifecycleEvent(...globalThis.__OnLifecycleEvent.mock.calls[0]);
      expect(lynx.getNativeApp().callLepusMethod).toHaveBeenCalledTimes(1);
      expect(lynx.getNativeApp().callLepusMethod.mock.calls[0][1].data).toMatchInlineSnapshot(
        `"{"patchList":[{"snapshotPatch":[3,-2,0,null],"id":2}]}"`,
      );

      // rLynxChange
      globalEnvManager.switchToMainThread();
      const rLynxChange = lynx.getNativeApp().callLepusMethod.mock.calls[0];
      globalThis[rLynxChange[0]](rLynxChange[1]);
      rLynxChange[2]();
      // Keep "-2:0" exists even if it is set to null. This is for the first screen.
      expect(__root.__element_root).toMatchInlineSnapshot(`
        <page
          cssId="default-entry-from-native:0"
        >
          <view>
            <view
              react-ref--2-0={1}
            />
            <view
              react-ref--2-1={1}
            />
            <view
              react-ref--2-2={1}
            />
          </view>
        </page>
      `);
    }
  });

  it('should throw error when ref type is wrong', async function() {
    let ref1 = 1;

    class Comp extends Component {
      x = 'x';
      render() {
        return (
          <view>
            <view ref={ref1} />
          </view>
        );
      }
    }

    // background render
    {
      globalEnvManager.switchToBackground();
      expect(() => {
        render(<Comp />, __root);
      }).toThrowError(
        'Elements\' "ref" property should be a function, or an object created by createRef(), but got [number] instead',
      );
    }

    ref1 = {};

    // background render
    {
      globalEnvManager.resetEnv();
      globalEnvManager.switchToBackground();
      expect(() => {
        render(<Comp />, __root);
      }).toThrowError(
        'Elements\' "ref" property should be a function, or an object created by createRef(), but got [object] instead',
      );
    }
  });

  it('should trigger ref when ref object is updated', async function() {
    const cleanup = vi.fn();
    let ref1 = vi.fn(() => {
      return cleanup;
    });
    let ref2 = createRef();
    let ref3 = createRef();

    class Comp extends Component {
      render() {
        return (
          <view>
            <view ref={ref1} />
            <view ref={ref2} />
            <view ref={ref3} />
          </view>
        );
      }
    }

    // main thread render
    {
      __root.__jsx = <Comp />;
      renderPage();
    }

    // background render
    {
      globalEnvManager.switchToBackground();
      render(<Comp />, __root);
    }

    // hydrate
    {
      // LifecycleConstant.firstScreen
      lynx.getApp().OnLifecycleEvent(...globalThis.__OnLifecycleEvent.mock.calls[0]);
      globalThis.__OnLifecycleEvent.mockClear();

      // rLynxChange
      globalEnvManager.switchToMainThread();
      const rLynxChange = lynx.getNativeApp().callLepusMethod.mock.calls[0];
      globalThis[rLynxChange[0]](rLynxChange[1]);
      lynx.getNativeApp().callLepusMethod.mockClear();
    }

    // update ref
    const oldRef1 = ref1;
    const oldRef2 = ref2;
    const oldRef3 = ref3;
    oldRef1.mockClear();
    {
      globalEnvManager.switchToBackground();
      ref1 = vi.fn();
      ref2 = createRef();
      ref3 = null;
      render(<Comp />, __root);
      expect(lynx.getNativeApp().callLepusMethod).toHaveBeenCalledTimes(1);
      expect(lynx.getNativeApp().callLepusMethod.mock.calls[0][1].data).toMatchInlineSnapshot(
        `"{"patchList":[{"id":3,"snapshotPatch":[3,-2,2,null]}]}"`,
      );
    }

    // ref
    {
      globalEnvManager.switchToBackground();
      expect(ref1.mock.calls).toMatchInlineSnapshot(`
        [
          [
            RefProxy {
              "refAttr": [
                -2,
                0,
              ],
              "task": undefined,
            },
          ],
        ]
      `);
      expect(ref2).toMatchInlineSnapshot(`
        {
          "current": RefProxy {
            "refAttr": [
              -2,
              1,
            ],
            "task": undefined,
          },
        }
      `);
      expect(oldRef1.mock.calls).toMatchInlineSnapshot(`[]`);
      expect(cleanup.mock.calls).toMatchInlineSnapshot(`
        [
          [],
        ]
      `);
      expect(oldRef2.current).toBeNull();
      expect(oldRef3.current).toBeNull();
    }
  });

  it('should work when using ref along with other attributes', async function() {
    const ref = createRef();
    const attr1 = 1;

    class Comp extends Component {
      render() {
        return <view ref={ref} attr1={attr1} />;
      }
    }

    // main thread render
    {
      __root.__jsx = <Comp />;
      renderPage();
    }

    // background render
    {
      globalEnvManager.switchToBackground();
      render(<Comp />, __root);
      expect(ref.current).toMatchInlineSnapshot(`
        RefProxy {
          "refAttr": [
            2,
            0,
          ],
          "task": undefined,
        }
      `);
    }
  });

  // NOT working for now
  it.skip('should work when using error boundary with ref', async function() {
    const ref = vi.fn(() => {
      throw new Error('error in ref');
    });
    const errorHandler = vi.fn();

    class Comp extends Component {
      state = { hasError: false };

      componentDidCatch(error, info) {
        errorHandler(error, info);
        this.setState({ hasError: true });
      }

      render() {
        if (this.state.hasError) {
          return <view>Error occurred</view>;
        }
        return <view ref={ref}></view>;
      }
    }

    // main thread render
    {
      __root.__jsx = <Comp />;
      renderPage();
    }

    // background render
    {
      globalEnvManager.switchToBackground();
      render(<Comp />, __root);
      expect(ref.current).toMatchInlineSnapshot(`undefined`);

      expect(errorHandler).toHaveBeenCalledTimes(1);
    }
  });

  it('should not trigger ref when ref function is not updated', async function() {
    let ref1 = vi.fn();
    let show = true;

    class Comp extends Component {
      render() {
        return (
          <view>
            {show && <view ref={ref1} />}
          </view>
        );
      }
    }

    // main thread render
    {
      __root.__jsx = <Comp />;
      renderPage();
    }

    // background render
    {
      globalEnvManager.switchToBackground();
      render(<Comp />, __root);
    }

    // hydrate
    {
      // LifecycleConstant.firstScreen
      lynx.getApp().OnLifecycleEvent(...globalThis.__OnLifecycleEvent.mock.calls[0]);
      globalThis.__OnLifecycleEvent.mockClear();

      // rLynxChange
      globalEnvManager.switchToMainThread();
      const rLynxChange = lynx.getNativeApp().callLepusMethod.mock.calls[0];
      globalThis[rLynxChange[0]](rLynxChange[1]);
      lynx.getNativeApp().callLepusMethod.mockClear();
    }

    // ref
    {
      globalEnvManager.switchToBackground();
      expect(ref1.mock.calls).toMatchInlineSnapshot(`
        [
          [
            RefProxy {
              "refAttr": [
                3,
                0,
              ],
              "task": undefined,
            },
          ],
        ]
      `);
    }

    // background render
    {
      globalEnvManager.switchToBackground();
      ref1.mockClear();
      render(<Comp />, __root);
    }

    // ref
    {
      globalEnvManager.switchToBackground();
      expect(ref1.mock.calls).toMatchInlineSnapshot(`[]`);
    }

    // background render
    {
      globalEnvManager.switchToBackground();
      ref1.mockClear();
      show = false;
      render(<Comp />, __root);
    }
    // ref
    {
      globalEnvManager.switchToBackground();
      expect(ref1.mock.calls).toMatchInlineSnapshot(`
        [
          [
            null,
          ],
        ]
      `);
    }
  });

  it('should trigger ref when element not exists in the first screen', async function() {
    const ref1 = vi.fn();

    class Comp extends Component {
      x = 'x';
      render() {
        return (
          <view>
            {this.props.switch && (
              <view>
                <view ref={ref1} />
              </view>
            )}
          </view>
        );
      }
    }

    // main thread render
    {
      __root.__jsx = <Comp switch={false} />;
      renderPage();
      expect(__root.__element_root).toMatchInlineSnapshot(`
        <page
          cssId="default-entry-from-native:0"
        >
          <view />
        </page>
      `);
      expect(globalThis.__OnLifecycleEvent.mock.calls[0]).toMatchInlineSnapshot(`
        [
          [
            "rLynxFirstScreen",
            {
              "firstScreenEventIdSwap": {},
              "root": "{"id":-1,"type":"root","children":[{"id":-2,"type":"__snapshot_a94a8_test_17"}]}",
            },
          ],
        ]
      `);
    }

    // background render
    {
      globalEnvManager.switchToBackground();
      render(<Comp switch={true} />, __root);
      lynx.getNativeApp().callLepusMethod.mockClear();

      expect(ref1.mock.calls).toMatchInlineSnapshot(`
        [
          [
            RefProxy {
              "refAttr": [
                3,
                0,
              ],
              "task": undefined,
            },
          ],
        ]
      `);
      ref1.mockClear();
    }

    // hydrate
    {
      // LifecycleConstant.firstScreen
      lynx.getApp().OnLifecycleEvent(...globalThis.__OnLifecycleEvent.mock.calls[0]);
      expect(lynx.getNativeApp().callLepusMethod).toHaveBeenCalledTimes(1);
      expect(lynx.getNativeApp().callLepusMethod.mock.calls[0][1].data).toMatchInlineSnapshot(
        `"{"patchList":[{"snapshotPatch":[0,"__snapshot_a94a8_test_18",3,4,3,[1],1,-2,3,null,0],"id":2}]}"`,
      );

      // rLynxChange
      globalEnvManager.switchToMainThread();
      const rLynxChange = lynx.getNativeApp().callLepusMethod.mock.calls[0];
      globalThis[rLynxChange[0]](rLynxChange[1]);
      rLynxChange[2]();
      // Keep "-2:0" exists even if it is set to null. This is for the first screen.
      expect(__root.__element_root).toMatchInlineSnapshot(`
        <page
          cssId="default-entry-from-native:0"
        >
          <view>
            <view>
              <view
                react-ref-3-0={1}
              />
            </view>
          </view>
        </page>
      `);
    }

    // ref
    {
      globalEnvManager.switchToBackground();
      expect(ref1.mock.calls).toMatchInlineSnapshot(`[]`);
    }
  });
});

describe('element ref in spread', () => {
  it('should trigger ref when insert ref into spread', async function() {
    const ref1 = vi.fn();
    const ref2 = createRef();
    let spread1 = {};
    const spread2 = { ref: ref2 };
    const spread3 = { ref: undefined };

    class Comp extends Component {
      x = 'x';
      render() {
        return (
          <view>
            <view {...spread1} />
            <view {...spread2} />
            <view {...spread3} />
          </view>
        );
      }
    }

    // main thread render
    {
      __root.__jsx = <Comp />;
      renderPage();
      expect(__root.__element_root).toMatchInlineSnapshot(`
        <page
          cssId="default-entry-from-native:0"
        >
          <view>
            <view />
            <view
              react-ref--2-1={1}
            />
            <view />
          </view>
        </page>
      `);
      expect(globalThis.__OnLifecycleEvent.mock.calls).toMatchInlineSnapshot(`
        [
          [
            [
              "rLynxFirstScreen",
              {
                "firstScreenEventIdSwap": {},
                "root": "{"id":-1,"type":"root","children":[{"id":-2,"type":"__snapshot_a94a8_test_19","values":[{},{"ref":"react-ref--2-1"},{}]}]}",
              },
            ],
          ],
        ]
      `);
    }

    // background render
    {
      globalEnvManager.switchToBackground();
      render(<Comp />, __root);
      lynx.getNativeApp().callLepusMethod.mockClear();
    }

    // hydrate
    {
      // LifecycleConstant.firstScreen
      lynx.getApp().OnLifecycleEvent(...globalThis.__OnLifecycleEvent.mock.calls[0]);
      globalThis.__OnLifecycleEvent.mockClear();

      // rLynxChange
      globalEnvManager.switchToMainThread();
      const rLynxChange = lynx.getNativeApp().callLepusMethod.mock.calls[0];
      globalThis[rLynxChange[0]](rLynxChange[1]);
    }

    // ref
    {
      expect(ref1.mock.calls).toMatchInlineSnapshot(`[]`);
      expect(ref2).toMatchInlineSnapshot(`
        {
          "current": RefProxy {
            "refAttr": [
              2,
              1,
            ],
            "task": undefined,
          },
        }
      `);
    }

    // insert ref
    {
      globalEnvManager.switchToBackground();
      lynx.getNativeApp().callLepusMethod.mockClear();
      spread1 = { ref: ref1 };
      render(<Comp />, __root);
      expect(lynx.getNativeApp().callLepusMethod).toHaveBeenCalledTimes(1);
      expect(lynx.getNativeApp().callLepusMethod.mock.calls[0][1].data).toMatchInlineSnapshot(
        `"{"patchList":[{"id":3,"snapshotPatch":[3,-2,0,{"ref":1}]}]}"`,
      );
    }

    // rLynxChange
    {
      globalEnvManager.switchToMainThread();
      const rLynxChange = lynx.getNativeApp().callLepusMethod.mock.calls[0];
      globalThis[rLynxChange[0]](rLynxChange[1]);
      rLynxChange[2]();
      expect(__root.__element_root).toMatchInlineSnapshot(`
        <page
          cssId="default-entry-from-native:0"
        >
          <view>
            <view
              react-ref--2-0={1}
            />
            <view
              react-ref--2-1={1}
            />
            <view />
          </view>
        </page>
      `);
    }

    // ref
    {
      globalEnvManager.switchToBackground();
      expect(ref1.mock.calls).toMatchInlineSnapshot(`
        [
          [
            RefProxy {
              "refAttr": [
                -2,
                0,
              ],
              "task": undefined,
            },
          ],
        ]
      `);
    }
  });

  it('should trigger ref when remove ref from spread', async function() {
    const ref1 = vi.fn();
    const ref2 = createRef();
    let spread1 = { ref: ref1 };
    let spread2 = { ref: ref2 };

    class Comp extends Component {
      x = 'x';
      render() {
        return (
          <view>
            {this.props.show && <view {...spread1} />}
            <view {...spread2} />
          </view>
        );
      }
    }

    // main thread render
    {
      __root.__jsx = <Comp show={true} />;
      renderPage();
    }

    // background render
    {
      globalEnvManager.switchToBackground();
      render(<Comp show={true} />, __root);
      lynx.getNativeApp().callLepusMethod.mockClear();
    }

    // hydrate
    {
      // LifecycleConstant.firstScreen
      lynx.getApp().OnLifecycleEvent(...globalThis.__OnLifecycleEvent.mock.calls[0]);
      globalThis.__OnLifecycleEvent.mockClear();
      expect(ref1.mock.calls).toMatchInlineSnapshot(`
        [
          [
            RefProxy {
              "refAttr": [
                3,
                0,
              ],
              "task": undefined,
            },
          ],
        ]
      `);
      expect(ref2).toMatchInlineSnapshot(`
        {
          "current": RefProxy {
            "refAttr": [
              2,
              0,
            ],
            "task": undefined,
          },
        }
      `);

      // rLynxChange
      globalEnvManager.switchToMainThread();
      const rLynxChange = lynx.getNativeApp().callLepusMethod.mock.calls[0];
      globalThis[rLynxChange[0]](rLynxChange[1]);
    }

    // ref
    {
      ref1.mockClear();
    }

    // remove ref
    {
      globalEnvManager.switchToBackground();
      lynx.getNativeApp().callLepusMethod.mockClear();
      spread2 = {};
      render(<Comp show={false} />, __root);
      expect(lynx.getNativeApp().callLepusMethod).toHaveBeenCalledTimes(1);
      expect(lynx.getNativeApp().callLepusMethod.mock.calls[0][1].data).toMatchInlineSnapshot(
        `"{"patchList":[{"id":3,"snapshotPatch":[3,-2,0,{},2,-2,-3]}]}"`,
      );
    }

    // rLynxChange
    {
      globalEnvManager.switchToMainThread();
      const rLynxChange = lynx.getNativeApp().callLepusMethod.mock.calls[0];
      globalThis[rLynxChange[0]](rLynxChange[1]);
      rLynxChange[2]();
    }

    // ref
    {
      expect(ref1.mock.calls).toMatchInlineSnapshot(`
        [
          [
            null,
          ],
        ]
      `);
      expect(ref2.current).toBeNull();
    }
  });

  it('should trigger ref when update ref in spread', async function() {
    let ref1 = vi.fn();
    let ref2 = createRef();
    let ref3 = createRef();
    let spread1 = { ref: ref1 };
    let spread2 = { ref: ref2 };
    let spread3 = { ref: ref3 };

    class Comp extends Component {
      x = 'x';
      render() {
        return (
          <view>
            <view {...spread1} />
            <view {...spread2} />
            <view {...spread3} />
          </view>
        );
      }
    }

    // main thread render
    {
      __root.__jsx = <Comp show={true} />;
      renderPage();
    }

    // background render
    {
      globalEnvManager.switchToBackground();
      render(<Comp show={true} />, __root);
      lynx.getNativeApp().callLepusMethod.mockClear();
    }

    // hydrate
    {
      // LifecycleConstant.firstScreen
      lynx.getApp().OnLifecycleEvent(...globalThis.__OnLifecycleEvent.mock.calls[0]);
      globalThis.__OnLifecycleEvent.mockClear();
      expect(ref1.mock.calls).toMatchInlineSnapshot(`
        [
          [
            RefProxy {
              "refAttr": [
                2,
                0,
              ],
              "task": undefined,
            },
          ],
        ]
      `);
      expect(ref2).toMatchInlineSnapshot(`
        {
          "current": RefProxy {
            "refAttr": [
              2,
              1,
            ],
            "task": undefined,
          },
        }
      `);
      expect(ref3).toMatchInlineSnapshot(`
        {
          "current": RefProxy {
            "refAttr": [
              2,
              2,
            ],
            "task": undefined,
          },
        }
      `);

      // rLynxChange
      globalEnvManager.switchToMainThread();
      const rLynxChange = lynx.getNativeApp().callLepusMethod.mock.calls[0];
      globalThis[rLynxChange[0]](rLynxChange[1]);
      rLynxChange[2]();
      lynx.getNativeApp().callLepusMethod.mockClear();
      await waitSchedule();
    }

    // ref
    {
      globalEnvManager.switchToBackground();
      ref1.mockClear();
    }

    // update ref
    const oldRef1 = ref1;
    const oldRef2 = ref2;
    const oldRef3 = ref3;
    {
      globalEnvManager.switchToBackground();
      ref1 = vi.fn();
      ref2 = createRef();
      ref3 = null;
      spread1 = { ref: ref1 };
      spread2 = { ref: ref2 };
      spread3 = { ref: ref3 };
      render(<Comp />, __root);
      expect(lynx.getNativeApp().callLepusMethod).toHaveBeenCalledTimes(1);
      expect(lynx.getNativeApp().callLepusMethod.mock.calls[0][1].data).toMatchInlineSnapshot(
        `"{"patchList":[{"id":3,"snapshotPatch":[3,-2,2,{}]}]}"`,
      );
    }

    // rLynxChange
    {
      globalEnvManager.switchToMainThread();
      const rLynxChange = lynx.getNativeApp().callLepusMethod.mock.calls[0];
      globalThis[rLynxChange[0]](rLynxChange[1]);
      rLynxChange[2]();
      lynx.getNativeApp().callLepusMethod.mockClear();
    }

    // ref
    {
      globalEnvManager.switchToBackground();
      expect(ref1.mock.calls).toMatchInlineSnapshot(`
        [
          [
            RefProxy {
              "refAttr": [
                -2,
                0,
              ],
              "task": undefined,
            },
          ],
        ]
      `);
      expect(ref2).toMatchInlineSnapshot(`
        {
          "current": RefProxy {
            "refAttr": [
              -2,
              1,
            ],
            "task": undefined,
          },
        }
      `);
      expect(oldRef1.mock.calls).toMatchInlineSnapshot(`
        [
          [
            null,
          ],
        ]
      `);
      expect(oldRef2.current).toBeNull();
      expect(oldRef3.current).toBeNull();
      ref1.mockClear();
    }

    // update ref
    {
      ref3 = createRef();
      spread3 = { ref: ref3 };
      render(<Comp />, __root);
      expect(lynx.getNativeApp().callLepusMethod).toHaveBeenCalledTimes(1);
      expect(lynx.getNativeApp().callLepusMethod.mock.calls[0][1].data).toMatchInlineSnapshot(
        `"{"patchList":[{"id":4,"snapshotPatch":[3,-2,2,{"ref":1}]}]}"`,
      );
      expect(ref1.mock.calls).toMatchInlineSnapshot(`[]`);
      expect(ref3.current).toMatchInlineSnapshot(`
        RefProxy {
          "refAttr": [
            -2,
            2,
          ],
          "task": undefined,
        }
      `);
    }
  });
});

describe('element ref in list', () => {
  it('should trigger ref in list', async function() {
    const refs = [createRef(), createRef(), createRef()];
    const signs = [0, 0, 0];

    class ListItem extends Component {
      render() {
        return <view ref={this.props._ref}></view>;
      }
    }

    class Comp extends Component {
      render() {
        return (
          <list>
            {[0, 1, 2].map((index) => {
              return (
                <list-item item-key={index}>
                  <ListItem _ref={refs[index]}></ListItem>
                </list-item>
              );
            })}
          </list>
        );
      }
    }

    // main thread render
    {
      __root.__jsx = <Comp />;
      renderPage();
      expect(__root.__element_root).toMatchInlineSnapshot(`
        <page
          cssId="default-entry-from-native:0"
        >
          <list
            update-list-info={
              [
                {
                  "insertAction": [
                    {
                      "item-key": 0,
                      "position": 0,
                      "type": "__snapshot_a94a8_test_25",
                    },
                    {
                      "item-key": 1,
                      "position": 1,
                      "type": "__snapshot_a94a8_test_25",
                    },
                    {
                      "item-key": 2,
                      "position": 2,
                      "type": "__snapshot_a94a8_test_25",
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
    }

    // background render
    {
      globalEnvManager.switchToBackground();
      render(<Comp />, __root);
      lynx.getNativeApp().callLepusMethod.mockClear();

      expect(refs[0]).toMatchInlineSnapshot(`
        {
          "current": RefProxy {
            "refAttr": [
              4,
              0,
            ],
            "task": undefined,
          },
        }
      `);
      expect(refs[1]).toMatchInlineSnapshot(`
        {
          "current": RefProxy {
            "refAttr": [
              6,
              0,
            ],
            "task": undefined,
          },
        }
      `);
      expect(refs[2]).toMatchInlineSnapshot(`
        {
          "current": RefProxy {
            "refAttr": [
              8,
              0,
            ],
            "task": undefined,
          },
        }
      `);
    }

    // list render item 1 & 2
    {
      globalEnvManager.switchToMainThread();
      globalThis.lynxWorkletImpl?._refImpl.updateWorkletRef.mockClear();
      signs[0] = elementTree.triggerComponentAtIndex(__root.childNodes[0].__elements[0], 0);
      signs[1] = elementTree.triggerComponentAtIndex(__root.childNodes[0].__elements[0], 1);
      expect(__root.__element_root).toMatchInlineSnapshot(`
        <page
          cssId="default-entry-from-native:0"
        >
          <list
            update-list-info={
              [
                {
                  "insertAction": [
                    {
                      "item-key": 0,
                      "position": 0,
                      "type": "__snapshot_a94a8_test_25",
                    },
                    {
                      "item-key": 1,
                      "position": 1,
                      "type": "__snapshot_a94a8_test_25",
                    },
                    {
                      "item-key": 2,
                      "position": 2,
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
              item-key={0}
            >
              <view
                react-ref--4-0={1}
              />
            </list-item>
            <list-item
              item-key={1}
            >
              <view
                react-ref--6-0={1}
              />
            </list-item>
          </list>
        </page>
      `);
    }

    // list enqueue item 1 & render item 3
    {
      globalThis.lynxWorkletImpl?._refImpl.updateWorkletRef.mockClear();
      elementTree.triggerEnqueueComponent(__root.childNodes[0].__elements[0], signs[0]);
      elementTree.triggerComponentAtIndex(__root.childNodes[0].__elements[0], 2);
      expect(__root.__element_root).toMatchInlineSnapshot(`
        <page
          cssId="default-entry-from-native:0"
        >
          <list
            update-list-info={
              [
                {
                  "insertAction": [
                    {
                      "item-key": 0,
                      "position": 0,
                      "type": "__snapshot_a94a8_test_25",
                    },
                    {
                      "item-key": 1,
                      "position": 1,
                      "type": "__snapshot_a94a8_test_25",
                    },
                    {
                      "item-key": 2,
                      "position": 2,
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
              item-key={2}
            >
              <view
                react-ref--8-0={1}
              />
            </list-item>
            <list-item
              item-key={1}
            >
              <view
                react-ref--6-0={1}
              />
            </list-item>
          </list>
        </page>
      `);
    }
  });
});

describe('ui operations', () => {
  it('should delay until hydration finished', async function() {
    const ref1 = vi.fn((ref) => {
      ref.invoke({
        method: 'boundingClientRect',
      }).exec();
    });

    class Comp extends Component {
      x = 'x';
      render() {
        return (
          <view>
            <view ref={ref1} />
          </view>
        );
      }
    }

    // main thread render
    {
      __root.__jsx = <Comp />;
      renderPage();
    }

    // background render
    {
      globalEnvManager.switchToBackground();
      render(<Comp />, __root);
      expect(lynx.createSelectorQuery().constructor.execLog.mock.calls).toMatchInlineSnapshot(`[]`);
    }

    // hydrate
    {
      lynx.getApp().OnLifecycleEvent(...globalThis.__OnLifecycleEvent.mock.calls[0]);
      globalThis.__OnLifecycleEvent.mockClear();
      expect(lynx.createSelectorQuery().constructor.execLog.mock.calls).toMatchInlineSnapshot(`
        [
          [
            "[react-ref--2-0]",
            "invoke",
            [
              {
                "fail": [Function],
                "method": "boundingClientRect",
              },
            ],
          ],
        ]
      `);
      lynx.createSelectorQuery().constructor.execLog.mockClear();
    }
  });

  it('should support more usages of ref 1', async function() {
    const ref1 = vi.fn((ref) => {
      ref.setNativeProps({
        'background-color': 'blue',
      }).exec();
      ref.path(vi.fn()).exec();
    });

    class Comp extends Component {
      x = 'x';
      render() {
        return (
          <view>
            <view ref={ref1} />
          </view>
        );
      }
    }

    // main thread render
    {
      __root.__jsx = <Comp />;
      renderPage();
    }

    // background render
    {
      globalEnvManager.switchToBackground();
      render(<Comp />, __root);
    }

    // hydrate
    {
      lynx.getApp().OnLifecycleEvent(...globalThis.__OnLifecycleEvent.mock.calls[0]);
      globalThis.__OnLifecycleEvent.mockClear();
      expect(lynx.createSelectorQuery().constructor.execLog.mock.calls).toMatchInlineSnapshot(`
        [
          [
            "[react-ref--2-0]",
            "setNativeProps",
            [
              {
                "background-color": "blue",
              },
            ],
          ],
          [
            "[react-ref--2-0]",
            "path",
            [
              [MockFunction spy],
            ],
          ],
        ]
      `);
      lynx.createSelectorQuery().constructor.execLog.mockClear();
    }
  });

  it('should support more usages of ref 2', async function() {
    const ref1 = vi.fn((ref) => {
      const fields = ref.fields({
        id: true,
      });
      fields.exec();
      fields.exec();
    });

    class Comp extends Component {
      x = 'x';
      render() {
        return (
          <view>
            <view ref={ref1} />
          </view>
        );
      }
    }

    // main thread render
    {
      __root.__jsx = <Comp />;
      renderPage();
    }

    // background render
    {
      globalEnvManager.switchToBackground();
      render(<Comp />, __root);
    }

    // hydrate
    {
      lynx.getApp().OnLifecycleEvent(...globalThis.__OnLifecycleEvent.mock.calls[0]);
      globalThis.__OnLifecycleEvent.mockClear();
      expect(lynx.createSelectorQuery().constructor.execLog.mock.calls).toMatchInlineSnapshot(`
        [
          [
            "[react-ref--2-0]",
            "fields",
            [
              {
                "id": true,
              },
            ],
          ],
          [
            "[react-ref--2-0]",
            "fields",
            [
              {
                "id": true,
              },
            ],
          ],
        ]
      `);
      lynx.createSelectorQuery().constructor.execLog.mockClear();
    }
  });

  it('should forward animation operations via ref proxy', () => {
    const selectorQueryConstructor = lynx.createSelectorQuery().constructor;
    selectorQueryConstructor.execLog.mockClear();
    backgroundSnapshotDocument.uiReady = false;

    const animations = [{ duration: 350, name: 'fade' }];
    const animationIds = ['anim-1', 'anim-2'];

    const ref = new RefProxy([-2, 0], undefined, backgroundSnapshotDocument);

    ref.animate(animations).exec();
    ref.playAnimation(animationIds).exec();
    ref.pauseAnimation('anim-2').exec();
    ref.cancelAnimation(animationIds).exec();

    expect(selectorQueryConstructor.execLog.mock.calls).toMatchInlineSnapshot(`[]`);

    runDelayedUiOps(backgroundSnapshotDocument);

    expect(selectorQueryConstructor.execLog.mock.calls).toMatchInlineSnapshot(`
      [
        [
          "[react-ref--2-0]",
          "animate",
          [
            [
              {
                "duration": 350,
                "name": "fade",
              },
            ],
          ],
        ],
        [
          "[react-ref--2-0]",
          "playAnimation",
          [
            [
              "anim-1",
              "anim-2",
            ],
          ],
        ],
        [
          "[react-ref--2-0]",
          "pauseAnimation",
          [
            "anim-2",
          ],
        ],
        [
          "[react-ref--2-0]",
          "cancelAnimation",
          [
            [
              "anim-1",
              "anim-2",
            ],
          ],
        ],
      ]
    `);

    selectorQueryConstructor.execLog.mockClear();
    backgroundSnapshotDocument.uiReady = false;
  });

  it('should not delay after hydration', async function() {
    const ref1 = createRef();

    function Comp() {
      return (
        <view>
          <view ref={ref1} />
        </view>
      );
    }

    // main thread render
    {
      __root.__jsx = <Comp />;
      renderPage();
    }

    // background render
    {
      globalEnvManager.switchToBackground();
      render(<Comp />, __root);
    }

    // hydrate
    {
      lynx.getApp().OnLifecycleEvent(...globalThis.__OnLifecycleEvent.mock.calls[0]);
      globalThis.__OnLifecycleEvent.mockClear();
      expect(lynx.createSelectorQuery().constructor.execLog.mock.calls).toMatchInlineSnapshot(`[]`);

      lynx.createSelectorQuery().constructor.execLog.mockClear();
      lynx.getNativeApp().callLepusMethod.mockClear();
    }

    // call ref
    {
      ref1.current.invoke({
        method: 'boundingClientRect',
      }).exec();
      expect(lynx.createSelectorQuery().constructor.execLog.mock.calls).toMatchInlineSnapshot(`
        [
          [
            "[react-ref--2-0]",
            "invoke",
            [
              {
                "fail": [Function],
                "method": "boundingClientRect",
              },
            ],
          ],
        ]
      `);
    }
  });

  it('should not delay after hydration', async function() {
    const ref1 = vi.fn((ref) => {
      ref.invoke({
        method: 'boundingClientRect',
      }).exec();
    });

    let show = false;
    function Child() {
      return <view ref={ref1} />;
    }

    function Comp() {
      return (
        <view>
          {show ? <Child /> : null}
        </view>
      );
    }

    // main thread render
    {
      __root.__jsx = <Comp />;
      renderPage();
    }

    // background render
    {
      globalEnvManager.switchToBackground();
      render(<Comp />, __root);
    }

    // hydrate
    {
      lynx.getApp().OnLifecycleEvent(...globalThis.__OnLifecycleEvent.mock.calls[0]);
      globalThis.__OnLifecycleEvent.mockClear();
      expect(lynx.createSelectorQuery().constructor.execLog.mock.calls).toMatchInlineSnapshot(`[]`);

      lynx.createSelectorQuery().constructor.execLog.mockClear();
      lynx.getNativeApp().callLepusMethod.mockClear();
    }

    // set show
    {
      show = true;
      render(<Comp />, __root);

      expect(lynx.getNativeApp().callLepusMethod.mock.calls[0][1].data).toMatchInlineSnapshot(
        `"{"patchList":[{"id":3,"snapshotPatch":[0,"__snapshot_a94a8_test_30",3,4,3,[1],1,-2,3,null,0]}]}"`,
      );
      expect(lynx.createSelectorQuery().constructor.execLog.mock.calls).toMatchInlineSnapshot(`
        [
          [
            "[react-ref-3-0]",
            "invoke",
            [
              {
                "fail": [Function],
                "method": "boundingClientRect",
              },
            ],
          ],
        ]
      `);
    }
  });
});

describe('applyRef before hydration', () => {
  it('ref is changed across rerenders before hydration', async function() {
    const oldCb = vi.fn();
    const newCb = vi.fn();

    function App({ cb }) {
      return <view ref={cb} />;
    }

    globalEnvManager.switchToBackground();
    render(<App cb={oldCb} />, __root);
    render(<App cb={newCb} />, __root);

    expect(oldCb).toHaveBeenCalledTimes(2);
    expect(oldCb.mock.calls[0][0]).toBeInstanceOf(RefProxy);
    expect(oldCb.mock.calls[1][0]).toBeNull();

    expect(newCb).toHaveBeenCalledTimes(1);
    expect(newCb.mock.calls[0][0]).toBeInstanceOf(RefProxy);
  });

  it('ref becomes null on rerender before hydration', async function() {
    const cb = vi.fn();

    function App({ useRef }) {
      return <view ref={useRef ? cb : null} />;
    }

    globalEnvManager.switchToBackground();
    render(<App useRef={true} />, __root);
    render(<App useRef={false} />, __root);

    expect(cb).toHaveBeenCalledTimes(2);
    expect(cb.mock.calls[0][0]).toBeInstanceOf(RefProxy);
    expect(cb.mock.calls[1][0]).toBeNull();
  });

  it('ref is added on rerender before hydration', async function() {
    const cb = vi.fn();

    function App({ useRef }) {
      return <view ref={useRef ? cb : null} />;
    }

    globalEnvManager.switchToBackground();
    render(<App useRef={false} />, __root);
    render(<App useRef={true} />, __root);

    expect(cb).toHaveBeenCalledTimes(1);
    expect(cb.mock.calls[0][0]).toBeInstanceOf(RefProxy);
  });

  it('spread ref is removed on rerender before hydration', async function() {
    const cb = vi.fn();

    function App({ withRef }) {
      return <view {...(withRef ? { ref: cb } : {})} />;
    }

    globalEnvManager.switchToBackground();
    render(<App withRef={true} />, __root);
    render(<App withRef={false} />, __root);

    expect(cb).toHaveBeenCalledTimes(2);
    expect(cb.mock.calls[0][0]).toBeInstanceOf(RefProxy);
    expect(cb.mock.calls[1][0]).toBeNull();
  });

  it('spread ref is added on rerender before hydration', async function() {
    const cb = vi.fn();

    function App({ withRef }) {
      return <view {...(withRef ? { ref: cb } : {})} />;
    }

    globalEnvManager.switchToBackground();
    render(<App withRef={false} />, __root);
    render(<App withRef={true} />, __root);

    expect(cb).toHaveBeenCalledTimes(1);
    expect(cb.mock.calls[0][0]).toBeInstanceOf(RefProxy);
  });

  it('object ref (createRef) is changed across rerenders before hydration', async function() {
    const oldRef = createRef();
    const newRef = createRef();

    function App({ r }) {
      return <view ref={r} />;
    }

    globalEnvManager.switchToBackground();
    render(<App r={oldRef} />, __root);
    expect(oldRef.current).toBeInstanceOf(RefProxy);
    expect(newRef.current).toBeNull();

    render(<App r={newRef} />, __root);
    expect(oldRef.current).toBeNull();
    expect(newRef.current).toBeInstanceOf(RefProxy);
  });

  it('object ref (createRef) becomes null on rerender before hydration', async function() {
    const ref = createRef();

    function App({ useRef }) {
      return <view ref={useRef ? ref : null} />;
    }

    globalEnvManager.switchToBackground();
    render(<App useRef={true} />, __root);
    expect(ref.current).toBeInstanceOf(RefProxy);

    render(<App useRef={false} />, __root);
    expect(ref.current).toBeNull();
  });

  it('object ref (createRef) is added on rerender before hydration', async function() {
    const ref = createRef();

    function App({ useRef }) {
      return <view ref={useRef ? ref : null} />;
    }

    globalEnvManager.switchToBackground();
    render(<App useRef={false} />, __root);
    expect(ref.current).toBeNull();

    render(<App useRef={true} />, __root);
    expect(ref.current).toBeInstanceOf(RefProxy);
  });

  it('same ref callback in spread form should not be re-invoked', async function() {
    const cb = vi.fn();

    function App() {
      return <view {...{ ref: cb }} />;
    }

    globalEnvManager.switchToBackground();
    render(<App />, __root);
    render(<App />, __root);

    expect(cb).toHaveBeenCalledTimes(1);
    expect(cb.mock.calls[0][0]).toBeInstanceOf(RefProxy);
  });

  it('reports ref callback errors without breaking render', async function() {
    const error = new Error('ref failed');
    const cb = vi.fn(() => {
      throw error;
    });
    const reportError = vi.spyOn(lynx, 'reportError');

    function App() {
      return <view ref={cb} />;
    }

    globalEnvManager.switchToBackground();
    expect(() => render(<App />, __root)).not.toThrow();

    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError).toHaveBeenCalledWith(error);
  });

  it('three consecutive rerenders before hydration clean up intermediate refs', async function() {
    const cb1 = vi.fn();
    const cb2 = vi.fn();
    const cb3 = vi.fn();

    function App({ cb }) {
      return <view ref={cb} />;
    }

    globalEnvManager.switchToBackground();
    render(<App cb={cb1} />, __root);
    render(<App cb={cb2} />, __root);
    render(<App cb={cb3} />, __root);

    expect(cb1).toHaveBeenCalledTimes(2);
    expect(cb1.mock.calls[0][0]).toBeInstanceOf(RefProxy);
    expect(cb1.mock.calls[1][0]).toBeNull();

    expect(cb2).toHaveBeenCalledTimes(2);
    expect(cb2.mock.calls[0][0]).toBeInstanceOf(RefProxy);
    expect(cb2.mock.calls[1][0]).toBeNull();

    expect(cb3).toHaveBeenCalledTimes(1);
    expect(cb3.mock.calls[0][0]).toBeInstanceOf(RefProxy);
  });
});

describe.each([false, true])('callback ref bindings (hydrated: %s)', (hydrated) => {
  function applyMainThreadUpdates() {
    const updates = lynx.getNativeApp().callLepusMethod.mock.calls.slice();
    lynx.getNativeApp().callLepusMethod.mockClear();
    globalEnvManager.switchToMainThread();
    updates.forEach(([name, data]) => globalThis[name](data));
    globalEnvManager.switchToBackground();
  }

  function mount(createJsx) {
    globalThis.__OnLifecycleEvent.mockClear();
    lynx.getNativeApp().callLepusMethod.mockClear();
    if (hydrated) {
      __root.__jsx = createJsx();
      renderPage();
    }
    globalEnvManager.switchToBackground();
    render(createJsx(), __root);
    if (hydrated) {
      lynx.getApp().OnLifecycleEvent(...globalThis.__OnLifecycleEvent.mock.calls[0]);
      applyMainThreadUpdates();
    }
  }

  function update(jsx) {
    render(jsx, __root);
    if (hydrated) {
      applyMainThreadUpdates();
    }
  }

  function trackRefBindings() {
    const active = new Set();
    const cleanups = new Map();
    const callback = vi.fn((node) => {
      active.add(node);
      const cleanup = vi.fn(() => {
        active.delete(node);
      });
      cleanups.set(node, cleanup);
      return cleanup;
    });
    return { callback, active, cleanups };
  }

  it.each([
    { clearedRef: null, returnsCleanup: false },
    { clearedRef: undefined, returnsCleanup: false },
    { clearedRef: null, returnsCleanup: true },
    { clearedRef: undefined, returnsCleanup: true },
  ])(
    'cleans a callback ref set to $clearedRef (returns cleanup: $returnsCleanup)',
    ({ clearedRef, returnsCleanup }) => {
      const cleanup = vi.fn();
      const callback = vi.fn(() => returnsCleanup ? cleanup : undefined);

      function App({ elementRef }) {
        return <view ref={elementRef} />;
      }

      mount(() => <App elementRef={callback} />);
      expect(callback).toHaveBeenCalledTimes(1);
      const [[node]] = callback.mock.calls;
      expect(node).toBeInstanceOf(RefProxy);
      expect(cleanup).not.toHaveBeenCalled();

      update(<App elementRef={clearedRef} />);
      const detachedCalls = returnsCleanup ? [[node]] : [[node], [null]];
      expect(callback.mock.calls).toEqual(detachedCalls);
      expect(cleanup).toHaveBeenCalledTimes(returnsCleanup ? 1 : 0);

      update(<App elementRef={clearedRef} />);
      expect(callback.mock.calls).toEqual(detachedCalls);
      expect(cleanup).toHaveBeenCalledTimes(returnsCleanup ? 1 : 0);

      update(<App elementRef={callback} />);
      const [reboundNode] = callback.mock.calls.at(-1);
      expect(reboundNode).toBeInstanceOf(RefProxy);
      expect(callback.mock.calls).toEqual([...detachedCalls, [reboundNode]]);
      expect(cleanup).toHaveBeenCalledTimes(returnsCleanup ? 1 : 0);

      update(<App elementRef={clearedRef} />);
      const finalCalls = [...detachedCalls, [reboundNode], ...(returnsCleanup ? [] : [[null]])];
      expect(callback.mock.calls).toEqual(finalCalls);
      expect(cleanup).toHaveBeenCalledTimes(returnsCleanup ? 2 : 0);

      update(null);
      expect(callback.mock.calls).toEqual(finalCalls);
      expect(cleanup).toHaveBeenCalledTimes(returnsCleanup ? 2 : 0);
    },
  );

  it('replaces one ref slot without cleaning another slot using the same callback', () => {
    const shared = trackRefBindings();
    const replacement = trackRefBindings();

    function App({ firstRef }) {
      return (
        <view>
          <view ref={firstRef} />
          <view ref={shared.callback} />
        </view>
      );
    }

    mount(() => <App firstRef={shared.callback} />);
    expect(shared.callback).toHaveBeenCalledTimes(2);
    const [[first], [second]] = shared.callback.mock.calls;
    expect(first).toBeInstanceOf(RefProxy);
    expect(second).toBeInstanceOf(RefProxy);
    expect(first.selector).not.toBe(second.selector);
    expect(shared.active).toEqual(new Set([first, second]));
    expect(shared.cleanups.get(first)).not.toHaveBeenCalled();
    expect(shared.cleanups.get(second)).not.toHaveBeenCalled();

    update(<App firstRef={replacement.callback} />);
    expect(shared.cleanups.get(first)).toHaveBeenCalledTimes(1);
    expect(shared.cleanups.get(second)).not.toHaveBeenCalled();
    expect(shared.active).toEqual(new Set([second]));
    expect(shared.callback).toHaveBeenCalledTimes(2);
    expect(replacement.callback).toHaveBeenCalledTimes(1);
    const [[replaced]] = replacement.callback.mock.calls;
    expect(replaced.selector).toBe(first.selector);
    expect(replacement.active).toEqual(new Set([replaced]));

    update(<App firstRef={replacement.callback} />);
    expect(shared.callback).toHaveBeenCalledTimes(2);
    expect(replacement.callback).toHaveBeenCalledTimes(1);
    expect(shared.cleanups.get(second)).not.toHaveBeenCalled();
    expect(replacement.cleanups.get(replaced)).not.toHaveBeenCalled();

    update(null);
    expect(shared.cleanups.get(first)).toHaveBeenCalledTimes(1);
    expect(shared.cleanups.get(second)).toHaveBeenCalledTimes(1);
    expect(replacement.cleanups.get(replaced)).toHaveBeenCalledTimes(1);
    expect(shared.active.size).toBe(0);
    expect(replacement.active.size).toBe(0);
    expect(shared.callback).toHaveBeenCalledTimes(2);
    expect(replacement.callback).toHaveBeenCalledTimes(1);
  });

  it('keeps shared bindings through a keyed move and cleans only the removed item', () => {
    const shared = trackRefBindings();

    function Item({ id }) {
      return <view id={id} ref={shared.callback} />;
    }

    function App({ ids }) {
      return <view id='items'>{ids.map(id => <Item key={id} id={id} />)}</view>;
    }

    mount(() => <App ids={['first', 'second']} />);
    expect(shared.callback).toHaveBeenCalledTimes(2);
    const [[first], [second]] = shared.callback.mock.calls;
    expect(shared.active).toEqual(new Set([first, second]));
    expect(shared.cleanups.get(first)).not.toHaveBeenCalled();
    expect(shared.cleanups.get(second)).not.toHaveBeenCalled();

    update(<App ids={['second', 'first']} />);
    expect(shared.callback).toHaveBeenCalledTimes(2);
    expect(shared.active).toEqual(new Set([first, second]));
    expect(shared.cleanups.get(first)).not.toHaveBeenCalled();
    expect(shared.cleanups.get(second)).not.toHaveBeenCalled();
    if (hydrated) {
      expect(elementTree.getElementById('items').children.map(node => node.props.id)).toEqual(['second', 'first']);
    }

    update(<App ids={['second']} />);
    expect(shared.cleanups.get(first)).toHaveBeenCalledTimes(1);
    expect(shared.cleanups.get(second)).not.toHaveBeenCalled();
    expect(shared.active).toEqual(new Set([second]));
    expect(shared.callback).toHaveBeenCalledTimes(2);
    if (hydrated) {
      expect(elementTree.getElementById('items').children.map(node => node.props.id)).toEqual(['second']);
    }

    update(null);
    expect(shared.cleanups.get(first)).toHaveBeenCalledTimes(1);
    expect(shared.cleanups.get(second)).toHaveBeenCalledTimes(1);
    expect(shared.active.size).toBe(0);
    expect(shared.callback).toHaveBeenCalledTimes(2);
  });
});

describe('runDelayedUiOps helper', () => {
  it('should reset shouldDelayUiOps when no tasks queued', () => {
    // flush any queued tasks from previous tests
    backgroundSnapshotDocument.uiReady = true;
    runDelayedUiOps(backgroundSnapshotDocument);

    backgroundSnapshotDocument.uiReady = false;
    runDelayedUiOps(backgroundSnapshotDocument);
    expect(!backgroundSnapshotDocument.uiReady).toBe(false);
  });

  it('should clear pre-hydration delayed UI operations on destroyBackground even when unmount cleanup throws', () => {
    backgroundSnapshotDocument.uiReady = false;
    const invoke = vi.fn();
    vi.spyOn(lynx, 'createSelectorQuery').mockReturnValue({
      selectUniqueID: () => ({ invoke }),
    });

    const proxy = new RefProxy([1, 0], undefined, backgroundSnapshotDocument);
    proxy.invoke({ method: 'focus' }).exec();
    expect(invoke).not.toHaveBeenCalled();

    class ThrowingUnmount extends Component {
      componentWillUnmount() {
        throw new Error('unmount boom');
      }
      render() {
        return <view />;
      }
    }

    globalEnvManager.switchToBackground();
    render(<ThrowingUnmount />, __root);

    expect(() => destroyBackground()).toThrow('unmount boom');
    runDelayedUiOps(backgroundSnapshotDocument);

    expect(invoke).not.toHaveBeenCalled();
  });
});

describe('Snapshot ref selector error diagnostics', () => {
  it('enriches lookup failures on invoke while passing fields/path through and warning when fail is omitted in __DEV__', () => {
    const invokeQueue = [];
    const fieldsQueue = [];
    const pathQueue = [];
    const originalDev = globalThis.__DEV__;
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const reportErrorSpy = vi.spyOn(lynx, 'reportError').mockImplementation(() => {});

    vi.spyOn(lynx, 'createSelectorQuery').mockImplementation(() => ({
      select(selector) {
        return {
          invoke(options) {
            return {
              exec() {
                invokeQueue.push({ selector, options });
              },
            };
          },
          fields(fields, cb) {
            return {
              exec() {
                fieldsQueue.push({ selector, fields, cb });
              },
            };
          },
          path(cb) {
            return {
              exec() {
                pathQueue.push({ selector, cb });
              },
            };
          },
        };
      },
    }));

    const dispatchInvoke = (proxy, method, res) => {
      const fail = vi.fn();
      proxy.invoke({ method, fail }).exec();
      const req = invokeQueue.shift();
      req.options.fail(
        res === undefined
          ? { code: 2, data: `no node found for selector '${req.selector}'` }
          : res,
      );
      return fail.mock.calls[0][0];
    };

    try {
      globalThis.__DEV__ = false;

      const boxRef = createRef();
      function App() {
        return (
          <view>
            <view ref={boxRef} />
          </view>
        );
      }

      __root.__jsx = <App />;
      renderPage();
      globalEnvManager.switchToBackground();
      render(<App />, __root);
      lynx.getApp().OnLifecycleEvent(...globalThis.__OnLifecycleEvent.mock.calls[0]);
      globalThis.__OnLifecycleEvent.mockClear();

      const activeBoxNode = boxRef.current;

      expect(dispatchInvoke(activeBoxNode, 'boundingClientRect').data).toMatch(
        /^no node found for selector '\[react-ref--?\d+-0\]' \[ReactLynx ref: invoke\(boundingClientRect\), __snapshot_[^\]]+\]$/,
      );
      const methodNotFound = { code: 3, data: 'method not found' };
      expect(dispatchInvoke(activeBoxNode, 'boundingClientRect', methodNotFound)).toBe(methodNotFound);
      expect(dispatchInvoke(activeBoxNode, 'boundingClientRect', null)).toBeNull();

      // Omitted fail in production passes options through untouched; fields & path callbacks pass through untouched
      const rawOptions = { method: 'boundingClientRect' };
      activeBoxNode.invoke(rawOptions).exec();
      expect(invokeQueue.shift().options).toBe(rawOptions);

      const fieldsCb = vi.fn();
      activeBoxNode.fields({ id: true }, fieldsCb).exec();
      expect(fieldsQueue.shift().cb).toBe(fieldsCb);

      const pathCb = vi.fn();
      activeBoxNode.path(pathCb).exec();
      expect(pathQueue.shift().cb).toBe(pathCb);

      globalThis.__DEV__ = true;
      expect(dispatchInvoke(activeBoxNode, 'focus').data).toContain('ReactLynx ref exec() call stack');

      activeBoxNode.invoke({ method: 'boundingClientRect' }).exec();
      const omittedReq = invokeQueue.shift();
      omittedReq.options.fail({
        code: 2,
        data: `no node found for selector '${omittedReq.selector}'`,
      });
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls[0][0]).toMatch(
        /\[ReactLynx ref: invoke\(boundingClientRect\), __snapshot_[^\]]+\]/,
      );
      expect(warnSpy.mock.calls[0][0]).toContain('ReactLynx ref exec() call stack');
      expect(reportErrorSpy).toHaveBeenCalledTimes(1);
      expect(reportErrorSpy.mock.calls[0][0].name).toBe('INVOKE_ERROR');
      globalThis.__DEV__ = false;

      expect(dispatchInvoke(new RefProxy([999999, 1], undefined, backgroundSnapshotDocument), 'focus').data).toBe(
        `no node found for selector '[react-ref-999999-1]' [ReactLynx ref: invoke(focus)]`,
      );
    } finally {
      warnSpy.mockRestore();
      reportErrorSpy.mockRestore();
      globalThis.__DEV__ = originalDev;
    }
  });
});
