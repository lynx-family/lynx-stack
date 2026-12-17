# ReactLynx CSS Consumer Type Snapshots

This package verifies ReactLynx CSS type compatibility from a real consumer perspective (`@lynx-js/react` + `@lynx-js/types`) using `rstest` file snapshots.

## Coverage design

1. **Expanded declaration snapshot (`test/__snapshots__/css-declarations.snap`)**
   Flattens and sorts the resolved TypeScript type of every property on `CSSProperties` (plus shorthand/longhand classification sets when exported). Any added/removed property, optionality change, or union member change produces a deterministic one-line diff.
2. **Per-property consumer usage matrix (`test/__snapshots__/css-usage.snap`)**
   Covers the union of all Lynx engine CSS definitions (`src/engine-css.json`) and all keys discovered on `CSSProperties`. Each property is exercised with representative CSS value equivalence classes and negative values across five real ReactLynx consumer patterns:
   - `inline`: `<view style={{ [prop]: value }} />`
   - `typed`: `const s: CSSProperties = { [prop]: value }; <text style={s} />`
   - `variable`: `const styles = { card: { width: 100, [prop]: value } }; <view style={styles.card} />`
   - `const`: `const s = { width: 100, [prop]: value } as const; <view style={s} />`
   - `spread`: `const part = { [prop]: value }; <view style={{ width: 100, ...part }} />`
3. **Real-world scenarios & strict compiler flags (`test/__snapshots__/css-scenarios.snap`)**
   Exercises React unitless numbers, DefinitelyTyped `@types/react` style fixtures (see [NOTICE.md](./NOTICE.md)), Lynx linear/relative layout styles, dynamic template literals (`` `${n}px` ``, `` `${n}rpx` ``), CSS custom properties (`--*`), string `style`, conditional union spreads (`flag ? { ... } : {}`), multi-element intrinsic tags, main-thread `Element` style APIs, `exactOptionalPropertyTypes: true`, and negative typo/type guards.

## Commands

Run from the repository root after `pnpm turbo build`:

```bash
# Run checks
pnpm --filter @lynx-js/react-type-tests test

# Update snapshots when intentionally upgrading or tightening @lynx-js/types
pnpm --filter @lynx-js/react-type-tests exec rstest run -u
```
