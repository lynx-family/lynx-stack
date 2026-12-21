import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { TransformNodiffOutput } from '@lynx-js/react-transform';
import { transformReactLynx } from '@lynx-js/react-transform';

import { resetElementTemplateCommitState } from '../../../../src/element-template/background/commit-hook.js';
import {
  BackgroundElementTemplateInstance,
  BackgroundListElementTemplateInstance,
  pageElementTemplateRoot,
} from '../../../../src/element-template/background/instance.js';
import { backgroundElementTemplateInstanceManager } from '../../../../src/element-template/background/manager.js';
import { applyElementTemplateUpdateCommands } from '../../../../src/element-template/runtime/patch.js';
import { ElementTemplateUpdateOps } from '../../../../src/element-template/protocol/opcodes.js';
import { renderToElementTemplate } from '../../../../src/element-template/runtime/render/render-direct.js';
import { resetElementTemplatePatchListener } from '../../../../src/element-template/native/patch-listener.js';
import { resetElementTemplateRefInitValueListener } from '../../../../src/element-template/main-thread-ref-init-value.js';
import { resetTemplateId } from '../../../../src/element-template/runtime/template/handle.js';
import { elementTemplateRegistry } from '../../../../src/element-template/runtime/template/registry.js';
import type {
  SerializedCompiledNode,
  SerializedEtNode,
  SerializedTypedListNode,
} from '../../../../src/element-template/protocol/types.js';
import { hydrateBackground } from '../../test-utils/debug/hydrate.js';
import { clearTemplates, registerBuiltinRawTextTemplate, registerTemplates } from '../../test-utils/debug/registry.js';
import { installMockNativePapi, lastMock } from '../../test-utils/mock/mockNativePapi.js';

interface CompileOptions {
  isDynamicComponent?: boolean;
  cssScopeAll?: boolean;
}

interface RenderResult {
  rootRef: ElementTemplateHandle;
  userTemplateIds: string[];
  code: string;
}

function isSerializedCompiledNode(node: SerializedEtNode): node is SerializedCompiledNode {
  return 'templateKey' in node;
}

function findUserTemplateCreateLog(): unknown[] | undefined {
  return lastMock!.nativeLog.find((entry) =>
    Array.isArray(entry)
    && entry[0] === '__CreateElementTemplate'
    && entry[1] !== '_et_builtin_raw_text'
  ) as unknown[];
}

function registerCompiledTemplates(
  result: TransformNodiffOutput,
  entryName?: string,
): void {
  const templates = result.elementTemplates ?? [];

  clearTemplates();
  registerBuiltinRawTextTemplate();
  registerTemplates(templates);

  if (!entryName) {
    return;
  }

  registerTemplates(
    templates
      .filter(template => template.templateId !== '_et_builtin_raw_text')
      .map(template => ({
        ...template,
        templateId: `${entryName}:${template.templateId}`,
      })),
  );
}

function createTransformOptions(options: CompileOptions = {}) {
  return {
    mode: 'test',
    pluginName: 'runtime-transform-contract',
    filename: 'source.tsx',
    sourcemap: false,
    cssScope: options.cssScopeAll ? { mode: 'all', filename: 'source.tsx' } : false,
    elementTemplate: {
      preserveJsx: false,
      runtimePkg: '@lynx-js/react/element-template/internal',
      jsxImportSource: '@lynx-js/react',
      filename: 'source.tsx',
      target: 'LEPUS',
      isDynamicComponent: options.isDynamicComponent ?? false,
    },
    shake: false,
    compat: true,
    directiveDCE: false,
    defineDCE: false,
    worklet: false,
    refresh: false,
  } as const;
}

