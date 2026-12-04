// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import assert from 'node:assert/strict';
import vm from 'node:vm';

import { test } from '@rstest/core';

import backgroundLoader, {
  shouldInjectEmitIslandEvent,
} from '../lib/rsbuild/background-loader.js';

function runLoader(source) {
  let output;
  backgroundLoader.call(
    {
      callback(error, result) {
        assert.equal(error, null);
        output = result;
      },
    },
    source,
    undefined,
    undefined,
  );
  return output;
}

test('injects helper for unbound references including variable initializers and defaults', () => {
  const unboundCases = [
    'emitIslandEvent(id, { type: "ping" });',
    'const send = () => emitIslandEvent(id, event);',
    'let send = function () { return emitIslandEvent(id, event); };',
    'const { a = emitIslandEvent(id, event) } = obj;',
    'const { emitIslandEvent: alias } = obj;\nemitIslandEvent(id, event);',
    'const msg = `${emitIslandEvent(id, event)}`;',
    'function local() { const emitIslandEvent = () => {}; }\nemitIslandEvent(id, event);',
    'const fn = () => { var emitIslandEvent = () => {}; };\nemitIslandEvent(id, event);',
    '// const emitIslandEvent = 1;\nemitIslandEvent(id, event);',
    'const s = "function emitIslandEvent() {}";\nemitIslandEvent(id, event);',
    'export default function () { emitIslandEvent(id, event); }',
  ];

  for (const source of unboundCases) {
    assert.equal(
      shouldInjectEmitIslandEvent(source),
      true,
      `expected injection for:\n${source}`,
    );
    const transformed = runLoader(source);
    assert(transformed.includes('function emitIslandEvent('));
  }
});

test('preserves explicit top-level bindings including multiline imports and destructuring', () => {
  const boundOrUnusedCases = [
    'import { emitIslandEvent } from \'@lynx-js/islands\';\nemitIslandEvent(id, event);',
    'import {\n  emitIslandEvent,\n} from \'@lynx-js/islands\';\nemitIslandEvent(id, event);',
    'import {\n  send as emitIslandEvent\n} from \'@lynx-js/islands\';\nemitIslandEvent(id, event);',
    'import emitIslandEvent from \'./emit.js\';\nemitIslandEvent(id, event);',
    'import * as emitIslandEvent from \'./emit.js\';\nemitIslandEvent(id, event);',
    'import { emitIslandEvent as send } from \'@lynx-js/islands\';\nsend(id, event);',
    'function emitIslandEvent(id, ev) {}\nemitIslandEvent(id, event);',
    'async function emitIslandEvent(id, ev) {}\nemitIslandEvent(id, event);',
    'export function emitIslandEvent(id, ev) {}',
    'class emitIslandEvent {}',
    'const emitIslandEvent = () => {};\nemitIslandEvent(id, event);',
    'let a = 1, emitIslandEvent = () => {};\nemitIslandEvent(id, event);',
    'const a = 1\nconst emitIslandEvent = () => {}\nemitIslandEvent(id, event)',
    'const { emitIslandEvent } = require(\'@lynx-js/islands\');\nemitIslandEvent(id, event);',
    'const { send: emitIslandEvent } = helpers;\nemitIslandEvent(id, event);',
    'const [first, emitIslandEvent] = pair;\nemitIslandEvent(id, event);',
    'if (flag) { var emitIslandEvent = custom; }\nemitIslandEvent(id, event);',
    '// emitIslandEvent(id, event)',
    '/* emitIslandEvent(id, event) */',
    'const label = "emitIslandEvent";',
    'helper.emitIslandEvent(id, event);',
    'helper?.emitIslandEvent(id, event);',
  ];

  for (const source of boundOrUnusedCases) {
    assert.equal(
      shouldInjectEmitIslandEvent(source),
      false,
      `expected no injection for:\n${source}`,
    );
    assert.equal(runLoader(source), source);
  }
});

test('transformed arrow initializer calls GlobalEventEmitter without ReferenceError', () => {
  const transformed = runLoader(
    'const send = (id, event) => emitIslandEvent(id, event); globalThis.send = send;',
  );
  const emitted = [];
  const sandbox = {
    lynx: {
      getJSModule(name) {
        if (name !== 'GlobalEventEmitter') return undefined;
        return {
          emit(eventName, args) {
            emitted.push([eventName, args]);
          },
        };
      },
    },
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(transformed, sandbox);
  sandbox.send('island:1', { type: 'ping' });
  assert.deepEqual(JSON.parse(JSON.stringify(emitted)), [
    ['@lynx-js/islands:event:island:1', [{ type: 'ping' }]],
  ]);
});
