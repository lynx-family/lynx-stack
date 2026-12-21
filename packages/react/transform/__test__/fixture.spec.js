// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { formatMessages } from 'esbuild';
import { describe, expect, it } from 'vitest';

import { transformBundleResult, transformReactLynx } from '../main.js';

const TEST_FILENAMES = {
  uiSourceMap: '/path/to/src/ui-source-map.js',
};
const TEST_SNAPSHOT_FILENAMES = {
  uiSourceMap: 'src/ui-source-map.js',
};

describe('transform builtin attribute names', () => {
  it('should transform explicit attributes in the async transform task', async () => {
    const result = await transformReactLynx(
      'const node = <view textMaxline={2} onClick={() => {}} onCatchTap={() => {}} onReady={() => {}} {...spread} />;',
      {
        mode: 'test',
        pluginName: '',
        filename: 'test.jsx',
        sourcemap: false,
        cssScope: false,
        snapshot: false,
        jsx: true,
        directiveDCE: false,
        defineDCE: false,
        shake: false,
        compat: false,
        worklet: false,
        refresh: false,
        experimental_transformBuiltinAttributeNames: true,
      },
    );

    expect(result.errors).toEqual([]);
    expect(result.code).toContain('text-maxline');
    expect(result.code).not.toContain('textMaxline');
    expect(result.code).toContain('bindtap');
    expect(result.code).toContain('catchtap');
    expect(result.code).toContain('bindready');
    expect(result.code).not.toContain('onClick');
    expect(result.code).not.toContain('onCatchTap');
    expect(result.code).not.toContain('onReady');
    expect(result.code).toContain('...spread');
  });

  it('should apply serializable custom rules in the async transform task', async () => {
    const result = await transformReactLynx(
      'const node = <view textMaxline={2} tailColorConvert accessibilityLabel="label" {...spread} />;',
      {
        mode: 'test',
        pluginName: '',
        filename: 'test.jsx',
        sourcemap: false,
        cssScope: false,
        snapshot: false,
        jsx: true,
        directiveDCE: false,
        defineDCE: false,
        shake: false,
        compat: false,
        worklet: false,
        refresh: false,
        experimental_transformBuiltinAttributeNames: {
          mode: 'dash-case',
          preserve: ['tailColorConvert'],
          rename: {
            textMaxline: 'custom-maxline',
          },
        },
      },
    );

    expect(result.errors).toEqual([]);
    expect(result.code).toContain('custom-maxline');
    expect(result.code).toContain('tailColorConvert');
    expect(result.code).toContain('accessibility-label');
    expect(result.code).toContain('...spread');
  });

  it('should allow builtin event conversion to run without compat event conversion', async () => {
    const result = await transformReactLynx(
      'const node = <view onClick={() => {}} onCatchTap={() => {}} onReady={() => {}} />;',
      {
        mode: 'test',
        pluginName: '',
        filename: 'test.jsx',
        sourcemap: false,
        cssScope: false,
        snapshot: false,
        jsx: true,
        directiveDCE: false,
        defineDCE: false,
        shake: false,
        compat: {
          target: 'MIXED',
          componentsPkg: ['@lynx-js/react-components'],
          oldRuntimePkg: ['@lynx-js/react-runtime'],
          newRuntimePkg: '@lynx-js/react',
          additionalComponentAttributes: [],
          addComponentElement: false,
          simplifyCtorLikeReactLynx2: false,
          transformLegacyEventAttributeNames: false,
          disableDeprecatedWarning: false,
        },
        worklet: false,
        refresh: false,
        experimental_transformBuiltinAttributeNames: true,
      },
    );

    expect(result.errors).toEqual([]);
    expect(result.code).toContain('bindtap');
    expect(result.code).toContain('catchtap');
    expect(result.code).toContain('bindready');
    expect(result.code).not.toContain('bindcatchtap');
    expect(result.code).not.toContain('onClick');
    expect(result.code).not.toContain('onCatchTap');
    expect(result.code).not.toContain('onReady');
  });
});

describe('shake', () => {
  it('should match', async () => {
    const inputContent = `
import { Component } from "@lynx-js/react-runtime";
export class A extends Component {
    d = 1
    c = 2
    renderA(){
        this.c = 1;
        this.renderB()
    }
    renderB(){}
    renderC(){}
    render(){
    }
}`;
    const result = await transformReactLynx(inputContent);
    expect(result.code).toMatchInlineSnapshot(`
      "import { Component } from "@lynx-js/react-runtime";
      export class A extends Component {
          d = 1;
          c = 2;
          renderA() {
              this.c = 1;
              this.renderB();
          }
          renderB() {}
          renderC() {}
          render() {}
      }
      "
    `);
  });

  it('should shake with/without jsx transform', async () => {
    const inputContent = `
import { Component } from "@lynx-js/react-runtime";
export class A extends Component {
    d = 1
    c = 2
    renderA(){
        this.c = 1;
        this.renderB()
    }
    renderB(){}
    renderC(){}
    render(){
      return <view/>
    }
}`;

    // eslint-disable-next-line unicorn/consistent-function-scoping
    const __cfg = (jsx) => ({
      mode: 'test',
      pluginName: '',
      filename: '',
      sourcemap: false,
      cssScope: false,
      jsx,
      directiveDCE: false,
      defineDCE: false,
      shake: true,
      compat: true,
      worklet: false,
      refresh: false,
    });

    const result = await transformReactLynx(inputContent, __cfg(true));
    expect(result.code).toMatchInlineSnapshot(`
      "import { jsx as _jsx } from "@lynx-js/react/jsx-runtime";
      import * as ReactLynx from "@lynx-js/react";
      import { Component } from "@lynx-js/react/legacy-react-runtime";
      const __snapshot_da39a_test_1 = "__snapshot_da39a_test_1";
      ReactLynx.snapshotCreatorMap[__snapshot_da39a_test_1] = (__snapshot_da39a_test_1)=>ReactLynx.createSnapshot(__snapshot_da39a_test_1, function() {
              const pageId = ReactLynx.__pageId;
              const el = __CreateView(pageId);
              return [
                  el
              ];
          }, null, null, undefined, globDynamicComponentEntry, null, true);
      export class A extends Component {
          render() {
              return /*#__PURE__*/ _jsx(__snapshot_da39a_test_1, {});
          }
      }
      "
    `);

    const result2 = await transformReactLynx(inputContent, __cfg(false));
    expect(result2.code).toMatchInlineSnapshot(`
      "import { jsx as _jsx } from "@lynx-js/react/jsx-runtime";
      import * as ReactLynx from "@lynx-js/react";
      import { Component } from "@lynx-js/react/legacy-react-runtime";
      const __snapshot_da39a_test_1 = "__snapshot_da39a_test_1";
      ReactLynx.snapshotCreatorMap[__snapshot_da39a_test_1] = (__snapshot_da39a_test_1)=>ReactLynx.createSnapshot(__snapshot_da39a_test_1, function() {
              const pageId = ReactLynx.__pageId;
              const el = __CreateView(pageId);
              return [
                  el
              ];
          }, null, null, undefined, globDynamicComponentEntry, null, true);
      export class A extends Component {
          render() {
              return /*#__PURE__*/ _jsx(__snapshot_da39a_test_1, {});
          }
      }
      "
    `);
  });
});

describe('ui source map', () => {
  it('should use the top-level filename for exported uiSourceMapRecords', async () => {
    const result = await transformReactLynx('const node = <view />;', {
      mode: 'test',
      pluginName: '',
      filename: TEST_FILENAMES.uiSourceMap,
      sourcemap: false,
      cssScope: false,
      snapshot: {
        preserveJsx: false,
        runtimePkg: '@lynx-js/react',
        jsxImportSource: '@lynx-js/react',
        filename: TEST_SNAPSHOT_FILENAMES.uiSourceMap,
        target: 'MIXED',
        enableUiSourceMap: true,
      },
      jsx: true,
      directiveDCE: false,
      defineDCE: false,
      shake: false,
      compat: false,
      worklet: false,
      refresh: false,
    });

    expect(result.uiSourceMapRecords).toMatchInlineSnapshot(`
      [
        {
          "columnNumber": 14,
          "filename": "/path/to/src/ui-source-map.js",
          "lineNumber": 1,
          "snapshotId": "__snapshot_cf7b3_test_1",
          "uiSourceMap": 222048564,
        },
      ]
    `);
  });
});

