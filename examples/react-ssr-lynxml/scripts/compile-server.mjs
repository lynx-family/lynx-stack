// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { readFileSync, writeFileSync } from 'node:fs';

import { transformReactLynxSync } from '@lynx-js/react/transform';

// Use the same source and project-relative filename as the web compiler.
// tsc emits the Node entry points. Keep snapshot and worklet IDs aligned with the client.
const filename = 'src/App.tsx';
const source = readFileSync(new URL('../' + filename, import.meta.url), 'utf8');
const runtimePkg = '@lynx-js/react/server';
const result = transformReactLynxSync(source, {
  mode: 'production',
  filename,
  pluginName: 'react-ssr-lynxml',
  sourcemap: false,
  engineVersion: '4.2',
  syntaxConfig: JSON.stringify({ syntax: 'typescript', tsx: true }),
  snapshot: {
    filename,
    target: 'JS',
    runtimePkg,
    jsxImportSource: runtimePkg,
    preserveJsx: false,
  },
  cssScope: false,
  shake: false,
  compat: false,
  refresh: false,
  dynamicImport: false,
  worklet: { target: 'JS', filename, runtimePkg },
  directiveDCE: false,
  defineDCE: false,
});
if (!result.code) throw new Error(JSON.stringify(result.errors));
writeFileSync(new URL('../dist/server/App.js', import.meta.url), result.code);
