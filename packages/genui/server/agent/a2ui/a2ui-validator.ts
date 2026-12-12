// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { ValidateFunction } from 'ajv';
import Ajv2020 from 'ajv/dist/2020.js';
import { z } from 'zod';

import type {
  A2UICatalog,
  A2UIComponentProp,
  A2UIComponentSpec,
  JsonSchema,
} from './a2ui-catalog.js';
import commonTypes from './schemas/common_types.json';

const commonAjv = new Ajv2020({ strict: false, validateFormats: false });
commonAjv.addSchema(commonTypes);
commonAjv.addSchema({
  $id: 'https://a2ui.org/specification/v1_0/catalog.json',
  $defs: {
    anyFunction: { type: 'object', properties: { args: { type: 'object' } } },
  },
});
const commonValidators = new Map<string, ValidateFunction>();
function validateCommon(value: unknown, ref: string): string[] {
  let validate = commonValidators.get(ref);
  if (!validate) {
    validate = commonAjv.compile({ $ref: new URL(ref, commonTypes.$id).href });
    commonValidators.set(ref, validate);
  }
  return validate(value) ? [] : [commonAjv.errorsText(validate.errors)];
}

const ComponentBase = z
  .object({
    id: z.string().min(1),
    component: z.string().min(1),
  })
  .passthrough();
type A2UIComponent = z.infer<typeof ComponentBase> & {
  action?: unknown;
  child?: unknown;
  children?: unknown;
  content?: unknown;
  tabs?: unknown;
  trigger?: unknown;
};

const CreateSurfaceMessage = z.object({
  version: z.literal('1.0'),
  createSurface: z
    .object({
      surfaceId: z.string().min(1),
      catalogId: z.string().min(1).optional(),
      components: z.array(ComponentBase).optional(),
      dataModel: z.record(z.string(), z.unknown()).optional(),
      sendDataModel: z.boolean().optional(),
      metadata: z.object({
        extensions: z.record(z.string(), z.unknown()).optional(),
      }).strict().optional(),
    })
    .strict(),
}).strict();

const UpdateComponentsMessage = z.object({
  version: z.literal('1.0'),
  updateComponents: z
    .object({
      surfaceId: z.string().min(1),
      components: z.array(ComponentBase),
    })
    .strict(),
}).strict();

const UpdateDataModelMessage = z.object({
  version: z.literal('1.0'),
  updateDataModel: z
    .object({
      surfaceId: z.string().min(1),
      path: z.string().optional(),
      value: z.any().optional(),
    })
    .strict(),
}).strict();

const DeleteSurfaceMessage = z.object({
  version: z.literal('1.0'),
  deleteSurface: z
    .object({
      surfaceId: z.string().min(1),
    })
    .strict(),
}).strict();

const ProtocolFunctionCall = z.object({
  '@call': z.string().min(1),
  catalogId: z.string().min(1),
  args: z.record(z.string(), z.unknown()).optional(),
}).strict();

const CallRendererFunctionMessage = z.object({
  version: z.literal('1.0'),
  callRendererFunction: z.object({
    surfaceId: z.string().optional(),
    functionCallId: z.string().min(1),
    callFunction: ProtocolFunctionCall,
  }).strict(),
}).strict();

const AgentFunctionResponseMessage = z.object({
  version: z.literal('1.0'),
  agentFunctionResponse: z.object({
    functionCallId: z.string().min(1),
    value: z.unknown().optional(),
    error: z.object({ code: z.string(), message: z.string() }).strict()
      .optional(),
  }).strict().refine(
    value => ('value' in value) !== ('error' in value),
    'Exactly one of value or error is required',
  ),
}).strict();

const A2UIMessage = z.union([
  CreateSurfaceMessage,
  UpdateComponentsMessage,
  UpdateDataModelMessage,
  DeleteSurfaceMessage,
  CallRendererFunctionMessage,
  AgentFunctionResponseMessage,
]).superRefine((message, context) => {
  if (
    'updateDataModel' in message
    && message.updateDataModel.value === undefined
  ) {
    context.addIssue({
      code: 'custom',
      message: 'v1.0 updateDataModel requires value (use null to delete)',
    });
  }
});

export const A2UIMessageArray = z.array(A2UIMessage).min(1);
export type A2UIMessage = z.infer<typeof A2UIMessage>;

/** Normalize v1.0 inline initialization for the existing validation/stream pipeline. */
export function expandA2UIMessage(message: A2UIMessage): A2UIMessage[] {
  if (!('createSurface' in message)) {
    return [message];
  }
  const { components, dataModel, ...createSurface } = message.createSurface;
  const { version } = message;
  return [
    { version, createSurface },
    ...(dataModel === undefined
      ? []
      : [{
        version,
        updateDataModel: {
          surfaceId: createSurface.surfaceId,
          value: dataModel,
        },
      }]),
    ...(components === undefined
      ? []
      : [{
        version,
        updateComponents: { surfaceId: createSurface.surfaceId, components },
      }]),
  ];
}

const MAX_AGENT_ARG_DEPTH = 1000;