describe('element template', () => {
  it('should export compiled element templates when enabled', async () => {
    const result = await transformReactLynx('const node = <view className="foo" />;', {
      mode: 'test',
      pluginName: '',
      filename: 'test.js',
      sourcemap: false,
      cssScope: false,
      elementTemplate: {
        preserveJsx: false,
        runtimePkg: '@lynx-js/react',
        filename: 'test.js',
        target: 'LEPUS',
      },
      jsx: true,
      directiveDCE: false,
      defineDCE: false,
      shake: false,
      compat: true,
      worklet: false,
      refresh: false,
    });

    expect(Array.isArray(result.elementTemplates)).toBe(true);
    const template = result.elementTemplates?.[0];
    expect(template?.templateId).toEqual(expect.any(String));
    expect(template?.templateId.length).toBeGreaterThan(0);
    expect(template?.compiledTemplate).toEqual(expect.any(Object));
    expect(Array.isArray(template?.compiledTemplate)).toBe(false);
    expect(template?.sourceFile).toEqual(expect.any(String));
  });

  it('should not bridge legacy snapshot ET flags into the new ET plugin path', async () => {
    const result = await transformReactLynx('const node = <view className="foo" />;', {
      mode: 'test',
      pluginName: '',
      filename: 'test.js',
      sourcemap: false,
      cssScope: false,
      snapshot: {
        preserveJsx: false,
        runtimePkg: '@lynx-js/react',
        filename: 'test.js',
        target: 'LEPUS',
        enableElementTemplate: true,
      },
      jsx: true,
      directiveDCE: false,
      defineDCE: false,
      shake: false,
      compat: true,
      worklet: false,
      refresh: false,
    });

    expect(result.elementTemplates).toBeUndefined();
  });

  it('should return an empty template list when element template emits no assets', async () => {
    const result = await transformReactLynx('const value = 1;', {
      mode: 'test',
      pluginName: '',
      filename: 'test.js',
      sourcemap: false,
      cssScope: false,
      elementTemplate: {
        preserveJsx: false,
        runtimePkg: '@lynx-js/react',
        filename: 'test.js',
        target: 'LEPUS',
      },
      jsx: true,
      directiveDCE: false,
      defineDCE: false,
      shake: false,
      compat: true,
      worklet: false,
      refresh: false,
    });

    expect(result.elementTemplates).toEqual([]);
  });

  it('should lower list as an exact typed host in element template mode', async () => {
    const result = await transformReactLynx(
      `
        const node = (
          <list id={listId} className="feed">
            <list-item key="a" item-key={firstKey} full-span />
            <list-item key="b" item-key={secondKey} recyclable />
          </list>
        );
      `,
      {
        mode: 'test',
        pluginName: '',
        filename: 'test.js',
        sourcemap: false,
        cssScope: false,
        elementTemplate: {
          preserveJsx: false,
          runtimePkg: '@lynx-js/react',
          filename: 'test.js',
          target: 'LEPUS',
        },
        jsx: true,
        directiveDCE: false,
        defineDCE: false,
        shake: false,
        compat: true,
        worklet: false,
        refresh: false,
      },
    );

    expect(result.elementTemplates?.some(template => template.compiledTemplate.type === 'list')).toBe(false);
    expect(result.elementTemplates?.some(template => template.compiledTemplate.type === 'list-item')).toBe(true);
    expect(result.code).toMatchInlineSnapshot(`
      "import { jsx as _jsx } from "react/jsx-runtime";
      import * as ReactLynxInternal from "@lynx-js/react/element-template/internal";
      const _et_bundle = globDynamicComponentEntry;
      /*#__PURE__*/ _jsx("list", {
          attributes: {
              "id": listId,
              "class": "feed"
          },
          $0: [
              /*#__PURE__*/ ((_et_attrs)=>ReactLynxInternal.__etHost("_et_4f796f70cdd7", _et_bundle, "a", _et_attrs, void 0, {
                      "item-key": _et_attrs[0],
                      "full-span": true
                  }))([
                  firstKey
              ]),
              /*#__PURE__*/ ((_et_attrs)=>ReactLynxInternal.__etHost("_et_b8da8bac988e", _et_bundle, "b", _et_attrs, void 0, {
                      "item-key": _et_attrs[0],
                      "recyclable": true
                  }))([
                  secondKey
              ])
          ]
      });
      "
    `);
  });

  it('should evaluate dynamic list-item platform attrs, spread, and multiple child slots once on JS target', async () => {
    const result = await transformReactLynx(
      `
        const node = (
          <list>
            <list-item key={getKey()} item-key={getItemKey()} {...getProps()}>
              <text>{getFirst()}</text>
              <text>{getSecond()}</text>
            </list-item>
          </list>
        );
      `,
      {
        mode: 'test',
        pluginName: '',
        filename: 'test.js',
        sourcemap: false,
        cssScope: false,
        elementTemplate: {
          preserveJsx: false,
          runtimePkg: '@lynx-js/react',
          filename: 'test.js',
          target: 'JS',
        },
        jsx: true,
        directiveDCE: false,
        defineDCE: false,
        shake: false,
        compat: true,
        worklet: false,
        refresh: false,
      },
    );

    expect(result.errors).toEqual([]);
    expect(result.code.match(/getKey\(\)/g)).toHaveLength(1);
    expect(result.code.match(/getItemKey\(\)/g)).toHaveLength(1);
    expect(result.code.match(/getProps\(\)/g)).toHaveLength(1);
    expect(result.code.match(/getFirst\(\)/g)).toHaveLength(1);
    expect(result.code.match(/getSecond\(\)/g)).toHaveLength(1);
    expect(result.code).toContain('(_et_key, _et_attrs, _et_child_0, _et_child_1)=>');
    expect(result.code).toContain('"item-key": _et_attrs[0]');
    expect(result.code).toContain('..._et_attrs[1]');
    expect(result.code).toContain('$0: _et_child_0');
    expect(result.code).toContain('$1: _et_child_1');
  });

  it('should keep deferred list items on the existing unsupported component path in element template mode', async () => {
    const result = await transformReactLynx('const node = <list><list-item defer item-key="1" /></list>;', {
      mode: 'test',
      pluginName: '',
      filename: 'test.js',
      sourcemap: false,
      cssScope: false,
      elementTemplate: {
        preserveJsx: false,
        runtimePkg: '@lynx-js/react',
        filename: 'test.js',
        target: 'LEPUS',
      },
      jsx: true,
      directiveDCE: false,
      defineDCE: false,
      shake: false,
      compat: true,
      worklet: false,
      refresh: false,
    });

    expect(result.errors).toEqual([]);
    expect(result.code).toContain('DeferredListItem');
    expect(result.code).toContain('_jsx("list", {');
    expect(result.elementTemplates?.some(template => template.compiledTemplate.type === 'list')).toBe(false);
  });

  it('should warn when snapshot and element template are both explicitly enabled', async () => {
    const result = await transformReactLynx('const node = <view />;', {
      mode: 'test',
      pluginName: '',
      filename: 'test.js',
      sourcemap: false,
      cssScope: false,
      snapshot: true,
      elementTemplate: true,
      jsx: true,
      directiveDCE: false,
      defineDCE: false,
      shake: false,
      compat: true,
      worklet: false,
      refresh: false,
    });

    expect(result.elementTemplates).toEqual(expect.any(Array));
    expect(result.warnings).toEqual([
      expect.objectContaining({
        text: expect.stringContaining('elementTemplate'),
      }),
    ]);
  });
});

