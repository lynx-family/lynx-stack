/*
// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
*/
import { Component, options, render } from 'preact';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createBackgroundSnapshotRoot, hydrateBackgroundSnapshotRoot } from '../../../src/snapshot/lifecycle/root';
import { replaceCommitHook } from '../../../src/snapshot/lifecycle/patch/commit';
import { injectUpdateMainThread } from '../../../src/snapshot/lifecycle/patch/updateMainThread';
import { globalCommitContext } from '../../../src/core/commit-context';
import { installComponentCompat } from '../../../src/core/component';
import {
  beginPipeline,
  globalPipelineOptions,
  markTiming,
  PipelineOrigins,
  resetTimingState,
  setPipeline,
} from '../../../src/core/performance';
import { initTimingAPI } from '../../../src/snapshot/lynx/performance';
import { __root } from '../../../src/root';
import { setupPage } from '../../../src/snapshot';
import { globalEnvManager } from '../utils/envManager';
import { elementTree, waitSchedule } from '../utils/nativeMethod';

beforeAll(() => {
  installComponentCompat();
  setupPage(__CreatePage('0', 0));
  injectUpdateMainThread();
  replaceCommitHook();
  initTimingAPI();
});

beforeEach(() => {
  globalEnvManager.resetEnv();
  SystemInfo.lynxSdkVersion = '3.1';
});

afterEach(() => {
  vi.restoreAllMocks();
  elementTree.clear();
  lynx.performance.__functionCallHistory = [];
});

describe('setState timing api', () => {
  it('accepts host pipeline metadata without React timing fields', () => {
    const mark = vi.spyOn(lynx.performance, '_markTiming');
    setPipeline({ needTimestamps: true });
    markTiming('mtsRenderStart');
    expect(mark).not.toHaveBeenCalled();

    const pipeline = { pipelineID: 'host-pipeline', needTimestamps: true };
    setPipeline(pipeline);
    markTiming('mtsRenderStart');
    expect(mark).toHaveBeenCalledWith('host-pipeline', 'mtsRenderStart');
    expect(pipeline).toEqual({ pipelineID: 'host-pipeline', needTimestamps: true });
    setPipeline(undefined);
  });

  it('does not stack timing hooks on repeated init', () => {
    const renderHook = options.renderComponent;
    const rootHook = options.__;

    initTimingAPI();

    expect(options.renderComponent).toBe(renderHook);
    expect(options.__).toBe(rootHook);
  });

  it('starts page timing for an empty Snapshot patch only after hydration', () => {
    globalEnvManager.switchToBackground();
    const page = __root.ownerDocument;
    const mark = vi.spyOn(lynx.performance, '_markTiming');
    mark.mockClear();
    page.patch = undefined;
    options.__({}, __root);
    expect(mark).not.toHaveBeenCalled();
    page.patch = [];
    options.__({}, __root);
    expect(mark.mock.calls).toEqual([['pipelineID', 'diffVdomStart']]);
    resetTimingState();
  });

  it('basic', async function() {
    let mtCallbacks = [];
    lynx.getNativeApp().callLepusMethod.mockImplementation((name, data, cb) => {
      mtCallbacks.push([name, data, cb]);
    });

    let comp;
    class Comp extends Component {
      state = {
        show: false,
      };
      render() {
        comp = this;
        return (
          <view>
            {this.state.show && <text>{1}</text>}
          </view>
        );
      }
    }

    __root.__jsx = <Comp />;
    renderPage();
    expect(__root.__element_root).toMatchInlineSnapshot(`
      <page
        cssId="default-entry-from-native:0"
      >
        <view />
      </page>
    `);

    globalEnvManager.switchToBackground();
    render(<Comp />, __root);

    // LifecycleConstant.firstScreen
    lynx.getApp().OnLifecycleEvent(...globalThis.__OnLifecycleEvent.mock.calls[0]);

    mtCallbacks = [];
    comp.setState({
      show: true,
      __lynx_timing_flag: '__lynx_timing_actual_fmp',
    });

    await waitSchedule();

    expect(lynx.getNativeApp().markTiming).toHaveBeenCalledTimes(3);
    expect(lynx.getNativeApp().markTiming).toHaveBeenNthCalledWith(
      1,
      '__lynx_timing_actual_fmp',
      'updateSetStateTrigger',
    );
    expect(lynx.getNativeApp().markTiming).toHaveBeenNthCalledWith(
      2,
      '__lynx_timing_actual_fmp',
      'updateDiffVdomStart',
    );
    expect(lynx.getNativeApp().markTiming).toHaveBeenNthCalledWith(
      3,
      '__lynx_timing_actual_fmp',
      'updateDiffVdomEnd',
    );

    expect(mtCallbacks[0][1]).toMatchInlineSnapshot(`
      {
        "data": "{"patchList":[{"id":3,"snapshotPatch":[0,"__snapshot_a94a8_test_2",3,0,null,4,3,4,0,1,1,3,4,null,0,1,-2,3,null,0]}],"flushOptions":{"__lynx_timing_flag":"__lynx_timing_actual_fmp"}}",
        "patchOptions": {
          "flowIds": [
            666,
          ],
          "pipelineOptions": {
            "dsl": "reactLynx",
            "needTimestamps": false,
            "pipelineID": "pipelineID",
            "pipelineOrigin": "updateTriggeredByBts",
            "stage": "update",
          },
          "reloadVersion": 0,
        },
      }
    `);

    globalEnvManager.switchToMainThread();
    rLynxChange(mtCallbacks[0][1]);
    expect(globalPipelineOptions).toBeUndefined();
    expect(__root.__element_root).toMatchInlineSnapshot(`
      <page
        cssId="default-entry-from-native:0"
      >
        <view>
          <text>
            <raw-text
              text={1}
            />
          </text>
        </view>
      </page>
    `);
    globalEnvManager.switchToBackground();
  });
});

