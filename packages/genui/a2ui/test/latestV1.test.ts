// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { describe, expect, test } from '@rstest/core';

import { defineCatalog } from '../src/catalog/defineCatalog.js';
import type { CatalogFunctionEntry } from '../src/catalog/defineCatalog.js';
import {
  basicFunctions,
  createBasicFunctions,
} from '../src/functions/index.js';
import { accessibilityProps } from '../src/react/accessibility.js';
import { evaluateChecks } from '../src/react/useChecks.js';
import { resolveProperties } from '../src/react/useDataBinding.js';
import { compositionErrors } from '../src/store/composition.js';
import { MessageProcessor } from '../src/store/MessageProcessor.js';
import { resolveDynamicValue } from '../src/store/resolveDynamic.js';
import { executeFunctionCall } from '../src/store/resolveFunctionCall.js';
import { coerceBoolean } from '../src/store/schema.js';
import type { ServerToClientMessage } from '../src/store/types.js';

function setup(functions: CatalogFunctionEntry[] = []) {
  const processor = new MessageProcessor();
  const events: Record<string, unknown>[] = [];
  processor.onEvent(({ message, resolve }) => {
    events.push(message);
    resolve([]);
  });
  processor.registerCatalog(
    'test',
    defineCatalog([...basicFunctions, ...functions]),
  );
  processor.processMessages([{
    version: '1.0',
    createSurface: {
      surfaceId: 's',
      catalogId: 'test',
      dataModel: { name: 'Ada', flag: { valid: false }, n: 7 },
    },
  }]);
  return { processor, events };
}