describe('jsx', () => {
  it('should allow JSXNamespace', async () => {
    const result = await transformReactLynx('const jsx = <Foo main-thread:foo={foo} />', {
      pluginName: '',
      filename: '',
      sourceFileName: '',
      defineDCE: true,
      sourcemap: false,
      compat: false,
      jsx: true,
      shake: true,
      cssScope: false,
      refresh: false,
      directiveDCE: {
        target: 'LEPUS',
      },
      worklet: true,
      experimental_moduleCompress: false,
    });

    expect(result).toMatchInlineSnapshot(`
      {
        "code": "import { jsx as _jsx } from "@lynx-js/react/jsx-runtime";
      /*#__PURE__*/ _jsx(Foo, {
          "main-thread:foo": foo
      });
      ",
        "definesForSnapshot": [],
        "definesForWorklet": [],
        "errors": [],
        "runtimeRequirements": {
          "mainThreadProgrammability": false,
        },
        "uiSourceMapRecords": [],
        "warnings": [],
      }
    `);
  });

  it('<list-item defer item-key="1" />', async () => {
    const result = await transformReactLynx('const jsx = <list><list-item defer item-key="1" /></list>;', {
      pluginName: '',
      filename: '',
      sourceFileName: '',
      defineDCE: true,
      sourcemap: false,
      compat: false,
      jsx: true,
      shake: true,
      cssScope: false,
      refresh: false,
      directiveDCE: {
        target: 'LEPUS',
      },
      worklet: true,
      experimental_moduleCompress: false,
    });

    expect(result).toMatchInlineSnapshot(`
      {
        "code": "import { jsx as _jsx } from "@lynx-js/react/jsx-runtime";
      import * as ReactLynx from "@lynx-js/react";
      import * as ReactLynxRuntimeComponents from '@lynx-js/react/runtime-components';
      const __snapshot_da39a_04d8c_2 = "__snapshot_da39a_04d8c_2";
      ReactLynx.snapshotCreatorMap[__snapshot_da39a_04d8c_2] = (__snapshot_da39a_04d8c_2)=>ReactLynx.createSnapshot(__snapshot_da39a_04d8c_2, function() {
              const pageId = ReactLynx.__pageId;
              const el = __CreateElement("list-item", pageId);
              return [
                  el
              ];
          }, [
              (snapshot, index, oldValue)=>ReactLynx.updateListItemPlatformInfo(snapshot, index, oldValue, 0)
          ], ReactLynx.__DynamicPartSlotV2_0, undefined, globDynamicComponentEntry, null, true);
      const __snapshot_da39a_04d8c_1 = "__snapshot_da39a_04d8c_1";
      ReactLynx.snapshotCreatorMap[__snapshot_da39a_04d8c_1] = (__snapshot_da39a_04d8c_1)=>ReactLynx.createSnapshot(__snapshot_da39a_04d8c_1, function(snapshotInstance) {
              const pageId = ReactLynx.__pageId;
              const el = ReactLynx.snapshotCreateList(pageId, snapshotInstance, 0);
              return [
                  el
              ];
          }, null, [
              [
                  ReactLynx.__DynamicPartListSlotV2,
                  0
              ]
          ], undefined, globDynamicComponentEntry, null, true);
      /*#__PURE__*/ _jsx(__snapshot_da39a_04d8c_1, {
          $0: /*#__PURE__*/ _jsx(ReactLynxRuntimeComponents.DeferredListItem, {
              renderListItem: (__c)=>_jsx(__snapshot_da39a_04d8c_2, {
                      values: [
                          {
                              "item-key": "1"
                          }
                      ],
                      __listItemPlatformInfoIndex: 0,
                      $0: __c
                  }),
              renderChildren: ()=>[],
              defer: true
          })
      });
      ",
        "definesForSnapshot": [
          {
            "code": "const __snapshot_da39a_04d8c_2 = "__snapshot_da39a_04d8c_2";
      ReactLynx.snapshotCreatorMap[__snapshot_da39a_04d8c_2] = (__snapshot_da39a_04d8c_2)=>ReactLynx.createSnapshot(__snapshot_da39a_04d8c_2, function() {
              const pageId = ReactLynx.__pageId;
              const el = __CreateElement("list-item", pageId);
              return [
                  el
              ];
          }, [
              (snapshot, index, oldValue)=>ReactLynx.updateListItemPlatformInfo(snapshot, index, oldValue, 0)
          ], ReactLynx.__DynamicPartSlotV2_0, undefined, globDynamicComponentEntry, null, true);
      ",
            "id": "__snapshot_da39a_04d8c_2",
          },
          {
            "code": "const __snapshot_da39a_04d8c_1 = "__snapshot_da39a_04d8c_1";
      ReactLynx.snapshotCreatorMap[__snapshot_da39a_04d8c_1] = (__snapshot_da39a_04d8c_1)=>ReactLynx.createSnapshot(__snapshot_da39a_04d8c_1, function(snapshotInstance) {
              const pageId = ReactLynx.__pageId;
              const el = ReactLynx.snapshotCreateList(pageId, snapshotInstance, 0);
              return [
                  el
              ];
          }, null, [
              [
                  ReactLynx.__DynamicPartListSlotV2,
                  0
              ]
          ], undefined, globDynamicComponentEntry, null, true);
      ",
            "id": "__snapshot_da39a_04d8c_1",
          },
        ],
        "definesForWorklet": [],
        "errors": [],
        "runtimeRequirements": {
          "mainThreadProgrammability": false,
        },
        "uiSourceMapRecords": [],
        "warnings": [],
      }
    `);
  });

  it('<list-item> with dynamic key and spread attributes', async () => {
    const result = await transformReactLynx(
      `
      const jsx = (
        <list>
          <list-item key={dynamicKey} item-key="hello-world" {...{ 'estimated-height-px': '10px' }}>
            <text>123</text>
          </list-item>
        </list>
      );
      `,
      {
        pluginName: '',
        filename: '',
        sourceFileName: '',
        defineDCE: true,
        sourcemap: false,
        compat: false,
        jsx: true,
        shake: true,
        cssScope: false,
        refresh: false,
        directiveDCE: {
          target: 'LEPUS',
        },
        worklet: true,
        experimental_moduleCompress: false,
      },
    );

    expect(result.code).toMatchInlineSnapshot(`
      "import { jsx as _jsx } from "@lynx-js/react/jsx-runtime";
      import * as ReactLynx from "@lynx-js/react";
      const __snapshot_da39a_5e2e0_2 = "__snapshot_da39a_5e2e0_2";
      ReactLynx.snapshotCreatorMap[__snapshot_da39a_5e2e0_2] = (__snapshot_da39a_5e2e0_2)=>ReactLynx.createSnapshot(__snapshot_da39a_5e2e0_2, function() {
              const pageId = ReactLynx.__pageId;
              const el = __CreateElement("list-item", pageId);
              const el1 = __CreateText(pageId);
              __AppendElement(el, el1);
              const el2 = __CreateRawText("123");
              __AppendElement(el1, el2);
              return [
                  el,
                  el1,
                  el2
              ];
          }, [
              (snapshot, index, oldValue)=>ReactLynx.updateSpread(snapshot, index, oldValue, 0, true)
          ], null, undefined, globDynamicComponentEntry, [
              0
          ], true);
      const __snapshot_da39a_5e2e0_1 = "__snapshot_da39a_5e2e0_1";
      ReactLynx.snapshotCreatorMap[__snapshot_da39a_5e2e0_1] = (__snapshot_da39a_5e2e0_1)=>ReactLynx.createSnapshot(__snapshot_da39a_5e2e0_1, function(snapshotInstance) {
              const pageId = ReactLynx.__pageId;
              const el = ReactLynx.snapshotCreateList(pageId, snapshotInstance, 0);
              return [
                  el
              ];
          }, null, [
              [
                  ReactLynx.__DynamicPartListSlotV2,
                  0
              ]
          ], undefined, globDynamicComponentEntry, null, true);
      /*#__PURE__*/ _jsx(__snapshot_da39a_5e2e0_1, {
          $0: /*#__PURE__*/ _jsx(__snapshot_da39a_5e2e0_2, {
              values: [
                  {
                      "item-key": "hello-world",
                      'estimated-height-px': '10px',
                      __spread: true
                  }
              ],
              __listItemPlatformInfoIndex: 0
          }, dynamicKey)
      });
      "
    `);
  });
});