describe('attribute timing api', () => {
  it('basic', async function() {
    let mtCallbacks = [];
    lynx.getNativeApp().callLepusMethod.mockImplementation((name, data, cb) => {
      mtCallbacks.push([name, data, cb]);
    });

    let comp;
    class Comp extends Component {
      state = {
        show: false,
      };
      render() {
        comp = this;
        return (
          <view>
            {this.state.show && <text __lynx_timing_flag={'__lynx_timing_actual_fmp'}>{1}</text>}
          </view>
        );
      }
    }

    globalEnvManager.switchToMainThread();
    __root.__jsx = <Comp />;
    renderPage();
    expect(__root.__element_root).toMatchInlineSnapshot(`
      <page
        cssId="default-entry-from-native:0"
      >
        <view />
      </page>
    `);

    globalEnvManager.switchToBackground();
    render(<Comp />, __root);
    // LifecycleConstant.firstScreen
    lynx.getApp().OnLifecycleEvent(...globalThis.__OnLifecycleEvent.mock.calls[0]);
    lynx.performance.__functionCallHistory = [];

    mtCallbacks = [];
    comp.setState({
      show: true,
    });
    await waitSchedule();
    expect(mtCallbacks[0][1]).toMatchInlineSnapshot(`
      {
        "data": "{"patchList":[{"id":6,"snapshotPatch":[0,"__snapshot_a94a8_test_4",3,4,3,[{"__ltf":"__lynx_timing_actual_fmp"}],0,null,4,3,4,0,1,1,3,4,null,0,1,-2,3,null,0]}]}",
        "patchOptions": {
          "flowIds": [
            666,
          ],
          "pipelineOptions": {
            "dsl": "reactLynx",
            "needTimestamps": true,
            "pipelineID": "pipelineID",
            "pipelineOrigin": "updateTriggeredByBts",
            "stage": "update",
          },
          "reloadVersion": 0,
        },
      }
    `);

    globalEnvManager.switchToMainThread();
    rLynxChange(mtCallbacks[0][1]);
    expect(globalPipelineOptions).toBeUndefined();
    expect(__root.__element_root).toMatchInlineSnapshot(`
      <page
        cssId="default-entry-from-native:0"
      >
        <view>
          <text
            __lynx_timing_flag="__lynx_timing_actual_fmp"
          >
            <raw-text
              text={1}
            />
          </text>
        </view>
      </page>
    `);

    expect(lynx.performance.__functionCallHistory).toMatchInlineSnapshot(`
      [
        [
          "_generatePipelineOptions",
        ],
        [
          "_onPipelineStart",
          "pipelineID",
          {
            "dsl": "reactLynx",
            "needTimestamps": true,
            "pipelineID": "pipelineID",
            "pipelineOrigin": "updateTriggeredByBts",
            "stage": "update",
          },
        ],
        [
          "_markTiming",
          "pipelineID",
          "diffVdomStart",
        ],
        [
          "_markTiming",
          "pipelineID",
          "diffVdomEnd",
        ],
        [
          "_markTiming",
          "pipelineID",
          "packChangesStart",
        ],
        [
          "_markTiming",
          "pipelineID",
          "packChangesEnd",
        ],
        [
          "_markTiming",
          "pipelineID",
          "mtsRenderStart",
        ],
        [
          "_markTiming",
          "pipelineID",
          "parseChangesStart",
        ],
        [
          "_markTiming",
          "pipelineID",
          "parseChangesEnd",
        ],
        [
          "_markTiming",
          "pipelineID",
          "patchChangesStart",
        ],
        [
          "_markTiming",
          "pipelineID",
          "patchChangesEnd",
        ],
        [
          "_markTiming",
          "pipelineID",
          "mtsRenderEnd",
        ],
      ]
    `);
  });

  it('with custom debounceRendering', async function() {
    let mtCallbacks = [];
    lynx.getNativeApp().callLepusMethod.mockImplementation((name, data, cb) => {
      mtCallbacks.push([name, data, cb]);
    });
    options.debounceRendering = setTimeout;

    let comp;
    class Comp extends Component {
      state = {
        show: false,
      };
      render() {
        comp = this;
        return (
          <view>
            {this.state.show && <text __lynx_timing_flag={'__lynx_timing_actual_fmp'}>{1}</text>}
          </view>
        );
      }
    }

    globalEnvManager.switchToMainThread();
    __root.__jsx = <Comp />;
    renderPage();
    expect(__root.__element_root).toMatchInlineSnapshot(`
      <page
        cssId="default-entry-from-native:0"
      >
        <view />
      </page>
    `);

    globalEnvManager.switchToBackground();
    render(<Comp />, __root);

    // LifecycleConstant.firstScreen
    lynx.getApp().OnLifecycleEvent(...globalThis.__OnLifecycleEvent.mock.calls[0]);
    lynx.performance.__functionCallHistory = [];

    mtCallbacks = [];
    comp.setState({
      show: true,
    });

    await waitSchedule();

    expect(lynx.performance.__functionCallHistory).toMatchInlineSnapshot(`
      [
        [
          "_generatePipelineOptions",
        ],
        [
          "_onPipelineStart",
          "pipelineID",
          {
            "dsl": "reactLynx",
            "needTimestamps": true,
            "pipelineID": "pipelineID",
            "pipelineOrigin": "updateTriggeredByBts",
            "stage": "update",
          },
        ],
        [
          "_markTiming",
          "pipelineID",
          "diffVdomStart",
        ],
        [
          "_markTiming",
          "pipelineID",
          "diffVdomEnd",
        ],
        [
          "_markTiming",
          "pipelineID",
          "packChangesStart",
        ],
        [
          "_markTiming",
          "pipelineID",
          "packChangesEnd",
        ],
      ]
    `);
    expect(mtCallbacks[0][1]).toMatchInlineSnapshot(`
      {
        "data": "{"patchList":[{"id":9,"snapshotPatch":[0,"__snapshot_a94a8_test_6",3,4,3,[{"__ltf":"__lynx_timing_actual_fmp"}],0,null,4,3,4,0,1,1,3,4,null,0,1,-2,3,null,0]}]}",
        "patchOptions": {
          "flowIds": [
            666,
          ],
          "pipelineOptions": {
            "dsl": "reactLynx",
            "needTimestamps": true,
            "pipelineID": "pipelineID",
            "pipelineOrigin": "updateTriggeredByBts",
            "stage": "update",
          },
          "reloadVersion": 0,
        },
      }
    `);

    globalEnvManager.switchToBackground();
  });

  it('in hydration', async function() {
    let mtCallbacks = [];
    lynx.getNativeApp().callLepusMethod.mockImplementation((name, data, cb) => {
      mtCallbacks.push([name, data, cb]);
    });

    let comp;
    class Comp extends Component {
      state = {
        show: false,
      };
      render() {
        comp = this;
        return (
          <view>
          </view>
        );
      }
    }

    globalEnvManager.switchToMainThread();
    __root.__jsx = <Comp />;
    renderPage();
    expect(__root.__element_root).toMatchInlineSnapshot(`
      <page
        cssId="default-entry-from-native:0"
      >
        <view />
      </page>
    `);
    lynx.performance.__functionCallHistory = [];

    globalEnvManager.switchToBackground();
    render(<Comp />, __root);

    mtCallbacks = [];
    // LifecycleConstant.firstScreen
    lynx.getApp().OnLifecycleEvent(...globalThis.__OnLifecycleEvent.mock.calls[0]);
    await waitSchedule();

    expect(lynx.performance.__functionCallHistory).toMatchInlineSnapshot(`
      [
        [
          "_generatePipelineOptions",
        ],
        [
          "_onPipelineStart",
          "pipelineID",
          {
            "dsl": "reactLynx",
            "needTimestamps": true,
            "pipelineID": "pipelineID",
            "pipelineOrigin": "reactLynxHydrate",
            "stage": "hydrate",
          },
        ],
        [
          "_bindPipelineIdWithTimingFlag",
          "pipelineID",
          "react_lynx_hydrate",
        ],
        [
          "_markTiming",
          "pipelineID",
          "hydrateParseSnapshotStart",
        ],
        [
          "_markTiming",
          "pipelineID",
          "hydrateParseSnapshotEnd",
        ],
        [
          "_markTiming",
          "pipelineID",
          "diffVdomStart",
        ],
        [
          "_markTiming",
          "pipelineID",
          "diffVdomEnd",
        ],
        [
          "_markTiming",
          "pipelineID",
          "packChangesStart",
        ],
        [
          "_markTiming",
          "pipelineID",
          "packChangesEnd",
        ],
      ]
    `);
    expect(mtCallbacks[0][1]).toMatchInlineSnapshot(`
      {
        "data": "{"patchList":[{"snapshotPatch":[],"id":11}]}",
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
      }
    `);

    globalEnvManager.switchToBackground();
  });

  it('should not record when other attributes updated', async function() {
    let mtCallbacks = [];
    lynx.getNativeApp().callLepusMethod.mockImplementation((name, data, cb) => {
      mtCallbacks.push([name, data, cb]);
    });

    let comp;
    class Comp extends Component {
      state = {
        xxx: 3,
      };
      render() {
        comp = this;
        return (
          <view>
            <text __lynx_timing_flag={'__lynx_timing_actual_fmp'} data-xxx={this.state.xxx}>{1}</text>
          </view>
        );
      }
    }

    globalEnvManager.switchToMainThread();
    __root.__jsx = <Comp />;
    renderPage();

    globalEnvManager.switchToBackground();
    render(<Comp />, __root);
    // LifecycleConstant.firstScreen
    lynx.getApp().OnLifecycleEvent(...globalThis.__OnLifecycleEvent.mock.calls[0]);
    lynx.performance.__functionCallHistory = [];

    // update xxx
    {
      mtCallbacks.length = 0;
      globalEnvManager.switchToBackground();
      comp.setState({
        xxx: 444,
      });
      await waitSchedule();

      expect(mtCallbacks[0][1]).toMatchInlineSnapshot(`
        {
          "data": "{"patchList":[{"id":14,"snapshotPatch":[3,-2,1,444]}]}",
          "patchOptions": {
            "flowIds": [
              666,
            ],
            "pipelineOptions": {
              "dsl": "reactLynx",
              "needTimestamps": false,
              "pipelineID": "pipelineID",
              "pipelineOrigin": "updateTriggeredByBts",
              "stage": "update",
            },
            "reloadVersion": 0,
          },
        }
      `);

      expect(lynx.performance.__functionCallHistory).toMatchInlineSnapshot(`
        [
          [
            "_generatePipelineOptions",
          ],
          [
            "_onPipelineStart",
            "pipelineID",
            {
              "dsl": "reactLynx",
              "needTimestamps": false,
              "pipelineID": "pipelineID",
              "pipelineOrigin": "updateTriggeredByBts",
              "stage": "update",
            },
          ],
          [
            "_markTiming",
            "pipelineID",
            "diffVdomStart",
          ],
        ]
      `);
    }
  });

  it('should work on the first screen', async function() {
    class Comp extends Component {
      render() {
        return (
          <view>
            <text __lynx_timing_flag={'__lynx_timing_actual_fmp'}>{1}</text>
          </view>
        );
      }
    }

    globalEnvManager.switchToMainThread();
    __root.__jsx = <Comp />;
    renderPage();

    expect(__root.__element_root).toMatchInlineSnapshot(`
      <page
        cssId="default-entry-from-native:0"
      >
        <view>
          <text
            __lynx_timing_flag="__lynx_timing_actual_fmp"
          >
            <raw-text
              text={1}
            />
          </text>
        </view>
      </page>
    `);
  });

  it('should work on invalid value', async function() {
    class Comp extends Component {
      render() {
        return (
          <view>
            <text __lynx_timing_flag={undefined}></text>
            <text __lynx_timing_flag={null}></text>
            <text __lynx_timing_flag={true}>{1}</text>
            <text __lynx_timing_flag={123}>{1}</text>
            <text __lynx_timing_flag={{}}>{1}</text>
          </view>
        );
      }
    }

    globalEnvManager.switchToMainThread();
    __root.__jsx = <Comp />;
    renderPage();

    expect(__root.__element_root).toMatchInlineSnapshot(`
      <page
        cssId="default-entry-from-native:0"
      >
        <view>
          <text />
          <text />
          <text
            __lynx_timing_flag={true}
          >
            <raw-text
              text={1}
            />
          </text>
          <text
            __lynx_timing_flag={123}
          >
            <raw-text
              text={1}
            />
          </text>
          <text
            __lynx_timing_flag={{}}
          >
            <raw-text
              text={1}
            />
          </text>
        </view>
      </page>
    `);
  });

  it('should work in spread', async function() {
    let mtCallbacks = [];
    lynx.getNativeApp().callLepusMethod.mockImplementation((name, data, cb) => {
      mtCallbacks.push([name, data, cb]);
    });

    let comp;
    class Comp extends Component {
      state = {
        show: false,
        xxx: 333,
      };
      render() {
        comp = this;
        return (
          <view>
            {this.state.show && (
              <text xxx={this.state.xxx} {...{ __lynx_timing_flag: '__lynx_timing_actual_fmp' }}>{1}</text>
            )}
          </view>
        );
      }
    }

    globalEnvManager.switchToMainThread();
    __root.__jsx = <Comp />;
    renderPage();

    globalEnvManager.switchToBackground();
    render(<Comp />, __root);
    // LifecycleConstant.firstScreen
    lynx.getApp().OnLifecycleEvent(...globalThis.__OnLifecycleEvent.mock.calls[0]);
    lynx.performance.__functionCallHistory = [];

    {
      mtCallbacks = [];
      comp.setState({
        show: true,
      });
      await waitSchedule();
      expect(mtCallbacks[0][1]).toMatchInlineSnapshot(`
        {
          "data": "{"patchList":[{"id":17,"snapshotPatch":[0,"__snapshot_a94a8_test_12",3,4,3,[{"xxx":333,"__lynx_timing_flag":"__lynx_timing_actual_fmp"}],0,null,4,3,4,0,1,1,3,4,null,0,1,-2,3,null,0]}]}",
          "patchOptions": {
            "flowIds": [
              666,
            ],
            "pipelineOptions": {
              "dsl": "reactLynx",
              "needTimestamps": true,
              "pipelineID": "pipelineID",
              "pipelineOrigin": "updateTriggeredByBts",
              "stage": "update",
            },
            "reloadVersion": 0,
          },
        }
      `);

      globalEnvManager.switchToMainThread();
      rLynxChange(mtCallbacks[0][1]);
      expect(__root.__element_root).toMatchInlineSnapshot(`
        <page
          cssId="default-entry-from-native:0"
        >
          <view>
            <text
              __lynx_timing_flag="__lynx_timing_actual_fmp"
              xxx={333}
            >
              <raw-text
                text={1}
              />
            </text>
          </view>
        </page>
      `);

      expect(lynx.performance.__functionCallHistory).toMatchInlineSnapshot(`
      [
        [
          "_generatePipelineOptions",
        ],
        [
          "_onPipelineStart",
          "pipelineID",
          {
            "dsl": "reactLynx",
            "needTimestamps": true,
            "pipelineID": "pipelineID",
            "pipelineOrigin": "updateTriggeredByBts",
            "stage": "update",
          },
        ],
        [
          "_markTiming",
          "pipelineID",
          "diffVdomStart",
        ],
        [
          "_markTiming",
          "pipelineID",
          "diffVdomEnd",
        ],
        [
          "_markTiming",
          "pipelineID",
          "packChangesStart",
        ],
        [
          "_markTiming",
          "pipelineID",
          "packChangesEnd",
        ],
        [
          "_markTiming",
          "pipelineID",
          "mtsRenderStart",
        ],
        [
          "_markTiming",
          "pipelineID",
          "parseChangesStart",
        ],
        [
          "_markTiming",
          "pipelineID",
          "parseChangesEnd",
        ],
        [
          "_markTiming",
          "pipelineID",
          "patchChangesStart",
        ],
        [
          "_markTiming",
          "pipelineID",
          "patchChangesEnd",
        ],
        [
          "_markTiming",
          "pipelineID",
          "mtsRenderEnd",
        ],
      ]
    `);
    }

    {
      globalEnvManager.switchToBackground();
      lynx.performance.__functionCallHistory = [];
      mtCallbacks = [];
      comp.setState({
        xxx: 666,
      });
      await waitSchedule();
      expect(mtCallbacks[0][1]).toMatchInlineSnapshot(`
        {
          "data": "{"patchList":[{"id":18,"snapshotPatch":[3,3,0,{"xxx":666,"__lynx_timing_flag":"__lynx_timing_actual_fmp"}]}]}",
          "patchOptions": {
            "flowIds": [
              666,
            ],
            "pipelineOptions": {
              "dsl": "reactLynx",
              "needTimestamps": false,
              "pipelineID": "pipelineID",
              "pipelineOrigin": "updateTriggeredByBts",
              "stage": "update",
            },
            "reloadVersion": 0,
          },
        }
      `);

      globalEnvManager.switchToMainThread();
      rLynxChange(mtCallbacks[0][1]);
      expect(__root.__element_root).toMatchInlineSnapshot(`
        <page
          cssId="default-entry-from-native:0"
        >
          <view>
            <text
              __lynx_timing_flag="__lynx_timing_actual_fmp"
              xxx={666}
            >
              <raw-text
                text={1}
              />
            </text>
          </view>
        </page>
      `);

      expect(lynx.performance.__functionCallHistory).toMatchInlineSnapshot(`
        [
          [
            "_generatePipelineOptions",
          ],
          [
            "_onPipelineStart",
            "pipelineID",
            {
              "dsl": "reactLynx",
              "needTimestamps": false,
              "pipelineID": "pipelineID",
              "pipelineOrigin": "updateTriggeredByBts",
              "stage": "update",
            },
          ],
          [
            "_markTiming",
            "pipelineID",
            "diffVdomStart",
          ],
        ]
      `);
    }
  });
});