function validateAgentRendererCall(
  callObj: {
    '@call': string;
    catalogId?: string;
    args?: Record<string, unknown>;
  },
  catalog: A2UICatalog,
  errors: string[],
  isOuter: boolean,
  depth: number,
): void {
  if (depth > MAX_AGENT_ARG_DEPTH) {
    errors.push(
      `callRendererFunction argument nesting exceeds maximum depth (${MAX_AGENT_ARG_DEPTH}).`,
    );
    return;
  }
  const callName = callObj['@call'];
  if (!isOuter && callName === '@index') {
    if (callObj.args) {
      walkAgentRendererArgs(callObj.args, catalog, errors, depth + 1);
    }
    return;
  }
  const callCatalogId = callObj.catalogId ?? catalog.id;
  const definition = catalog.functions?.find(fn => fn.name === callName);
  if (
    callCatalogId !== catalog.id || !definition
    || !['agentOnly', 'rendererOrAgent'].includes(
      definition.allowedCallers ?? 'rendererOnly',
    )
    || definition.requiresUserActivation
  ) {
    errors.push(
      `Invalid agent invocation of renderer function "${callName}".`,
    );
  }
  if (callObj.args) {
    walkAgentRendererArgs(callObj.args, catalog, errors, depth + 1);
  }
}

