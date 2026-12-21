// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { readFileSync, readdirSync } from 'node:fs';

import { describe, expect, rstest, test } from '@rstest/core';
import Ajv2020 from 'ajv/dist/2020.js';

import { createElement } from '@lynx-js/react';
import { act, renderHook } from '@lynx-js/react/testing-library';

import type { ButtonProps } from '../src/catalog/Button/index.jsx';
import type { SerializedCatalog } from '../src/catalog/defineCatalog.js';
import {
  defineCatalog,
  resolveCatalog,
  serializeCatalog,
} from '../src/catalog/defineCatalog.js';
import { basicFunctions } from '../src/functions/index.js';
import { A2UIContext } from '../src/react/A2UIProvider.jsx';
import { useAction } from '../src/react/useAction.js';
import { evaluateChecks } from '../src/react/useChecks.js';
import { compactA2UIMessagesToSnapshot } from '../src/snapshot/index.js';
import { MessageProcessor } from '../src/store/MessageProcessor.js';
import { executeFunctionCall } from '../src/store/resolveFunctionCall.js';
import type {
  RendererToAgentMessage,
  ServerToClientMessage,
} from '../src/store/types.js';
import agentSchema from './fixtures/a2ui-v1/agent_to_renderer.json' with {
  type: 'json',
};
import catalogSchema from './fixtures/a2ui-v1/catalog_definition.json' with {
  type: 'json',
};
import commonSchema from './fixtures/a2ui-v1/common_types.json' with {
  type: 'json',
};
import rendererSchema from './fixtures/a2ui-v1/renderer_to_agent.json' with {
  type: 'json',
};

const catalog = JSON.parse(
  readFileSync(new URL('../dist/catalog.json', import.meta.url), 'utf8'),
) as SerializedCatalog & {
  components: Record<string, { properties: Record<string, { $ref?: string }> }>;
};

const localExamples = new URL(
  '../../playground/src/mock/basic/',
  import.meta.url,
);

test.each(readdirSync(localExamples).filter(name => name.endsWith('.json')))(
  'replays local example %s with v1.0 envelopes and the built-in catalog',
  (name) => {
    const messages = JSON.parse(
      readFileSync(new URL(name, localExamples), 'utf8'),
    ) as ServerToClientMessage[];
    const processor = new MessageProcessor();
    const errors: unknown[] = [];
    processor.onEvent(({ message, resolve }) => {
      if ('error' in message) errors.push(message);
      resolve([]);
    });
    for (const message of messages) {
      expect(message.version).toBe('1.0');
      processor.processMessages([message]);
    }
    expect(errors).toEqual([]);
    expect(processor.getSurfaces().size).toBeGreaterThan(0);
    for (const surface of processor.getSurfaces().values()) {
      expect(surface.catalogId).toBe(catalog.catalogId);
      expect(surface.rootComponentId).toBe('root');
      expect(surface.components.has('root')).toBe(true);
    }
    {
      const validate = schemaValidator().compile(agentSchema);
      for (
        const message of [
          ...messages,
          ...compactA2UIMessagesToSnapshot(messages).messages,
        ]
      ) {
        expect(validate(message), JSON.stringify(validate.errors)).toBe(true);
      }
    }
    if (name === 'recs.json') {
      const surface = processor.getSurfaces().get('default')!;
      expect(surface.components.get('recs')?.['children']).toEqual([
        'recCard_1',
        'recCard_2',
        'recCard_3',
      ]);
      expect(surface.components.get('recCard_3_text')?.['text']).toContain(
        'Sea Breeze Kitchen',
      );
    }
  },
);

const galleryExamples = new URL(
  '../../playground/src/mock/a2ui-gallery/',
  import.meta.url,
);
test.each(readdirSync(galleryExamples).filter(name => name.endsWith('.json')))(
  'validates gallery example %s against the official envelope and Lynx catalog',
  name => {
    const { messages } = JSON.parse(
      readFileSync(new URL(name, galleryExamples), 'utf8'),
    ) as { messages: ServerToClientMessage[] };
    const validate = schemaValidator().compile(agentSchema);
    for (const message of messages) {
      expect(validate(message), JSON.stringify(validate.errors)).toBe(true);
    }
  },
);

function Text() {
  return null;
}

