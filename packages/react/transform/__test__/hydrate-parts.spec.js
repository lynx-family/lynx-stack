// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { expect, it } from 'vitest';

import { transformReactLynxSync } from '../main.js';

function compile(source, server, target = 'MIXED') {
  const runtimePkg = server ? '@lynx-js/react/server' : '@lynx-js/react';
  const { code, errors } = transformReactLynxSync(source, {
    mode: 'test',
    pluginName: '',
    filename: 'App.jsx',
    sourcemap: false,
    engineVersion: '4.2',
    snapshot: {
      filename: 'App.jsx',
      runtimePkg,
      jsxImportSource: runtimePkg,
      preserveJsx: false,
      target: server ? 'JS' : target,
    },
    cssScope: false,
    directiveDCE: false,
    defineDCE: false,
    shake: false,
    compat: false,
    worklet: false,
    refresh: false,
  });
  expect(errors).toEqual([]);
  return code;
}

it('scopes repeated part numbers to snapshot roots and preserves mixed slot wrappers', () => {
  const source = `
    const el = <page><view>
      <text>Header</text>
      {rows.map(row => <view key={row.id}><text>{row.label}</text></view>)}
      <image />
    </view></page>;`;
  const client = compile(source, false);
  const server = compile(source, true);
  const markers = [...server.matchAll(/"data-lynx-snapshot": "([^"]+)"/g)].map(m => m[1]);
  expect(markers).toHaveLength(2);
  expect(new Set(markers).size).toBe(2);
  for (const id of markers) {
    expect(id).toMatch(/^__snapshot_\w+$/);
    expect(client).toContain('"' + id + '"');
  }
  expect(client).not.toContain('data-lynx-');
  expect(client).not.toContain('view,text');
  expect(server).toContain('"wrapper"');
  expect(server.match(/"data-lynx-part": "1"/g)).toHaveLength(2);
  expect(server).toContain('"data-lynx-part": "3"');
  expect(server).not.toContain('snapshotCreatorMap');
});

it.each(['JS', 'LEPUS', 'MIXED'])('keeps the standard %s snapshot registration', target => {
  const client = compile('const el = <view><text>Title</text></view>;', false, target);
  expect(client).toContain('.createSnapshot(');
  expect(client).toContain('globDynamicComponentEntry, null, true);');
  expect(client).not.toContain('data-lynx-');
  expect(client).not.toContain('view,text');
});