function walkAgentRendererArgs(
  value: unknown,
  catalog: A2UICatalog,
  errors: string[],
  depth: number,
): void {
  if (depth > MAX_AGENT_ARG_DEPTH) {
    errors.push(
      `callRendererFunction argument nesting exceeds maximum depth (${MAX_AGENT_ARG_DEPTH}).`,
    );
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      walkAgentRendererArgs(item, catalog, errors, depth + 1);
    }
    return;
  }
  if (!isRecord(value)) return;
  if (typeof value['@call'] === 'string') {
    validateAgentRendererCall(
      value as {
        '@call': string;
        catalogId?: string;
        args?: Record<string, unknown>;
      },
      catalog,
      errors,
      false,
      depth,
    );
    return;
  }
  for (const item of Object.values(value)) {
    walkAgentRendererArgs(item, catalog, errors, depth + 1);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export interface ValidationResult {
  ok: boolean;
  messages: A2UIMessage[];
  errors: string[];
  warnings: string[];
}

export interface ValidationOptions {
  requireCreateSurface?: boolean;
  existingSurfaceIds?: string[];
  existingDataModelBySurface?: Record<string, unknown>;
  isImageSourceAllowed?: ((source: string) => boolean) | undefined;
  isOpenUrlAllowed?: ((source: string) => boolean) | undefined;
}

export interface A2UIValidationDebugEntry {
  error: string;
  path: string;
  value: unknown;
}

export interface A2UIValidationDebugData {
  parsedType: string;
  entries: A2UIValidationDebugEntry[];
  rawText?: string;
}

export interface A2UIValidationDebugOptions {
  includeRaw?: boolean;
  previewChars?: number;
}

function stripCodeFenceWrapper(text: string): string {
  let body = text.trim();
  if (body.startsWith('```')) {
    const firstLineEnd = body.indexOf('\n');
    const lastFenceStart = body.lastIndexOf('```');
    if (firstLineEnd !== -1 && lastFenceStart > firstLineEnd) {
      body = body.slice(firstLineEnd + 1, lastFenceStart).trim();
    }
  }
  return body;
}

function unescapeInvalidBackticks(text: string): string {
  // Some models emit "\`" inside JSON strings, which is not a valid JSON escape.
  return text.replaceAll('\\`', '`');
}

function unescapeInvalidJsonEscapes(text: string): string {
  // LLMs occasionally add a stray backslash before punctuation or whitespace
  // inside JSON strings. Remove only escapes that JSON itself does not allow.
  return text.replace(/\\(?!["\\/bfnrtu])/g, '');
}

function extractFirstBalancedJsonArray(text: string): string | null {
  const start = text.indexOf('[');
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < text.length; i++) {
    const ch = text[i];

    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }

    if (ch === '[') {
      depth++;
      continue;
    }

    if (ch === ']') {
      depth--;
      if (depth === 0) {
        return text.slice(start, i + 1);
      }
    }
  }

  return null;
}

function normalizeCatalogId(catalogId: string): string {
  const trimmed = catalogId.trim();
  return trimmed.replace(/^`+/u, '').replace(/`+$/u, '').trim();
}

export function extractJsonArray(text: string): unknown {
  if (!text || typeof text !== 'string') return null;
  const body = unescapeInvalidBackticks(stripCodeFenceWrapper(text));
  const candidates = [body, extractFirstBalancedJsonArray(body)]
    .filter((candidate): candidate is string => Boolean(candidate));

  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch {
      // Retry only after the original parse fails, so valid JSON strings with
      // literal backslashes are not changed before parsing.
    }

    const repairedCandidate = unescapeInvalidJsonEscapes(candidate);
    if (repairedCandidate === candidate) continue;
    try {
      return JSON.parse(repairedCandidate);
    } catch {
      // try the next candidate
    }
  }

  return null;
}

export function getA2UIValidationDebugData(
  raw: string,
  errors: string[],
  options: A2UIValidationDebugOptions = {},
): A2UIValidationDebugData {
  const parsed = extractJsonArray(raw);
  const parsedType = parsed === null
    ? 'null'
    : (Array.isArray(parsed)
      ? 'array'
      : typeof parsed);
  const hasJsonParseError = errors.some((error) =>
    error.startsWith('Response was not valid JSON.')
  );
  const rawText = options.includeRaw
    ? raw
    : (hasJsonParseError
      ? previewText(raw, options.previewChars ?? 500)
      : undefined);
  return {
    parsedType,
    ...(rawText === undefined ? {} : { rawText }),
    entries: errors.map((error) => {
      const path = extractValidationErrorPath(error);
      return {
        error,
        path,
        value: valueAtPath(parsed, path),
      };
    }),
  };
}

export function validateA2UIOutput(
  raw: string,
  catalog: A2UICatalog,
  options: ValidationOptions = {},
): ValidationResult {
  const errors: string[] = [];
  const parsed = extractJsonArray(raw);
  if (parsed === null) {
    return {
      ok: false,
      messages: [],
      errors: [
        'Response was not valid JSON. Output MUST be a raw JSON array of A2UI messages – no prose, no code fences.',
      ],
      warnings: [],
    };
  }
  const arr = A2UIMessageArray.safeParse(parsed);
  if (!arr.success) {
    for (const issue of arr.error.issues) {
      errors.push(
        `Schema violation at ${
          issue.path.join('.') || '<root>'
        }: ${issue.message}`,
      );
    }
    return { ok: false, messages: [], errors, warnings: [] };
  }

  const messages = arr.data.map((message) => {
    if (!('createSurface' in message) || !message.createSurface) {
      return message;
    }

    return {
      ...message,
      createSurface: {
        ...message.createSurface,
        ...(message.createSurface.catalogId === undefined
          ? {}
          : { catalogId: normalizeCatalogId(message.createSurface.catalogId) }),
      },
    };
  });
  const knownComponents = new Set(catalog.components.map((c) => c.name));
  const componentSpecs = new Map(catalog.components.map((c) => [c.name, c]));
  const knownFunctions = new Set(
    (catalog.functions ?? []).map((fn) => fn.name),
  );
  const warnings: string[] = [];

  // structural checks ----------------------------------------------------
  const firstMessage = messages[0];
  const firstIsCreate = firstMessage
    && 'createSurface' in firstMessage
    && firstMessage.createSurface;
  const requireCreateSurface = options.requireCreateSurface ?? true;
  if (firstIsCreate) {
    const catalogId = firstMessage.createSurface.catalogId;
    if (catalogId !== undefined && catalogId !== catalog.id) {
      errors.push(
        `createSurface.catalogId must equal "${catalog.id}"; received "${catalogId}".`,
      );
    }
  } else if (requireCreateSurface) {
    errors.push('The first message MUST be a createSurface.');
  }

  const surfaces = new Set<string>(options.existingSurfaceIds ?? []);
  const catalogBySurface = new Map<string, string | undefined>(
    (options.existingSurfaceIds ?? []).map(
      surfaceId => [surfaceId, catalog.id],
    ),
  );
  const componentsBySurface = new Map<string, Map<string, A2UIComponent>>();
  const dataModelBySurface = new Map<string, unknown>();
  const allPaths: { surfaceId: string; path: string }[] = [];
  const providedPaths: { surfaceId: string; path: string }[] = [];
  const templatePaths: { surfaceId: string; path: string }[] = [];

  for (
    const [surfaceId, dataModel] of Object.entries(
      options.existingDataModelBySurface ?? {},
    )
  ) {
    dataModelBySurface.set(surfaceId, dataModel);
    for (const path of flattenProvidedPaths('/', dataModel)) {
      providedPaths.push({ surfaceId, path });
    }
  }

  for (const msg of messages.flatMap(message => expandA2UIMessage(message))) {
    if ('createSurface' in msg && msg.createSurface) {
      if (surfaces.has(msg.createSurface.surfaceId)) {
        errors.push(`Surface "${msg.createSurface.surfaceId}" already exists.`);
      }
      surfaces.add(msg.createSurface.surfaceId);
      catalogBySurface.set(
        msg.createSurface.surfaceId,
        msg.createSurface.catalogId,
      );
    } else if ('updateComponents' in msg && msg.updateComponents) {
      const sId = msg.updateComponents.surfaceId;
      if (!surfaces.has(sId)) {
        errors.push(
          `updateComponents references surfaceId "${sId}" before createSurface.`,
        );
      }
      const bucket = componentsBySurface.get(sId)
        ?? new Map<string, A2UIComponent>();
      const idsInMessage = new Set<string>();
      for (const rawComponent of msg.updateComponents.components) {
        const comp = rawComponent as A2UIComponent;
        if (
          (comp['@catalogId'] ?? catalogBySurface.get(sId)) !== catalog.id
        ) {
          errors.push(
            `Component "${comp.id}" must resolve to catalog "${catalog.id}".`,
          );
        }
        for (const fn of collectFunctionCalls(comp, `component.${comp.id}`)) {
          if (fn.name === '@index') continue;
          if (!knownFunctions.has(fn.name)) {
            const allowed = knownFunctions.size > 0
              ? [...knownFunctions].join(', ')
              : '<none>';
            errors.push(
              `Unknown function "${fn.name}" at ${fn.path}. Allowed functions: ${allowed}.`,
            );
          } else if (
            fn.name === 'openUrl'
            && options.isOpenUrlAllowed
            && (
              typeof fn.args.url !== 'string'
              || !options.isOpenUrlAllowed(fn.args.url)
            )
          ) {
            errors.push(
              `Function "openUrl" at ${fn.path} has untrusted url ${
                JSON.stringify(fn.args.url)
              }. Use a URL supplied by the request or returned by web_search or image_search.`,
            );
          }
        }
        if (knownComponents.has(comp.component)) {
          validateComponentAgainstCatalog(
            comp,
            componentSpecs.get(comp.component)!,
            errors,
            warnings,
          );
          validateRendererSemantics(
            comp,
            errors,
            options.isImageSourceAllowed,
          );
        } else {
          errors.push(
            `Unknown component "${comp.component}" (id=${comp.id}). Allowed: ${
              [...knownComponents].join(', ')
            }.`,
          );
        }
        if (idsInMessage.has(comp.id)) {
          errors.push(
            `Duplicate component id "${comp.id}" in one updateComponents message for surface "${sId}".`,
          );
        }
        idsInMessage.add(comp.id);
        bucket.set(comp.id, comp);
        const componentPaths: string[] = [];
        collectPaths(comp, componentPaths);
        for (const path of componentPaths) {
          if (isCurrentItemPath(path)) {
            errors.push(
              `Path "${path}" in component "${comp.id}" is not supported; use object array items and bind a relative field path like "label" inside template children.`,
            );
            continue;
          }
          if (hasWildcardSegment(path)) {
            errors.push(
              `Path "${path}" in component "${comp.id}" uses "*", but A2UI collection item bindings must use relative paths like "item" inside template children.`,
            );
            continue;
          }
          allPaths.push({ surfaceId: sId, path });
        }
        for (const path of collectTemplatePaths(comp)) {
          if (!path.startsWith('/')) {
            errors.push(
              `Template collection path "${path}" in component "${comp.id}" on surface "${sId}" must be absolute and start with "/".`,
            );
            continue;
          }
          templatePaths.push({ surfaceId: sId, path });
        }
      }
      componentsBySurface.set(sId, bucket);
    } else if ('updateDataModel' in msg && msg.updateDataModel) {
      const sId = msg.updateDataModel.surfaceId;
      if (!surfaces.has(sId)) {
        errors.push(
          `updateDataModel references surfaceId "${sId}" before createSurface.`,
        );
      }
      const updateDataModel = msg.updateDataModel as
        & typeof msg.updateDataModel
        & { value?: unknown };
      if (
        !('value' in updateDataModel) || updateDataModel.value === undefined
      ) {
        errors.push(
          `updateDataModel for surface "${sId}" must include a defined value.`,
        );
        continue;
      }
      const basePath = updateDataModel.path ?? '/';
      dataModelBySurface.set(
        sId,
        setDataModelValue(
          dataModelBySurface.get(sId),
          basePath,
          updateDataModel.value,
        ),
      );
      for (
        const p of flattenProvidedPaths(
          basePath,
          updateDataModel.value,
        )
      ) {
        providedPaths.push({ surfaceId: sId, path: p });
      }
    } else if ('callRendererFunction' in msg) {
      validateAgentRendererCall(
        msg.callRendererFunction.callFunction,
        catalog,
        errors,
        true,
        0,
      );
    } else if ('deleteSurface' in msg && msg.deleteSurface) {
      const surfaceId = msg.deleteSurface.surfaceId;
      surfaces.delete(surfaceId);
      catalogBySurface.delete(surfaceId);
      componentsBySurface.delete(surfaceId);
      dataModelBySurface.delete(surfaceId);
      for (const paths of [allPaths, providedPaths, templatePaths]) {
        for (let index = paths.length - 1; index >= 0; index--) {
          if (paths[index]?.surfaceId === surfaceId) paths.splice(index, 1);
        }
      }
    }
  }

  const validateEdge = (
    parent: A2UIComponent | undefined,
    child: A2UIComponent,
  ) => {
    const childSpec = catalog.components.find(spec =>
      spec.name === child.component
    );
    const parentSpec = parent
      && catalog.components.find(spec => spec.name === parent.component);
    const parentType = parent?.component ?? 'Surface';
    if (
      childSpec?.allowedParents
      && !childSpec.allowedParents.includes(parentType)
    ) {
      errors.push(
        `Component "${child.id}" has unallowed parent "${parentType}".`,
      );
    }
    if (
      parentSpec?.allowedChildren
      && !parentSpec.allowedChildren.includes(child.component)
    ) {
      errors.push(
        `Component "${parent!.id}" has unallowed child "${child.component}".`,
      );
    }
  };

  // root existence -------------------------------------------------------
  for (const [sId, bucket] of componentsBySurface) {
    if (!bucket.has('root')) {
      errors.push(
        `Surface "${sId}" has components but no component with id "root".`,
      );
    }
    const root = bucket.get('root');
    if (root) validateEdge(undefined, root);
    // child references exist
    for (const comp of bucket.values()) {
      for (const ref of collectChildRefs(comp)) {
        const child = bucket.get(ref);
        if (child) validateEdge(comp, child);
        if (!bucket.has(ref)) {
          errors.push(
            `Component "${comp.id}" references missing child "${ref}" in surface "${sId}".`,
          );
        }
      }
    }
  }

  // path references -> data model coverage -------------------------------
  const providedBySurface = new Map<string, Set<string>>();
  for (const provided of providedPaths) {
    const bucket = providedBySurface.get(provided.surfaceId)
      ?? new Set<string>();
    bucket.add(provided.path);
    providedBySurface.set(provided.surfaceId, bucket);
  }
  for (const referenced of allPaths) {
    const providedSet = providedBySurface.get(referenced.surfaceId)
      ?? new Set<string>();
    const surfaceTemplatePaths = templatePaths
      .filter((template) => template.surfaceId === referenced.surfaceId)
      .map((template) => template.path);
    const hasMatch = [...providedSet].some((provided) =>
      isPathReferenceCovered(referenced.path, provided, surfaceTemplatePaths)
    );
    if (!hasMatch) {
      errors.push(
        `Path "${referenced.path}" is referenced by a component in surface "${referenced.surfaceId}" but not populated by any updateDataModel message for that surface.`,
      );
    }
  }

  validateBoundImageSources(
    componentsBySurface,
    dataModelBySurface,
    errors,
    options.isImageSourceAllowed,
  );

  return {
    ok: errors.length === 0,
    messages: errors.length === 0 ? messages : [],
    errors,
    warnings,
  };
}

function isPathReferenceCovered(
  referencedPath: string,
  providedPath: string,
  templatePaths: string[],
): boolean {
  if (referencedPath.startsWith('/')) {
    return isPathCovered(referencedPath, providedPath);
  }

  for (const templatePath of templatePaths) {
    const scopedPath = joinPath(templatePath, '*', referencedPath);
    if (isPathCovered(scopedPath, providedPath)) return true;
  }

  return isPathCovered(referencedPath, providedPath);
}

function isPathCovered(referencedPath: string, providedPath: string): boolean {
  const referencedSegments = normalizePathSegments(referencedPath);
  const providedSegments = normalizePathSegments(providedPath);
  const comparableLength = Math.min(
    referencedSegments.length,
    providedSegments.length,
  );

  for (let i = 0; i < comparableLength; i++) {
    const referenced = referencedSegments[i];
    const provided = providedSegments[i];
    if (referenced !== provided && referenced !== '*' && provided !== '*') {
      return false;
    }
  }

  if (providedSegments.length === referencedSegments.length) return true;
  const referencedExtra = referencedSegments.slice(comparableLength);
  const providedExtra = providedSegments.slice(comparableLength);
  return (
    referencedExtra.length > 0
    && referencedExtra.every((segment) => segment === '*')
  )
    || (
      providedExtra.length > 0
      && providedExtra.every((segment) => segment === '*')
    );
}

function normalizePathSegments(path: string): string[] {
  return path.split('/').filter(Boolean);
}

function hasWildcardSegment(path: string): boolean {
  return normalizePathSegments(path).includes('*');
}

function isCurrentItemPath(path: string): boolean {
  return path === '.';
}

function joinPath(...parts: string[]): string {
  const segments = parts.flatMap((part) => normalizePathSegments(part));
  return `/${segments.join('/')}`;
}

function collectPaths(node: unknown, acc: string[]): void {
  if (!isRecord(node) && !Array.isArray(node)) return;
  if (Array.isArray(node)) {
    for (const item of node) collectPaths(item, acc);
    return;
  }
  const record = node as Record<string, unknown> & { '@path'?: unknown };
  if (typeof record['@path'] === 'string' && Object.keys(record).length <= 2) {
    acc.push(record['@path']);
    return;
  }
  for (const value of Object.values(record)) collectPaths(value, acc);
}

function collectFunctionCalls(
  node: unknown,
  path = '<root>',
): { name: string; path: string; args: Record<string, unknown> }[] {
  if (!isRecord(node) && !Array.isArray(node)) return [];
  if (Array.isArray(node)) {
    return node.flatMap((item, index) =>
      collectFunctionCalls(item, `${path}.${index}`)
    );
  }

  const record = node;
  const calls: {
    name: string;
    path: string;
    args: Record<string, unknown>;
  }[] = [];
  if (typeof record['@call'] === 'string' && isRecord(record.args)) {
    calls.push({ name: record['@call'], path, args: record.args });
  }

  for (const [key, value] of Object.entries(record)) {
    calls.push(...collectFunctionCalls(value, `${path}.${key}`));
  }
  return calls;
}

function collectTemplatePaths(comp: A2UIComponent): string[] {
  const children = comp.children;
  if (!isRecord(children)) return [];

  const paths: string[] = [];
  const directPath = children.path;
  if (typeof directPath === 'string') paths.push(directPath);

  return paths;
}

function collectChildRefs(comp: A2UIComponent): string[] {
  const refs: string[] = [];
  if (typeof comp.child === 'string') refs.push(comp.child);
  if (typeof comp.trigger === 'string') refs.push(comp.trigger);
  if (typeof comp.content === 'string') refs.push(comp.content);
  if (Array.isArray(comp.children)) {
    for (const c of comp.children) {
      if (typeof c === 'string') refs.push(c);
    }
  } else if (isRecord(comp.children)) {
    const children = comp.children as {
      componentId?: unknown;
    };
    if (typeof children.componentId === 'string') {
      refs.push(children.componentId);
    }
  }
  if (Array.isArray(comp.tabs)) {
    for (const tab of comp.tabs) {
      if (isRecord(tab)) {
        const tabRecord = tab as { child?: unknown };
        if (typeof tabRecord.child === 'string') {
          refs.push(tabRecord.child);
        }
      }
    }
  }
  return refs;
}

function flattenProvidedPaths(basePath: string, value: unknown): string[] {
  const normalized = basePath.startsWith('/') ? basePath : '/' + basePath;
  const paths: string[] = [];
  walk(normalized === '/' ? '' : normalized, value, paths);
  return paths.length > 0 ? paths : [normalized];
}

function extractValidationErrorPath(error: string): string {
  const match = /^Schema violation at ([^:]+):/u.exec(error)
    ?? /^Prop ([^ ]+) /u.exec(error);
  return match?.[1] ?? '<root>';
}

function valueAtPath(value: unknown, path: string): unknown {
  if (path === '<root>' || path === '') return value;
  let current = value;
  for (const segment of path.match(/[^.[\]]+/gu) ?? []) {
    if (Array.isArray(current)) {
      const index = Number(segment);
      if (!Number.isInteger(index)) return undefined;
      current = current[index];
      continue;
    }
    if (!isRecord(current)) return undefined;
    current = current[segment];
  }
  return current;
}

function previewText(raw: string, maxChars: number): string {
  if (raw.length <= maxChars) return raw;
  return `${raw.slice(0, maxChars)}... [truncated ${
    raw.length - maxChars
  } chars]`;
}

function validateComponentAgainstCatalog(
  comp: A2UIComponent,
  spec: A2UIComponentSpec,
  errors: string[],
  warnings: string[],
): void {
  errors.push(
    ...validateCommon(comp, 'common_types.json#/$defs/ComponentCommon').map(
      error => `Component ${comp.id}: ${error}`,
    ),
  );
  const allowed = new Set([
    'id',
    'component',
    '@catalogId',
    '@accessibility',
    '@metadata',
    ...spec.props.map((p) => p.name),
  ]);
  for (const key of Object.keys(comp)) {
    if (!allowed.has(key)) {
      errors.push(
        `Component "${comp.id}" (${comp.component}) has unknown prop "${key}". Allowed props: ${
          [...allowed].join(', ')
        }.`,
      );
    }
  }

  for (const prop of spec.props) {
    const hasValue = Object.prototype.hasOwnProperty.call(comp, prop.name);
    if (prop.required && !hasValue) {
      if (isCatalogPropShapeException(comp, prop.name, hasValue)) {
        continue;
      }
      errors.push(
        `Component "${comp.id}" (${comp.component}) is missing required prop "${prop.name}".`,
      );
      continue;
    }
    if (!hasValue || !prop.schema) continue;
    const compRecord = comp as Record<string, unknown>;
    const value = compRecord[prop.name];
    if (
      sanitizeInvalidStringEnumProp(
        compRecord,
        spec,
        prop,
        value,
        warnings,
      )
    ) {
      continue;
    }
    const propErrors = validateValueAgainstSchema(
      compRecord[prop.name],
      prop.schema,
      `${comp.id}.${prop.name}`,
    );
    if (isCatalogPropShapeException(comp, prop.name, hasValue)) {
      continue;
    }
    errors.push(...propErrors);
  }
}

function isCatalogPropShapeException(
  comp: A2UIComponent,
  propName: string,
  hasValue: boolean,
): boolean {
  if (comp.component === 'Button' && propName === 'action') {
    return !hasValue;
  }

  if (!hasValue) {
    return false;
  }

  if (comp.component !== 'Image' || propName !== 'url') {
    return false;
  }
  const url = (comp as Record<string, unknown>).url;
  return isRecord(url) && typeof url['@path'] === 'string';
}

function sanitizeInvalidStringEnumProp(
  comp: Record<string, unknown>,
  spec: A2UIComponentSpec,
  prop: A2UIComponentProp,
  value: unknown,
  warnings: string[],
): boolean {
  if (typeof value !== 'string') return false;
  if (!prop.schema) return false;
  const enumValues = collectStringEnumValues(prop.schema);
  if (enumValues.length === 0 || enumValues.includes(value)) return false;

  const path = `${String(comp.id)}.${prop.name}`;
  if (!prop.required) {
    delete comp[prop.name];
    warnings.push(
      `Prop ${path} received unsupported value ${
        JSON.stringify(value)
      }; omitted it so ${spec.name} can use its default. Allowed values: ${
        enumValues.join(', ')
      }.`,
    );
    return true;
  }

  const fallback = enumValues[0];
  comp[prop.name] = fallback;
  warnings.push(
    `Prop ${path} received unsupported value ${
      JSON.stringify(value)
    }; replaced with ${JSON.stringify(fallback)}. Allowed values: ${
      enumValues.join(', ')
    }.`,
  );
  return true;
}

function validateRendererSemantics(
  comp: A2UIComponent,
  errors: string[],
  isImageSourceAllowed?: (source: string) => boolean,
): void {
  if (comp.component === 'Image') {
    const url = (comp as Record<string, unknown>).url;
    if (typeof url === 'string' && !isLoadableImageSource(url)) {
      errors.push(
        `Component "${comp.id}" (Image) has unresolved url ${
          JSON.stringify(url)
        }. Call image_search first, or generate_image when search is unsuitable, and copy its returned URL exactly into Image.url.`,
      );
    } else if (
      typeof url === 'string'
      && isImageSourceAllowed
      && !isImageSourceAllowed(url)
    ) {
      errors.push(
        `Component "${comp.id}" (Image) has untrusted url ${
          JSON.stringify(url)
        }. The URL was neither provided by the request or host nor returned by image_search or generate_image.`,
      );
    }
  }

  const weight = (comp as { weight?: unknown }).weight;
  if (typeof weight !== 'number') return;
  if (!Number.isFinite(weight) || weight <= 0) {
    errors.push(
      `Component "${comp.id}" (${comp.component}) has invalid weight "${weight}". Use a positive finite layout ratio.`,
    );
    return;
  }
  if (weight > 12) {
    errors.push(
      `Component "${comp.id}" (${comp.component}) has weight "${weight}", but weight is a small Row/Column layout ratio, not CSS font-weight. Use values like 1, 1.5, 2, 3, or 5.`,
    );
  }
}

export function isLoadableImageSource(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const source = value.trim();
  if (!source) return false;
  if (/^(?:https?:|data:image\/|blob:|file:)/iu.test(source)) return true;
  if (/^(?:\/|\.\/|\.\.\/)/u.test(source)) return true;
  return /\.(?:avif|gif|jpe?g|png|svg|webp)(?:[?#].*)?$/iu.test(source);
}

function validateBoundImageSources(
  componentsBySurface: Map<string, Map<string, A2UIComponent>>,
  dataModelBySurface: Map<string, unknown>,
  errors: string[],
  isImageSourceAllowed?: (source: string) => boolean,
): void {
  for (const [surfaceId, components] of componentsBySurface) {
    const dataModel = dataModelBySurface.get(surfaceId);

    for (const component of components.values()) {
      if (component.component !== 'Image') continue;
      const url = (component as Record<string, unknown>).url;
      if (!isRecord(url) || typeof url['@path'] !== 'string') continue;

      const values = boundDataValues(
        dataModel,
        url['@path'],
        templatePathsForComponent(component.id, components),
      );
      if (values.length === 0) continue;
      const invalidIndex = values.findIndex((value) =>
        !isLoadableImageSource(value)
        || (isImageSourceAllowed && !isImageSourceAllowed(value))
      );
      if (invalidIndex === -1) continue;
      const invalid = values[invalidIndex];

      if (isLoadableImageSource(invalid)) {
        errors.push(
          `Component "${component.id}" (Image) path ${
            JSON.stringify(url['@path'])
          } resolves to an untrusted image URL ${
            JSON.stringify(invalid)
          }. The URL was neither provided by the request or host nor returned by image_search or generate_image.`,
        );
      } else {
        errors.push(
          `Component "${component.id}" (Image) path ${
            JSON.stringify(url['@path'])
          } resolves to an unresolved image value ${
            JSON.stringify(invalid)
          }. Call image_search first, or generate_image when search is unsuitable, and store its returned URL at that path.`,
        );
      }
    }
  }
}

function templatePathsForComponent(
  componentId: string,
  components: Map<string, A2UIComponent>,
): string[] {
  const matches: { distance: number; path: string }[] = [];
  for (const component of components.values()) {
    const children = component.children;
    if (!isRecord(children)) continue;
    const path = typeof children.path === 'string' ? children.path : undefined;
    const rootId = typeof children.componentId === 'string'
      ? children.componentId
      : undefined;
    if (!path || !rootId) continue;

    const distance = componentDistance(rootId, componentId, components);
    if (distance !== undefined) matches.push({ distance, path });
  }

  if (matches.length === 0) return [];
  const closest = Math.min(...matches.map((match) => match.distance));
  return [
    ...new Set(
      matches
        .filter((match) => match.distance === closest)
        .map((match) => match.path),
    ),
  ];
}

function componentDistance(
  rootId: string,
  targetId: string,
  components: Map<string, A2UIComponent>,
): number | undefined {
  const queue: { distance: number; id: string }[] = [{
    distance: 0,
    id: rootId,
  }];
  const visited = new Set<string>();
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current) break;
    if (current.id === targetId) return current.distance;
    if (visited.has(current.id)) continue;
    visited.add(current.id);
    const component = components.get(current.id);
    if (!component) continue;
    for (const childId of collectChildRefs(component)) {
      queue.push({ distance: current.distance + 1, id: childId });
    }
  }
  return undefined;
}

function boundDataValues(
  dataModel: unknown,
  path: string,
  templatePaths: string[],
): unknown[] {
  if (path.startsWith('/')) {
    return [dataValueAtPath(dataModel, path)];
  }

  if (templatePaths.length === 0) {
    return [dataValueAtPath(dataModel, path)];
  }

  const values: unknown[] = [];
  let foundCollection = false;
  for (const templatePath of templatePaths) {
    const collection = dataValueAtPath(dataModel, templatePath);
    if (!Array.isArray(collection)) continue;
    foundCollection = true;
    for (const item of collection) {
      values.push(dataValueAtPath(item, path));
    }
  }
  return foundCollection ? values : [undefined];
}

function setDataModelValue(
  current: unknown,
  path: string,
  value: unknown,
): unknown {
  const segments = dataPathSegments(path);
  if (segments.length === 0) return value === null ? undefined : value;

  const setAt = (container: unknown, index: number): unknown => {
    if (index === segments.length) return value;
    const segment = segments[index]!;
    let nextContainer: Record<string, unknown> | unknown[];
    if (Array.isArray(container)) {
      const array = container as unknown[];
      nextContainer = [...array];
    } else if (isRecord(container)) {
      nextContainer = { ...container };
    } else {
      nextContainer = {};
    }
    if (value === null && index === segments.length - 1) {
      if (Array.isArray(nextContainer) && /^(?:0|[1-9]\d*)$/.test(segment)) {
        nextContainer.splice(Number(segment), 1);
      } else delete (nextContainer as Record<string, unknown>)[segment];
      return nextContainer;
    }
    const child = Object.hasOwn(nextContainer, segment)
      ? (nextContainer as Record<string, unknown>)[segment]
      : undefined;
    (nextContainer as Record<string, unknown>)[segment] = setAt(
      child,
      index + 1,
    );
    return nextContainer;
  };

  return setAt(current, 0);
}

function dataValueAtPath(value: unknown, path: string): unknown {
  let current = value;
  for (const segment of dataPathSegments(path)) {
    if (!isRecord(current) && !Array.isArray(current)) return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

function dataPathSegments(path: string): string[] {
  return normalizePathSegments(path).map((segment) =>
    segment.replace(/~1/gu, '/').replace(/~0/gu, '~')
  );
}

function validateValueAgainstSchema(
  value: unknown,
  schema: JsonSchema,
  path: string,
): string[] {
  if (schema.$ref?.startsWith('common_types.json#/$defs/')) {
    return validateCommon(value, schema.$ref).map(error =>
      `Prop ${path}: ${error}`
    );
  }
  if (schema.oneOf && schema.oneOf.length > 0) {
    const branchErrors = schema.oneOf.map((branch) =>
      validateValueAgainstSchema(value, branch, path)
    );
    if (branchErrors.some((branch) => branch.length === 0)) return [];
    const enumValues = collectStringEnumValues(schema);
    if (enumValues.length > 0) {
      return [
        `Prop ${path} must be one of ${enumValues.join(', ')}; received ${
          JSON.stringify(value)
        }.`,
      ];
    }
    return [
      `Prop ${path} does not match any allowed shape: ${
        branchErrors.map((branch) => branch[0]).filter(Boolean).join(' | ')
      }`,
    ];
  }

  const errors: string[] = [];
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    errors.push(
      `Prop ${path} must be one of ${
        schema.enum.map(String).join(', ')
      }; received ${JSON.stringify(value)}.`,
    );
    return errors;
  }

  switch (schema.type) {
    case 'string':
      if (typeof value !== 'string') {
        errors.push(`Prop ${path} must be a string.`);
      }
      return errors;
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        errors.push(`Prop ${path} must be a finite number.`);
      }
      return errors;
    case 'boolean':
      if (typeof value !== 'boolean') {
        errors.push(`Prop ${path} must be a boolean.`);
      }
      return errors;
    case 'array':
      if (!Array.isArray(value)) {
        errors.push(`Prop ${path} must be an array.`);
        return errors;
      }
      if (schema.items) {
        value.forEach((item, index) => {
          errors.push(
            ...validateValueAgainstSchema(
              item,
              schema.items!,
              `${path}[${index}]`,
            ),
          );
        });
      }
      return errors;
    case 'object':
      if (!isRecord(value)) {
        errors.push(`Prop ${path} must be an object.`);
        return errors;
      }
      validateObjectAgainstSchema(value, schema, path, errors);
      return errors;
    default:
      return errors;
  }
}

function collectStringEnumValues(schema: JsonSchema): string[] {
  const values: string[] = [];
  const visit = (candidate: JsonSchema) => {
    if (Array.isArray(candidate.enum)) {
      for (const value of candidate.enum) {
        if (typeof value === 'string') values.push(value);
      }
    }
    for (const branch of candidate.oneOf ?? []) visit(branch);
  };
  visit(schema);
  return [...new Set(values)];
}

function validateObjectAgainstSchema(
  value: Record<string, unknown>,
  schema: JsonSchema,
  path: string,
  errors: string[],
): void {
  const properties = schema.properties ?? {};
  const required = schema.required ?? [];
  for (const key of required) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) {
      errors.push(`Prop ${path} is missing required field "${key}".`);
    }
  }

  const additional = schema.additionalProperties;
  for (const [key, child] of Object.entries(value)) {
    const childSchema = properties[key];
    if (childSchema) {
      errors.push(
        ...validateValueAgainstSchema(child, childSchema, `${path}.${key}`),
      );
      continue;
    }
    if (additional === false) {
      errors.push(`Prop ${path} has unknown field "${key}".`);
    }
  }
}

function walk(prefix: string, value: unknown, acc: string[]): void {
  if (value === null || value === undefined) {
    if (prefix) acc.push(prefix || '/');
    return;
  }
  if (Array.isArray(value)) {
    acc.push(prefix || '/');
    for (const item of value) walk(`${prefix || ''}/*`, item, acc);
    return;
  }
  if (typeof value !== 'object') {
    acc.push(prefix || '/');
    return;
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) {
    acc.push(prefix || '/');
    return;
  }
  for (const [k, v] of entries) {
    walk(`${prefix}/${k}`, v, acc);
  }
}

export function formatErrorsForModel(errors: string[]): string {
  return [
    'Your previous response failed A2UI validation with the following errors:',
    ...errors.map((e) => `- ${e}`),
    '',
    'Return a CORRECTED JSON array that fixes every error. Emit only the JSON',
    'array – no prose, no code fences.',
  ].join('\n');
}