describe('current official 1.0 contract', () => {
  test('native navigation keeps user activation and async error handling', async () => {
    const opened: string[] = [];
    const functions = createBasicFunctions({
      openUrl: async url => {
        await Promise.resolve();
        opened.push(url);
        if (url.endsWith('/fail')) throw new Error('navigation failed');
      },
    });
    const { processor, events } = setup();
    processor.registerCatalog('test', defineCatalog(functions));
    const call = { '@call': 'openUrl', args: { url: 'https://example.com' } };
    expect(executeFunctionCall(processor, call, 's')).toBeNull();
    expect(events[events.length - 1]).toMatchObject({
      error: {
        code: 'EXPRESSION_ERROR',
        message: 'Function "openUrl" is not allowed in this evaluation context',
      },
    });
    expect(() =>
      executeFunctionCall(processor, call, 's', undefined, {
        caller: 'agent',
        userActivated: true,
        throwOnError: true,
      })
    ).toThrow('not allowed');
    expect(opened).toEqual([]);
    const options = {
      userActivated: true,
      awaitResult: true,
    };
    await executeFunctionCall(processor, call, 's', undefined, options);
    await executeFunctionCall(processor, call, 's', undefined, options);
    expect(opened).toEqual(['https://example.com', 'https://example.com']);
    await expect(
      executeFunctionCall(
        processor,
        { '@call': 'openUrl', args: { url: 'https://example.com/fail' } },
        's',
        undefined,
        options,
      ),
    ).rejects.toThrow('navigation failed');
    expect(events[events.length - 1]).toMatchObject({
      error: { code: 'EXECUTION_ERROR', message: 'navigation failed' },
    });
  });

  test.each(['v1.0', 'v0.9', 'v0.9.1', undefined])(
    'rejects earlier wire version %s',
    version => {
      const { processor, events } = setup();
      processor.processMessages(
        [{
          version,
          createSurface: { surfaceId: 'old' },
        }] as unknown as ServerToClientMessage[],
      );
      expect(processor.getSurfaces().has('old')).toBe(false);
      expect(events[0]).toMatchObject({
        version: '1.0',
        error: { code: 'UNSUPPORTED_VERSION' },
      });
    },
  );

  test('plain path/call are data, double-@ escapes once, unknown directives fail', () => {
    const { processor } = setup();
    const resolve = (value: unknown) =>
      resolveDynamicValue(processor, value, 's', undefined, {
        resolveFunctionCall: executeFunctionCall,
      });
    expect(resolve({ '@path': '/name' })).toBe('Ada');
    expect(resolve({ path: '/name', call: 'required' })).toEqual({
      path: '/name',
      call: 'required',
    });
    expect(resolve({ '@@path': '/name', '@@@type': 'x' })).toEqual({
      '@path': '/name',
      '@@type': 'x',
    });
    expect(() => resolve({ '@future': 1 })).toThrow(
      'Unknown dynamic directive',
    );
  });

  test.each([
    [{ valid: false }, false],
    [{ valid: true }, true],
    ['FaLsE', false],
    ['TRUE', true],
    ['hello', false],
    [[], false],
    [{}, false],
    [null, false],
    [0, false],
    [1, true],
  ])('coerces DynamicBoolean %j', (input, expected) => {
    expect(coerceBoolean(input)).toBe(expected);
    const { processor } = setup();
    expect(
      executeFunctionCall(
        processor,
        { '@call': 'not', args: { value: input } },
        's',
      ),
    ).toBe(!expected);
  });

  test('keeps actions and checks unevaluated until their execution boundary', () => {
    let invocations = 0;
    const fn: CatalogFunctionEntry = {
      kind: 'function',
      name: 'act',
      impl: () => ++invocations,
      definition: {
        name: 'act',
        returnType: 'number',
        requiresUserActivation: true,
        parameters: { type: 'object' },
      },
    };
    const { processor, events } = setup([fn]);
    const action = { functionCall: { '@call': 'act' } };
    const checks = [{
      condition: { '@call': 'required', args: { value: { '@path': '/name' } } },
    }];
    const props = resolveProperties(
      { id: 'button', component: 'Button', action, '@checks': checks },
      processor.getOrCreateSurface('s'),
      undefined,
      processor,
    );
    expect(props['action']).toBe(action);
    expect(props['@checks']).toBe(checks);
    expect(invocations).toBe(0);
    expect(executeFunctionCall(processor, { '@call': 'act' }, 's')).toBeNull();
    expect(events[events.length - 1]).toMatchObject({
      error: { code: 'EXPRESSION_ERROR' },
    });
    expect(
      executeFunctionCall(processor, { '@call': 'act' }, 's', undefined, {
        userActivated: true,
      }),
    ).toBe(1);
  });

  test('RPC resolves the specified surface, isolates omitted scope and always responds', async () => {
    const echo: CatalogFunctionEntry = {
      kind: 'function',
      name: 'echo',
      impl: args => args['value'],
      definition: {
        name: 'echo',
        returnType: 'any',
        allowedCallers: 'rendererOrAgent',
        parameters: {
          type: 'object',
          properties: { value: {} },
          required: ['value'],
        },
      },
    };
    const { processor, events } = setup([echo]);
    for (
      const [functionCallId, surfaceId] of [['scoped', 's'], [
        'isolated',
        undefined,
      ], ['missing', 'absent']] as const
    ) {
      processor.processMessages([{
        version: '1.0',
        callRendererFunction: {
          functionCallId,
          ...(surfaceId === undefined ? {} : { surfaceId }),
          callFunction: {
            '@call': 'echo',
            catalogId: 'test',
            args: { value: { '@path': '/n' } },
          },
        },
      }]);
    }
    processor.processMessages([{
      version: '1.0',
      callRendererFunction: {
        functionCallId: 'forbidden',
        callFunction: {
          '@call': 'openUrl',
          catalogId: 'test',
          args: { url: 'https://example.com' },
        },
      },
    }]);
    await Promise.resolve();
    await Promise.resolve();
    expect(events).toEqual(expect.arrayContaining([
      {
        version: '1.0',
        rendererFunctionResponse: { functionCallId: 'scoped', value: 7 },
      },
      {
        version: '1.0',
        rendererFunctionResponse: { functionCallId: 'isolated', value: null },
      },
      expect.objectContaining({
        rendererFunctionResponse: expect.objectContaining({
          functionCallId: 'missing',
          error: expect.objectContaining({
            code: 'INVALID_FUNCTION_CALL',
          }) as unknown,
        }) as unknown,
      }),
      expect.objectContaining({
        rendererFunctionResponse: expect.objectContaining({
          functionCallId: 'forbidden',
          error: expect.objectContaining({
            code: 'INVALID_FUNCTION_CALL',
          }) as unknown,
        }) as unknown,
      }),
    ]));
  });

  test('schema-only functions route to the agent with the resolved catalog and defaults', async () => {
    const { processor, events } = setup([{
      kind: 'function',
      name: 'remote',
      definition: {
        name: 'remote',
        returnType: 'string',
        parameters: {
          type: 'object',
          properties: { count: { type: 'number', default: 3 } },
        },
      },
    }]);
    const pending = executeFunctionCall(
      processor,
      { '@call': 'remote' },
      's',
      undefined,
      { awaitResult: true },
    ) as Promise<unknown>;
    expect(events[0]).toMatchObject({
      callAgentFunction: {
        callFunction: {
          '@call': 'remote',
          catalogId: 'test',
          args: { count: 3 },
        },
      },
    });
    const request = events[0]!['callAgentFunction'] as {
      functionCallId: string;
    };
    processor.processMessages([{
      version: '1.0',
      agentFunctionResponse: {
        functionCallId: request.functionCallId,
        value: 'done',
      },
    }]);
    expect(await pending).toBe('done');
  });

  test('regex enforces the portable dialect, static safety and absolute end anchor', () => {
    const { processor, events } = setup();
    const regex = (pattern: string, value: string) =>
      executeFunctionCall(processor, {
        '@call': 'regex',
        args: { pattern, value },
      }, 's');
    expect(regex('^a$', 'a\n')).toEqual({ valid: false });
    expect(regex('^.$', '😀')).toEqual({ valid: true });
    expect(regex('.*', 'a'.repeat(4097))).toEqual({ valid: false });
    for (
      const pattern of [
        '(a+)+$',
        '(a|ab)*c',
        '\\d+\\s*\\d+',
        '(\\w)\\1',
        '(?<=a)b',
        '\\p{L}',
      ]
    ) {
      expect(regex(pattern, 'a')).toBeNull();
      expect(events[events.length - 1]).toMatchObject({
        error: { code: 'EXPRESSION_ERROR' },
      });
    }
  });
});