const message = (component: unknown) => ({
  version: '1.0',
  updateComponents: { surfaceId: 's', components: [component] },
});

const regex = (pattern: string) => ({
  '@call': 'regex',
  args: { value: { '@path': '/input' }, pattern },
});

function schemaValidator(manifest: SerializedCatalog = catalog) {
  const ajv = new Ajv2020({
    strict: false,
    validateFormats: false,
    allErrors: true,
  });
  ajv.addSchema(commonSchema);
  ajv.addSchema({
    ...commonSchema,
    $id: new URL('common_types.json', manifest.$id).href,
  });
  ajv.addSchema(manifest, 'https://a2ui.org/specification/v1_0/catalog.json');
  return ajv;
}

test('serialized catalog resolves component and function names containing JSON Pointer characters', () => {
  const name = 'section/~entry';
  const manifest = serializeCatalog({
    components: [{ name, component: Text, schema: { type: 'object' } }],
    functions: [{
      kind: 'function',
      name,
      definition: { name, parameters: {}, returnType: 'boolean' },
    }],
  }, 'https://example.com/catalog.json');
  const ajv = schemaValidator(manifest);
  const component = ajv.compile({
    $ref: `${manifest.$id}#/$defs/anyComponent`,
  });
  const call = ajv.compile({
    $ref: `${manifest.$id}#/$defs/anyFunction`,
  });
  expect(component({ component: name })).toBe(true);
  expect(component({ component: 'section' })).toBe(false);
  expect(call({ '@call': name, args: {} })).toBe(true);
  expect(call({ '@call': 'section', args: {} })).toBe(false);
});

test('generated Button schema accepts no-argument calls and still enforces function arguments', () => {
  const button = {
    id: 'root',
    component: 'Button',
    child: 'label',
    action: { functionCall: { '@call': 'ready' } },
    '@checks': [{ condition: { '@call': 'ready' } }],
  } satisfies Omit<ButtonProps, 'surface'> & { component: string };
  const manifest = {
    ...catalog,
    functions: {
      ...catalog.functions,
      ready: {
        type: 'object',
        properties: { '@call': { const: 'ready' } },
        required: ['@call'],
        returnType: 'boolean',
      },
    },
    $defs: {
      ...catalog.$defs,
      anyFunction: {
        oneOf: [
          ...Object.keys(catalog.functions ?? {}).map(name => ({
            $ref: `#/functions/${name}`,
          })),
          { $ref: '#/functions/ready' },
        ],
      },
    },
  };
  const ajv = schemaValidator(manifest);
  const validate = ajv.compile(agentSchema);
  expect(validate(message(button)), JSON.stringify(validate.errors)).toBe(true);
  // The function's catalog schema, rather than Button's props, owns its args.
  const validateCall = ajv.compile({
    $ref: `${commonSchema.$id}#/$defs/FunctionCall`,
  });
  expect(validateCall(button.action.functionCall)).toBe(true);
  expect(validateCall(button['@checks'][0]!.condition)).toBe(true);
  expect(validateCall({ '@call': 'regex' })).toBe(false);
  expect(validateCall({
    '@call': 'regex',
    args: { value: 'ABC', pattern: '^[A-Z]+$' },
  })).toBe(true);
});

function setup() {
  const processor = new MessageProcessor();
  processor.registerCatalog('test', defineCatalog(basicFunctions));
  processor.processMessages([{
    version: '1.0',
    createSurface: {
      surfaceId: 's',
      catalogId: 'test',
      dataModel: {
        input: '',
        items: [{ label: 'A' }, { label: 'B' }],
        offset: 2,
      },
    },
  }]);
  return processor;
}