describe('errors and warnings', () => {
  it('should handle error', async () => {
    const result = await transformReactLynx(`<view>;`);
    expect(result).toMatchInlineSnapshot(`
      {
        "code": "",
        "errors": [
          {
            "location": {
              "column": 7,
              "file": "",
              "length": 0,
              "line": 1,
              "lineText": "<view>;",
            },
            "pluginName": "",
            "text": "Expected '</', got '<eof>'",
          },
        ],
        "runtimeRequirements": {
          "mainThreadProgrammability": false,
        },
        "uiSourceMapRecords": [],
        "warnings": [],
      }
    `);
  });

  it('should nodiff compat', async () => {
    const result = await transformReactLynx(
      `
import { View } from "@lynx-js/react-components";
import { Unused } from "@lynx-js/react-components";
import { Component } from "@lynx-js/react-runtime";
Component, View
`,
      {
        pluginName: '',
        filename: '',
        sourcemap: false,
        cssScope: false,
        jsx: {
          runtimePkg: '@lynx-js/react-runtime',
          filename: '',
          target: 'MIXED',
        },
        directiveDCE: false,
        defineDCE: false,
        shake: false,
        compat: true,
        worklet: false,
        refresh: false,
      },
    );

    expect(result).toMatchInlineSnapshot(`
      {
        "code": "import { Component } from "@lynx-js/react/legacy-react-runtime";
      Component, View;
      ",
        "definesForSnapshot": [],
        "definesForWorklet": [],
        "errors": [],
        "runtimeRequirements": {
          "mainThreadProgrammability": false,
        },
        "uiSourceMapRecords": [],
        "warnings": [
          {
            "location": {
              "column": 0,
              "file": "",
              "length": 49,
              "line": 2,
              "lineText": "import { View } from "@lynx-js/react-components";",
            },
            "pluginName": "",
            "text": "DEPRECATED: old package "@lynx-js/react-components" is removed",
          },
          {
            "location": {
              "column": 0,
              "file": "",
              "length": 51,
              "line": 4,
              "lineText": "import { Component } from "@lynx-js/react-runtime";",
            },
            "pluginName": "",
            "text": "DEPRECATED: old runtime package "@lynx-js/react-runtime" is changed to "@lynx-js/react"",
          },
        ],
      }
    `);
  });

  it('should format message', async () => {
    const result = await transformReactLynx(`<view style="invalid: true;"/>;`);
    // Should not have `__AddInlineStyle`
    expect(result.code).not.toContain(`__AddInlineStyle`);
    // Should have __SetInlineStyles(element, "invalid: true")
    expect(result.code).toContain('invalid: true');
    expect(
      await formatMessages(result.warnings, { kind: 'warning', color: false }),
    ).toMatchInlineSnapshot(`[]`);
  });

  it('should not warn JSXSpread when not enable addComponentElement', async () => {
    const { formatMessages } = await import('esbuild');

    const cfg = {
      pluginName: '',
      filename: '',
      sourcemap: false,
      cssScope: false,
      jsx: {
        runtimePkg: '@lynx-js/react-runtime',
        filename: '',
        target: 'MIXED',
      },
      directiveDCE: false,
      defineDCE: false,
      shake: false,
      compat: {
        target: 'LEPUS',
        componentsPkg: ['@lynx-js/react-components'],
        oldRuntimePkg: ['@lynx-js/react-runtime'],
        newRuntimePkg: '@lynx-js/react',
        additionalComponentAttributes: [],
        addComponentElement: true,
        simplifyCtorLikeReactLynx2: false,
        disableDeprecatedWarning: false,
      },
      worklet: false,
      refresh: false,
    };

    {
      cfg.compat.addComponentElement = false;
      const result = await transformReactLynx(`<Comp {...s}/>;`, cfg);
      expect(
        await formatMessages(result.warnings, {
          kind: 'warning',
          color: false,
        }),
      ).toMatchInlineSnapshot(`[]`);
    }

    {
      cfg.compat.addComponentElement = {
        compilerOnly: true,
      };
      const result = await transformReactLynx(`<Comp {...s}/>;`, cfg);
      expect(
        await formatMessages(result.warnings, {
          kind: 'warning',
          color: false,
        }),
      ).toMatchInlineSnapshot(`
        [
          "▲ [WARNING] addComponentElement: component with JSXSpread is ignored to avoid badcase, you can switch addComponentElement.compilerOnly to false to enable JSXSpread support

            :1:7:
              1 │ <Comp {...s}/>;
                ╵        ~~~

        ",
        ]
      `);
      expect(result.code).toMatchInlineSnapshot(`
        "import { jsx as _jsx } from "@lynx-js/react/jsx-runtime";
        /*#__PURE__*/ _jsx(Comp, {
            ...s
        });
        "
      `);
    }

    {
      cfg.compat.addComponentElement = true;
      const result = await transformReactLynx(`<Comp {...s}/>;`, cfg);
      expect(
        await formatMessages(result.warnings, {
          kind: 'warning',
          color: false,
        }),
      ).toMatchInlineSnapshot(`[]`);
      expect(result.code).toMatchInlineSnapshot(`
        "import { jsx as _jsx } from "@lynx-js/react/jsx-runtime";
        import * as ReactLynx from "@lynx-js/react";
        import * as ReactLynx1 from "@lynx-js/react/internal";
        const __snapshot_da39a_89b7f_1 = "__snapshot_da39a_89b7f_1";
        ReactLynx.snapshotCreatorMap[__snapshot_da39a_89b7f_1] = (__snapshot_da39a_89b7f_1)=>ReactLynx.createSnapshot(__snapshot_da39a_89b7f_1, function() {
                const pageId = ReactLynx.__pageId;
                const el = __CreateView(pageId);
                return [
                    el
                ];
            }, [
                (snapshot, index, oldValue)=>ReactLynx.updateSpread(snapshot, index, oldValue, 0, false)
            ], ReactLynx.__DynamicPartSlotV2_0, undefined, globDynamicComponentEntry, [
                0
            ], true);
        /*#__PURE__*/ ReactLynx1.wrapWithLynxComponent((__c, __spread)=>_jsx(__snapshot_da39a_89b7f_1, {
                values: [
                    {
                        ...__spread,
                        __spread: true
                    }
                ],
                $0: __c
            }), _jsx(Comp, {
            ...s
        }));
        "
      `);
    }
  });

  // eslint-disable-next-line unicorn/consistent-function-scoping
  const __cfg = () => ({
    pluginName: 'transform',
    filename: '',
    sourcemap: false,
    cssScope: false,
    jsx: {
      runtimePkg: '@lynx-js/react-runtime',
      filename: '',
      target: 'MIXED',
    },
    directiveDCE: false,
    defineDCE: false,
    shake: false,
    compat: {
      target: 'LEPUS',
      componentsPkg: ['@lynx-js/react-components'],
      oldRuntimePkg: ['@lynx-js/react-runtime'],
      newRuntimePkg: '@lynx-js/react',
      additionalComponentAttributes: [],
      addComponentElement: true,
      simplifyCtorLikeReactLynx2: false,
      disableDeprecatedWarning: false,
    },
    worklet: false,
    refresh: false,
  });

  it('should error when encounter <component/>', async () => {
    const { formatMessages } = await import('esbuild');

    const cfg = __cfg();
    {
      cfg.compat.addComponentElement = true;
      const result = await transformReactLynx(
        `function A() { return <view><component/></view>; }`,
        cfg,
      );
      expect(
        await formatMessages(result.errors, { kind: 'error', color: false }),
      ).toMatchInlineSnapshot(`[]`);
    }
  });

  it('should error when encounter class property config', async () => {
    const { formatMessages } = await import('esbuild');

    const cfg = __cfg();
    {
      const result = await transformReactLynx(
        `class A extends Component { config = {}; render() {return <view/>;} }`,
        cfg,
      );
      expect(
        await formatMessages(result.warnings, {
          kind: 'warning',
          color: false,
        }),
      ).toMatchInlineSnapshot(`
        [
          "▲ [WARNING] BROKEN: supporting for class property \`config\` is removed and MUST be migrated in ReactLynx 3.0, you should put your configs inside \`pageConfig\` in lynx.config.js [plugin transform]

            :1:28:
              1 │ class A extends Component { config = {}; render() {return <view/>;} }
                ╵                             ~~~~~~~~~~~~

        ",
        ]
      `);
    }
  });

  it('should warning when encounter this.createSelectorQuery', async () => {
    const { formatMessages } = await import('esbuild');

    const cfg = __cfg();
    {
      const result = await transformReactLynx(
        `this.createSelectorQuery();
         this.getElementById();`,
        cfg,
      );
      expect(
        await formatMessages(result.warnings, {
          kind: 'warning',
          color: false,
        }),
      ).toMatchInlineSnapshot(`
        [
          "▲ [WARNING] BROKEN: createSelectorQuery on component instance is broken and MUST be migrated in ReactLynx 3.0, please use ref or lynx.createSelectorQuery instead. [plugin transform]

            :1:0:
              1 │ this.createSelectorQuery();
                ╵ ~~~~~~~~~~~~~~~~~~~~~~~~~~

        ",
          "▲ [WARNING] BROKEN: getElementById on component instance is broken and MUST be migrated in ReactLynx 3.0, please use ref or lynx.getElementById instead. [plugin transform]

            :2:9:
              2 │          this.getElementById();
                ╵          ~~~~~~~~~~~~~~~~~~~~~

        ",
        ]
      `);
    }

    {
      cfg.compat.disableDeprecatedWarning = true;
      const result = await transformReactLynx(
        `this.createSelectorQuery();
         this.getElementById();`,
        cfg,
      );
      expect(
        await formatMessages(result.warnings, {
          kind: 'warning',
          color: false,
        }),
      ).toMatchInlineSnapshot(`[]`);
    }
  });
});