test('qualified interpolation stays in its enclosing catalog and never routes missing functions', () => {
  const { processor, events } = setup();
  processor.registerCatalog(
    'formatters',
    defineCatalog([...basicFunctions, {
      kind: 'function',
      name: 'label',
      impl: () => 'qualified',
    }]),
  );
  expect(executeFunctionCall(processor, {
    '@call': 'formatString',
    catalogId: 'formatters',
    args: { value: '${label()}' },
  }, 's')).toBe('qualified');
  expect(executeFunctionCall(processor, {
    '@call': 'formatString',
    catalogId: 'formatters',
    args: { value: '${missing()}' },
  }, 's')).toBeNull();
  expect(events.some(event => 'callAgentFunction' in event)).toBe(false);
  expect(events[events.length - 1]).toMatchObject({
    error: { code: 'EXPRESSION_ERROR' },
  });
});

test('imperative calls await nested async arguments and issue fresh invocations', async () => {
  let invocations = 0;
  const { processor } = setup([
    { kind: 'function', name: 'asyncValue', impl: async () => ++invocations },
    {
      kind: 'function',
      name: 'double',
      impl: args => Number(args['value']) * 2,
    },
  ]);
  const call = {
    '@call': 'double',
    args: { value: { '@call': 'asyncValue' } },
  };
  expect(
    await executeFunctionCall(processor, call, 's', undefined, {
      awaitResult: true,
    }),
  ).toBe(2);
  expect(
    await executeFunctionCall(processor, call, 's', undefined, {
      awaitResult: true,
    }),
  ).toBe(4);
});

test('transport failures end RPCs and report the failed call ID without a surface ID', async () => {
  const { processor, events } = setup();
  processor.onEvent(({ message, resolve, reject }) => {
    if ('callAgentFunction' in message) reject(new Error('offline'));
    else resolve([]);
  });
  await expect(
    executeFunctionCall(processor, { '@call': 'remote' }, 's', undefined, {
      awaitResult: true,
    }),
  ).rejects.toThrow('offline');
  const call = events.find(event =>
    'callAgentFunction' in event
  )!['callAgentFunction'] as { functionCallId: string };
  const error = events[events.length - 1]!['error'] as Record<string, unknown>;
  expect(error).toMatchObject({
    code: 'EXPRESSION_ERROR',
    functionCallId: call.functionCallId,
  });
  expect(error).not.toHaveProperty('surfaceId');
});