describe('timing api compatibility', () => {
  it('basic', async function() {
    SystemInfo.lynxSdkVersion = '2.18';
    let mtCallbacks = [];
    lynx.getNativeApp().callLepusMethod.mockImplementation((name, data, cb) => {
      mtCallbacks.push([name, data, cb]);
    });

    let comp;
    class Comp extends Component {
      state = {
        show: false,
      };
      render() {
        comp = this;
        return (
          <view>
            {this.state.show && <text __lynx_timing_flag={'__lynx_timing_actual_fmp'}>{1}</text>}
          </view>
        );
      }
    }

    globalEnvManager.switchToMainThread();
    __root.__jsx = <Comp />;
    renderPage();
    globalEnvManager.switchToBackground();
    render(<Comp />, __root);
    // LifecycleConstant.firstScreen
    lynx.getApp().OnLifecycleEvent(...globalThis.__OnLifecycleEvent.mock.calls[0]);
    lynx.performance.__functionCallHistory = [];

    mtCallbacks = [];
    comp.setState({
      show: true,
    });
    await waitSchedule();
    globalEnvManager.switchToMainThread();
    rLynxChange(mtCallbacks[0][1]);

    expect(lynx.performance.__functionCallHistory).toMatchInlineSnapshot(`
      [
        [
          "_generatePipelineOptions",
        ],
        [
          "_onPipelineStart",
          "pipelineID",
        ],
        [
          "_markTiming",
          "pipelineID",
          "diffVdomStart",
        ],
        [
          "_markTiming",
          "pipelineID",
          "diffVdomEnd",
        ],
        [
          "_markTiming",
          "pipelineID",
          "packChangesStart",
        ],
        [
          "_markTiming",
          "pipelineID",
          "packChangesEnd",
        ],
        [
          "_markTiming",
          "pipelineID",
          "mtsRenderStart",
        ],
        [
          "_markTiming",
          "pipelineID",
          "parseChangesStart",
        ],
        [
          "_markTiming",
          "pipelineID",
          "parseChangesEnd",
        ],
        [
          "_markTiming",
          "pipelineID",
          "patchChangesStart",
        ],
        [
          "_markTiming",
          "pipelineID",
          "patchChangesEnd",
        ],
        [
          "_markTiming",
          "pipelineID",
          "mtsRenderEnd",
        ],
      ]
    `);
  });
});