describe('transformBundle', () => {
  it('should extract lepus str', async () => {
    const inputContent = `
    globalThis.processData = ()=>{
      if (true) {
        return {
          _EXTRACT_STR: __EXTRACT_STR_IDENT_FLAG__,
        };
      }
    }
    const qq = {
      a: '123',
      b: false ? '456' : '789'
    };
    console.log('!@#@#$!!@#!#!3sasdega!!23!#$!@#%%');
    let q = fun('456');
    let a = '789';
    const b = '111' + '000';
    const tpl = \`Hello \${a}\`;
    const wrapped = \`\${a} middle \${b}\`;`;
    const result = await transformBundleResult(inputContent, {
      filename: 'lepus.js',
      pluginName: 'transformBundleResult',
      sourcemap: true,
      extractStr: {
        strLength: 1,
      },
    });
    expect(result.code).toMatchInlineSnapshot(`
      "var _EXTRACT_STR = [
          "123",
          "456",
          "789",
          "!@#@#$!!@#!#!3sasdega!!23!#$!@#%%",
          "111",
          "000",
          "Hello",
          "middle"
      ];
      globalThis.processData = ()=>{
          if (true) {
              return {
                  _EXTRACT_STR: _EXTRACT_STR
              };
          }
      };
      const qq = {
          a: _EXTRACT_STR[0],
          b: false ? _EXTRACT_STR[1] : _EXTRACT_STR[2]
      };
      console.log(_EXTRACT_STR[3]);
      let q = fun(_EXTRACT_STR[1]);
      let a = _EXTRACT_STR[2];
      const b = _EXTRACT_STR[4] + _EXTRACT_STR[5];
      const tpl = \`\${_EXTRACT_STR[6]} \${a}\`;
      const wrapped = \`\${a} \${_EXTRACT_STR[7]} \${b}\`;
      "
    `);
  });
  it('should apply js str', async () => {
    const inputContent = `
    function aaa() {
      var tt = lynxCoreInject.tt;
      // for __EXTRACT_STR_FLAG__
      tt.__sourcemap__release__ = "123";
      tt.define("app-service.js", function(){
        __EXTRACT_STR_JS_FLAG__(z=lynxCoreInject.tt._params.updateData._EXTRACT_STR,z);
        const qq = {
          a: '123',
          b: false ? '456' : '789'
        };
        function render(){
          const { abc: z } = this.state
          console.log(z);
          console.log('456');
        }
        function ffff(z) {
          console.log(z);
          return "asdasdasd"
        }
        console.log('!@#@#$!!@#!#!3sasdega!!23!#$!@#%%');
        let q = fun('456');
        let a = '789';
        const b = '111' + '000';
        const tpl = \`Hello \${a}\`;
        const wrapped = \`\${a} middle \${b}\`;
      });
  }`;
    const result = await transformBundleResult(inputContent, {
      filename: 'app-service.js',
      pluginName: 'transformBundleResult',
      sourcemap: true,
      extractStr: {
        strLength: 1,
        extractedStrArr: ['123', '456', 'asdasdasd'],
      },
    });
    expect(result.code).toMatchInlineSnapshot(`
      "function aaa() {
          var tt = lynxCoreInject.tt;
          // for __EXTRACT_STR_FLAG__
          tt.__sourcemap__release__ = "123";
          tt.define("app-service.js", function() {
              __EXTRACT_STR_JS_FLAG__(z = lynxCoreInject.tt._params.updateData._EXTRACT_STR, z);
              const qq = {
                  a: '123',
                  b: false ? '456' : '789'
              };
              function render() {
                  const { abc: z1 } = this.state;
                  console.log(z1);
                  console.log('456');
              }
              function ffff(z1) {
                  console.log(z1);
                  return "asdasdasd";
              }
              console.log('!@#@#$!!@#!#!3sasdega!!23!#$!@#%%');
              let q = fun('456');
              let a = '789';
              const b = '111' + '000';
              const tpl = \`Hello \${a}\`;
              const wrapped = \`\${a} middle \${b}\`;
          });
      }
      "
    `);
  });

  it('should allow C-style type cast in .ts', async () => {
    const result = await transformReactLynx(`const p = <any>Promise.all([]);`, {
      pluginName: '',
      filename: '',
      sourcemap: false,
      syntaxConfig: JSON.stringify({
        syntax: 'typescript',
        tsx: false,
      }),
      cssScope: false,
      jsx: false,
      directiveDCE: false,
      defineDCE: false,
      shake: false,
      compat: false,
      worklet: false,
      refresh: false,
    });
    expect(result.code).toMatchInlineSnapshot(`
      "Promise.all([]);
      "
    `);
  });

  it('should throw when using TS feature as TSX', async () => {
    const result = await transformReactLynx(`const p = <any>Promise.all([]);`, {
      pluginName: '',
      filename: '',
      sourcemap: false,
      syntaxConfig: JSON.stringify({
        syntax: 'typescript',
        tsx: true,
      }),
      cssScope: false,
      jsx: false,
      directiveDCE: false,
      defineDCE: false,
      shake: false,
      compat: false,
      worklet: false,
      refresh: false,
    });

    expect(result.code).toBe('');
    expect(result.errors).toMatchInlineSnapshot(`
      [
        {
          "location": {
            "column": 31,
            "file": "",
            "length": 0,
            "line": 1,
            "lineText": "const p = <any>Promise.all([]);",
          },
          "pluginName": "",
          "text": "Expected '</', got '<eof>'",
        },
      ]
    `);
  });

  it('should allow tsx-style type cast in .tsx', async () => {
    const result = await transformReactLynx(`const foo = <T,>(v: T) => v;foo`, {
      pluginName: '',
      filename: '',
      sourcemap: false,
      syntaxConfig: JSON.stringify({
        syntax: 'typescript',
        tsx: true,
      }),
      cssScope: false,
      jsx: false,
      directiveDCE: false,
      defineDCE: false,
      shake: false,
      compat: false,
      worklet: false,
      refresh: false,
    });

    // Note that the result is not valid TSX code, but it is valid TS code.
    expect(result.code).toMatchInlineSnapshot(`
      "const foo = (v)=>v;
      foo;
      "
    `);
  });

  it('should compile when using with', async () => {
    const result = await transformReactLynx(`with(x) {y}`, {
      pluginName: '',
      filename: '',
      sourcemap: false,
      syntaxConfig: JSON.stringify({
        syntax: 'ecmascript',
        jsx: false,
      }),
      isModule: false,
      cssScope: false,
      jsx: false,
      directiveDCE: false,
      defineDCE: false,
      shake: false,
      compat: false,
      worklet: {
        filename: 'filename',
        target: 'LEPUS',
        minSdkVersion: '2.14',
        runtimePkg: '@lynx-js/react',
      },
      refresh: false,
    });

    expect(result.errors.length).toBe(0);
  });
});

describe('directive dce', () => {
  it('directive dce warning', async () => {
    const result = await transformReactLynx(
      `
class X {
  constructor() {
    'use js only';
    console.log("js only");
  }
  get xxx() {
    'use js only';
    return 'js only';
  }
  set xxx(v) {
    'use js only';
  }
}
`,
      {
        pluginName: '',
        filename: '',
        sourcemap: false,
        cssScope: false,
        jsx: false,
        directiveDCE: {
          target: 'LEPUS',
        },
        defineDCE: false,
        shake: false,
        compat: true,
        worklet: false,
        refresh: false,
      },
    );

    expect(
      await formatMessages(result.warnings, { kind: 'warning', color: false }),
    ).toMatchInlineSnapshot(`
      [
        "▲ [WARNING] directive inside constructor is not allowed

          :4:4:
            4 │     'use js only';
              ╵     ~~~~~~~~~~~~~~

      ",
        "▲ [WARNING] directive inside getter/setter is ignored

          :8:4:
            8 │     'use js only';
              ╵     ~~~~~~~~~~~~~~

      ",
        "▲ [WARNING] directive inside getter/setter is ignored

          :12:4:
            12 │     'use js only';
               ╵     ~~~~~~~~~~~~~~

      ",
      ]
    `);
  });
});

describe('simplifyCtorLikeReactLynx2', () => {
  it('enable', async () => {
    const result = await transformReactLynx(
      `
let c = 1;
export default class App extends Component {
  a(){}
  constructor(props) {
    super(props);
    if (!__LEPUS__) {
      this.a();
    }
    this.state = {
      a: c,
    }
  }

  render() {
    return <view/>;
  }
}
`,
      {
        pluginName: 'transform',
        filename: '',
        sourcemap: false,
        cssScope: false,
        jsx: false,
        directiveDCE: false,
        defineDCE: false,
        shake: true,
        compat: {
          target: 'LEPUS',
          componentsPkg: ['@lynx-js/react-components'],
          oldRuntimePkg: ['@lynx-js/react-runtime'],
          newRuntimePkg: '@lynx-js/react',
          additionalComponentAttributes: [],
          addComponentElement: true,
          simplifyCtorLikeReactLynx2: true,
          disableDeprecatedWarning: false,
        },
        worklet: false,
        refresh: false,
      },
    );

    expect(result.code).toMatchInlineSnapshot(`
      "import { jsx as _jsx } from "@lynx-js/react/jsx-runtime";
      import * as ReactLynx from "@lynx-js/react";
      let c = 1;
      const __snapshot_da39a_b7447_1 = "__snapshot_da39a_b7447_1";
      ReactLynx.snapshotCreatorMap[__snapshot_da39a_b7447_1] = (__snapshot_da39a_b7447_1)=>ReactLynx.createSnapshot(__snapshot_da39a_b7447_1, function() {
              const pageId = ReactLynx.__pageId;
              const el = __CreateView(pageId);
              return [
                  el
              ];
          }, null, null, undefined, globDynamicComponentEntry, null, true);
      export default class App extends Component {
          a() {}
          render() {
              return /*#__PURE__*/ _jsx(__snapshot_da39a_b7447_1, {});
          }
          state = ((()=>{
              if (!__LEPUS__) this.a();
          })(), {
              a: c
          });
      }
      "
    `);
  });
});

describe('dynamic import', () => {
  it('lazy import', async () => {
    const result = await transformReactLynx(`await import("https://www/a.js", { with: { type: "component" } });`, {
      pluginName: '',
      filename: '',
      sourcemap: false,
      parserConfig: {
        tsx: true,
      },
      cssScope: false,
      jsx: false,
      directiveDCE: false,
      defineDCE: false,
      shake: false,
      compat: false,
      worklet: false,
      refresh: false,
    });
    expect(result.code).toMatchInlineSnapshot(`
      "import "@lynx-js/react/experimental/lazy/import";
      import { __dynamicImport } from "@lynx-js/react/internal";
      await __dynamicImport("https://www/a.js", {
          with: {
              type: "component"
          }
      });
      "
    `);
  });
  it('inline import', async () => {
    const result = await transformReactLynx(`await import(/*webpackChunkName: "./index.js-test"*/"./index.js");`, {
      pluginName: '',
      filename: '',
      sourcemap: false,
      parserConfig: {
        tsx: true,
      },
      cssScope: false,
      jsx: false,
      directiveDCE: false,
      defineDCE: false,
      shake: false,
      compat: false,
      worklet: false,
      refresh: false,
    });
    expect(result.code).toMatchInlineSnapshot(`
      "import 'data:text/javascript;charset=utf-8,import { loadLazyBundle } from "@lynx-js/react/internal";lynx.loadLazyBundle = loadLazyBundle;';
      await import(/*webpackChunkName: "./index.js-test"*/ "./index.js");
      "
    `);
  });
  it('badcase', async () => {
    const result = await transformReactLynx(
      `\
(async function () {
  await import(0);
  await import(0, 0);
  await import("./index.js", { with: { typo: "component" } });
  await import("https://www/a.js", { with: { typo: "component" } });
  await import(url, { with: { typo: "component" } });
})();
`,
      {
        pluginName: '',
        filename: '',
        sourcemap: false,
        parserConfig: {
          tsx: true,
        },
        cssScope: false,
        jsx: false,
        directiveDCE: false,
        defineDCE: false,
        shake: false,
        compat: false,
        worklet: false,
        refresh: false,
      },
    );

    expect(result.code).toMatchInlineSnapshot(`
      "import "@lynx-js/react/experimental/lazy/import";
      import { __dynamicImport } from "@lynx-js/react/internal";
      (async function() {
          await import(0);
          await import(0, 0);
          await import("./index.js", {
              with: {
                  typo: "component"
              }
          });
          await __dynamicImport("https://www/a.js", {
              with: {
                  typo: "component"
              }
          });
          await __dynamicImport(url, {
              with: {
                  typo: "component"
              }
          });
      })();
      "
    `);
    // esbuild uses different icon on Windows
    // See https://github.com/evanw/esbuild/blob/f4159a7b823cd5fe2217da2c30e8873d2f319667/internal/logger/logger.go#L82
    const errorIcon = process.platform === 'win32' ? 'X' : '✘';
    expect(await formatMessages(result.errors, { kind: 'error', color: false }))
      .toMatchInlineSnapshot(`
        [
          "${errorIcon} [ERROR] \`import(...)\` call with non-string literal module id is not allowed

            :2:8:
              2 │   await import(0);
                ╵         ~~~~~~~~~

        ",
          "${errorIcon} [ERROR] \`import(...)\` call with non-string literal module id is not allowed

            :3:8:
              3 │   await import(0, 0);
                ╵         ~~~~~~~~~~~~

        ",
          "${errorIcon} [ERROR] \`import("...", ...)\` with invalid options is not allowed

            :4:8:
              4 │   await import("./index.js", { with: { typo: "component" } });
                ╵         ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

        ",
        ]
      `);
  });
});