test('accessibility bindings use the current envelope and boolean coercion', () => {
  const { processor } = setup();
  const props = resolveProperties(
    {
      '@accessibility': {
        label: { '@path': '/name' },
        description: 'Profile',
        hidden: { '@path': '/flag' },
        live: 'polite',
      },
    },
    processor.getOrCreateSurface('s'),
    undefined,
    processor,
  )!;
  expect(accessibilityProps(props)).toMatchObject({
    'accessibility-label': 'Ada. Profile',
    'aria-label': 'Ada',
    'aria-description': 'Profile',
    'aria-hidden': false,
    'accessibility-elements-hidden': false,
    'aria-live': 'polite',
  });
});

test('composition constraints include the implicit Surface and schema-defined child slots', () => {
  const catalog = defineCatalog([
    {
      name: 'Container',
      component: () => null,
      schema: {
        type: 'object',
        allowedParents: ['Surface'],
        allowedChildren: ['Label'],
        properties: { child: { $ref: 'common_types.json#/$defs/ComponentId' } },
      },
    },
    {
      name: 'Label',
      component: () => null,
      schema: { type: 'object', allowedParents: ['Container'] },
    },
  ]);
  expect(compositionErrors(
    new Map([
      ['root', { id: 'root', component: 'Container', child: 'text' }],
      ['text', { id: 'text', component: 'Label' }],
    ]),
    'test',
    () => catalog,
  )).toEqual([]);
  expect(
    compositionErrors(
      new Map([['root', { id: 'root', component: 'Label' }]]),
      'test',
      () => catalog,
    ),
  )
    .toMatchObject([{ code: 'UNALLOWED_PARENT' }]);
  expect(() => defineCatalog([{ name: 'Surface', component: () => null }]))
    .toThrow('reserved');
});

test('a failed remote check preserves the agent error message without a fallback', async () => {
  const { processor, events } = setup();
  const surface = processor.getOrCreateSurface('s');
  const checks = [{ condition: { '@call': 'verify' } }];
  expect(evaluateChecks(processor, checks, surface).ok).toBe(false);
  const request = events[0]!['callAgentFunction'] as { functionCallId: string };
  processor.processMessages([{
    version: '1.0',
    agentFunctionResponse: {
      functionCallId: request.functionCallId,
      error: { code: 'INVALID_FUNCTION_CALL', message: 'Provider unavailable' },
    },
  }]);
  await Promise.resolve();
  expect(evaluateChecks(processor, checks, surface)).toMatchObject({
    ok: false,
    failures: [{ message: 'Provider unavailable', severity: 'error' }],
  });
});

function makeNestedObject(depth: number): Record<string, unknown> {
  let node: Record<string, unknown> = { leaf: 1 };
  for (let i = 0; i < depth; i++) node = { nested: node };
  return node;
}

