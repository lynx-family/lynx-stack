# Vanilla Lynx Rspeedy Project

Use this reference after Rspeedy is selected as the output format. Rspeedy registers `pluginLynx()` from `@lynx-js/rsbuild-plugin` by default. With no framework plugin, the same page entry compiles for both threads.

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

`@lynx-js/rspeedy/client` provides asset/module declarations, while `@lynx-js/types` and `@lynx-js/type-element-api` declare the `lynx` runtime and Element PAPI globals:

```ts
/// <reference types="@lynx-js/rspeedy/client" />
/// <reference types="@lynx-js/types" />
/// <reference types="@lynx-js/type-element-api" />

declare const __MAIN_THREAD__: boolean;
declare const __BACKGROUND__: boolean;
```

## lynx.config.ts

Set `source.entry` to the shared page entry. The two environments below produce `main.lynx.bundle` and `main.web.bundle`.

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

Export the setup functions from their respective modules. Keep initialization inside these functions so the build can remove the inactive branch and its imports. For a main-thread-only page, omit the background import, branch, and file. Keep the `__MAIN_THREAD__` guard.

- `src/main-thread.ts` imports `./style.css` and exports `setUpMainThread()` for Element PAPI tree creation, rendering, events, and UI updates.
- `src/background.ts` exports `setUpBackgroundThread()` for heavier work and sends serializable patches back to the main thread.

Rspeedy does not discover sibling files automatically. After a development rebuild, reload the page in its host.

## Example Usage

For a published Vanilla Lynx source-layout reference, see [`@lynx-example/vanilla`](https://www.npmjs.com/package/@lynx-example/vanilla) (it builds directly with Rsbuild via `rsbuild.config.ts` and `pluginLynx()`, whereas Rspeedy projects use `lynx.config.ts` above).