describe('define dce', () => {
  it('define dce should work - basic', async () => {
    const result = await transformReactLynx(
      `
function X() {
  if (__LEPUS__) {
    return;
  }
  console.log("xxx");
}

X();
`,
      {
        pluginName: '',
        filename: '',
        sourcemap: false,
        cssScope: false,
        jsx: false,
        directiveDCE: false,
        defineDCE: {
          define: {
            __LEPUS__: 'true',
            __JS__: 'false',
          },
        },
        shake: false,
        compat: true,
        worklet: false,
        refresh: false,
      },
    );

    expect(
      result.code,
    ).toMatchInlineSnapshot(`
      "function X() {
          return;
      }
      X();
      "
    `);
  });

  it('define dce should work - with && ||', async () => {
    const result = await transformReactLynx(
      `
function X1() {
  if (__LEPUS__ && __JS__) {
    return;
  }
  console.log("xxx");
}
function X2() {
  if (__LEPUS__ || __JS__) {
    return;
  }
  console.log("xxx");
}
function X3() {
  if (__LEPUS__ && 0) {
    return;
  }
  console.log("xxx");
}
function X4() {
  if (__LEPUS__ && 1) {
    return;
  }
  console.log("xxx");
}
function X5() {
  if (__LEPUS__ || 1) {
    return;
  }
  console.log("xxx");
}


X1();
X2();
X3();
X4();
X5();
`,
      {
        pluginName: '',
        filename: '',
        sourcemap: false,
        cssScope: false,
        jsx: false,
        directiveDCE: false,
        defineDCE: {
          define: {
            __LEPUS__: 'true',
            __JS__: 'false',
          },
        },
        shake: false,
        compat: true,
        worklet: false,
        refresh: false,
      },
    );

    expect(
      result.code,
    ).toMatchInlineSnapshot(`
      "function X1() {
          console.log("xxx");
      }
      function X2() {
          return;
      }
      function X3() {
          console.log("xxx");
      }
      function X4() {
          return;
      }
      function X5() {
          return;
      }
      X1();
      X2();
      X3();
      X4();
      X5();
      "
    `);
  });

  it('define dce should work - with import', async () => {
    const result = await transformReactLynx(
      `
import { x } from "./a"
function X() {
  if (__LEPUS__ || 0) {
    return;
  }
  x();
}

X();
`,
      {
        pluginName: '',
        filename: '',
        sourcemap: false,
        cssScope: false,
        jsx: false,
        directiveDCE: false,
        defineDCE: {
          define: {
            __LEPUS__: 'true',
            __JS__: 'false',
          },
        },
        shake: false,
        compat: true,
        worklet: false,
        refresh: false,
      },
    );

    expect(
      result.code,
    ).toMatchInlineSnapshot(`
      "function X() {
          return;
      }
      X();
      "
    `);
  });

  it('define dce should work - with typeof', async () => {
    const result = await transformReactLynx(
      `
function X() {
  console.log(typeof __LEPUS__)
  console.log(typeof __NON_EXISTS__)
  if (typeof __LEPUS__ === "boolean") {
    console.log("xxx")
  } else {
    console.log("yyy")
  }
}

X();
`,
      {
        pluginName: '',
        filename: '',
        sourcemap: false,
        cssScope: false,
        jsx: false,
        directiveDCE: false,
        defineDCE: {
          define: {
            __LEPUS__: 'true',
            __JS__: 'false',
          },
        },
        shake: false,
        compat: true,
        worklet: false,
        refresh: false,
      },
    );

    expect(
      result.code,
    ).toMatchInlineSnapshot(`
      "function X() {
          console.log("boolean");
          console.log(typeof __NON_EXISTS__);
          console.log("xxx");
      }
      X();
      "
    `);
  });

  it('define dce should work - should recursive', async () => {
    const result = await transformReactLynx(
      `
function X() {
  console.log(typeof __LEPUS__)
  console.log(typeof __NON_EXISTS__)
  console.log(typeof __NON_EXISTS_2__)
}

X();
`,
      {
        pluginName: '',
        filename: '',
        sourcemap: false,
        cssScope: false,
        jsx: false,
        directiveDCE: false,
        defineDCE: {
          define: {
            __LEPUS__: 'true',
            __NON_EXISTS__: '__LEPUS__',
            __NON_EXISTS_2__: '__NON_EXISTS__',
          },
        },
        shake: false,
        compat: true,
        worklet: false,
        refresh: false,
      },
    );

    expect(
      result.code,
    ).toMatchInlineSnapshot(`
      "function X() {
          console.log("boolean");
          console.log("boolean");
          console.log("boolean");
      }
      X();
      "
    `);
  });

  it('define dce should work - shorthand object property', async () => {
    const result = await transformReactLynx(
      `
function X() {
  return {
    __LEPUS__
  }
}

X();
`,
      {
        pluginName: '',
        filename: '',
        sourcemap: false,
        cssScope: false,
        jsx: false,
        directiveDCE: false,
        defineDCE: {
          define: {
            __LEPUS__: 'true',
          },
        },
        shake: false,
        compat: true,
        worklet: false,
        refresh: false,
      },
    );

    expect(
      result.code,
    ).toMatchInlineSnapshot(`
      "function X() {
          return {
              __LEPUS__: true
          };
      }
      X();
      "
    `);
  });

  it('define dce should work - with shake', async () => {
    const result = await transformReactLynx(
      `
class X extends Component {
  constructor() {
    if (__JS__) {
      this.init();
    }
  }
  componentDidMount() {
    this.init();
  }
  init() {
    console.log("should be shake")
  }
  render() {
    return <view/>
  }
}
<X/>;
`,
      {
        pluginName: '',
        filename: '',
        sourcemap: false,
        cssScope: false,
        jsx: false,
        directiveDCE: false,
        defineDCE: {
          define: {
            __LEPUS__: 'true',
            __JS__: 'false',
          },
        },
        shake: true,
        compat: true,
        worklet: false,
        refresh: false,
      },
    );

    expect(
      result.code,
    ).toMatchInlineSnapshot(`
      "import { jsx as _jsx } from "@lynx-js/react/jsx-runtime";
      import * as ReactLynx from "@lynx-js/react";
      const __snapshot_da39a_e2935_1 = "__snapshot_da39a_e2935_1";
      ReactLynx.snapshotCreatorMap[__snapshot_da39a_e2935_1] = (__snapshot_da39a_e2935_1)=>ReactLynx.createSnapshot(__snapshot_da39a_e2935_1, function() {
              const pageId = ReactLynx.__pageId;
              const el = __CreateView(pageId);
              return [
                  el
              ];
          }, null, null, undefined, globDynamicComponentEntry, null, true);
      class X extends Component {
          constructor(){}
          render() {
              return /*#__PURE__*/ _jsx(__snapshot_da39a_e2935_1, {});
          }
      }
      /*#__PURE__*/ _jsx(X, {});
      "
    `);
  });
});

