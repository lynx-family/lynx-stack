// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';

import { SCALAR_TYPE_PROBES, buildPropertyExpressions, loadEngineCssSpec } from './fixtures.js';
import type { EngineCssProperty, ScenarioCase } from './fixtures.js';

const PACKAGE_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '..',
);

export const CONSUMER_COMPILER_OPTIONS: ts.CompilerOptions = {
  noEmit: true,
  strict: true,
  isolatedModules: true,
  verbatimModuleSyntax: true,
  esModuleInterop: true,
  skipLibCheck: true,
  types: [],
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  jsx: ts.JsxEmit.ReactJSX,
  jsxImportSource: '@lynx-js/react',
};

export interface ProgramHandle {
  program: ts.Program;
  sourceFile: ts.SourceFile;
  checker: ts.TypeChecker;
}

export function createConsumerProgram(
  source: string,
  extraOptions?: ts.CompilerOptions,
): ProgramHandle {
  const virtualFile = resolve(PACKAGE_ROOT, '__virtual_consumer__.tsx');
  const options: ts.CompilerOptions = {
    ...CONSUMER_COMPILER_OPTIONS,
    ...extraOptions,
  };
  const host = ts.createCompilerHost(options);
  const originalReadFile = host.readFile.bind(host);
  const originalFileExists = host.fileExists.bind(host);

  host.readFile = (fileName: string): string | undefined => {
    if (resolve(fileName) === virtualFile) {
      return source;
    }
    return originalReadFile(fileName);
  };
  host.fileExists = (fileName: string): boolean => {
    if (resolve(fileName) === virtualFile) {
      return true;
    }
    return originalFileExists(fileName);
  };

  const program = ts.createProgram([virtualFile], options, host);
  const sourceFile = program.getSourceFile(virtualFile);
  assert(sourceFile, 'Virtual consumer source file was not loaded');
  return {
    program,
    sourceFile,
    checker: program.getTypeChecker(),
  };
}

export interface CssDeclarationsExtraction {
  propertyNames: string[];
  snapshotText: string;
}

function formatExpandedPropertyType(
  checker: ts.TypeChecker,
  type: ts.Type,
): string {
  if (type.isUnion()) {
    const parts = type.types.map((member) => checker.typeToString(member, undefined, ts.TypeFormatFlags.NoTruncation));
    return [...new Set(parts)].sort().join(' | ');
  }
  return checker.typeToString(type, undefined, ts.TypeFormatFlags.NoTruncation);
}

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export function extractCssDeclarations(
  extraOptions?: ts.CompilerOptions,
): CssDeclarationsExtraction {
  const source = [
    'import "@lynx-js/react";',
    'import type * as Lynx from "@lynx-js/types";',
    'export type TargetStyle = Lynx.CSSProperties;',
  ].join('\n');

  const { program, sourceFile, checker } = createConsumerProgram(
    source,
    extraOptions,
  );
  const diagnostics = ts.getPreEmitDiagnostics(program, sourceFile);
  assert.equal(
    diagnostics.length,
    0,
    diagnostics
      .map((d) => ts.flattenDiagnosticMessageText(d.messageText, ' '))
      .join('\n'),
  );

  const moduleSymbol = checker.getSymbolAtLocation(sourceFile);
  assert(moduleSymbol, 'Failed to inspect virtual module symbol');
  const exportsList = checker.getExportsOfModule(moduleSymbol);
  const styleSymbol = exportsList.find((s) => s.name === 'TargetStyle');
  assert(styleSymbol, 'TargetStyle export missing');

  const styleType = checker.getDeclaredTypeOfSymbol(styleSymbol);
  const properties = checker
    .getPropertiesOfType(styleType)
    .filter((prop) => !prop.name.startsWith('__@'))
    .sort((a, b) => compareStrings(a.name, b.name));

  const indexSignatures = checker
    .getIndexInfosOfType(styleType)
    .map((info) => {
      const keyType = formatExpandedPropertyType(checker, info.keyType);
      const valueType = formatExpandedPropertyType(checker, info.type);
      const prefix = info.isReadonly ? 'readonly ' : '';
      return `[index:${prefix}${keyType}] ${valueType}`;
    })
    .sort((a, b) => compareStrings(a, b));
  const lines: string[] = [
    ...(indexSignatures.length > 0 ? indexSignatures : ['[index] none']),
    `[properties:count] ${properties.length}`,
    '',
  ];

  const propertyNames: string[] = [];
  for (const prop of properties) {
    propertyNames.push(prop.name);
    const isOptional = (prop.flags & ts.SymbolFlags.Optional) !== 0;
    const propType = checker.getTypeOfSymbolAtLocation(prop, sourceFile);
    const formatted = formatExpandedPropertyType(checker, propType);
    lines.push(`${prop.name}${isOptional ? '?' : ''}: ${formatted}`);
  }

  return {
    propertyNames,
    snapshotText: `${lines.join('\n')}\n`,
  };
}