describe('official A2UI v1.0 conformance', () => {
  test('generated catalog satisfies the official catalog schema', () => {
    const validate = schemaValidator().compile(catalogSchema);
    expect(validate(catalog), JSON.stringify(validate.errors)).toBe(true);
    expect(catalog.catalogId).toBe(catalog.$id);
    for (const [name, schema] of Object.entries(catalog.components)) {
      expect(schema.properties['component']).toEqual({ const: name });
      expect(schema['required']).toContain('component');
    }
    expect(catalog.components['Button']!.properties['child']!.$ref).toContain(
      'ComponentId',
    );
    expect(catalog.components['Column']!.properties['children']!.$ref)
      .toContain(
        'ChildList',
      );
  });

  test('serialized catalog has a usable discriminator and union definitions', () => {
    const serialized = serializeCatalog(
      defineCatalog([
        [Text, { Text: catalog.components['Text']! }],
        ...basicFunctions,
      ]),
      catalog.catalogId,
    );
    const ajv = new Ajv2020({
      strict: false,
      validateFormats: false,
      allErrors: true,
    });
    ajv.addSchema(commonSchema);
    const validate = ajv.compile(catalogSchema);
    expect(validate(serialized), JSON.stringify(validate.errors)).toBe(true);
    expect(serialized.$defs['anyComponent']).toEqual({
      oneOf: [{ $ref: '#/components/Text' }],
    });
  });

  test('official agent schema validates generated component and child contracts', () => {
    const validate = schemaValidator().compile(agentSchema);
    expect(
      validate(
        message({ id: 'root', component: 'Column', children: ['text'] }),
      ),
      JSON.stringify(validate.errors),
    ).toBe(true);
    expect(
      validate(
        message({
          id: 'root',
          component: 'Column',
          children: [{ component: 'Text', text: 'inline' }],
        }),
      ),
    ).toBe(false);
    expect(
      validate(message({ id: 'root', component: 'Unknown', children: [] })),
    ).toBe(false);
  });

  test('all emitted lifecycle errors satisfy the renderer schema', () => {
    const warn = rstest.spyOn(console, 'warn').mockImplementation(() =>
      undefined
    );
    try {
      const processor = setup();
      const messages: RendererToAgentMessage[] = [];
      processor.onEvent(({ message, resolve }) => {
        messages.push(message as RendererToAgentMessage);
        resolve([]);
      });
      processor.processMessages([
        { version: 'v0.9', createSurface: { surfaceId: 'old' } },
        { version: '1.0', createSurface: { surfaceId: 's' } },
        {
          version: '1.0',
          updateComponents: { surfaceId: 'missing', components: [] },
        },
        {
          version: '1.0',
          updateDataModel: {
            surfaceId: 'missing_data',
            path: '/name',
            value: 'Alice',
          },
        },
        {
          version: '1.0',
          createSurface: {
            surfaceId: 'unknown_cat_surface',
            catalogId: 'https://example.com/unknown_catalog.json',
          },
        },
        {
          version: '1.0',
          updateComponents: {
            surfaceId: 's',
            components: [
              { id: 'root', component: 'Text', text: 'First' },
              { id: 'root', component: 'Text', text: 'Duplicate' },
            ],
          },
        },
      ] as unknown as ServerToClientMessage[]);
      const validate = schemaValidator().compile(rendererSchema);
      expect(messages).toHaveLength(6);
      for (const message of messages) {
        expect(validate(message), JSON.stringify(validate.errors)).toBe(true);
      }
      expect(messages).toEqual([
        expect.objectContaining({
          version: '1.0',
          error: expect.objectContaining({
            code: 'UNSUPPORTED_VERSION',
            surfaceId: 'old',
          }) as unknown,
        }) as unknown,
        {
          version: '1.0',
          error: {
            code: 'INTEGRITY_ERROR',
            surfaceId: 's',
            message: 'Surface already exists',
          },
        },
        {
          version: '1.0',
          error: {
            code: 'INTEGRITY_ERROR',
            surfaceId: 'missing',
            message: 'Surface "missing" does not exist',
          },
        },
        {
          version: '1.0',
          error: {
            code: 'INTEGRITY_ERROR',
            surfaceId: 'missing_data',
            message: 'Surface "missing_data" does not exist',
          },
        },
        {
          version: '1.0',
          error: {
            code: 'CATALOG_NOT_FOUND',
            surfaceId: 'unknown_cat_surface',
            message:
              'Unknown catalog "https://example.com/unknown_catalog.json"',
          },
        },
        expect.objectContaining({
          version: '1.0',
          error: expect.objectContaining({
            code: 'INTEGRITY_ERROR',
            surfaceId: 's',
            message: expect.stringContaining('root') as unknown,
          }) as unknown,
        }) as unknown,
      ]);
      expect(processor.getSurfaces().has('missing')).toBe(false);
      expect(processor.getSurfaces().has('missing_data')).toBe(false);
    } finally {
      warn.mockRestore();
    }
  });

  test('reports INTEGRITY_ERROR on duplicate component IDs while applying last-write-wins', () => {
    const processor = setup();
    const errors: RendererToAgentMessage[] = [];
    const updates: Record<string, unknown>[] = [];
    processor.onEvent(({ message, resolve }) => {
      errors.push(message as RendererToAgentMessage);
      resolve([]);
    });
    processor.processMessages([{
      version: '1.0',
      updateComponents: {
        surfaceId: 's',
        components: [
          { id: 'root', component: 'Column', children: ['c1'] },
          { id: 'c1', component: 'Text', text: 'Original' },
        ],
      },
    }]);
    processor.onUpdate(data => {
      updates.push(data);
    });

    // Duplicate IDs within one updateComponents batch report INTEGRITY_ERROR
    // without discarding valid siblings or the final definition (last-write-wins).
    processor.processMessages([{
      version: '1.0',
      updateComponents: {
        surfaceId: 's',
        components: [
          { id: 'c2', component: 'Text', text: 'Valid sibling' },
          { id: 'c1', component: 'Text', text: 'Original' },
          { id: 'c1', component: 'Text', text: 'Duplicate after resend' },
        ],
      },
    }]);
    const surface = processor.getSurfaces().get('s')!;
    expect(surface.components.get('c2')?.['text']).toBe('Valid sibling');
    expect(surface.components.get('c1')?.['text']).toBe(
      'Duplicate after resend',
    );
    expect(updates).toHaveLength(1);

    // Deduplicating before resend filtering keeps last-write-wins consistent
    // when the final duplicate matches the already-stored definition.
    updates.length = 0;
    processor.processMessages([{
      version: '1.0',
      updateComponents: {
        surfaceId: 's',
        components: [
          { id: 'c1', component: 'Text', text: 'Transient' },
          { id: 'c1', component: 'Text', text: 'Duplicate after resend' },
        ],
      },
    }]);
    expect(surface.components.get('c1')?.['text']).toBe(
      'Duplicate after resend',
    );
    expect(updates).toEqual([]);

    // Prototype keys and multiple distinct duplicate IDs in one batch are
    // tracked safely and reported in a single INTEGRITY_ERROR.
    processor.processMessages([{
      version: '1.0',
      updateComponents: {
        surfaceId: 's',
        components: [
          { id: 'toString', component: 'Text', text: 'A' },
          { id: 'toString', component: 'Text', text: 'B' },
          { id: 'c2', component: 'Text', text: 'X' },
          { id: 'c2', component: 'Text', text: 'Y' },
        ],
      },
    }]);
    expect(surface.components.get('toString')?.['text']).toBe('B');
    expect(surface.components.get('c2')?.['text']).toBe('Y');
    expect('error' in errors[2]! && errors[2].error.message).toContain(
      '"toString", "c2"',
    );

    // Inline createSurface.components duplicates still create the surface and
    // apply dataModel + last-write-wins components while reporting INTEGRITY_ERROR.
    processor.processMessages([{
      version: '1.0',
      createSurface: {
        surfaceId: 'dup_inline',
        catalogId: 'test',
        components: [
          { id: 'root', component: 'Text', text: 'First' },
          { id: 'root', component: 'Text', text: 'Second' },
        ],
        dataModel: { preserved: true },
      },
    }]);
    const inlineSurface = processor.getSurfaces().get('dup_inline');
    expect(inlineSurface?.components.get('root')?.['text']).toBe('Second');
    expect(inlineSurface?.store.getDataModel()).toEqual({ preserved: true });

    // Separate updateComponents messages updating the same ID emit no error.
    processor.processMessages([
      {
        version: '1.0',
        updateComponents: {
          surfaceId: 's',
          components: [{ id: 'c1', component: 'Text', text: 'Updated 1' }],
        },
      },
      {
        version: '1.0',
        updateComponents: {
          surfaceId: 's',
          components: [{ id: 'c1', component: 'Text', text: 'Updated 2' }],
        },
      },
    ]);
    expect(surface.components.get('c1')?.['text']).toBe('Updated 2');

    // replaceMessages accepts snapshots with duplicate batch IDs (last-write-wins)
    // while still reporting INTEGRITY_ERROR as a non-fatal diagnostic.
    const accepted = processor.replaceMessages([{
      version: '1.0',
      createSurface: {
        surfaceId: 's',
        catalogId: 'test',
        components: [
          { id: 'root', component: 'Text', text: 'A' },
          { id: 'root', component: 'Text', text: 'B' },
        ],
      },
    }]);
    expect(accepted).toBe(true);
    expect(processor.getSurfaces().get('s')?.components.get('root')?.['text'])
      .toBe('B');

    const validate = schemaValidator().compile(rendererSchema);
    expect(errors).toHaveLength(5);
    for (const error of errors) {
      expect(validate(error), JSON.stringify(validate.errors)).toBe(true);
      expect('error' in error && error.error.code).toBe('INTEGRITY_ERROR');
      expect('error' in error && 'path' in error.error).toBe(false);
    }
  });

  test.each([['ABC', true], ['1bc', false], ['', false]] as const)(
    'composes structured validators through AND/OR/NOT for %s',
    (input, ok) => {
      const processor = setup();
      const surface = processor.getOrCreateSurface('s');
      surface.store.update('/input', input);
      const condition = {
        '@call': 'and',
        args: {
          values: [
            { '@call': 'required', args: { value: { '@path': '/input' } } },
            {
              '@call': 'or',
              args: {
                values: [regex('^[A-Z]+$'), {
                  '@call': 'not',
                  args: { value: regex('.*') },
                }],
              },
            },
          ],
        },
      };
      expect(evaluateChecks(processor, [{ condition }], surface).ok).toBe(ok);
    },
  );

  test('resolves userMessage before emitting a schema-valid action', async () => {
    const processor = setup();
    const catalog = defineCatalog(basicFunctions);
    const events: RendererToAgentMessage[] = [];
    processor.onEvent(({ message, resolve }) => {
      events.push(message as RendererToAgentMessage);
      resolve([]);
    });
    const view = renderHook(
      () =>
        useAction({ id: 'button', surfaceId: 's', dataContext: '/items/1' }),
      {
        wrapper: ({ children }) =>
          createElement(A2UIContext.Provider, {
            value: { processor, catalog, catalogMap: resolveCatalog(catalog) },
            children,
          }),
      },
    );
    try {
      for (
        const userMessage of ['Literal', { '@path': 'label' }, {
          '@call': 'formatString',
          args: { value: 'Selected ${@index(offset: 1)}' },
        }]
      ) {
        await act(async () => {
          await view.result.current.sendAction({
            event: { name: 'select', userMessage },
          });
        });
      }
      expect(
        events.map(event =>
          'action' in event ? event.action.userMessage : undefined
        ),
      ).toEqual(['Literal', 'B', 'Selected 2']);
      const validate = schemaValidator().compile(rendererSchema);
      for (const event of events) {
        expect(validate(event), JSON.stringify(validate.errors)).toBe(true);
      }
    } finally {
      view.unmount();
    }
  });

  test('logical functions unwrap structured false values', () => {
    const processor = setup();
    const run = (call: string, args: Record<string, unknown>) =>
      executeFunctionCall(processor, { '@call': call, args }, 's');
    expect(run('and', { values: [{ valid: false }, { valid: true }] })).toBe(
      false,
    );
    expect(run('or', { values: [{ valid: false }, { valid: false }] })).toBe(
      false,
    );
    expect(run('not', { value: { valid: false } })).toBe(true);
  });

  test('formatString resolves system functions, nested calls, bindings and escapes', () => {
    const processor = setup();
    const format = (value: string, path = '/items/1') =>
      executeFunctionCall(
        processor,
        { '@call': 'formatString', args: { value } },
        's',
        path,
      );
    expect(format('Item ${@index(offset: 1)}: ${label}')).toBe('Item 2: B');
    expect(format('${@index(offset: ${/offset})}')).toBe('3');
    expect(format('${add(a: @index(), b: 2)}')).toBe('3');
    expect(format('\\${@index()} ${formatString(value: "literal @index()") }'))
      .toBe('${@index()} literal @index()');
    expect(format('${/items}')).toBe('[{"label":"A"},{"label":"B"}]');
  });
});