async function compileMainThreadElementTemplate(source: string): Promise<TransformNodiffOutput> {
  return await transformReactLynx(source, {
    mode: 'test',
    pluginName: 'runtime-transform-contract',
    filename: 'source.tsx',
    sourcemap: false,
    cssScope: false,
    elementTemplate: {
      preserveJsx: false,
      runtimePkg: '@lynx-js/react/element-template',
      jsxImportSource: '@lynx-js/react/element-template',
      filename: 'source.tsx',
      target: 'LEPUS',
      isDynamicComponent: false,
    },
    shake: false,
    compat: true,
    directiveDCE: false,
    defineDCE: false,
    worklet: {
      filename: 'source.tsx',
      runtimePkg: '@lynx-js/react/internal',
      target: 'LEPUS',
    },
    refresh: false,
  }) as TransformNodiffOutput;
}

async function compileAndRender(
  source: string,
  options: CompileOptions = {},
): Promise<RenderResult> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'et-runtime-transform-'));
  const tempImportPath = path.join(tempDir, 'compiled.mjs');

  try {
    globalThis.__USE_ELEMENT_TEMPLATE__ = true;
    globalThis.__LEPUS__ = true;
    globalThis.__JS__ = false;
    globalThis.__MAIN_THREAD__ = true;
    globalThis.__BACKGROUND__ = false;

    const entryName = options.isDynamicComponent
      ? String(globalThis.globDynamicComponentEntry)
      : undefined;

    const result = await transformReactLynx(source, createTransformOptions(options)) as TransformNodiffOutput;

    const transformedCode = result.code;
    let outputCode = transformedCode;
    outputCode = outputCode.replace(/from ["']react\/jsx-runtime["']/g, 'from "@lynx-js/react/jsx-runtime"');
    outputCode = outputCode.replace(
      /\/\*@jsxCSSId \d+\*\/ import ["'][^"']+\.(?:css|scss|sass|less)\?cssId=\d+["'];\n?/g,
      '',
    );

    registerCompiledTemplates(result, entryName);

    fs.writeFileSync(tempImportPath, outputCode);
    const module = (await import(`${pathToFileURL(tempImportPath).href}?t=${Date.now()}`)) as {
      App: unknown;
    };

    const vnode = { type: module.App, props: {}, key: null, ref: null };
    const { rootRefs } = renderToElementTemplate(vnode);

    expect(rootRefs).toHaveLength(1);

    return {
      rootRef: rootRefs[0]!,
      userTemplateIds: (result.elementTemplates ?? [])
        .map(template => template.templateId)
        .filter(templateId => templateId !== '_et_builtin_raw_text'),
      code: transformedCode,
    };
  } finally {
    resetElementTemplatePatchListener();
    resetElementTemplateRefInitValueListener();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

describe('render transform contract', () => {
  beforeEach(() => {
    installMockNativePapi({ clearTemplatesOnCleanup: true });
    clearTemplates();
    backgroundElementTemplateInstanceManager.clear();
    backgroundElementTemplateInstanceManager.nextId = 0;
    elementTemplateRegistry.clear();
    resetElementTemplateCommitState();
    resetTemplateId();
  });

  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    clearTemplates();
    backgroundElementTemplateInstanceManager.clear();
    elementTemplateRegistry.clear();
    resetElementTemplateCommitState();
    resetTemplateId();
  });

  it('imports the runtime init entry for direct main-thread events', async () => {
    const result = await compileMainThreadElementTemplate(`
      function handleTap() {
        'main thread';
      }

      export function App() {
        return <view main-thread:bindtap={handleTap} />;
      }
    `);
    const code = result.code ?? '';

    expect(code).toContain(
      'import { registerWorklet as __registerWorklet } from "@lynx-js/react/worklet-runtime/init"',
    );
    expect(code).not.toContain('loadWorkletRuntime');
    expect(code).toContain('__registerWorklet("main-thread"');
    expect(code).toMatch(
      /const _et_plans = ReactLynxInternal\.__etAttrPlanBundle\(_et_bundle\);\n_et_plans\._et_[0-9a-f]{12} = "m0";/,
    );
    expect(code).not.toContain('adaptEventAttrSlot');
    expect(code).not.toContain('registerWorkletOnBackground');
    expect(code).not.toContain('transformToWorklet');
  });

  it('does not treat non-event main-thread attrs or refs as Track 1 MTEvent support', async () => {
    const result = await compileMainThreadElementTemplate(`
      function getId() {
        'main thread';
      }

      function handleRef() {
        'main thread';
      }

      export function App() {
        return <view main-thread:id={getId} main-thread:ref={handleRef} />;
      }
    `);
    const code = result.code ?? '';

    expect(code).not.toContain('adaptMTEventAttrSlot');
    expect(code).not.toContain('adaptRefAttrSlot');
    expect(code).not.toContain('registerWorkletOnBackground');
    expect(code).not.toContain('updateWorkletRef');
  });

  it('passes scoped css-id through ET template subtree attrs', async () => {
    const { code, rootRef, userTemplateIds } = await compileAndRender(
      `
      import './style.css';

      export function App() {
        return (
          <view id="main">
            <text className="message">Hello</text>
          </view>
        );
      }
    `,
      { cssScopeAll: true },
    );

    expect(code).toContain('style.css?cssId=1460700');

    const expectedScopedTree = {
      tag: 'view',
      attributes: {
        id: 'main',
        'css-id': 1460700,
      },
      children: [
        {
          tag: 'text',
          attributes: {
            class: 'message',
            text: 'Hello',
            'css-id': 1460700,
          },
        },
      ],
    };

    expect(rootRef).toMatchObject({
      ...expectedScopedTree,
      __handleId: -1,
    });
    expect(elementTemplateRegistry.get(-1)).toMatchObject(expectedScopedTree);
    expect(userTemplateIds).toEqual([
      expect.stringMatching(/^_et_[0-9a-f]{12}$/),
    ]);
    expect(findUserTemplateCreateLog()).toEqual([
      '__CreateElementTemplate',
      expect.stringMatching(/^_et_[0-9a-f]{12}$/),
      null,
      null,
      null,
      -1,
      undefined,
    ]);
  });

  it('passes dynamic component entry through ET bundleUrl create parameter', async () => {
    vi.stubGlobal('globDynamicComponentEntry', 'lazy-entry');

    const { rootRef, userTemplateIds } = await compileAndRender(
      `
      export function App() {
        return (
          <view id="lazy">
            <text>Dynamic</text>
          </view>
        );
      }
    `,
      {
        isDynamicComponent: true,
      },
    );

    expect(rootRef).toMatchObject({
      tag: 'view',
      attributes: {
        id: 'lazy',
      },
      __handleId: -1,
    });
    expect(elementTemplateRegistry.get(-1)).toMatchObject({
      attributes: { id: 'lazy' },
    });
    expect(userTemplateIds).toEqual([
      expect.stringMatching(/^_et_[0-9a-f]{12}$/),
    ]);
    expect(userTemplateIds[0]).not.toContain(':');
    expect(findUserTemplateCreateLog()).toEqual([
      '__CreateElementTemplate',
      expect.stringMatching(/^_et_[0-9a-f]{12}$/),
      'lazy-entry',
      null,
      null,
      -1,
      undefined,
    ]);
  });

  it('creates transformed lists as typed holders', async () => {
    const { rootRef } = await compileAndRender(`
      export function App() {
        return (
          <list id="feed">
            <list-item item-key="first" />
          </list>
        );
      }
    `);

    const typedCreateLog = lastMock!.nativeLog.find((entry) =>
      Array.isArray(entry)
      && entry[0] === '__CreateTypedElementTemplate'
      && entry[1] === 'list'
    ) as unknown[];

    expect(rootRef).toMatchObject({
      tag: 'list',
      attributes: {
        id: 'feed',
        'component-at-index': expect.any(Function),
        'enqueue-component': expect.any(Function),
      },
      __handleId: -2,
      __childSlots: [[expect.objectContaining({
        tag: 'list-item',
        __handleId: -1,
        __options: { __listItemPlatformInfo: { 'item-key': 'first' } },
      })]],
      __options: {},
    });
    expect(typedCreateLog[2]).toEqual(expect.objectContaining({
      id: 'feed',
      'component-at-index': expect.any(Function),
      'enqueue-component': expect.any(Function),
    }));
    expect(rootRef).not.toHaveProperty('attributes.component-at-indexes');
    expect(typedCreateLog[2]).not.toHaveProperty('component-at-indexes');
    expect(typedCreateLog[2]).not.toHaveProperty('css-id');
    expect(typedCreateLog[3]).toEqual([[expect.objectContaining({ tag: 'list-item' })]]);
    expect(typedCreateLog[5]).toEqual({});

    const serialized = __SerializeElementTemplate(rootRef);
    expect(serialized).toMatchObject({
      tag: 'list',
      attributes: { id: 'feed' },
      uid: -2,
      childSlots: [[expect.objectContaining({
        templateKey: expect.stringMatching(/^_et_/),
        uid: -1,
        options: { __listItemPlatformInfo: { 'item-key': 'first' } },
      })]],
      options: {},
    });
  });

  it('passes scoped css-id to a nested typed list after spread attributes', async () => {
    await compileAndRender(
      `
      import './style.css';

      export function App() {
        const listProps = { 'css-id': 1 };
        return (
          <view>
            <list className="horizontal-list" scroll-orientation="horizontal" {...listProps}>
              <list-item item-key="first" />
            </list>
          </view>
        );
      }
    `,
      { cssScopeAll: true },
    );

    const typedCreateLog = lastMock!.nativeLog.find((entry) =>
      Array.isArray(entry)
      && entry[0] === '__CreateTypedElementTemplate'
      && entry[1] === 'list'
    ) as unknown[] | undefined;

    expect(typedCreateLog?.[2]).toMatchObject({
      class: 'horizontal-list',
      'css-id': 1460700,
      'scroll-orientation': 'horizontal',
    });
  });

  it('keeps transformed deferred list items outside ET list phase 1 support', async () => {
    const source = `
      export function App() {
        return (
          <list id="feed">
            <list-item defer={{ unmountRecycled: true }} item-key="late" />
          </list>
        );
      }
    `;
    const result = await transformReactLynx(source, createTransformOptions()) as TransformNodiffOutput;

    expect(result.code).toContain('DeferredListItem');
    expect(result.code).toContain('unmountRecycled');
    expect(result.code).toContain('__etHost');
    expect(result.code).toContain('"item-key": "late"');
  });

  it('chains create, serialize, hydrate, and structural updates', async () => {
    const { rootRef } = await compileAndRender(`
      export function App() {
        return (
          <list id="feed">
            <list-item item-key="first" />
            <list-item item-key="second" />
          </list>
        );
      }
    `);
    const serialized = __SerializeElementTemplate(rootRef) as SerializedTypedListNode;
    const serializedChildren = serialized.childSlots?.[0];
    if (!serializedChildren || serializedChildren.length !== 2) {
      throw new Error('Expected first-screen typed list serialize to include two list children.');
    }
    const [firstSerializedChild, secondSerializedChild] = serializedChildren;
    if (
      !firstSerializedChild
      || !secondSerializedChild
      || !isSerializedCompiledNode(firstSerializedChild)
      || !isSerializedCompiledNode(secondSerializedChild)
    ) {
      throw new Error('Expected first-screen typed list children to be compiled ET nodes.');
    }

    globalThis.__LEPUS__ = false;
    globalThis.__JS__ = true;
    globalThis.__MAIN_THREAD__ = false;
    globalThis.__BACKGROUND__ = true;

    const list = new BackgroundListElementTemplateInstance();
    list.setAttribute('attributes', { id: 'feed' });
    const first = new BackgroundElementTemplateInstance(firstSerializedChild.templateKey);
    first.setAttribute('__listItemPlatformInfo', { 'item-key': 'first' });
    const second = new BackgroundElementTemplateInstance(secondSerializedChild.templateKey);
    second.setAttribute('__listItemPlatformInfo', { 'item-key': 'second' });
    list.appendChild(first);
    list.appendChild(second);

    const hydrateOps = hydrateBackground(serialized, list);
    expect(hydrateOps).toEqual([]);

    globalThis.__LEPUS__ = true;
    globalThis.__JS__ = false;
    globalThis.__MAIN_THREAD__ = true;
    globalThis.__BACKGROUND__ = false;
    applyElementTemplateUpdateCommands(hydrateOps);

    globalThis.__LEPUS__ = false;
    globalThis.__JS__ = true;
    globalThis.__MAIN_THREAD__ = false;
    globalThis.__BACKGROUND__ = true;
    pageElementTemplateRoot.hydrated = true;
    pageElementTemplateRoot.patch = [];

    list.removeChild(first);
    const updateOps = [...pageElementTemplateRoot.patch];

    globalThis.__LEPUS__ = true;
    globalThis.__JS__ = false;
    globalThis.__MAIN_THREAD__ = true;
    globalThis.__BACKGROUND__ = false;

    applyElementTemplateUpdateCommands(updateOps);

    expect(updateOps).toEqual([
      ElementTemplateUpdateOps.removeNode,
      serialized.uid,
      0,
      firstSerializedChild.uid,
      [firstSerializedChild.uid],
    ]);
    expect(lastMock!.nativeLog).toContainEqual([
      '__RemoveNodeFromElementTemplate',
      '<list />',
      0,
      `<${firstSerializedChild.templateKey} />`,
    ]);
    expect(__SerializeElementTemplate(rootRef).childSlots?.[0]).toMatchObject([
      { uid: secondSerializedChild.uid },
    ]);
    expect(elementTemplateRegistry.has(firstSerializedChild.uid)).toBe(false);
    expect(elementTemplateRegistry.get(secondSerializedChild.uid)).toBeDefined();
  });

  it('evaluates dynamic list-item platform attrs and spread getters once in source order', async () => {
    const trace: string[] = [];
    vi.stubGlobal('__etListTrace', trace);
    vi.stubGlobal('__etListGetterCount', 0);
    const { rootRef } = await compileAndRender(
      `
      export function App() {
        let keyVar = 'old';
        const mutateKey = () => {
          keyVar = 'new';
          return 'cls';
        };
        const getProps = () => {
          globalThis.__etListTrace.push('getProps');
          return {
            get 'item-key'() {
              globalThis.__etListTrace.push('getter');
              return 'spread-' + String(++globalThis.__etListGetterCount);
            },
          };
        };
        const getClass = () => {
          globalThis.__etListTrace.push('getClass');
          return 'row';
        };
        const getChild = () => {
          globalThis.__etListTrace.push('getChild');
          return 'body';
        };
        return (
          <list>
            <list-item item-key={keyVar} className={mutateKey()} />
            <list-item {...getProps()} className={getClass()}>
              <text>{getChild()}</text>
            </list-item>
          </list>
        );
      }
      `,
    );

    const items = (rootRef as { __childSlots?: Array<Array<Record<string, unknown>>> }).__childSlots?.[0] ?? [];
    expect(items).toHaveLength(2);
    expect(items[0]?.__attributeSlots).toEqual(['old', 'cls']);
    expect(items[0]?.__options).toEqual({
      __listItemPlatformInfo: { 'item-key': 'old' },
    });

    expect(trace).toEqual(['getProps', 'getter', 'getClass', 'getChild']);
    expect(items[1]?.__attributeSlots).toEqual([{ 'item-key': 'spread-1' }, 'row']);
    expect(items[1]?.__options).toEqual({
      __listItemPlatformInfo: { 'item-key': 'spread-1' },
    });
  });
});