describe('worklet', () => {
  const internalWorkletRuntimePkg = '@lynx-js/react/internal';
  const lepusWorkletOptions = {
    pluginName: '',
    filename: '',
    sourcemap: false,
    cssScope: false,
    jsx: false,
    directiveDCE: true,
    defineDCE: {
      define: {
        __LEPUS__: 'true',
        __JS__: 'false',
      },
    },
    shake: false,
    compat: true,
    refresh: false,
    worklet: {
      target: 'LEPUS',
      filename: '',
      runtimePkg: internalWorkletRuntimePkg,
    },
  };

  it('should error on unsupported runtime import attribute', async () => {
    const result = await transformReactLynx(
      `\
import { foo } from "./shared.js" with { runtime: "invalid" };
export function bar() {
  "main thread";
  foo();
}
`,
      {
        pluginName: '',
        filename: '',
        sourcemap: false,
        cssScope: false,
        jsx: false,
        directiveDCE: true,
        defineDCE: {
          define: {
            __LEPUS__: 'true',
            __JS__: 'false',
          },
        },
        shake: false,
        compat: true,
        refresh: false,
        worklet: {
          target: 'LEPUS',
          filename: '',
          runtimePkg: internalWorkletRuntimePkg,
        },
      },
    );

    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].text).toBe(
      'Invalid runtime value. Only \'shared\' is supported.',
    );
  });

  it('should error when an object Main Thread Function uses super', async () => {
    const result = await transformReactLynx(
      `\
const valueType = defineMainThreadObjectType({
  type: 'example',
  create() {
    "main thread";
    return super.create();
  },
});
`,
      lepusWorkletOptions,
    );

    expect(result.errors.map((error) => error.text)).toContain(
      '`super` is not supported in Main Thread object methods.',
    );
  });

  it('should not reject super in a nested object method', async () => {
    const result = await transformReactLynx(
      `\
const valueType = defineMainThreadObjectType({
  type: 'example',
  create() {
    "main thread";
    return {
      nested() {
        return super.create();
      },
    };
  },
});
`,
      lepusWorkletOptions,
    );

    expect(result.errors).toEqual([]);
  });

  it('should error on non-string runtime import attribute', async () => {
    const result = await transformReactLynx(
      `\
import { foo } from "./shared.js" with { runtime: 123 };
export function bar() {
  "main thread";
  foo();
}
`,
      {
        pluginName: '',
        filename: '',
        sourcemap: false,
        cssScope: false,
        jsx: false,
        directiveDCE: true,
        defineDCE: {
          define: {
            __LEPUS__: 'true',
            __JS__: 'false',
          },
        },
        shake: false,
        compat: true,
        refresh: false,
        worklet: {
          target: 'LEPUS',
          filename: '',
          runtimePkg: internalWorkletRuntimePkg,
        },
      },
    );

    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].text).toBe(
      'Invalid runtime value. Only \'shared\' is supported.',
    );
  });

  it('should error on non-string \'runtime\' key runtime import attribute', async () => {
    const result = await transformReactLynx(
      `\
import { foo } from "./shared.js" with { 'runtime': 123 };
export function bar() {
  "main thread";
  foo();
}
`,
      {
        pluginName: '',
        filename: '',
        sourcemap: false,
        cssScope: false,
        jsx: false,
        directiveDCE: true,
        defineDCE: {
          define: {
            __LEPUS__: 'true',
            __JS__: 'false',
          },
        },
        shake: false,
        compat: true,
        refresh: false,
        worklet: {
          target: 'LEPUS',
          filename: '',
          runtimePkg: internalWorkletRuntimePkg,
        },
      },
    );

    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].text).toBe(
      'Invalid runtime value. Only \'shared\' is supported.',
    );
  });

  it('should not inject runtime when no worklet exists', async () => {
    const { code, runtimeRequirements } = await transformReactLynx(
      `\
export function getCurrentDelta(event) {
  return foo.bar.baz;
}
`,
      lepusWorkletOptions,
    );

    expect(code).not.toContain('@lynx-js/react/worklet-runtime/init');
    expect(code).not.toContain('registerWorkletInternal');
    expect(code).not.toContain('_wkltId');
    expect(runtimeRequirements).toEqual({
      mainThreadProgrammability: false,
    });
  });

  for (const target of ['LEPUS', 'JS', 'MIXED']) {
    it('member expression', async () => {
      const { code, runtimeRequirements } = await transformReactLynx(
        `\
  export function getCurrentDelta(event) {
    "main thread";
    return foo.bar.baz;
  }
  `,
        {
          pluginName: '',
          filename: '',
          sourcemap: false,
          cssScope: false,
          jsx: false,
          directiveDCE: true,
          defineDCE: {
            define: {
              __LEPUS__: 'true',
              __JS__: 'false',
            },
          },
          shake: false,
          compat: true,
          refresh: false,
          worklet: {
            target,
            filename: '',
            runtimePkg: internalWorkletRuntimePkg,
          },
        },
      );

      if (target === 'LEPUS') {
        expect(code).toMatchInlineSnapshot(`
          "import { registerWorklet as __registerWorklet } from "@lynx-js/react/worklet-runtime/init";
          import { captureMainThreadObject as __captureMainThreadObject } from "@lynx-js/react/internal";
          var captureMainThreadObject = __captureMainThreadObject;
          export let getCurrentDelta = {
              _c: {
                  foo: captureMainThreadObject?.(foo) ?? {
                      bar: ((__mainThreadObjectSource)=>captureMainThreadObject?.(__mainThreadObjectSource) ?? {
                              baz: __mainThreadObjectSource.baz
                          })(foo.bar)
                  }
              },
              _wkltId: "da39:75a1b:1"
          };
          __registerWorklet("main-thread", "da39:75a1b:1", function(event) {
              const getCurrentDelta = lynxWorkletImpl._workletMap["da39:75a1b:1"].bind(this);
              let { foo } = this["_c"];
              "main thread";
              return foo.bar.baz;
          });
          "
        `);
      } else if (target === 'JS') {
        expect(code).toMatchInlineSnapshot(`
          "import { captureMainThreadObject as __captureMainThreadObject } from "@lynx-js/react/internal";
          var captureMainThreadObject = __captureMainThreadObject;
          export let getCurrentDelta = {
              _c: {
                  foo: captureMainThreadObject?.(foo) ?? {
                      bar: ((__mainThreadObjectSource)=>captureMainThreadObject?.(__mainThreadObjectSource) ?? {
                              baz: __mainThreadObjectSource.baz
                          })(foo.bar)
                  }
              },
              _wkltId: "da39:75a1b:1"
          };
          "
        `);
      } else if (target === 'MIXED') {
        expect(code).toMatchInlineSnapshot(`
          "import { registerWorklet as __registerWorklet } from "@lynx-js/react/worklet-runtime/init";
          import { captureMainThreadObject as __captureMainThreadObject } from "@lynx-js/react/internal";
          var captureMainThreadObject = __captureMainThreadObject;
          export let getCurrentDelta = {
              _c: {
                  foo: captureMainThreadObject?.(foo) ?? {
                      bar: ((__mainThreadObjectSource)=>captureMainThreadObject?.(__mainThreadObjectSource) ?? {
                              baz: __mainThreadObjectSource.baz
                          })(foo.bar)
                  }
              },
              _wkltId: "da39:75a1b:1"
          };
          __registerWorklet("main-thread", "da39:75a1b:1", function(event) {
              const getCurrentDelta = lynxWorkletImpl._workletMap["da39:75a1b:1"].bind(this);
              let { foo } = this["_c"];
              "main thread";
              return foo.bar.baz;
          });
          "
        `);
      }
      expect(runtimeRequirements).toEqual({
        mainThreadProgrammability: target !== 'JS',
      });
    });
  }

  it('member expression with multiple times', async () => {
    const { code, runtimeRequirements } = await transformReactLynx(
      `\
export function foo(event) {
  "main thread";
  return bar.baz['qux'] || bar.qux['baz'] || qux.bar.baz;
}
`,
      {
        pluginName: '',
        filename: '',
        sourcemap: false,
        cssScope: false,
        jsx: false,
        directiveDCE: true,
        defineDCE: {
          define: {
            __LEPUS__: 'true',
            __JS__: 'false',
          },
        },
        shake: false,
        compat: true,
        refresh: false,
        worklet: {
          target: 'LEPUS',
          filename: '',
          runtimePkg: internalWorkletRuntimePkg,
        },
      },
    );

    expect(code).toMatchInlineSnapshot(`
      "import { registerWorklet as __registerWorklet } from "@lynx-js/react/worklet-runtime/init";
      import { captureMainThreadObject as __captureMainThreadObject } from "@lynx-js/react/internal";
      var captureMainThreadObject = __captureMainThreadObject;
      export let foo = {
          _c: {
              bar: captureMainThreadObject?.(bar) ?? {
                  baz: ((__mainThreadObjectSource)=>captureMainThreadObject?.(__mainThreadObjectSource) ?? {
                          'qux': __mainThreadObjectSource['qux']
                      })(bar.baz),
                  qux: ((__mainThreadObjectSource)=>captureMainThreadObject?.(__mainThreadObjectSource) ?? {
                          'baz': __mainThreadObjectSource['baz']
                      })(bar.qux)
              },
              qux: captureMainThreadObject?.(qux) ?? {
                  bar: ((__mainThreadObjectSource)=>captureMainThreadObject?.(__mainThreadObjectSource) ?? {
                          baz: __mainThreadObjectSource.baz
                      })(qux.bar)
              }
          },
          _wkltId: "da39:64631:1"
      };
      __registerWorklet("main-thread", "da39:64631:1", function(event) {
          const foo = lynxWorkletImpl._workletMap["da39:64631:1"].bind(this);
          let { bar, qux } = this["_c"];
          "main thread";
          return bar.baz['qux'] || bar.qux['baz'] || qux.bar.baz;
      });
      "
    `);
    expect(runtimeRequirements).toEqual({
      mainThreadProgrammability: true,
    });
  });

  it('nested', async () => {
    const { code, runtimeRequirements } = await transformReactLynx(
      `\
function foo() {
  "main thread";
  return null;
}
function bar() {
  "main thread";
  foo()
}
console.log(bar)
`,
      {
        pluginName: '',
        filename: '',
        sourcemap: false,
        cssScope: false,
        jsx: false,
        directiveDCE: true,
        defineDCE: {
          define: {
            __LEPUS__: 'true',
            __JS__: 'false',
          },
        },
        shake: false,
        compat: true,
        refresh: false,
        worklet: {
          target: 'LEPUS',
          filename: '',
          runtimePkg: internalWorkletRuntimePkg,
        },
      },
    );

    expect(code).toMatchInlineSnapshot(`
      "import { registerWorklet as __registerWorklet } from "@lynx-js/react/worklet-runtime/init";
      let foo = {
          _wkltId: "da39:80ef4:1"
      };
      let bar = {
          _c: {
              foo
          },
          _wkltId: "da39:80ef4:2"
      };
      console.log(bar);
      __registerWorklet("main-thread", "da39:80ef4:1", function() {
          const foo = lynxWorkletImpl._workletMap["da39:80ef4:1"].bind(this);
          "main thread";
          return null;
      });
      __registerWorklet("main-thread", "da39:80ef4:2", function() {
          const bar = lynxWorkletImpl._workletMap["da39:80ef4:2"].bind(this);
          let { foo } = this["_c"];
          "main thread";
          foo();
      });
      "
    `);
    expect(runtimeRequirements).toEqual({
      mainThreadProgrammability: true,
    });
  });

  it('use multiple times', async () => {
    const { code, runtimeRequirements } = await transformReactLynx(
      `\
function getCurrentDelta(event) {
  "main thread";
  if (foo(a)) {
    if (foo(b)) {}
  }
  return null;
}
`,
      {
        pluginName: '',
        filename: '',
        sourcemap: false,
        cssScope: false,
        jsx: false,
        directiveDCE: true,
        defineDCE: {
          define: {
            __LEPUS__: 'true',
            __JS__: 'false',
          },
        },
        shake: false,
        compat: true,
        refresh: false,
        worklet: {
          target: 'LEPUS',
          filename: '',
          runtimePkg: internalWorkletRuntimePkg,
        },
      },
    );

    expect(code).toMatchInlineSnapshot(`
      "import { registerWorklet as __registerWorklet } from "@lynx-js/react/worklet-runtime/init";
      __registerWorklet("main-thread", "da39:059d0:1", function(event) {
          lynxWorkletImpl._workletMap["da39:059d0:1"].bind(this);
          let { foo, a, b } = this["_c"];
          "main thread";
          if (foo(a)) foo(b);
          return null;
      });
      "
    `);
    expect(runtimeRequirements).toEqual({
      mainThreadProgrammability: true,
    });
  });

  it('should use the canonical runtime init request with default worklet options', async () => {
    const { code, runtimeRequirements } = await transformReactLynx(
      `\
export function foo() {
  "main thread";
}
`,
      {
        ...lepusWorkletOptions,
        worklet: true,
      },
    );

    expect(
      (code.match(/from "@lynx-js\/react\/worklet-runtime\/init"/g) ?? []).length,
    ).toBe(1);
    expect(code).not.toContain('NoDiff/worklet-runtime/init');
    expect(runtimeRequirements).toEqual({
      mainThreadProgrammability: true,
    });
  });

  it.each([
    ['custom-runtime', 'custom-runtime/worklet-runtime/init'],
    ['custom-runtime/internal', 'custom-runtime/worklet-runtime/init'],
    ['@custom/react', '@custom/react/worklet-runtime/init'],
    ['@custom/react/internal', '@custom/react/worklet-runtime/init'],
    ['@custom/internal-tools/internal', '@custom/internal-tools/worklet-runtime/init'],
    ['@custom/internal', '@custom/internal/worklet-runtime/init'],
  ])('should resolve runtime init from %s', async (customRuntimePkg, initRequest) => {
    const { code, runtimeRequirements } = await transformReactLynx(
      `\
function backgroundFunction() {}
export function foo() {
  "main thread";
  runOnBackground(backgroundFunction);
}
`,
      {
        ...lepusWorkletOptions,
        worklet: {
          target: 'MIXED',
          filename: '',
          runtimePkg: customRuntimePkg,
        },
      },
    );

    expect(code.split(`from "${initRequest}";`)).toHaveLength(2);
    expect(code).not.toContain('@lynx-js/react');
    expect(code).toContain(
      `import { transformToWorklet as __transformToWorklet } from "${customRuntimePkg}"`,
    );
    expect(runtimeRequirements).toEqual({
      mainThreadProgrammability: true,
    });
  });

  it.each(['@lynx-js/react', '@custom/internal-tools'])(
    'should not duplicate an existing runtime init import for %s',
    async runtimePkg => {
      const { code, runtimeRequirements } = await transformReactLynx(
        `\
import '${runtimePkg}/worklet-runtime/init';
export function foo() {
  "main thread";
}
`,
        {
          ...lepusWorkletOptions,
          worklet: {
            ...lepusWorkletOptions.worklet,
            runtimePkg: `${runtimePkg}/internal`,
          },
        },
      );

      expect(code.split(`from "${runtimePkg}/worklet-runtime/init";`)).toHaveLength(2);
      expect(runtimeRequirements).toEqual({
        mainThreadProgrammability: true,
      });
    },
  );

  it('should reset runtime requirements between transforms', async () => {
    const withMainThreadUnit = await transformReactLynx(
      `\
export function foo() {
  "main thread";
}
`,
      lepusWorkletOptions,
    );
    const withoutMainThreadUnit = await transformReactLynx(
      'export function foo() {}',
      lepusWorkletOptions,
    );

    expect(withMainThreadUnit.runtimeRequirements).toEqual({
      mainThreadProgrammability: true,
    });
    expect(withoutMainThreadUnit.runtimeRequirements).toEqual({
      mainThreadProgrammability: false,
    });
  });

  it('should keep webpack runtime variables', async () => {
    const inputContent = `
__webpack_public_path__="a";
__webpack_require__.p="b";
__webpack_test__="a";
import { Component } from "@lynx-js/react-runtime";
export class A extends Component {}
`;
    const { code } = await transformReactLynx(inputContent);
    expect(code).toMatchInlineSnapshot(`
      "__webpack_public_path__ = "a";
      __webpack_require__.p = "b";
      "a";
      import { Component } from "@lynx-js/react-runtime";
      export class A extends Component {
      }
      "
    `);
  });
});

