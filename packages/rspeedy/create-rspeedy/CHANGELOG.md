# create-rspeedy

## 0.19.7

### Patch Changes

- Updated dependencies []:
  - @lynx-js/create-lynx@0.2.2

## 0.19.6

### Patch Changes

- Updated dependencies []:
  - @lynx-js/create-lynx@0.2.2

## 0.19.5

### Patch Changes

- Updated dependencies []:
  - @lynx-js/create-lynx@0.2.2

## 0.19.4

### Patch Changes

- Updated dependencies []:
  - @lynx-js/create-lynx@0.2.2

## 0.19.3

### Patch Changes

- Updated dependencies []:
  - @lynx-js/create-lynx@0.2.2

## 0.19.2

### Patch Changes

- Updated dependencies []:
  - @lynx-js/create-lynx@0.2.2

## 0.19.1

### Patch Changes

- Updated dependencies []:
  - @lynx-js/create-lynx@0.2.2

## 0.19.0

### Patch Changes

- Updated dependencies []:
  - @lynx-js/create-lynx@0.2.2

## 0.18.6

### Patch Changes

- Updated dependencies [[`34f8ded`](https://github.com/lynx-family/lynx-stack/commit/34f8dedb5cec2f776117933a29d50be5db45105d)]:
  - @lynx-js/create-lynx@0.2.2

## 0.18.5

### Patch Changes

- Updated dependencies []:
  - @lynx-js/create-lynx@0.2.1

## 0.18.4

### Patch Changes

- Updated dependencies []:
  - @lynx-js/create-lynx@0.2.1

## 0.18.3

### Patch Changes

- Updated dependencies []:
  - @lynx-js/create-lynx@0.2.1

## 0.18.2

### Patch Changes

- Updated dependencies []:
  - @lynx-js/create-lynx@0.2.1

## 0.18.1

### Patch Changes

- Updated dependencies []:
  - @lynx-js/create-lynx@0.2.1

## 0.18.0

### Patch Changes

- Updated dependencies [[`469b1d8`](https://github.com/lynx-family/lynx-stack/commit/469b1d8848d9dcba396d5e3e46ef38e519469d47), [`0cea2a3`](https://github.com/lynx-family/lynx-stack/commit/0cea2a3d34cb4dee019f0bc82ba07ef3a664ef23)]:
  - @lynx-js/create-lynx@0.2.1

## 0.17.2

### Patch Changes

- Add `@lynx-js/create-lynx`, which scaffolds a Lynx app or library for any of the build tools: ([#3864](https://github.com/lynx-family/lynx-stack/pull/3864))

  ```bash
  npm create @lynx-js/lynx@latest
  ```

  `rsbuild-ts` / `rsbuild-js` build an app with Rsbuild and `pluginLynx`, `rspeedy-ts` / `rspeedy-js` build one with Rspeedy, and `rslib-ts` / `rslib-js` build a ReactLynx component library with Rslib that keeps JSX in its output; the `external-bundle` tool also packs that library into a Lynx External Bundle. Every template comes with Rstest and `@lynx-js/react/testing-library` set up. It supersedes `create-rspeedy`, which now carries a deprecation notice and no longer receives updates.
- `create-rspeedy` now delegates to `@lynx-js/create-lynx`, pinned to Rspeedy. It keeps its own templates no longer, so the two stay in step by construction. `@lynx-js/create-lynx` exports `createLynx()` for that. ([#3871](https://github.com/lynx-family/lynx-stack/pull/3871))
- Updated dependencies [[`9c905f3`](https://github.com/lynx-family/lynx-stack/commit/9c905f38a5d6123348aab6cf8a4d7ef6313a633a), [`37a1d55`](https://github.com/lynx-family/lynx-stack/commit/37a1d551820e45ef0fe7ffc121f2c41fedd23761)]:
  - @lynx-js/create-lynx@0.2.0

## 0.17.1

## 0.17.0

## 0.16.5

## 0.16.4

## 0.16.3

### Patch Changes

- Replace the renamed `create-rstack` dependency with `@rstackjs/create-toolkit`. ([#3400](https://github.com/lynx-family/lynx-stack/pull/3400))

## 0.16.2

## 0.16.1

### Patch Changes

- Bump `@lynx-js/preact-devtools` to the latest published version in the React templates. ([#2979](https://github.com/lynx-family/lynx-stack/pull/2979))

## 0.16.0

## 0.15.2

### Patch Changes

- Bump `@lynx-js/preact-devtools` to the latest published version in the React templates. ([#2880](https://github.com/lynx-family/lynx-stack/pull/2880))

## 0.15.1

### Patch Changes

- Add the `rspeedy-bundle-size` skill to the optional skills users can select during project creation. It analyzes and reduces the bundle size of rspeedy/Lynx apps, sourced from `lynx-community/skills`. ([#2872](https://github.com/lynx-family/lynx-stack/pull/2872))

## 0.15.0

### Minor Changes

- **BREAKING CHANGE** ([#2792](https://github.com/lynx-family/lynx-stack/pull/2792))

  Update `create-rstack` to 2.1.3 and align `create-rspeedy`'s Node.js engine metadata with its runtime requirements: Node.js 20.19+ or 22.12+.

- Align generated Rspeedy project templates with Rsbuild v2's Node.js runtime requirements: Node.js 20.19+ or 22.12+. ([#2789](https://github.com/lynx-family/lynx-stack/pull/2789))

### Patch Changes

- Bump `@lynx-js/preact-devtools` to `5.0.1-20260525112551-dfe2d03` in the React templates. ([#2710](https://github.com/lynx-family/lynx-stack/pull/2710))

## 0.14.5

## 0.14.4

## 0.14.3

## 0.14.2

### Patch Changes

- Add Rstest ReactLynx Testing Library template. ([#2328](https://github.com/lynx-family/lynx-stack/pull/2328))

## 0.14.1

### Patch Changes

- Fix the error when installing Lynx DevTool skill. ([#2427](https://github.com/lynx-family/lynx-stack/pull/2427))

## 0.14.0

### Patch Changes

- Add optional Lynx DevTool skill. ([#2421](https://github.com/lynx-family/lynx-stack/pull/2421))

- move Vitest integration to create-rstack extraTools and merge the Vitest templates into a single incremental overlay ([#2408](https://github.com/lynx-family/lynx-stack/pull/2408))

## 0.13.6

## 0.13.5

## 0.13.4

## 0.13.3

## 0.13.2

## 0.13.1

## 0.13.0

## 0.12.5

## 0.12.4

## 0.12.3

## 0.12.2

## 0.12.1

### Patch Changes

- Bump `@rsbuild/plugin-type-check` v1.3.1. ([#1964](https://github.com/lynx-family/lynx-stack/pull/1964))

## 0.12.0

## 0.11.9

## 0.11.8

## 0.11.7

## 0.11.6

## 0.11.5

## 0.11.4

## 0.11.3

## 0.11.2

## 0.11.1

## 0.11.0

### Patch Changes

- Use TypeScript [Project References](https://www.typescriptlang.org/docs/handbook/project-references.html) in templates. ([#1612](https://github.com/lynx-family/lynx-stack/pull/1612))

## 0.10.8

### Patch Changes

- Add `@lynx-js/preact-devtools` by default. ([#1593](https://github.com/lynx-family/lynx-stack/pull/1593))

## 0.10.7

## 0.10.6

### Patch Changes

- Support ESLint for ReactLynx templates ([#1274](https://github.com/lynx-family/lynx-stack/pull/1274))

## 0.10.5

## 0.10.4

## 0.10.3

## 0.10.2

### Patch Changes

- Add `import '@lynx-js/react/debug'` for all templates. ([#1250](https://github.com/lynx-family/lynx-stack/pull/1250))

## 0.10.1

### Patch Changes

- Fix missing color in nested `<text>`. ([#1233](https://github.com/lynx-family/lynx-stack/pull/1233))

## 0.10.0

## 0.9.11

## 0.9.10

### Patch Changes

- Enable TypeScript check in templates. ([#1093](https://github.com/lynx-family/lynx-stack/pull/1093))

- Fix a bug in ReactLynx Testing Library that rendered snapshot of inline style was normalized incorrectly (eg. `flex:1` was normalized to `flex: 1 1 0%;` incorrectly). ([#1040](https://github.com/lynx-family/lynx-stack/pull/1040))

## 0.9.9

## 0.9.8

## 0.9.7

## 0.9.6

## 0.9.5

## 0.9.4

## 0.9.3

### Patch Changes

- Add testing library for ReactLynx ([#74](https://github.com/lynx-family/lynx-stack/pull/74))

- Use `"jsx": "react-jsx"` with `"jsxImportSource": "@lynx-js/react"`. ([#545](https://github.com/lynx-family/lynx-stack/pull/545))

## 0.9.2

## 0.9.1

## 0.9.0

## 0.8.7

## 0.8.6

## 0.8.5

## 0.8.4

## 0.8.3

### Patch Changes

- Support NPM provenance. ([#30](https://github.com/lynx-family/lynx-stack/pull/30))

- Changing filename of index.jsx to index.js because rspeedy requires index.js. Then edit index.js import statement to make it import App.jsx instead of App.js since App.jsx is present in the template. This resolves "Module not found" error. ([#106](https://github.com/lynx-family/lynx-stack/pull/106))

## 0.8.2

### Patch Changes

- 1abf8f0: Bump @lynx-js/types to ^3.2.0.
- 1abf8f0: Bump create-rstack to v1.3.0
- 1abf8f0: Update Lynx and ReactLynx logo.
- 1abf8f0: Update readme.

## 0.8.1

## 0.8.0

## 0.7.1

### Patch Changes

- 5acd2f4: Update templates to use CSS and static assets.
- e0a8388: feat: add README.md for create-rspeedy

## 0.7.0

## 0.6.0

## 0.5.10

### Patch Changes

- d59ee14: Update the react TypeScript template.

## 0.5.9

### Patch Changes

- e3d94a4: Initial Release.
