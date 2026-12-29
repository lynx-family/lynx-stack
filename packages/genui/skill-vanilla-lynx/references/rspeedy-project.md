# Vanilla Lynx Rspeedy Project

Use this reference when Rspeedy is selected as the output format. Rspeedy
registers `pluginLynx()` from `@lynx-js/rsbuild-plugin` by default. With no
framework plugin, the same page entry compiles for both threads.

## Minimal Project Structure

```text
my-vanilla-lynx-app/
  package.json
  tsconfig.json
  lynx.config.ts
  src/
    index.ts
    main-thread.ts
    background.ts  # optional, add only when background-thread work is needed
    style.css
    rspeedy-env.d.ts
```

## package.json

```json
{
  "name": "my-vanilla-lynx-app",
  "private": true,
  "type": "module",
  "scripts": {
    "build": "rspeedy build",
    "dev": "rspeedy dev"
  },
  "dependencies": {
    "@lynx-js/lynx-runtime": "latest"
  },
  "devDependencies": {
    "@lynx-js/rspeedy": "latest",
    "@lynx-js/type-element-api": "latest",
    "@lynx-js/types": "latest",
    "typescript": "latest"
  }
}
```

## tsconfig.json

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "strict": true,
    "isolatedModules": true,
    "skipLibCheck": true,
    "noEmit": true
  },
  "include": ["src", "lynx.config.ts"]
}
```

## src/rspeedy-env.d.ts

```ts
/// <reference types="@lynx-js/rspeedy/client" />
/// <reference types="@lynx-js/types" />
/// <reference types="@lynx-js/type-element-api" />

declare const __MAIN_THREAD__: boolean;
declare const __BACKGROUND__: boolean;
```

## lynx.config.ts

Set `source.entry` to the shared page entry. The two environments below produce
`main.lynx.bundle` and `main.web.bundle`.

```ts
import { defineConfig } from '@lynx-js/rspeedy';

export default defineConfig({
  source: {
    entry: {
      main: './src/index.ts',
    },
  },
  environments: {
    web: {},
    lynx: {},
  },
});
```

## src/index.ts

```ts
import { setUpBackgroundThread } from './background.js';
import { setUpMainThread } from './main-thread.js';

if (__MAIN_THREAD__) {
  setUpMainThread();
} else if (__BACKGROUND__) {
  setUpBackgroundThread();
}
```

Keep initialization inside the exported setup functions so dead-code elimination
removes the inactive thread branch and its imports. For a main-thread-only page,
omit the background import, branch, and file while keeping the `__MAIN_THREAD__`
guard.

- `src/main-thread.ts` imports `./style.css` and `@lynx-js/lynx-runtime/mts`
  (`onRenderPage`, `onUpdateData`, `onReload`, `onGlobalPropsChanged`,
  `onMessage`, `sendMessage`, `flushElementTree`, `requestNextFlush`,
  `onDestroy`), creates the Page root with `__CreatePage('0', 0)` (and obtains
  `pageId` via `__GetElementUniqueID(page)`), builds the initial Element PAPI
  tree in `onRenderPage`, and handles UI updates.
- `src/background.ts` imports `bindPage` from `@lynx-js/lynx-runtime/bts` for
  heavier work and sends serializable patches back to the main thread.

Rspeedy does not discover sibling files automatically. After a development
rebuild, reload the page in its host.

## Example Usage

For a published Vanilla Lynx source-layout reference using `@lynx-js/lynx-runtime`,
see [`@lynx-example/vanilla`](https://www.npmjs.com/package/@lynx-example/vanilla)
(it builds directly with Rsbuild via `rsbuild.config.ts` and `pluginLynx()`,
whereas Rspeedy projects use `lynx.config.ts` above).