describe('legacySlot', () => {
  // eslint-disable-next-line unicorn/consistent-function-scoping
  const options = (legacySlot) => ({
    mode: 'test',
    pluginName: '',
    filename: '',
    sourcemap: false,
    cssScope: false,
    snapshot: {
      preserveJsx: false,
      runtimePkg: '@lynx-js/react',
      jsxImportSource: '@lynx-js/react',
      filename: 'test',
      target: 'MIXED',
      legacySlot,
    },
    jsx: true,
    directiveDCE: false,
    defineDCE: false,
    shake: false,
    compat: false,
    worklet: false,
    refresh: false,
  });

  it('should compile dynamic children as children + wrapper when enabled', async () => {
    const inputContent = 'const jsx = <view><text>{content}</text></view>;';

    const result = await transformReactLynx(inputContent, options(true));
    expect(result.errors).toEqual([]);
    expect(result.code).toContain('__DynamicPartChildren');
    expect(result.code).not.toContain('SlotV2');
    expect(result.code).toMatchInlineSnapshot(`
      "import { jsx as _jsx } from "@lynx-js/react/jsx-runtime";
      import * as ReactLynx from "@lynx-js/react";
      const __snapshot_a94a8_test_1 = "__snapshot_a94a8_test_1";
      ReactLynx.snapshotCreatorMap[__snapshot_a94a8_test_1] = (__snapshot_a94a8_test_1)=>ReactLynx.createSnapshot(__snapshot_a94a8_test_1, function() {
              const pageId = ReactLynx.__pageId;
              const el = __CreateView(pageId);
              const el1 = __CreateText(pageId);
              __AppendElement(el, el1);
              return [
                  el,
                  el1
              ];
          }, null, [
              [
                  ReactLynx.__DynamicPartChildren,
                  1
              ]
          ], undefined, globDynamicComponentEntry, null, true);
      /*#__PURE__*/ _jsx(__snapshot_a94a8_test_1, {
          children: content
      });
      "
    `);
  });

  it('should keep the default SlotV2 codegen when disabled', async () => {
    const inputContent = 'const jsx = <view><text>{content}</text></view>;';

    const result = await transformReactLynx(inputContent, options(false));
    expect(result.errors).toEqual([]);
    expect(result.code).toContain('__DynamicPartSlotV2');
    expect(result.code).not.toContain('__DynamicPartChildren');
    expect(result.code).toMatchInlineSnapshot(`
      "import { jsx as _jsx } from "@lynx-js/react/jsx-runtime";
      import * as ReactLynx from "@lynx-js/react";
      const __snapshot_a94a8_test_1 = "__snapshot_a94a8_test_1";
      ReactLynx.snapshotCreatorMap[__snapshot_a94a8_test_1] = (__snapshot_a94a8_test_1)=>ReactLynx.createSnapshot(__snapshot_a94a8_test_1, function() {
              const pageId = ReactLynx.__pageId;
              const el = __CreateView(pageId);
              const el1 = __CreateText(pageId);
              __AppendElement(el, el1);
              return [
                  el,
                  el1
              ];
          }, null, [
              [
                  ReactLynx.__DynamicPartSlotV2,
                  1
              ]
          ], undefined, globDynamicComponentEntry, null, true);
      /*#__PURE__*/ _jsx(__snapshot_a94a8_test_1, {
          $0: content
      });
      "
    `);
  });
});
