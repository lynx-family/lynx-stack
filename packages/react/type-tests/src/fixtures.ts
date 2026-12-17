// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { readFileSync } from 'node:fs';

export interface EngineCssProperty {
  name: string;
  camel: string;
  type: string;
  shorthand: boolean;
  defaultValue: string;
  formalSyntax: string;
  keywords: string[];
}

export interface EngineCssSpec {
  sha: string;
  properties: EngineCssProperty[];
}

export function loadEngineCssSpec(): EngineCssSpec {
  const raw = readFileSync(
    new URL('./engine-css.json', import.meta.url),
    'utf8',
  );
  return JSON.parse(raw) as EngineCssSpec;
}

// Numeric unitless properties adapted from React (MIT, see NOTICE.md):
// https://github.com/facebook/react/blob/bd1b10d8245dafb4aa78bd459ea546464fd0faa0/packages/react-dom-bindings/src/shared/isUnitlessNumber.js
export const REACT_UNITLESS_PROPERTIES: readonly string[] = [
  'animationIterationCount',
  'aspectRatio',
  'borderImageOutset',
  'borderImageSlice',
  'borderImageWidth',
  'boxFlex',
  'boxFlexGroup',
  'boxOrdinalGroup',
  'columnCount',
  'columns',
  'flex',
  'flexGrow',
  'flexShrink',
  'gridArea',
  'gridRow',
  'gridRowEnd',
  'gridRowStart',
  'gridColumn',
  'gridColumnEnd',
  'gridColumnStart',
  'lineClamp',
  'lineHeight',
  'opacity',
  'order',
  'orphans',
  'scale',
  'tabSize',
  'widows',
  'zIndex',
  'zoom',
  'fillOpacity',
  'floodOpacity',
  'stopOpacity',
  'strokeDasharray',
  'strokeDashoffset',
  'strokeMiterlimit',
  'strokeOpacity',
  'strokeWidth',
  'MozAnimationIterationCount',
  'MozBoxFlex',
  'msFlex',
  'msFlexPositive',
  'WebkitAnimationIterationCount',
  'WebkitBoxFlex',
  'WebkitBoxOrdinalGroup',
  'WebkitColumnCount',
  'WebkitColumns',
  'WebkitFlex',
  'WebkitFlexGrow',
  'WebkitFlexShrink',
  'WebkitLineClamp',
  'flexPositive',
  'flexNegative',
  'flexOrder',
  'gridRowSpan',
  'gridColumnSpan',
  'fontWeight',
  'MozBoxFlexGroup',
  'MozLineClamp',
  'msAnimationIterationCount',
  'msZoom',
  'msFlexGrow',
  'msFlexNegative',
  'msFlexOrder',
  'msFlexShrink',
  'msGridColumn',
  'msGridColumnSpan',
  'msGridRow',
  'msGridRowSpan',
  'WebKitBoxFlexGroup',
  'WebkitFlexPositive',
];

// Style fixtures adapted from DefinitelyTyped (MIT, see NOTICE.md):
// https://github.com/DefinitelyTyped/DefinitelyTyped/blob/a8a179ca7520a9983c401c8c0bd4c203aa6868fc/types/react/test/cssProperties.tsx
export const DEFINITELY_TYPED_REACT_STYLES: readonly Record<string, unknown>[] = [
  { fontWeight: 'initial' },
  { borderRadius: 5, borderTopRightRadius: '20%' },
  { backgroundAttachment: 'fixed' },
  { columnCount: 'auto' },
  { fontSizeAdjust: 'none' },
  { fontStretch: 'condensed' },
  { fontStyle: 'italic' },
  { fontWeight: 400 },
  { justifyContent: 'space-evenly' },
  { boxShadow: '2px 2px 2px 1px rgba(0, 0, 0, 0.2)' },
  { overflow: 'auto', overflowX: 'visible', overflowY: 'scroll' },
  { position: 'relative' },
  { fillOpacity: 0.3 },
  { strokeOpacity: 0.3 },
  { strokeWidth: '10px' },
];