describe('independent root timing isolation', () => {
  it('restores detached timing after an aborted independent render', () => {
    globalEnvManager.switchToBackground();
    function Broken() {
      throw new Error('aborted');
    }
    expect(() => render(<Broken />, createBackgroundSnapshotRoot({ dispatchPatch: vi.fn() }))).toThrow('aborted');
    new Component().setState({ __lynx_timing_flag: 'after_failure' });
    expect(lynx.getNativeApp().markTiming).toHaveBeenCalledWith('after_failure', 'updateSetStateTrigger');
    resetTimingState();
    delete globalCommitContext.flushOptions.__lynx_timing_flag;
  });

  it('isolates legacy flags set before Preact assigns the parent DOM', () => {
    globalEnvManager.switchToBackground();
    const checkpoints = [];
    class EarlyUpdate extends Component {
      constructor(props) {
        super(props);
        this.setState({ __lynx_timing_flag: 'constructor' });
        checkpoints.push(timing.mock.calls.slice());
      }
      componentWillMount() {
        this.setState({ __lynx_timing_flag: 'willMount' });
        checkpoints.push(timing.mock.calls.slice());
      }
      render() {
        return null;
      }
    }
    const timing = lynx.getNativeApp().markTiming;
    timing.mockClear();
    const shared = <EarlyUpdate />;
    Object.freeze(shared.props);
    render(shared, createBackgroundSnapshotRoot({ dispatchPatch: vi.fn() }));
    expect(timing).not.toHaveBeenCalled();
    render(shared, __root);
    const first = ['constructor', 'updateSetStateTrigger'];
    const second = ['willMount', 'updateSetStateTrigger'];
    expect(checkpoints).toEqual([[], [], [first], [first, second]]);
    resetTimingState();
  });

  it('keeps the outer constructor isolated after catching a nested render failure', () => {
    globalEnvManager.switchToBackground();
    const timing = lynx.getNativeApp().markTiming;
    function Broken() {
      throw new Error('inner');
    }
    class Outer extends Component {
      constructor(props) {
        super(props);
        expect(() => render(<Broken />, __root)).toThrow('inner');
        this.setState({ __lynx_timing_flag: 'outer' });
      }
      render() {
        return null;
      }
    }
    timing.mockClear();
    render(
      <view>
        <Outer />
      </view>,
      createBackgroundSnapshotRoot({ dispatchPatch: vi.fn() }),
    );
    expect(timing).not.toHaveBeenCalledWith('outer', 'updateSetStateTrigger');
  });

  it('does not start or leak page timing state when a root without timing renders or updates', async function() {
    let mtCallbacks = [];
    lynx.getNativeApp().callLepusMethod.mockImplementation((name, data, cb) => {
      mtCallbacks.push([name, data, cb]);
    });

    let pageComp;
    class PageComp extends Component {
      state = {
        show: false,
      };
      render() {
        pageComp = this;
        return (
          <view>
            {this.state.show && <text __lynx_timing_flag={'__lynx_timing_actual_fmp'}>{1}</text>}
          </view>
        );
      }
    }

    let rootComp;
    class RootComp extends Component {
      state = {
        show: false,
      };
      render() {
        rootComp = this;
        return (
          <view>
            {this.state.show && (
              <>
                <text __lynx_timing_flag={'root_direct_flag'}>{1}</text>
                <text {...{ __lynx_timing_flag: 'root_spread_flag' }}>{2}</text>
              </>
            )}
          </view>
        );
      }
    }

    globalEnvManager.switchToMainThread();
    __root.__jsx = <PageComp />;
    renderPage();

    globalEnvManager.switchToBackground();
    render(<PageComp />, __root);
    lynx.getApp().OnLifecycleEvent(...globalThis.__OnLifecycleEvent.mock.calls[0]);
    lynx.performance.__functionCallHistory = [];
    lynx.getNativeApp().markTiming.mockClear();
    mtCallbacks = [];

    const rootCommits = [];
    const hostRoot = createBackgroundSnapshotRoot({
      dispatchPatch(payload, onApplied) {
        rootCommits.push(payload);
        onApplied();
      },
    });

    render(<RootComp />, hostRoot);
    hydrateBackgroundSnapshotRoot(hostRoot, { id: -100, type: 'root' });

    rootComp.setState({
      show: true,
      __lynx_timing_flag: 'root_legacy_flag',
    });
    await waitSchedule();

    expect(rootCommits).toHaveLength(2);
    expect(lynx.performance.__functionCallHistory).toEqual([]);
    expect(lynx.getNativeApp().markTiming).not.toHaveBeenCalled();
    expect(globalPipelineOptions).toBeUndefined();
    expect(globalCommitContext.flushOptions.__lynx_timing_flag).toBeUndefined();

    // Even if a page pipeline is currently active, a root without timing must
    // not flip needTimestamps on the page pipeline.
    beginPipeline(false, PipelineOrigins.updateTriggeredByBts);
    try {
      expect(globalPipelineOptions?.needTimestamps).toBe(false);
      render(
        <view>
          <text __lynx_timing_flag={'root_direct_flag_2'}>{1}</text>
          <text {...{ __lynx_timing_flag: 'root_spread_flag_2' }}>{2}</text>
        </view>,
        hostRoot,
      );
      expect(globalPipelineOptions?.needTimestamps).toBe(false);
    } finally {
      setPipeline(undefined);
    }

    // Updating a timing flag on the page root without an active pipeline is a safe no-op.
    setPipeline(undefined);
    expect(globalPipelineOptions).toBeUndefined();
    __root.ownerDocument.createElement('view').setAttribute('values', [{ __ltf: 'no_pipeline_flag' }]);
    expect(globalPipelineOptions).toBeUndefined();

    // Legacy setState timing still tracks components without an attached ownerDocument.
    const detachedComp = new Component();
    detachedComp.setState({ __lynx_timing_flag: 'detached_legacy_flag' });
    expect(globalCommitContext.flushOptions.__lynx_timing_flag).toBe('detached_legacy_flag');
    expect(lynx.getNativeApp().markTiming).toHaveBeenCalledWith('detached_legacy_flag', 'updateSetStateTrigger');
    globalCommitContext.flushOptions.__lynx_timing_flag = undefined;
    resetTimingState();
    lynx.getNativeApp().markTiming.mockClear();

    // Subsequent default page updates still record their own pipeline cleanly.
    lynx.performance.__functionCallHistory = [];
    pageComp.setState({ show: true });
    await waitSchedule();

    expect(lynx.getNativeApp().markTiming).not.toHaveBeenCalled();
    expect(globalPipelineOptions).toBeUndefined();
    expect(mtCallbacks).toHaveLength(1);
    expect(mtCallbacks[0][1].patchOptions.pipelineOptions).toMatchObject({
      dsl: 'reactLynx',
      needTimestamps: true,
      pipelineID: 'pipelineID',
      pipelineOrigin: 'updateTriggeredByBts',
      stage: 'update',
    });
    expect(lynx.performance.__functionCallHistory.map(([name, ...rest]) => [name, ...rest.slice(0, 2)])).toEqual([
      ['_generatePipelineOptions'],
      ['_onPipelineStart', 'pipelineID', expect.objectContaining({ needTimestamps: true })],
      ['_markTiming', 'pipelineID', 'diffVdomStart'],
      ['_markTiming', 'pipelineID', 'diffVdomEnd'],
      ['_markTiming', 'pipelineID', 'packChangesStart'],
      ['_markTiming', 'pipelineID', 'packChangesEnd'],
    ]);
  });
});