describe('A2UI 1.0 RPC caller boundary & malformed envelopes (#4336)', () => {
  test('preflights nested rendererOnly and requiresUserActivation calls before sibling args run', async () => {
    let siblingCalls = 0;
    const { processor, events } = setup([
      {
        kind: 'function',
        name: 'echo',
        impl: args => args,
        definition: {
          name: 'echo',
          allowedCallers: 'rendererOrAgent',
          returnType: 'any',
          parameters: { type: 'object' },
        },
      },
      {
        kind: 'function',
        name: 'sideEffect',
        impl: () => ++siblingCalls,
        definition: {
          name: 'sideEffect',
          allowedCallers: 'rendererOrAgent',
          returnType: 'number',
          parameters: { type: 'object' },
        },
      },
      {
        kind: 'function',
        name: 'secretRendererOnly',
        impl: () => 'SECRET',
        definition: {
          name: 'secretRendererOnly',
          allowedCallers: 'rendererOnly',
          returnType: 'string',
          parameters: { type: 'object' },
        },
      },
      {
        kind: 'function',
        name: 'agentSecret',
        impl: () => 'AGENT_OK',
        definition: {
          name: 'agentSecret',
          allowedCallers: 'agentOnly',
          returnType: 'string',
          parameters: { type: 'object' },
        },
      },
      {
        kind: 'function',
        name: 'gatedAgentFn',
        impl: () => 'OPENED',
        definition: {
          name: 'gatedAgentFn',
          allowedCallers: 'rendererOrAgent',
          requiresUserActivation: true,
          returnType: 'string',
          parameters: { type: 'object' },
        },
      },
    ]);

    processor.processMessages([
      {
        version: '1.0',
        callRendererFunction: {
          functionCallId: 'nested-renderer-only',
          callFunction: {
            '@call': 'echo',
            catalogId: 'test',
            args: {
              first: { '@call': 'sideEffect', catalogId: 'test' },
              leaked: { '@call': 'secretRendererOnly', catalogId: 'test' },
            },
          },
        },
      },
      {
        version: '1.0',
        callRendererFunction: {
          functionCallId: 'nested-activation-denied',
          callFunction: {
            '@call': 'echo',
            catalogId: 'test',
            args: {
              first: { '@call': 'sideEffect', catalogId: 'test' },
              opened: { '@call': 'gatedAgentFn', catalogId: 'test' },
            },
          },
        },
      },
      {
        version: '1.0',
        callRendererFunction: {
          functionCallId: 'nested-agent-only',
          callFunction: {
            '@call': 'echo',
            catalogId: 'test',
            args: {
              token: { '@call': 'agentSecret' },
            },
          },
        },
      },
    ]);

    await Promise.resolve();
    await Promise.resolve();

    expect(siblingCalls).toBe(0);
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        version: '1.0',
        rendererFunctionResponse: expect.objectContaining({
          functionCallId: 'nested-renderer-only',
          error: expect.objectContaining({
            code: 'INVALID_FUNCTION_CALL',
          }) as unknown,
        }) as unknown,
      }) as unknown,
      expect.objectContaining({
        version: '1.0',
        rendererFunctionResponse: expect.objectContaining({
          functionCallId: 'nested-activation-denied',
          error: expect.objectContaining({
            code: 'INVALID_FUNCTION_CALL',
          }) as unknown,
        }) as unknown,
      }) as unknown,
      {
        version: '1.0',
        rendererFunctionResponse: {
          functionCallId: 'nested-agent-only',
          value: { token: 'AGENT_OK' },
        },
      },
    ]));
  });

  test('enforces agent boundary in ${...} template calls and stops on the first failed part on all paths', async () => {
    let sideEffects = 0;
    const { processor, events } = setup([
      {
        kind: 'function',
        name: 'secretRendererOnly',
        impl: () => 'SECRET',
        definition: {
          name: 'secretRendererOnly',
          allowedCallers: 'rendererOnly',
          returnType: 'string',
          parameters: { type: 'object' },
        },
      },
      {
        kind: 'function',
        name: 'gated',
        impl: () => 'OPENED',
        definition: {
          name: 'gated',
          allowedCallers: 'rendererOrAgent',
          requiresUserActivation: true,
          returnType: 'string',
          parameters: { type: 'object' },
        },
      },
      {
        kind: 'function',
        name: 'sideEffect',
        impl: () => ++sideEffects,
        definition: {
          name: 'sideEffect',
          allowedCallers: 'rendererOrAgent',
          returnType: 'number',
          parameters: { type: 'object' },
        },
      },
    ]);
    // Register formatString as rendererOrAgent to exercise template boundary checks.
    const testCatalog = processor.getCatalog('test')!;
    const fmt = testCatalog.functions.find(f => f.name === 'formatString')!;
    processor.registerCatalog('tpl', {
      components: [],
      functions: [
        {
          ...fmt,
          definition: {
            ...fmt.definition!,
            allowedCallers: 'rendererOrAgent',
          },
        },
        ...testCatalog.functions.filter(f => f.name !== 'formatString'),
      ],
    });

    // Renderer action & binding paths must also stop before later side effects.
    expect(() =>
      executeFunctionCall(
        processor,
        {
          '@call': 'formatString',
          catalogId: 'tpl',
          args: { value: '${missing()}${sideEffect()}' },
        },
        's',
        undefined,
        { userActivated: true, throwOnError: true },
      )
    ).toThrow();
    expect(
      executeFunctionCall(
        processor,
        {
          '@call': 'formatString',
          catalogId: 'tpl',
          args: { value: '${missing()}${sideEffect()}' },
        },
        's',
      ),
    ).toBeNull();
    expect(sideEffects).toBe(0);

    processor.processMessages([
      {
        version: '1.0',
        callRendererFunction: {
          functionCallId: 'tpl-mixed',
          callFunction: {
            '@call': 'formatString',
            catalogId: 'tpl',
            args: { value: '${noSuchFn()}${secretRendererOnly()}' },
          },
        },
      },
      {
        version: '1.0',
        callRendererFunction: {
          functionCallId: 'tpl-stop-ordinary',
          callFunction: {
            '@call': 'formatString',
            catalogId: 'tpl',
            args: { value: '${noSuchFn()}${sideEffect()}' },
          },
        },
      },
      {
        version: '1.0',
        callRendererFunction: {
          functionCallId: 'tpl-stop-renderer-only',
          callFunction: {
            '@call': 'formatString',
            catalogId: 'tpl',
            args: { value: '${secretRendererOnly()}${sideEffect()}' },
          },
        },
      },
      {
        version: '1.0',
        callRendererFunction: {
          functionCallId: 'tpl-stop-activation',
          callFunction: {
            '@call': 'formatString',
            catalogId: 'tpl',
            args: { value: '${gated()}${sideEffect()}' },
          },
        },
      },
    ]);

    await Promise.resolve();
    await Promise.resolve();

    expect(sideEffects).toBe(0);
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        version: '1.0',
        rendererFunctionResponse: expect.objectContaining({
          functionCallId: 'tpl-mixed',
          error: expect.objectContaining({
            code: 'INVALID_FUNCTION_CALL',
          }) as unknown,
        }) as unknown,
      }) as unknown,
      expect.objectContaining({
        version: '1.0',
        rendererFunctionResponse: expect.objectContaining({
          functionCallId: 'tpl-stop-ordinary',
          error: expect.objectContaining({
            code: 'INVALID_FUNCTION_CALL',
          }) as unknown,
        }) as unknown,
      }) as unknown,
      expect.objectContaining({
        version: '1.0',
        rendererFunctionResponse: expect.objectContaining({
          functionCallId: 'tpl-stop-renderer-only',
          error: expect.objectContaining({
            code: 'INVALID_FUNCTION_CALL',
          }) as unknown,
        }) as unknown,
      }) as unknown,
      expect.objectContaining({
        version: '1.0',
        rendererFunctionResponse: expect.objectContaining({
          functionCallId: 'tpl-stop-activation',
          error: expect.objectContaining({
            code: 'INVALID_FUNCTION_CALL',
          }) as unknown,
        }) as unknown,
      }) as unknown,
    ]));
  });

  test('preflight and execution resolve unqualified nested calls against the same default catalog', async () => {
    let sideEffects = 0;
    const processor = new MessageProcessor();
    const events: Record<string, unknown>[] = [];
    processor.onEvent(({ message, resolve }) => {
      events.push(message);
      resolve([]);
    });
    processor.registerCatalog(
      'A',
      defineCatalog([
        {
          kind: 'function',
          name: 'allowedInA',
          impl: () => 'INNER_FROM_A',
          definition: {
            name: 'allowedInA',
            allowedCallers: 'rendererOrAgent',
            returnType: 'string',
            parameters: { type: 'object' },
          },
        },
        {
          kind: 'function',
          name: 'shadowed',
          impl: () => 'SECRET_FROM_A',
          definition: {
            name: 'shadowed',
            allowedCallers: 'rendererOnly',
            returnType: 'string',
            parameters: { type: 'object' },
          },
        },
      ]),
      { default: true },
    );
    processor.registerCatalog(
      'B',
      defineCatalog([
        {
          kind: 'function',
          name: 'echo',
          impl: args => args,
          definition: {
            name: 'echo',
            allowedCallers: 'rendererOrAgent',
            returnType: 'any',
            parameters: { type: 'object' },
          },
        },
        {
          kind: 'function',
          name: 'shadowed',
          impl: () => 'ALLOWED_IN_B',
          definition: {
            name: 'shadowed',
            allowedCallers: 'rendererOrAgent',
            returnType: 'string',
            parameters: { type: 'object' },
          },
        },
        {
          kind: 'function',
          name: 'sideEffect',
          impl: () => ++sideEffects,
          definition: {
            name: 'sideEffect',
            allowedCallers: 'rendererOrAgent',
            returnType: 'number',
            parameters: { type: 'object' },
          },
        },
      ]),
    );
    processor.processMessages([{
      version: '1.0',
      createSurface: { surfaceId: 's', dataModel: {} },
    }]);

    processor.processMessages([
      {
        version: '1.0',
        callRendererFunction: {
          functionCallId: 'default-a-allowed',
          surfaceId: 's',
          callFunction: {
            '@call': 'echo',
            catalogId: 'B',
            args: { v: { '@call': 'allowedInA' } },
          },
        },
      },
      {
        version: '1.0',
        callRendererFunction: {
          functionCallId: 'default-a-forbidden',
          surfaceId: 's',
          callFunction: {
            '@call': 'echo',
            catalogId: 'B',
            args: {
              first: { '@call': 'sideEffect', catalogId: 'B' },
              leaked: { '@call': 'shadowed' },
            },
          },
        },
      },
    ]);

    await Promise.resolve();
    await Promise.resolve();

    expect(sideEffects).toBe(0);
    expect(events).toEqual(expect.arrayContaining([
      {
        version: '1.0',
        rendererFunctionResponse: {
          functionCallId: 'default-a-allowed',
          value: { v: 'INNER_FROM_A' },
        },
      },
      expect.objectContaining({
        version: '1.0',
        rendererFunctionResponse: expect.objectContaining({
          functionCallId: 'default-a-forbidden',
          error: expect.objectContaining({
            code: 'INVALID_FUNCTION_CALL',
          }) as unknown,
        }) as unknown,
      }) as unknown,
    ]));
  });

  test('treats args map keys literally and enforces exact depth threshold with boundary priority', async () => {
    const { processor, events } = setup([
      {
        kind: 'function',
        name: 'echo',
        impl: args => args,
        definition: {
          name: 'echo',
          allowedCallers: 'rendererOrAgent',
          returnType: 'any',
          parameters: { type: 'object' },
        },
      },
      {
        kind: 'function',
        name: 'secretRendererOnly',
        impl: () => 'SECRET',
        definition: {
          name: 'secretRendererOnly',
          allowedCallers: 'rendererOnly',
          returnType: 'string',
          parameters: { type: 'object' },
        },
      },
    ]);

    processor.processMessages([
      {
        version: '1.0',
        callRendererFunction: {
          functionCallId: 'args-map-key',
          callFunction: {
            '@call': 'echo',
            catalogId: 'test',
            args: { '@call': 'secretRendererOnly' },
          },
        },
      },
      {
        version: '1.0',
        callRendererFunction: {
          functionCallId: 'depth-999-ok',
          callFunction: {
            '@call': 'echo',
            catalogId: 'test',
            args: { payload: makeNestedObject(999) },
          },
        },
      },
      {
        version: '1.0',
        callRendererFunction: {
          functionCallId: 'depth-1000-fail',
          callFunction: {
            '@call': 'echo',
            catalogId: 'test',
            args: { payload: makeNestedObject(1000) },
          },
        },
      },
      {
        version: '1.0',
        callRendererFunction: {
          functionCallId: 'deep-before-boundary',
          callFunction: {
            '@call': 'echo',
            catalogId: 'test',
            args: {
              a: makeNestedObject(1005),
              b: { '@call': 'secretRendererOnly', catalogId: 'test' },
            },
          },
        },
      },
    ]);

    await Promise.resolve();
    await Promise.resolve();

    expect(events).toEqual(expect.arrayContaining([
      {
        version: '1.0',
        rendererFunctionResponse: {
          functionCallId: 'args-map-key',
          value: { '@call': 'secretRendererOnly' },
        },
      },
      expect.objectContaining({
        version: '1.0',
        rendererFunctionResponse: expect.objectContaining({
          functionCallId: 'depth-999-ok',
          value: expect.any(Object) as unknown,
        }) as unknown,
      }) as unknown,
      expect.objectContaining({
        version: '1.0',
        rendererFunctionResponse: expect.objectContaining({
          functionCallId: 'depth-1000-fail',
          error: expect.objectContaining({
            code: 'EXECUTION_ERROR',
          }) as unknown,
        }) as unknown,
      }) as unknown,
      expect.objectContaining({
        version: '1.0',
        rendererFunctionResponse: expect.objectContaining({
          functionCallId: 'deep-before-boundary',
          error: expect.objectContaining({
            code: 'INVALID_FUNCTION_CALL',
          }) as unknown,
        }) as unknown,
      }) as unknown,
    ]));
  });

  test('function context resolves unqualified nested calls in its enclosing catalog', () => {
    const processor = new MessageProcessor();
    processor.registerCatalog(
      'X',
      defineCatalog([
        {
          kind: 'function',
          name: 'probeCtx',
          impl: (_args, ctx) => ctx!.resolveDynamicValue({ '@call': 'who' }),
          definition: {
            name: 'probeCtx',
            returnType: 'string',
            parameters: { type: 'object' },
          },
        },
        {
          kind: 'function',
          name: 'who',
          impl: () => 'X',
          definition: {
            name: 'who',
            returnType: 'string',
            parameters: { type: 'object' },
          },
        },
      ]),
    );
    processor.registerCatalog(
      'Y',
      defineCatalog([{
        kind: 'function',
        name: 'who',
        impl: () => 'Y',
        definition: {
          name: 'who',
          returnType: 'string',
          parameters: { type: 'object' },
        },
      }]),
    );
    processor.processMessages([{
      version: '1.0',
      createSurface: { surfaceId: 's', catalogId: 'Y' },
    }]);
    expect(
      executeFunctionCall(
        processor,
        { '@call': 'probeCtx', catalogId: 'X' },
        's',
        undefined,
        { throwOnError: true },
      ),
    ).toBe('X');
  });

  test('reports INVALID_FUNCTION_CALL without throwing on malformed callRendererFunction envelopes', async () => {
    const { processor, events } = setup();
    processor.processMessages([
      {
        version: '1.0',
        callRendererFunction: { functionCallId: 'missing-fn' },
      },
      {
        version: '1.0',
        callRendererFunction: {
          functionCallId: 'bad-args',
          callFunction: { '@call': 'echo', catalogId: 'test', args: 'bad' },
        },
      },
      {
        version: '1.0',
        callRendererFunction: {
          functionCallId: 'missing-cat',
          callFunction: { '@call': 'echo', args: {} },
        },
      },
      {
        version: '1.0',
        callRendererFunction: null,
      },
    ] as unknown as ServerToClientMessage[]);

    await Promise.resolve();
    await Promise.resolve();

    expect(events).toEqual([
      expect.objectContaining({
        version: '1.0',
        error: expect.objectContaining({
          code: 'INVALID_FUNCTION_CALL',
          functionCallId: 'missing-fn',
        }) as unknown,
      }) as unknown,
      expect.objectContaining({
        version: '1.0',
        error: expect.objectContaining({
          code: 'INVALID_FUNCTION_CALL',
          functionCallId: 'bad-args',
        }) as unknown,
      }) as unknown,
      expect.objectContaining({
        version: '1.0',
        error: expect.objectContaining({
          code: 'INVALID_FUNCTION_CALL',
          functionCallId: 'missing-cat',
        }) as unknown,
      }) as unknown,
      expect.objectContaining({
        version: '1.0',
        error: expect.objectContaining({
          code: 'INVALID_FUNCTION_CALL',
          functionCallId: 'unknown',
        }) as unknown,
      }) as unknown,
    ]);
  });
});