const TYPE_SAMPLES: Readonly<Record<string, readonly string[]>> = {
  'animation-property': ['"opacity"', '"transform"'],
  bool: ['true', 'false', '"true"', '"false"'],
  'border-style': ['"solid"', '"dashed"', '"none"'],
  'border-width': ['0', '2', '"1px"', '"thin"'],
  color: ['"#ff4d4f"', '"rgba(0, 0, 0, 0.5)"', '"transparent"'],
  length: [
    '0',
    '16',
    '-8',
    '0.5',
    '"0"',
    '"16px"',
    '"12rpx"',
    '"10ppx"',
    '"50%"',
    '"calc(100% - 8px)"',
    '`${num}px`',
    '`${num}rpx`',
  ],
  'non-negative-number': ['0', '1', '0.5', '"0"', '"1"', '"0.5"'],
  number: ['0', '1', '-1', '0.5', '"0"', '"1"', '"0.5"'],
  time: ['0', '200', '"200ms"', '"0.2s"'],
  'timing-function': [
    '"ease"',
    '"linear"',
    '"cubic-bezier(0.4, 0, 0.2, 1)"',
  ],
};

// Widened primitive and boundary types checked against `Style[K]` for every
// property without duplicating 5x 843-property weak-type JSX elaborations.
export const SCALAR_TYPE_PROBES: readonly string[] = [
  'num',
  'str',
  'undefined',
  'flag',
  'null',
];

// Representative literal probes for `csstype`-inherited keys not defined in
// Lynx's engine spec (numeric length, px length, and global CSS keyword).
const FALLBACK_JSX_EXPRESSIONS: readonly string[] = [
  '16',
  '"16px"',
  '"inherit"',
];

// Baseline literal probes run on every engine-defined property across all 5
// real ReactLynx JSX patterns (inline, typed, variable, as const, spread).
const ENGINE_BASE_JSX_EXPRESSIONS: readonly string[] = [
  '0',
  '16',
  '"16px"',
  '"12rpx"',
  '"50%"',
  '"auto"',
  '"inherit"',
  '"var(--lynx-token)"',
];

export function buildPropertyExpressions(
  engineProp: EngineCssProperty | undefined,
): string[] {
  if (!engineProp) {
    return [...FALLBACK_JSX_EXPRESSIONS];
  }

  const expressions = new Set<string>(ENGINE_BASE_JSX_EXPRESSIONS);
  for (const sample of TYPE_SAMPLES[engineProp.type] ?? []) {
    expressions.add(sample);
  }

  for (const keyword of engineProp.keywords) {
    expressions.add(JSON.stringify(keyword));
  }

  const syntax = engineProp.formalSyntax;
  for (const match of syntax.matchAll(/<([a-z-]+)/g)) {
    const rawToken = match[1];
    if (!rawToken) continue;
    let normalized = rawToken;
    if (rawToken === 'length-percentage') {
      normalized = 'length';
    } else if (rawToken === 'integer' || rawToken === 'ratio') {
      normalized = 'number';
    } else if (rawToken === 'line-style') {
      normalized = 'border-style';
    } else if (rawToken === 'line-width') {
      normalized = 'border-width';
    }
    for (const sample of TYPE_SAMPLES[normalized] ?? []) {
      expressions.add(sample);
    }
    if (rawToken === 'angle') {
      expressions.add('"45deg"');
    }
    if (rawToken === 'gradient') {
      expressions.add('"linear-gradient(180deg, #fff, #000)"');
    }
  }

  if (engineProp.type === 'complex' && engineProp.keywords.length > 1) {
    const kws = engineProp.keywords;
    const first = kws[0];
    const last = kws[kws.length - 1];
    if (first && last && first !== last) {
      expressions.add(JSON.stringify(`${first}, ${last}`));
    }
  }

  if (engineProp.defaultValue !== '') {
    expressions.add(JSON.stringify(engineProp.defaultValue));
    if (/^-?\d+(?:\.\d+)?(?:px)?$/.test(engineProp.defaultValue)) {
      expressions.add(String(Number.parseFloat(engineProp.defaultValue)));
    }
  }

  if (engineProp.type === 'enum') {
    expressions.add('"__invalid_lynx_keyword__"');
  }

  return [...expressions];
}