export interface ProbeItem {
  id: string;
  code: string;
}

interface ProbeSpan {
  index: number;
  start: number;
  end: number;
}

const VIRTUAL_HEADER = [
  'import "@lynx-js/react";',
  'import type { ComponentProps, JSX } from "@lynx-js/react";',
  'import type * as Lynx from "@lynx-js/types";',
  'type Style = Lynx.CSSProperties;',
  'type Value<K extends PropertyKey> = K extends keyof Style ? Style[K] : never;',
  'declare const num: number;',
  'declare const str: string;',
  'declare const flag: boolean;',
  'declare const mtEl: Lynx.MainThread.Element;',
  'function __runAllProbes() {',
  '',
].join('\n');

const VIRTUAL_FOOTER = '}\n';

function findProbeIndex(spans: readonly ProbeSpan[], offset: number): number {
  let low = 0;
  let high = spans.length - 1;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    const span = spans[mid];
    if (!span) break;
    if (offset < span.start) {
      high = mid - 1;
    } else if (offset >= span.end) {
      low = mid + 1;
    } else {
      return span.index;
    }
  }
  return -1;
}

export function compileProbes(
  probes: readonly ProbeItem[],
  extraOptions?: ts.CompilerOptions,
): Map<number, string> {
  const chunks: string[] = [VIRTUAL_HEADER];
  const spans: ProbeSpan[] = [];
  let cursor = VIRTUAL_HEADER.length;

  for (const [index, probe] of probes.entries()) {
    const wrapped = `{\n${probe.code}\n}\n`;
    const start = cursor;
    const end = cursor + wrapped.length;
    spans.push({ index, start, end });
    chunks.push(wrapped);
    cursor = end;
  }
  chunks.push(VIRTUAL_FOOTER);

  const fullSource = chunks.join('');
  const { program, sourceFile } = createConsumerProgram(
    fullSource,
    extraOptions,
  );

  const syntactic = program.getSyntacticDiagnostics(sourceFile);
  assert.equal(
    syntactic.length,
    0,
    syntactic
      .map(
        (d) => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`,
      )
      .join('\n'),
  );

  const codesByProbe = new Map<number, Set<string>>();
  for (const diagnostic of ts.getPreEmitDiagnostics(program)) {
    const message = `TS${diagnostic.code}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')}`;
    if (diagnostic.file !== sourceFile || diagnostic.start === undefined) {
      throw new Error(`Unexpected global diagnostic: ${message}`);
    }
    // Guard against broken module resolution or missing globals masking real checks
    if ([2304, 2307, 2503, 2875].includes(diagnostic.code)) {
      throw new Error(`Broken consumer environment diagnostic: ${message}`);
    }
    const probeIndex = findProbeIndex(spans, diagnostic.start);
    if (probeIndex === -1) {
      throw new Error(`Diagnostic outside probe spans: ${message}`);
    }
    let set = codesByProbe.get(probeIndex);
    if (!set) {
      set = new Set<string>();
      codesByProbe.set(probeIndex, set);
    }
    set.add(`TS${diagnostic.code}`);
  }

  const result = new Map<number, string>();
  for (const [probeIndex, codes] of codesByProbe) {
    result.set(probeIndex, [...codes].sort().join('+'));
  }
  return result;
}

export const USAGE_PATTERNS = [
  'inline',
  'typed',
  'var',
  'const',
  'spread',
] as const;
export type UsagePattern = (typeof USAGE_PATTERNS)[number];

function buildPatternCode(
  pattern: UsagePattern,
  propKey: string,
  valueExpr: string,
): string {
  const field = JSON.stringify(propKey);
  const sibling = propKey === 'width' ? 'height' : 'width';
  const pair = `${field}: ${valueExpr}`;
  switch (pattern) {
    case 'inline': {
      return `<view style={{ ${pair} }} />;`;
    }
    case 'typed': {
      return `const s: Style = { ${pair} }; <text style={s} />;`;
    }
    case 'var': {
      return `const styles = { card: { ${sibling}: 100, ${pair} } }; <view style={styles.card} />;`;
    }
    case 'const': {
      return `const s = { ${sibling}: 100, ${pair} } as const; <view style={s} />;`;
    }
    case 'spread': {
      return `const part = { ${pair} }; <view style={{ ${sibling}: 100, ...part }} />;`;
    }
  }
}

function formatPatternOutcome(
  outcomes: Readonly<Record<UsagePattern, string>>,
): string {
  const values = USAGE_PATTERNS.map((p) => outcomes[p]);
  const unique = [...new Set(values)];
  if (unique.length === 1) {
    const only = unique[0] ?? 'ok';
    return only === 'ok' ? 'ALL_OK' : `ALL_ERR(${only})`;
  }
  const okList = USAGE_PATTERNS.filter((p) => outcomes[p] === 'ok');
  const errList = USAGE_PATTERNS.filter((p) => outcomes[p] !== 'ok').map(
    (p) => `${p}:${outcomes[p]}`,
  );
  if (okList.length === 0) {
    return errList.join(', ');
  }
  return `ok(${okList.join(',')}) | err(${errList.join(', ')})`;
}

export interface UsageMatrixResult {
  allProperties: string[];
  enginePropertyCount: number;
  declaredPropertyCount: number;
  totalProbes: number;
  snapshotText: string;
}

export function runCssUsageMatrix(
  declaredPropertyNames: readonly string[],
  subsetFilter?: ReadonlySet<string>,
  extraOptions?: ts.CompilerOptions,
): UsageMatrixResult {
  const engineSpec = loadEngineCssSpec();
  const engineMap = new Map<string, EngineCssProperty>();
  for (const prop of engineSpec.properties) {
    engineMap.set(prop.camel, prop);
  }

  const unionKeys = [
    ...new Set([...engineMap.keys(), ...declaredPropertyNames]),
  ]
    .filter((key) => (subsetFilter ? subsetFilter.has(key) : true))
    .sort((a, b) => compareStrings(a, b));

  const probes: ProbeItem[] = [];
  const plan: {
    propKey: string;
    inEngine: boolean;
    inDeclared: boolean;
    jsxEntries: { expr: string; startIndex: number }[];
    scalarEntries: { expr: string; probeIndex: number }[];
  }[] = [];

  const declaredSet = new Set(declaredPropertyNames);
  for (const propKey of unionKeys) {
    const engineProp = engineMap.get(propKey);
    const expressions = buildPropertyExpressions(engineProp);
    const jsxEntries: { expr: string; startIndex: number }[] = [];
    for (const expr of expressions) {
      const startIndex = probes.length;
      for (const pattern of USAGE_PATTERNS) {
        probes.push({
          id: `${propKey}:${expr}:${pattern}`,
          code: buildPatternCode(pattern, propKey, expr),
        });
      }
      jsxEntries.push({ expr, startIndex });
    }

    const field = JSON.stringify(propKey);
    const scalarEntries: { expr: string; probeIndex: number }[] = [];
    for (const scalarExpr of SCALAR_TYPE_PROBES) {
      const probeIndex = probes.length;
      probes.push({
        id: `${propKey}:scalar:${scalarExpr}`,
        code: `const v: Value<${field}> = ${scalarExpr}; void v;`,
      });
      scalarEntries.push({ expr: scalarExpr, probeIndex });
    }

    plan.push({
      propKey,
      inEngine: engineProp !== undefined,
      inDeclared: declaredSet.has(propKey),
      jsxEntries,
      scalarEntries,
    });
  }

  const errors = compileProbes(probes, extraOptions);

  const lines: string[] = [
    `# ReactLynx CSS Consumer Usage Matrix`,
    `# Properties: ${unionKeys.length} (engine: ${engineMap.size}, declared: ${declaredPropertyNames.length}), Probes: ${probes.length}`,
    '',
  ];

  for (const item of plan) {
    let sourceTag = 'types-only';
    if (item.inEngine && item.inDeclared) {
      sourceTag = 'engine+types';
    } else if (item.inEngine) {
      sourceTag = 'engine-only';
    }
    lines.push(`[${item.propKey}] (${sourceTag})`);

    const scalarSummary = item.scalarEntries
      .map((s) => `${s.expr}:${errors.get(s.probeIndex) ?? 'ok'}`)
      .join(', ');
    lines.push(`  [types] ${scalarSummary}`);

    // Group JSX expressions with identical outcome strings in insertion order
    const grouped = new Map<string, string[]>();
    for (const entry of item.jsxEntries) {
      const outcomes = {
        inline: errors.get(entry.startIndex) ?? 'ok',
        typed: errors.get(entry.startIndex + 1) ?? 'ok',
        var: errors.get(entry.startIndex + 2) ?? 'ok',
        const: errors.get(entry.startIndex + 3) ?? 'ok',
        spread: errors.get(entry.startIndex + 4) ?? 'ok',
      };
      const outcomeStr = formatPatternOutcome(outcomes);
      let list = grouped.get(outcomeStr);
      if (!list) {
        list = [];
        grouped.set(outcomeStr, list);
      }
      list.push(entry.expr);
    }

    for (const [outcomeStr, exprs] of grouped) {
      lines.push(`  ${exprs.join(', ')} => ${outcomeStr}`);
    }
    lines.push('');
  }

  return {
    allProperties: unionKeys,
    enginePropertyCount: engineMap.size,
    declaredPropertyCount: declaredPropertyNames.length,
    totalProbes: probes.length,
    snapshotText: `${lines.join('\n').trimEnd()}\n`,
  };
}

export function runScenarioSuite(scenarios: readonly ScenarioCase[]): string {
  const probes: ProbeItem[] = scenarios.map((s) => ({
    id: `${s.category}:${s.name}`,
    code: s.code,
  }));
  const defaultErrors = compileProbes(probes);

  const strictOptionalProps = [
    ['width', '100'],
    ['display', '"flex"'],
    ['overflow', '"hidden"'],
    ['alignItems', '"center"'],
    ['flexDirection', '"row"'],
    ['linearOrientation', '"vertical"'],
    ['opacity', '0.5'],
    ['color', '"#333"'],
    ['transform', '"scale(1)"'],
    ['transitionProperty', '"opacity"'],
  ] as const;

  const strictProbes: ProbeItem[] = strictOptionalProps.map(([prop, val]) => ({
    id: `exactOptionalPropertyTypes:${prop}`,
    code: `<view style={{ ${JSON.stringify(prop)}: flag ? ${val} : undefined }} />;`,
  }));
  const strictErrors = compileProbes(strictProbes, {
    exactOptionalPropertyTypes: true,
  });

  const byCategory = new Map<string, string[]>();
  for (const [index, scenario] of scenarios.entries()) {
    const status = defaultErrors.get(index) ?? 'ok';
    let list = byCategory.get(scenario.category);
    if (!list) {
      list = [];
      byCategory.set(scenario.category, list);
    }
    list.push(`  ${scenario.name} => ${status}`);
  }

  const strictLines = strictOptionalProps.map(
    ([prop], index) => `  ${prop} (flag ? val : undefined) => ${strictErrors.get(index) ?? 'ok'}`,
  );
  byCategory.set('exact-optional-property-types', strictLines);

  const lines: string[] = ['# ReactLynx Real-World CSS Scenarios', ''];
  for (const [category, entries] of byCategory) {
    lines.push(`[${category}]`);
    lines.push(...entries);
    lines.push('');
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

export function verifyTypesVersionSync(): void {
  const reactManifest = JSON.parse(
    readFileSync(resolve(PACKAGE_ROOT, '../package.json'), 'utf8'),
  ) as { devDependencies?: Record<string, string> };
  const localManifest = JSON.parse(
    readFileSync(resolve(PACKAGE_ROOT, 'package.json'), 'utf8'),
  ) as { devDependencies?: Record<string, string> };

  const reactTypesSpec = reactManifest.devDependencies?.['@lynx-js/types'];
  const localTypesSpec = localManifest.devDependencies?.['@lynx-js/types'];
  assert(
    reactTypesSpec && reactTypesSpec === localTypesSpec,
    `Expected @lynx-js/types version in packages/react/type-tests/package.json (${
      String(localTypesSpec)
    }) to match packages/react/package.json (${String(reactTypesSpec)})`,
  );
}