export interface ScenarioCase {
  category: string;
  name: string;
  code: string;
}

export function buildRealWorldScenarios(): ScenarioCase[] {
  const cases: ScenarioCase[] = [];
  const add = (category: string, name: string, code: string): void => {
    cases.push({ category, name, code });
  };

  // 1. DefinitelyTyped @types/react CSS fixtures across inline, typed, and inferred variable patterns
  for (const [index, styleObj] of DEFINITELY_TYPED_REACT_STYLES.entries()) {
    const literal = JSON.stringify(styleObj);
    const label = `#${index + 1} ${Object.keys(styleObj).join(',')}`;
    add('react-dt-inline', label, `<view style={${literal}} />;`);
    add(
      'react-dt-typed',
      label,
      `const s: Style = ${literal}; <view style={s} />;`,
    );
    add(
      'react-dt-variable',
      label,
      `const s = { width: 100, ...${literal} }; <view style={s} />;`,
    );
  }

  // 2. React unitless numeric properties (inline & inferred variable)
  for (const key of REACT_UNITLESS_PROPERTIES) {
    const prop = JSON.stringify(key);
    const sibling = key === 'width' ? 'height' : 'width';
    add('react-unitless-inline', key, `<view style={{ ${prop}: 2 }} />;`);
    add(
      'react-unitless-variable',
      key,
      `const s = { ${sibling}: 100, ${prop}: 2 }; <view style={s} />;`,
    );
  }

  // 3. Lynx layout & vendor CSS patterns
  add(
    'lynx-layout',
    'linear-layout-full',
    `const s = { display: 'linear', linearOrientation: 'vertical', linearDirection: 'column', linearWeight: 1, linearWeightSum: 2, linearGravity: 'center', linearCrossGravity: 'stretch', linearLayoutGravity: 'fill-horizontal' } as const; <view style={s} />;`,
  );
  add(
    'lynx-layout',
    'linear-layout-unannotated-variable',
    `const s = { display: 'linear', linearOrientation: 'vertical', linearWeight: 1 }; <view style={s} />;`,
  );
  add(
    'lynx-layout',
    'relative-layout-full',
    `const s = { display: 'relative', relativeId: 1, relativeTopOf: 2, relativeLeftOf: 3, relativeAlignTop: 2, relativeCenter: 'both', relativeLayoutOnce: true } as const; <view style={s} />;`,
  );
  add(
    'lynx-layout',
    'grid-and-flex-layout',
    `<view style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', columnGap: '8px', rowGap: 12 }} />;`,
  );
  add(
    'lynx-layout',
    'vendor-x-prefixed-properties',
    `<text style={{ XAutoFontSize: 'true', XCaretColor: '#ff0000' }} />;`,
  );

  // 4. Dynamic template literals, CSS custom properties, string style, & merging
  add(
    'dynamic-style',
    'template-literal-units',
    `<view style={{ width: \`\${num}px\`, height: \`\${num}rpx\`, padding: \`\${num}ppx\`, marginTop: \`\${num}%\`, top: \`calc(100% - \${num}px)\` }} />;`,
  );
  add(
    'dynamic-style',
    'css-custom-property-inline',
    `<view style={{ '--brand-primary': '#ff4d4f', color: 'var(--brand-primary)' }} />;`,
  );
  add(
    'dynamic-style',
    'css-custom-property-typed',
    `const s: Style = { '--brand-primary': '#ff4d4f', color: 'var(--brand-primary)' }; <view style={s} />;`,
  );
  add(
    'dynamic-style',
    'css-custom-property-variable',
    `const s = { width: 100, '--brand-primary': '#ff4d4f', color: 'var(--brand-primary)' }; <view style={s} />;`,
  );
  add(
    'dynamic-style',
    'string-inline-style',
    `<view style="width: 100px; height: 50rpx; display: flex;" />;`,
  );
  add(
    'dynamic-style',
    'conditional-ternary-branch-union',
    `const active = { opacity: 1, backgroundColor: '#fff' }; const idle = { opacity: 0.5, backgroundColor: 'transparent' }; <view style={flag ? active : idle} />;`,
  );
  add(
    'dynamic-style',
    'conditional-spread-union',
    `const dynamic = flag ? { opacity: 0.5, overflow: 'hidden' } : {}; <view style={{ width: 100, ...dynamic }} />;`,
  );
  add(
    'dynamic-style',
    'conditional-undefined-values',
    `<view style={{ width: flag ? 100 : undefined, display: flag ? 'flex' : undefined, overflow: flag ? 'hidden' : undefined }} />;`,
  );
  add(
    'dynamic-style',
    'object-assign-merge',
    `const a: Style = { width: 100 }; const b: Style = { height: '50%' }; <view style={Object.assign({}, a, b)} />;`,
  );
  add(
    'dynamic-style',
    'hyphenated-property-keys',
    `<view style={{ 'flex-direction': 'row', 'background-color': '#000' }} />;`,
  );

  // 5. Intrinsic elements, component forwarding, & MainThread Element APIs
  add(
    'elements-and-apis',
    'intrinsic-elements-style-prop',
    `<>
      <view style={{ width: 100 }} />
      <text style={{ fontSize: '14px', color: '#333' }}>hello</text>
      <image src="a.png" style={{ width: '48rpx', height: '48rpx' }} />
      <scroll-view scroll-y style={{ flex: 1, overflow: 'hidden' }} />
      <list style={{ height: '100%' }}><list-item item-key="1" style={{ padding: 8 }} /></list>
      <input style={{ height: 40 }} />
      <textarea style={{ minHeight: 80 }} />
    </>;`,
  );
  add(
    'elements-and-apis',
    'component-prop-forwarding',
    `function Card(props: { style?: Style; viewStyle?: JSX.IntrinsicElements['view']['style'] }) { return <view style={props.style}><view style={props.viewStyle} /></view>; } <Card style={{ padding: 12 }} viewStyle="padding: 12px" />;`,
  );
  add(
    'elements-and-apis',
    'react-component-props-intrinsic-tag',
    `function Wrapper(props: { viewStyle?: ComponentProps<'view'>['style'] }) { return <view style={props.viewStyle} />; } <Wrapper viewStyle={{ padding: 12 }} />;`,
  );
  add(
    'elements-and-apis',
    'main-thread-element-style-methods',
    `mtEl.setStyleProperty('opacity', '0.5'); mtEl.setStyleProperties({ width: '100px', transform: 'scale(1)' }); mtEl.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200 });`,
  );

  // 6. Negative guards (excess properties, invalid root types, strict enum typos)
  add(
    'negative-guards',
    'jsx-inline-property-typo',
    `<view style={{ unknownStyleProp: 100 }} />;`,
  );
  add(
    'negative-guards',
    'typed-style-property-typo',
    `const s: Style = { displayTypo: 'flex' }; <view style={s} />;`,
  );
  add(
    'negative-guards',
    'satisfies-style-property-typo',
    `const s = { colorTypo: 'red' } satisfies Style; <view style={s} />;`,
  );
  add(
    'negative-guards',
    'strict-enum-invalid-literal',
    `<view style={{ display: 'invalid-display-mode' }} />;`,
  );
  add('negative-guards', 'style-root-number', `<view style={123} />;`);
  add('negative-guards', 'style-root-boolean', `<view style={true} />;`);
  add('negative-guards', 'style-root-null', `<view style={null} />;`);
  add(
    'negative-guards',
    'style-root-array',
    `<view style={[{ width: 100 }, { height: 100 }]} />;`,
  );

  return cases;
}
