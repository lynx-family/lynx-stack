# `<lynx-view-exp>` compatibility with `@lynx-js/web-core`

This package's element is `<lynx-view-exp>` and web-core's is
`<lynx-view>`, so that a page can load both runtimes. A page that moves from
web-core changes the tag, and with it the selectors of its own sheets:
`lynx-view { … }` and `lynx-view::part(page)` are here
`lynx-view-exp { … }` and `lynx-view-exp::part(page)`. The names of the
package's exports and of the element's attributes, properties, methods and events are
web-core's. The query container the element is also keeps web-core's name,
`lynx-view`.

This package's JS surface set against web-core's, row by row. The reference is
`packages/web-platform/web-core` of this repository: `package.json`,
`ts/client/index.ts`, `ts/client/mainthread/LynxView.ts` (cited below as
`LynxView.ts:<line>`), `LynxFetchEvent.ts`, `ts/types/`, `css/index.css`.

"The BTS" below is the background thread, which runs a card's background script.

Status values:

- **same**: the same name, type, default and observable behaviour, checked by
  `tests/client/lynx-view.test.ts`, or by `web-core-wasm/lynx-view.spec.ts` of
  `web-core-e2e` for what needs a browser, where the shell alone decides it.
- **same in the shell, runtime pending**: the element does what web-core's
  element does and hands the value or call to the runtime through
  `ts/client/instance.ts`; the runtime does not act on it yet.
- **same in the runtime**: the element and the runtime do what web-core
  does, checked by the specs of `web-core-e2e/tests/web-core-wasm/`, which show
  cards whose main-thread script runs beside the engine in the engine's
  Worker and whose background script runs in web-core's.
- **differs**: with what and why.
- **not provided**: with why.

## Structure

web-core's element builds a `LynxViewInstance` from an iframe realm that runs
the main-thread script on the main thread (`createIFrameRealm`) and a bundle
its template manager fetches (`templateManager.fetchBundle`). Here the
realm is a scope in the engine's Worker (`ts/engine-worker/`), whose program
drives the engine, so these three calls are one call of the factory the runtime
registers with `setLynxViewInstanceFactory` (`ts/client/instance.ts`).
Everything else the element does — reflection, the render gate, the dispose
sequence — is the upstream code, in `ts/client/lynx-view.ts`. The runtime that
registers the factory is `ts/runtime/`; `ts/client/index.ts` imports it
dynamically after defining the element, as web-core's element imports its
instance module (`LynxView.ts:23-27`), so the definition does not wait for it.

## `exports` subpaths

| web-core subpath                                                           | Here                          | Note                                                                                                                                                                                                                 |
| -------------------------------------------------------------------------- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.` (`main: ./dist/client/index.js`)                                       | same                          | `main` points at the client entry, as in web-core; `sideEffects: true` as in web-core.                                                                                                                               |
| `./client`                                                                 | same                          | Defines `<lynx-view-exp>`, inserts the document-level rules (below), exports the same names.                                                                                                                         |
| `./server`                                                                 | not provided                  | SSR is not built; reserved.                                                                                                                                                                                          |
| `./encode`                                                                 | not provided                  | Not built yet; reserved.                                                                                                                                                                                             |
| `./animax`                                                                 | not provided                  | Not decided; reserved.                                                                                                                                                                                               |
| `./plugins/scroll-view-mouse-drag`                                         | not provided                  | web-core's module loads a plugin of web-elements that attaches to its `scroll-view` element. There is no such element here ("Elements" below); the element's `mouseDragScroll` does that for every scroll container. |
| `./client.prod.js`, `./client.prod.css`                                    | `./client.prod.js`            | The page's module of the production bundle `dist/client_prod`, with the exports of `./client`. There is no `./client.prod.css`: the package has no style sheet.                                                      |
| `./cdp`                                                                    | same                          | The session, its 19 methods and its event; an implementation of its own, which reads the engine ("The `./cdp` entry" below).                                                                                         |
| `./background`, `./decode-worker`, `./decode-worker/client`, `./endpoints` | not provided                  | What this package takes from web-core for its Workers; no subpath of its own.                                                                                                                                        |
| `./package.json`                                                           | same                          |                                                                                                                                                                                                                      |
| —                                                                          | `./ui-ops`, `./ui-op-applier` | This package's own modules; web-core has no equivalent.                                                                                                                                                              |

## Exports of `./client`

| Name                                                                                                                                                                 | Status       | Note                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LynxViewElement` (type)                                                                                                                                             | same         | Type-only export, as in web-core.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `LynxFetchEvent`, `LynxFetchEventInit` (types)                                                                                                                       | same         |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `LynxGroupScope`, `MainThreadModule`, `NativeModuleContext`, `NativeModuleEventHandler`, `NativeModuleInitData`, `NativeModulesInitData`, `NativeModulesMap` (types) | same         | Same shapes, in `ts/client/types.ts`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `addEngineFont`                                                                                                                                                      | only here    | Registers a font of the page with the engine ("Fonts" below).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `export * from '@lynx-js/web-elements'`                                                                                                                              | not provided | The package does not depend on `@lynx-js/web-elements` and defines no element but `<lynx-view-exp>` ("Elements" below).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `css/index.css` side effect                                                                                                                                          | differs      | web-core's client entry imports the file and the application's bundler places the sheet. Here lines 7-56 (host rules, `[transform-vh]`, `[ssr]`, `[width="auto"]`, `[height="auto"]`/`[auto-height]`, `::part(page)`) are one `<style data-lynx-view-document-style>` element, inserted as the first child of `document.head` once per document (a second copy of the module finds it by the attribute), and each view adopts the same text in its shadow root, as web-core's `in_shadow.css` imports `index.css`. The `@property` registrations after line 56 are left out: they serve web-elements' flex and linear emulation, which the engine's layout replaces. Placement and CSP: see "Document-level rules" below. |

## Elements

web-core draws a card with `@lynx-js/web-elements`: an `<x-view>` for a `view`,
an `<x-text>` for a `text`, each component with a shadow root of its own. Here
the engine lays every box out and the browser draws it in a plain element
(`docs/ui-ops.md`, "Kinds"), so a page or a
test that looks into the view's shadow root sees something else:

- **No element names.** `x-view`, `scroll-view`, `x-list` and the rest are not
  in the page. An element of a card is found by its `id`, `class` or `data-*`, or by its
  place. The page root is `[part="page"]`, as in web-core.
- **No `::part()`** but `lynx-view-exp::part(page)`. web-core exports the parts of
  its components' shadow trees; here the boxes of a component are ordinary
  children with neither `id`, `class` nor `part`.
- **Fewer attributes.** An element has its `id`, `class`, `data-*`, `exposure-*` and, for
  a picture, `src`, `crossorigin`, `referrerpolicy`, an empty `alt` and `draggable="false"`. Any other attribute of a card is the engine's alone; events and selector queries of the card read it there.
- **No element methods.** What web-elements put on its elements
  (`scrollTo`, `getVisibleCells`, ...) is not on a `div`. A card calls the
  method through its own API ("UI methods" below).
- **Custom elements.** A page that defines an element of its own and names its
  tag in a card gets a plain box: no tag of a card reaches the browser.

## Document-level rules

- **Placement.** The rules are the first child of `document.head`, so every
  sheet the page declares (`<style>`, `<link>`, `document.adoptedStyleSheets`)
  comes later in the cascade, and a page rule of the same specificity, such as
  `lynx-view-exp { width: 100vw }`, wins over
  `lynx-view-exp { width: 100% }`. A page rule of lower specificity still loses
  (`lynx-view-exp { container-type: normal }` against
  `lynx-view-exp[transform-vh] { container-type: size }`). This is the
  order web-core has when its sheet precedes the page's: the web-core-e2e page
  links `client.css` before its own (`rsbuild.config.ts`, `html.tags` with
  `append: false`), and an application that imports web-core before its own
  CSS gets the same order from its bundler. web-core itself fixes no position.
- **The case that differs.** An application whose bundler places web-core's
  sheet after an inline `<style>` of its HTML template (rsbuild injects
  extracted CSS at the end of `<head>`): there web-core's rule wins a tie, and
  here the page's rule wins. A cascade layer would also let page rules win,
  but it changes how specificity and `!important` compare, so none is used.
- **Nested views.** A document sheet does not reach into a shadow tree. A
  `<lynx-view-exp>` inside another view's shadow root (the `frame` tag) gets the
  rules from the sheet its parent's shadow root adopts;
  `web-core-e2e/tests/web-core-wasm/runtime.spec.ts` checks it.
- **Content Security Policy.** The `<style>` element is an inline style, so a
  page's CSP needs `style-src 'unsafe-inline'`, a nonce on that element (the
  package sets none), or the hash of its fixed text.
  The sheets in the shadow root are constructed ones and the elements' inline
  styles are set through the CSSOM; `style-src` governs neither.

## `LynxViewElement` statics

| Member                                                | Status  | Note                                                                                         |
| ----------------------------------------------------- | ------- | -------------------------------------------------------------------------------------------- |
| `lynxViewCount`                                       | same    | `0`; web-core never changes it either.                                                       |
| `tag`                                                 | differs | `'lynx-view-exp'`, where web-core's is `'lynx-view'`.                                        |
| `observedAttributeAsProperties`, `observedAttributes` | same    | `LynxView.ts:81-98`.                                                                         |
| definition guard                                      | same    | A second evaluation logs `[lynx-view-exp] has already been defined` (`LynxView.ts:778-782`). |

## Properties and attributes

| Property                                    | Attribute                                      | Status                                                           | Note                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------- | ---------------------------------------------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `url`, `src`                                | `url`, `src`                                   | same                                                             | Attribute to property only; a change re-renders (`LynxView.ts:313-329`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `globalProps`, `['global-props']`           | `global-props`                                 | same in the runtime                                              | JSON string or object. The value at render is the realm's `globalProps` (`lynx.__globalProps` in both realms); a later one goes through `updateGlobalProps`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `initData`, `['init-data']`, `data`         | `init-data`, `data`                            | same in the runtime                                              | The value at render is the card's init data: `renderPage`'s data, and what the start message gives the BTS after `processData`, as a structured clone; a later one goes through `updateData`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `browserConfig`                             | `browser-config`                               | same, for the three named members                                | String parsing with the `Invalid browser-config` error. `pixelRatio`, `pixelWidth` and `pixelHeight` replace the measured screen in `SystemInfo` in the main-thread realm, which the BTS gets with the start message (`LynxViewInstance.ts:59-73`), read when the instance starts; layout keeps the element's box and the ratio of `ts/runtime/snap-ratio.ts`. Any other member, which web-core also spreads into `SystemInfo`, is not carried: `createMainThreadRuntime` makes `SystemInfo` of those three numbers.                                                                                                                                                                                  |
| `transformVW`, `transformVH`                | `transform-vw`, `transform-vh`                 | same in the runtime                                              | Reflected both ways; read once per instance. web-core rewrites `vw` and `vh` to units of the host's content box (`1cqw`, `1cqh`); the engine's `vw` and `vh` are of that box already, except the `vh` of an `auto` height, which `transformVH` changes from the browser viewport's to the host's. web-core's `--vw-unit` and `--vh-unit`, which a page can override, are not read. Without the two properties web-core resolves both units against the browser viewport: "Auto sizing" below.                                                                                                                                                                                                         |
| `transformREM`, `transformSP`               | `transform-rem`, `transform-sp`                | same in the shell, runtime pending                               | Reflected both ways; read once per instance. web-core rewrites each `rem` and `sp` to a product with the page's custom property `--rem-unit` or `--sp-unit` (`token_transformer.rs:45-72`); the engine does not.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| —                                           | `mouseDragScroll`, `mouse-drag-scroll`         | added                                                            | A drag with the primary button of the mouse scrolls as a finger's does. Off by default. Reflected both ways; a change takes effect while a card runs. A `<frame>` has the value of the view around it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `isProfiling`                               | `is-profiling`                                 | same in the runtime                                              | Goes to the BTS with the start message, as in web-core. The main-thread script's profiling members do nothing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `resolveResource`                           | —                                              | same                                                             | A plain property, read when a source is first wanted; one that throws leaves the source as the card wrote it. web-core asks for the `src` and the placeholder of an `image`; here the `src` of an `svg` is asked for too.                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `nativeModulesMap`, `nativeModulesInitData` | —                                              | same in the runtime                                              | Each URL is imported in the BTS Worker and its default export called with the `NativeModules` object, a function that calls `onNativeModulesCall(name, data, <module>)`, and `{initData, setEventHandler}` (`createNativeModules.ts:52-86`); a module of a built-in's name replaces it, and `LynxConsoleModule` replaces the card's `console` (`createChunkLoading.ts:129-132`). The card waits for every module; one that cannot be imported leaves it unrun.                                                                                                                                                                                                                                        |
| `onNativeModulesCall`                       | —                                              | same in the runtime                                              | Calls made before a handler is assigned are cached and replayed (`LynxView.ts:295-307, 410-430`). `NativeModules.bridge.call(name, data, callback)` reaches it as `(name, data, 'bridge')`, and a module of the map by its own name. The arguments and the answer are structured clones, as in web-core. A handler that throws is logged on the main thread and the call is rejected with `undefined`, as web-core's `Rpc` does.                                                                                                                                                                                                                                                                      |
| `napiModulesMap`                            | —                                              | same in the runtime                                              | Each URL is imported in the BTS Worker and its default export called with the modules, a function that calls `onNapiModulesCall`, and one that adds a listener (`createNapiLoader.ts:17-45`). The loader is `globalThis['napiLoaderOnRT' + lynx.getNativeApp().id]` while the card runs.                                                                                                                                                                                                                                                                                                                                                                                                              |
| `onNapiModulesCall`                         | —                                              | same in the runtime                                              | Read from the element at each call, and called with `(name, data, <module>, element, dispatchNapiModules)`; the module gets the `data` of the `{data, transfer}` it answers.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `mainThreadModules`                         | —                                              | differs                                                          | A map of names to ES module URLs (a string or a `URL`), where web-core's has the objects themselves: the main-thread script runs in a Worker, where an object of the page cannot be called synchronously. `lynx.module(name)` answers the module's `default` export, or its namespace object without one, and `undefined` for a name that is not loaded. "Main-thread modules" below.                                                                                                                                                                                                                                                                                                                 |
| `initI18nResources`                         | —                                              | same in the runtime                                              | JSON string or array, read when the instance starts and given to the engine with the card, so the main-thread script's `_I18nResourceTranslation(options)` finds them from its first line, compared by `locale`, `channel` and `fallback_url` (`I18n.ts:17-67`). A look-up that finds one gives it to the BTS: `lynx.getNativeLynx().getI18nResource()` answers it, after an `onI18nResourceReady` event of `GlobalEventEmitter`.                                                                                                                                                                                                                                                                     |
| `lynxGroupId`                               | `lynx-group-id`                                | same in the runtime                                              | Views of the document with one id run their background scripts in one BTS Worker (`Background.ts:177-191`) and share its global and `lynx.getSharedData`; each keeps its own engine. Read once per render. Differences: "When a view joins its group" below.                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `lynxGroupScope`                            | `lynx-group-scope`                             | same in the runtime                                              | `'document'` (the default), or `'page'`: also shared between the same-origin frames of the top-level page, in a Worker the page owns or, where it cannot, a `SharedWorker` (`pageWorkerGroup.ts`), whose cards take their animation frames from the engine's Worker of their page. An unknown value, a missing `lynx-group-id` and a frame that cannot share warn on the console with web-core's text and act as `'document'`. A page that also runs web-core keeps the two runtimes' groups apart.                                                                                                                                                                                                   |
| `injectStyleRules`                          | —                                              | differs                                                          | Declared, so that a page written for web-core can assign it, and not applied: nothing is adopted on the shadow root or given to the engine, and a render that finds rules in it logs one `console.warn`. web-core adopts the rules as a constructed sheet on each render (`LynxView.ts:669-677`), where they lay out and paint its elements. Here the engine lays the page out, and a rule in the browser would not reach it. Checked by `tests/client/lynx-view.test.ts` and by `web-core-wasm/lynx-view.spec.ts` of `web-core-e2e`.                                                                                                                                                                 |
| —                                           | `ssr`                                          | differs                                                          | Removed at the first render and by `reload()`, and reported to the runtime as `ssr: true`, as in web-core. Server-rendered markup is not hydrated (no `./server` yet).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| —                                           | `width="auto"`, `height="auto"`, `auto-height` | same in the runtime, with the differences in "Auto sizing" below | The document-level rules read them as in web-core (`contain: content` in place of `strict`). An auto height comes from the page: the instance reports `autoHeight` with the browser viewport's height as `height` (the basis of `vh`), the engine lays the page out with an indefinite height (`Document::set_indefinite_viewport_height`), and the host takes the page root's `SetLayout` height. An auto width needs nothing: web-core's host keeps `width: 100%` and inline-size containment, so its width never comes from the page; `autoWidth` is reported and unread. Checked by `web-core-e2e/tests/web-core-wasm/runtime.spec.ts` and the engine tests in `src/engine/tests/auto_height.rs`. |

## Auto sizing

Measured in Chrome with the `web-core-e2e` shell page (Pixel 5
emulation: 393 × 727 viewport, device pixel ratio 2.75; the host is
`width: 100vw; max-width: 500px` in a `position: fixed` body), web-core
against this runtime, with cards encoded by web-core's
`encodeLynxXML` with `defaultDisplayLinear: true`. Each value is the
border box against the host, `y` and height unless noted; a child with no
width is 393 wide in both.

| Card (host attributes)                                                 | web-core                                                                                                      | here                                      |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| one 100 px child (`height="auto"`)                                     | host 100, page 100                                                                                            | host 100, page 100                        |
| the same with `auto-height`                                            | host 100                                                                                                      | host 100                                  |
| one 1500 px child (`height="auto"`)                                    | host 1500, page 1500                                                                                          | host 1500, page 1500                      |
| a `height: 100%` child holding a 30 px child                           | host 30, child 30                                                                                             | host 30, child 30                         |
| a 100 px child, then that `height: 100%` child                         | host 130, second child at 100, 30 tall                                                                        | host 130, second child at 100, 30 tall    |
| column flex page: a 100 px child, then a `flex: 1` child holding 30 px | host 130, `flex: 1` child at 100, 30 tall                                                                     | host 130, child at 100, 30 tall           |
| a `50vh` child                                                         | 363.5                                                                                                         | 363.5                                     |
| a `200rpx` × `375rpx` child                                            | 104.8 tall, 196.5 wide                                                                                        | 104.8 tall, 196.5 wide                    |
| a 100 px child and a `position: fixed; bottom: 0` 50 px box            | host 100, fixed box at 50                                                                                     | host 100, fixed box at 50                 |
| a 1500 px child and the same fixed box                                 | host 1500, fixed box at 1450                                                                                  | host 1500, fixed box at 1450              |
| no attribute, no host height                                           | host 0                                                                                                        | host 0                                    |
| `width="auto" height="auto"`, children `50vw`, `100%`, `120px` wide    | host 0 wide (the body is `position: fixed`, so `width: 100%` resolves to 0), 60 tall; `50vw` child 196.5 wide | host 0 wide, 60 tall; `50vw` child 0 wide |
| `width="auto" height="auto"`, a `200rpx` child                         | host 0 × 0                                                                                                    | host 0 × 0                                |

Differences that remain:

- **A definite host height with `height="auto"`** (`style="height: 300px"`
  and the attribute): web-core's page is 300 tall and a `height: 100%`
  child 300 tall; here the page is laid out to its content inside the
  300 px host (page 100, the `height: 100%` child 30). The instance cannot
  tell a specified `auto` height from a definite one in every browser:
  `getComputedStyle` answers the used size, and `computedStyleMap` is not in
  Firefox. `min-height` and `max-height` on the host give the same sizes in
  both.
- **`vw` and `vh` without `transformVW` and `transformVH`** resolve against
  the browser viewport in web-core and against the host's content box here,
  but for the `vh` of an `auto` height. The engine's one viewport is at the
  same time what these units, the `rpx` of the stylo fork and the page's
  own size are read from, and web-core's `rpx` (`calc(1cqw / 7.5)`) and page
  are the host's. The two agree when the host is as wide as the viewport and,
  for `vh`, as tall or of `auto` height. Measured with
  `basic-vw-vh-unit`, a box of `50vw` by `50vh`, in a 393 × 727 viewport:

  | Host                                                           | web-core      | here            |
  | -------------------------------------------------------------- | ------------- | --------------- |
  | full width, `height="auto"`                                    | 196.5 × 363.5 | 196.36 × 363.63 |
  | 500 × 500 px, `height="auto"`, `transformVW` and `transformVH` | 250 × 250     | 250 × 250       |
  | 300 × 200 px, no attribute                                     | 196.5 × 363.5 | 150.17 × 100    |

## CSS the engine does not apply

A card's rules reach the engine alone, so a property the engine does not parse
has no effect, where web-core's browser applies it: `translate`, `rotate`,
`scale`, `mix-blend-mode`, `isolation`, `outline-offset`, `offset-anchor`,
`offset-position`, `touch-action`, `scrollbar-*`, `caret-color`,
`accent-color`, `background-blend-mode`, `-webkit-text-stroke-*`, `float`,
`margin-block-start`, `text-transform` and others. Neither has a card's
`text-stroke`: the engine parses that name (not the `-webkit-` one) and
`SetText` does not carry it. Nor has a value the engine does not parse for a
property it does:
`background-attachment: local`, `mask-clip` and `mask-origin` with an SVG box
or `no-clip`, `transform-box: content-box` and `stroke-box`, `image-rendering`
other than `auto`, `pixelated` and `crisp-edges`, and as an image
`image-set()`, a repeating gradient or a colour space in a gradient.

The scrolling properties, `overscroll-behavior-*`, `scroll-snap-*`,
`scroll-margin-*` and `scroll-padding-*`, act in the engine, which scrolls. No
native Lynx engine has them. The snap values are not sent to the browser, whose
computed ones are the initial ones. Against web-core, which leaves a card's
declaration to the browser's cascade:

- the snapping of a swiper, a pager and a list is a rule of the engine's UA
  sheet, so a card's value wins over it whatever its specificity; web-elements'
  rules (`x-swiper[vertical]`, `x-list[item-snap]`) win over a class;
- a card's `revert` is sent as the initial value;
- `contain-bounce` and `circular`, values of the engine's own, are sent as
  `contain`: the scroll stays in the container, and nothing is stretched past
  the end. web-core's browser drops them.

A `list`, a viewpager and a `scroll-view` are their own scrollers here, so each of
these properties acts on them. A swiper and the scroller of `x-refresh-view`
scroll a box of their shadow tree, which takes none of them from the host.

`@media` and the viewport units are evaluated against the host's box (see `vw`
above).

## Pointer states

web-core leaves a card's `:active` and `:hover` to the browser. Here the engine
matches them from the reported pointer events (`docs/ui-ops.md`, "Pointer states"). Compared with desktop Chrome under
mouse and emulated touch input of the DevTools protocol, the differences are:

- **Hover after a tap.** Chrome's `:hover` stays on a tapped element until the
  next tap elsewhere. Here it begins as the finger goes down and ends as it is lifted.
- **A finger that is down.** Chrome matched neither state while an emulated
  finger was held; no real touch screen was tried. Here both match from
  `pointerdown`, until the release or the first scroll by it.
- **Other mouse buttons.** Chrome's `:active` matches under a press of the
  right button too. Here only a press of the primary button counts, and none
  that follows another button still held, for which a browser fires no
  `pointerdown`.

## Computed values in the page

The engine states what an element looks like ("Forwarded values" in
`docs/ui-ops.md`), so nothing is inherited from the page around the view.

- **A page's `color`, `font-size` and other text properties** (`letter-spacing`,
  `text-transform`, `text-shadow`, `direction`, ...) end at the page root and
  at the layer above it, which have the initial values
  (`ts/engine-layout.ts`). In web-core they reach the card by the DOM's
  inheritance, except that `x-text` has `color: initial`
  (`XText/x-text.css:12`): a page's `letter-spacing` or `direction` applies.
  Here the engine has measured the text without them. A host page that wants
  them in a card puts them in the card. The page's `font-family` alone is the
  card's too ("Fonts" below).
- **A page's `visibility`, `cursor`, `pointer-events`, `user-select`,
  `image-rendering` and `paint-order`** do not reach an element either: each
  has the engine's value. On `<lynx-view-exp>` itself `visibility: hidden` therefore
  does not hide the card, and `pointer-events: none` does not take its elements
  out of hit testing; `display: none` and `opacity` do what they say. In
  web-core both inherit.
- **`user-select` of a box.** Every element here but a text with
  `text-selection` and a text control is `user-select: none` unless the card
  says otherwise (a native view is not selectable either). In web-core only the text elements
  are (`XText/x-text.css:149-155`), and a box has the browser's `auto`. So:
  - a mouse press that moves from one box to another leaves no selection here,
    and a later press there starts no browser drag of a selection, which would
    end the press with `pointercancel`;
  - a card's own `user-select` on a box is forwarded to that box alone, and its
    child boxes keep `none`. In web-core they inherit it;
  - a text with `text-selection` in a box whose `user-select` is `none` stays
    selectable here. In web-core its `user-select: auto` (`x-text.css:167-182`)
    takes the box's value.

`getComputedStyle` of an element gives the engine's value, except:

- `user-select`, which is `none` for a box and `text` for a text host and a
  control where the engine has `auto`;
- a border's colour and style on a side of width 0, and an outline's colour and
  width without an outline style, which show nothing;
- the page root's `contain`, which is `layout` where the engine has `none`, so
  that fixed boxes lie in the view;
- the `contain` of an element with children, which is `size layout` where the
  engine has `none` and nothing below it is fixed or has a `z-index`
  (`docs/ui-ops.md`, "Containment");
- `contain` is otherwise the effective containment (what `content-visibility`
  and `container-type` add included), `will-change` has `transform` added while
  a transform animation runs, and `contain-bounce` and `circular` read
  `contain`.

Text and layout properties are not forwarded: the browser's value of `color`,
`font-size`, `display` or `margin` on an element is not the card's.

## Frames

A `<frame>` in a card is a `<lynx-view-exp>` element in the outer view's shadow
root, as it is a `<lynx-view>` in web-core. `src`, `data` and `global-props`
reach it as attributes, its `load` is the nested view's, and it has
an engine and a scope of its own in the engine's Worker and a
BTS Worker of its own. What differs:

- **`auto-height`.** In web-core one layout sees both pages. Here the outer
  engine needs the nested page's height as a number: the nested instance
  reports it after each flush that changed it (`ts/runtime/frame-height.ts`),
  the outer one sends `frameHeight` (`frame`, the node; `height`, in CSS
  pixels), and the engine lays out again. The frame is 0 tall until the
  nested card's first flush.
- **`auto-width`** does nothing, as in web-core: the element's `width: 100%`
  applies.
- **`width: 100%` and `contain: strict`** of web-core's element are rules of
  the engine's UA sheet, since the engine decides the frame's box.

## Methods

| Method                                                                  | Status              | Note                                                                                                                                                                                                                                                                                                                                                                               |
| ----------------------------------------------------------------------- | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `updateData(data, processorName?, callback?)`                           | same in the runtime | The callback runs after the instance's promise (`LynxView.ts:492-501`). The main-thread realm runs `processData` and `updatePage`, then the BTS its `updateCardData`; the promise resolves once the BTS has taken the data (`LynxViewInstance.ts:503-526`). A call made before the bundle has been fetched replaces the card's initial data and its processor, as in web-core.     |
| `updateGlobalProps(data)`                                               | same in the runtime | The main-thread realm merges the props over the card's by top-level key, for its `lynx.__globalProps`, and hears them first; the BTS is then given the merged props, where web-core gives it the props of the call. `lynx-core` stores neither: the card's own `updateGlobalProps` of `lynx.getApp()` takes them, and ReactLynx's merges them into the BTS's `lynx.__globalProps`. |
| `sendGlobalEvent(eventName, params)`                                    | same in the runtime | Posted to the BTS, whose `GlobalEventEmitter` calls the listeners there are; `api-sendGlobalEvent` of `web-core-e2e` asserts it.                                                                                                                                                                                                                                                   |
| `sendDevtoolEvent(eventName, data)`                                     | same in the runtime | The listeners of `lynx.getDevtool()` in the BTS hear `{type: eventName, data}`.                                                                                                                                                                                                                                                                                                    |
| `sendNativeModuleEvent(moduleName, data)`                               | same in the runtime | The handler the module's factory set with `setEventHandler`, once the modules are built (`createNativeModules.ts:88-98`).                                                                                                                                                                                                                                                          |
| `updateI18nResources(data, options)`                                    | same in the runtime | Adds the resources and gives the BTS the one of `data` that `options` names. The engine's realm adds them in a microtask after the call, so every script that runs later finds them, as in web-core.                                                                                                                                                                               |
| `reload()`                                                              | same                | Removes `ssr`, disposes, renders again.                                                                                                                                                                                                                                                                                                                                            |
| `setAttribute(name, 'false')`                                           | same                | Removes the attribute (`LynxView.ts:561-567`).                                                                                                                                                                                                                                                                                                                                     |
| `connectedCallback`, `disconnectedCallback`, `attributeChangedCallback` | same                | Property upgrade for the same list, one render per task, dispose with `l-disposed` on `[part="page"]`, then the shadow root and its adopted sheets emptied.                                                                                                                                                                                                                        |

## Events

| Event                      | Target in web-core                                                | Status              | Note                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| -------------------------- | ----------------------------------------------------------------- | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `load`                     | the element, after the first flush (`createElementAPI.ts:97-114`) | same in the runtime | Dispatched once, after the flush whose `Finish` has the first-screen bit (the main-thread script's first `__FlushElementTree`), with web-core's detail (`statusCode: 0`, `statusMessage: 'success'`, `url`); bubbles, composed, cancelable. web-core adds `timing` when its background thread has setup timing; this runtime has no timing, so it is absent.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `error`                    | the shadow root (`LynxViewInstance.ts:542-544`)                   | same in the runtime | A card script's error is dispatched with web-core's detail shape and file name: `lepus.js` from the main-thread script, `app-service.js` from the BTS (`createMainThreadGlobalAPIs.ts:132-133`, `Background.ts:318-327`), and the card goes on. From the main-thread script it is what `_ReportError` got and what a listener, timer or promise threw, its `error` a clone of the reported or thrown value ("The main-thread script's global" below), and its `release` what the script last gave `_SetSourceMapRelease` (empty before), as in web-core. `_ReportError` at the level `warning` writes to the console and dispatches no event, where web-core dispatches one at every level. From the BTS it is what lynx-core reports (`lynx.reportError`, an entry that threw), and its `error` a clone of the object; a timer, an animation frame or a promise that throws there reaches the Worker's console alone, as in web-core. An applier error, an engine error, a boot that failed and a bundle that could not be fetched or decoded are dispatched with empty `release` and `fileName`, and end the card: the instance stops applying flushes and reporting input. |
| `fetch` (`LynxFetchEvent`) | the element (`LynxFetchEvent.ts:238-261`)                         | same in the runtime | Fired for the card's bundle, for each bundle `lynx.fetchBundle`, `lynx.QueryComponent` or a lazy import loads, and for each `http:` or `https:` script the BTS loads from outside a container. The response goes on unread, as in web-core. A fetched bundle is remembered per view and a card's own by nothing, where web-core's template manager remembers it for the document, so a second view fires the event again.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `i18nResourceMissed`       | the shadow root (`I18n.ts:70-75`)                                 | same in the runtime | `detail` is the options that matched nothing; bubbles, composed. Dispatched after the look-up has answered `undefined`, where web-core dispatches it inside the call.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `devtoolMessage`           | the element (`Background.ts:344-345`)                             | same in the runtime | What the BTS gives `lynx.getDevtool().dispatchEvent`: `detail` is that object. The main-thread script's `lynx.getDevtool()` has `replaceStyleSheetByIdWithBase64` alone, as web-core's ("CSS hot update" below).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `timing`                   | the shadow root (`Background.ts:328-339`)                         | not provided        | It carries the legacy Timing API's records, as do `lynx.performance.addTimingListener` and the `timing` of `load`'s detail, and that API is not added for now: the page sends the BTS neither `markTiming` nor `postTimingFlags`. It is web-core's only background-script view event.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

## The `./cdp` entry

`getCDPSession(view)` answers a session with web-core's interface: `send`, `on`,
`off`, `dispose`, the same methods, results, error codes and coordinates (CSS
pixels from the content box of the view). As in web-core, the session sets
`view.inspector`, whose `reset(false)` the view calls once it has disposed a card,
and whose `flushed()`, which web-core does not have, after each flush it applied.
The view has one more member, `inspectedCard`, for the entry alone.

web-core's entry reads the page, where the card's elements and rules are. Here the
page has only what the engine draws, so the card is read from the engine
(`docs/host-members.md`, "What an inspector asks"), in its Worker. The page answers
what only it knows: which element is at a point, where an element is, the
highlight and the screenshot. The Worker loads its half of the inspector
(`ts/engine-worker/inspector.ts`) with the first question a session asks. Each
method asks the engine at most once, so its answer, and that of an edit with all
edits of the call, is of one moment. The answers are the card's:

- **Names** are the Lynx tags as the engine gives them (`view`, `text`, `raw-text`;
  `input` for an `x-input`), in `nodeName` as in `localName`, where web-core has
  `X-VIEW` and `x-view`. A `raw-text` has its text in the `text` attribute.
- **What is not drawn** is in the tree too: a `wrapper`, an element with
  `display: none`.
- **Shadow trees** appear only with `pierce`, and `shadowRootType` is `user-agent`.
  A `slot` has no `distributedNodes`.
- **`DOM.getNodeForLocation`** answers no `raw-text`: the glyphs of a text are the
  innermost text element's, as for a pointer event ("The runtime's differences"
  below).
- **`DOM.getBoxModel`** has the border box of the drawn element, and the widths of
  the margin, the border and the padding from the engine.
- **Matched rules** are in cascade order, the strongest last, and have those of the
  engine's own sheet, with the origin `user-agent`. `matchingSelectors` has the
  selectors that match.
- **Declared values** are as the card wrote them: `150rpx`, `display: linear`.
- **Editing.** An inline style and the sheets a session creates can be edited. A
  rule of the card has no `styleSheetId`, since the engine keeps no text of its
  sheets. The text of an edit is Lynx CSS and is kept as given. The style
  `CSS.setStyleTexts` answers for a sheet is the edited rule's, found by web-core's
  index: the number of `{` before the edit, less one. The index counts the style
  rules inside at-rules here, and web-core's counts the top-level rules, so the two
  can differ in a sheet with at-rules.
- **An element inside one with `display: none`** has no matched rules and no
  inline declarations, but the text of its inline style.
- **Before a card's `load`** and after its end the document is empty and an edit is
  refused with -32000.
- **Invalid parameters** are refused with -32602 where web-core answers with the
  error of the code they reach.
- **`Overlay.highlightNode`** takes CDP's `paddingColor` and `marginColor` too. The
  widths of the margin, the border and the padding are asked for again after each
  flush, so they are drawn a message later than the box, which is read from the
  element in every frame.
- **`dispose()`** returns before the sheets of the session are out of the page: the
  engine removes them when it hears of it. web-core removes them in the call.
- **`Page.captureScreenshot`** takes one picture at a time.

## Behaviour of the shell that differs in detail

- After the factory is awaited the element re-checks that it is still
  connected before calling it; web-core constructs its instance and disposes
  it afterwards. A view disconnected while waiting for the runtime module
  therefore creates no instance.
- web-core reads and removes `ssr` when its instance module has loaded, before
  the connected check; here it is read after that check, so a view
  disconnected while waiting keeps its `ssr` attribute.
- web-core's element appends its stylesheet link and shows the host
  (`host.style.display = 'flex'`) from inside its instance; here both are the
  runtime's, through the same `host` and `shadowRoot`. For an `ssr` view web-core
  shows the host already before the instance is made; here it is shown when the
  instance starts, as for any view.

## The runtime's differences

- **The target of a pointer on a text's glyphs** is the innermost text element
  around them: a nested `text`, an `inline-text` or an `inline-truncation`, else
  the `text`. In web-core it is the `raw-text`, which has neither the `id` nor the
  `dataset` a card gave the text. A `raw-text` is never a target here. `currentTarget` is the same in both. This is the rule of iOS,
  which marks the characters of every nested text with that text's shadow node
  (`LynxBaseTextShadowNode.m:265-271`) and answers its span or the text
  (`LynxUIText.m:627-646`). Android does the same for a nested text that has an
  event listener or an event property and answers the outer text for another
  (`ShadowNode.java:277-282`, `UITextUtils.java:103-128`).
- **The Lynx names of main-thread code** are globals of the card, as in
  web-core (`createMainThreadGlobalAPIs.ts`), here properties of its scope object
  (`ts/engine-worker/scope.ts`): the Element PAPI, `lynx`,
  `SystemInfo`, `__globalProps`, `__OnLifecycleEvent`, `__LoadLepusChunk`,
  `__QueryComponent`, `_AddEventListener`, `_ReportError`,
  `_SetSourceMapRelease` and `_I18nResourceTranslation`. They are assigned
  before the card's first line runs, and a function the card puts in the place of
  one is what later bare calls use. What differs:
  - `__Card__` (the card's URL), `NativeModules` (`undefined`),
    `__LoadStyleSheet` and `__AdoptStyleSheet` are there too; in web-core reading
    one is a `ReferenceError`.
  - `__globalProps` is assigned again at `updateGlobalProps`, so code that has
    already run reads the new props. In web-core it stays the first object.
  - `__QueryComponent` reports a component that cannot be loaded with the
    element's `error` event; in web-core that is an unhandled rejection. Neither
    calls the callback.
  - `lynx.fetchBundle` answers web-core's promise of a record. It also has
    native's `wait(seconds)`, which never waits
    (`docs/host-members.md`, "Loads"); web-core's promise has none.
  - Three members of web-core's Element PAPI are not there, so a bare call of one is
    a `ReferenceError`: `__GetTemplateParts`, `__MarkPartElement` and
    `__MarkTemplateElement`.
  - `lynx` has web-core's members but `markPipelineTiming`. What
    `lynx.performance._markTiming` is given does not reach the background thread, and
    the `profile*` members of `lynx.performance` do nothing, where web-core's write to
    the browser's User Timing.
  - `lynx.getCustomSectionSync` answers from the custom sections of a
    `.web.bundle`. web-core keeps that section undecoded
    (`TemplateManager.ts:416-418`) and answers `undefined`; it answers only from a
    bundle in JSON.
  - An error of a listener of `lynx.getEngine()` or `lynx.getNative()` is the
    element's `error` event. web-core writes it to the console.
- **`navigator`, `postMessage` and `window` in main-thread code** read as
  `undefined`, as in web-core, whose wrapper declares them the same way
  (`markupResource.ts`): an assignment to `window` stays in the body, and one to
  `navigator` or `postMessage` throws a `TypeError`. The wrapper here is this
  runtime's own (`src/bundle/function_body.rs`) and declares them around the
  function that holds the card's text, so a card that declares one of them at its
  top level runs here; in web-core that is a syntax error.
- **`console` in card code** is the console of the realm the code runs in,
  the engine's Worker or the BTS Worker, and an argument reaches it as the
  value the card passed, as in web-core (`createChunkLoading.ts:129-132`).
- **`WebSocket` and `EventSource`** in the background code are the browser's
  own, as in web-core. `fetch` is too: a card's own request does not fire the
  element's `fetch` event, in either runtime.
- **When the host is shown.** web-core keeps the host at `display: none`
  (`css/index.css:10`) until its first flush appends the page and sets
  `display: flex` (`createElementAPI.ts:711`): the page lays itself out in
  the browser. Here the engine lays the page out and needs the
  viewport first, so the instance sets `host.style.display = 'flex'` when it
  starts, reads the host's content box, and sends it with the ratio the
  browser snaps border widths with (`ts/runtime/snap-ratio.ts`,
  "Pixel snapping" below) in `start`; a `ResizeObserver` on the host sends
  `resize`. The host is therefore visible, and empty, between the start and
  the first flush.
- **The underline in the current colour of a gradient** is transparent,
  as in web-core, unless the card gives it a colour.
- **Where a line's glyphs sit.** The engine breaks every line. A text of one
  size in one font is then set by the browser
  (`docs/ui-ops.md`, "The loose form"), which puts a baseline on a whole pixel,
  as it does for web-core; the engine's own number may be a fraction.
  `web-core-e2e/tests/web-core-wasm/loose-text.spec.ts` allows a difference of 1.5 px. `boundingClientRect` and the
  `layout` event have the engine's.
- **The characters of a `text` in the page** are the card's, as in web-core: in
  the loose form also for `innerText`, the browser's search and what the user
  copies. A text in the strict form (`docs/ui-ops.md`, "Text") has an element a
  run and a line, so `innerText` and a copy have a line feed at each wrap, and
  the browser's search finds nothing across one; its `textContent` has none of
  the source's own line feeds. `getSelectedText` has the source in both.
- **The highlight of a selection** over a wrap of a loose text ends at the last
  character: Chrome widens it by a space where a line of the page's own text
  wraps, and not before generated content, such as the line feed drawn here.
- **Pixel snapping.** The browser paints, so the browser snaps boxes to
  device pixels, as it does for web-core. The engine lays out on 1/64 CSS px
  (`Document::set_layout_grid(Some(64.0))`). Blink's own unit is 1/64 of a
  device pixel, so at a ratio above 1 its fractions are finer. A border
  width is the exception: css-values-4 floors it to device pixels in the
  cascade, so the engine needs the ratio the browser does that with, which
  `borderSnapRatio` (`ts/runtime/snap-ratio.ts`) measures from the computed
  width of a very thin border each time the instance reads its viewport.
  It is `devicePixelRatio` on a real screen. Under device emulation
  (DevTools, Playwright's `deviceScaleFactor`) Chrome keeps snapping with the
  ratio of the real screen. Three differences remain:
  - The engine's document has one ratio, so its choice in `image-set()`
    (and a `resolution` media query, which a web bundle's `StyleInfo` has no
    rule for) reads the measured one too. Under emulation the browser
    evaluates both for web-core with the emulated `devicePixelRatio`.
    `SystemInfo.pixelRatio` is `devicePixelRatio` in both runtimes.
  - stylo counts a device pixel in whole app units (1/60 px), so at a ratio
    that does not divide 60 (2.75, 2.625, 1.75) some border widths come out
    one device pixel from the browser's (8 px at 2.75: 21, not 22). At 1,
    1.25, 1.5, 2 and 3 its arithmetic gives Chrome's width for every
    multiple of 0.5 px up to 60 px.
  - Blink floors each length to its unit before adding them up; the engine
    rounds the edges of the unrounded layout. A run of fractional boxes
    (80 % of 393 px, 314.4 px) is therefore 1/64 px off in places.
- **Sheets in the shadow root.** web-core links its `in_shadow.css`
  (`LynxViewInstance.ts:53-58, 137`), skipped for `ssr`. Here the view adopts
  the document-level rules and then the engine's sheet (`docs/ui-ops.md`, "The
  sheet"), for `ssr` views too, since server-rendered markup is not hydrated and the engine
  renders the page. web-core's `lynx-default-display-linear` and
  `--lynx-display` rules have no counterpart: layout is the engine's.
- **Input.** web-core's main thread plans and runs each dispatch itself
  (`WASMJSBinding.ts:223-280`). Here the main thread listens as web-core
  does (one capturing, passive listener per DOM event name on the page
  root, `keydown` and `keyup` on `document`, attached while some node
  listens for the Lynx name; `ts/runtime/events.ts`) and reports the engine
  node the event was at, its `bubbles` and its facts
  (`ts/runtime/cross-thread-event.ts`); the engine plans the dispatch
  (`web_core_engine::lynx::page::dispatch`) and the main-thread realm builds the Lynx event
  and runs the card's handlers. Positions are
  relative to the `<lynx-view-exp>`'s border box, web-core's `x`/`y`. Where the
  event objects differ:
  - `tap` is the browser's `click`, as in web-core. How far the pointer may move,
    a second finger, the keyboard and `HTMLElement.click()` are the
    browser's to decide; native Lynx has limits of its own. A press that scrolled
    something, or stopped a container that was moving, makes none.
  - `longpress` is native's; web-core makes none. It is dispatched while the
    pointer is still down, 500 ms after the primary pointer went down, at the
    element and the point it went down at (`docs/ui-ops.md`, "Taps and long
    presses"). The bundle's `longPressDuration` replaces the 500 ms when it is
    greater than 0. The limits are those of native Lynx on the desktop: a move of
    8 CSS px, for a finger too, and a press of the mouse's primary button makes one.
    What the browser itself does on a long press, its context menu and its text
    selection, is left to it, and where it sends `pointercancel` for that before
    the time is up there is no `longpress`. A press that scrolled something, or
    stopped a container that was moving, makes none.
  - A `longpress` that a listener on its capture or bubble path heard takes the
    place of the `tap` of the same press, as in native Lynx; a `global-bindEvent`
    listener does not count. Without such a listener the `tap` follows. web-core has
    no such rule.
  - The event object of both is the union of the two references: `detail`
    `{x, y}` from the `<lynx-view-exp>`, as in both; native's `touches` and
    `changedTouches`, each with the one touch, whose `x`, `y`, `clientX`,
    `clientY`, `pageX` and `pageY` are from the `<lynx-view-exp>`, as in a touch event
    here, and whose `identifier` is 0; and web-core's `clientX`, `clientY`,
    `pageX` and `pageY` on the event, from the browser's viewport and document.
    `timestamp` and `params` are as on every event. A `tap` has the point of its
    `click`, a `longpress` the one the pointer went down at.
  - mouse and pointer events: `clientX`/`clientY` are relative to the
    `<lynx-view-exp>` as web-core's; `pageX`/`pageY` are too, where web-core
    keeps the document's.
  - touch events: each touch's `clientX`, `clientY`, `pageX` and `pageY`
    are relative to the `<lynx-view-exp>` (web-core keeps the browser's); a
    `touchend` with no active touch takes the first changed touch for its
    `detail`, where web-core's is the DOM event's `detail` (`0`).
  - `wheel`: `deltaX`, `deltaY` and the coordinates are on the event
    (web-core puts none of them there); `detail` is `{}`.
  - `keydown`/`keyup`: no `keyCode` (the engine's key payload has none). A
    key whose target is outside the view is aimed at the page element, so
    `global-bindEvent` listeners and the page's own hear it; web-core's path
    is empty there, so only global listeners do.
  - a component event (`layoutchange`, `scroll`, a swiper's `change`, ...) is
    fired in the engine by the component (`web-core-engine/src/lynx`), with native's detail and with `dataset` in a
    `layoutchange`, which web-core's does not have. `layoutchange` fires on
    every element; web-core's only on `view`, `text` and an overlay. A nested
    `<lynx-view-exp>`'s `load` and `error` are still the element's own events.
  - `animationstart`, `animationiteration`, `animationend`,
    `animationcancel` and the four `transition*` events: the engine keeps the
    declared animations, also the ones the browser draws, so the events are the
    document's own (`take_animation_events`), dispatched after the
    flush that made them, before the next frame. `params` is
    web-core's (`animation_type` is `'keyframe-animation'` for a transition
    too, `animation_name` the `@keyframes` name or the property's,
    `new_animator` true) and `detail` is `{}`. No event is given for an
    animation with a zero duration, nor a cancel for one whose element
    becomes `display: none` or leaves the page; a browser gives both. A
    `transition` on `all` gives the events of each property it starts.

  Where the running of the handlers differs:
  - One element keeps one handler per event name, as in native Lynx
    (`attribute_holder.h:173-230`): of `bind`, `catch`, `capture-bind` and
    `capture-catch` the one filed last takes the place of the one before it,
    and of `global-bind` likewise. A background handler and a worklet are filed
    apart, so one of each stays; for `global-bind` native Lynx keeps one of the
    two. web-core files by name and type, so a `capture-bindtap` and a `bindtap`
    on one element both run there, the capture one first.
  - What a handler throws is reported as the card's error, so it reaches the
    `error` event of the page, and the dispatch goes on. That holds for a
    worklet, a callback of `__AddEventListener` and the publishing of a
    background handler's event. In web-core none of the three reaches the
    `error` event: what a worklet or the publishing throws is
    dropped (`event_apis.rs:334, 355, 365, 477, 491`), and a callback runs in a
    microtask of its own with no `catch` (`WASMJSBinding.ts:173-177`), so what it
    throws is an uncaught error of the window. The dispatch goes on there too.
  - A `catch` form of any kind of handler stops the walk after its element. In
    web-core the kinds are looked at in the order background handler, worklet,
    callback, and the last kind present on the element decides
    (`event_apis.rs:332, 353, 386, 406`): a `catchtap` of the background is
    passed over where the element has a worklet under `bindtap` too, and the
    event goes on to the parent.
- **UI methods** (`Element.invoke` of a main-thread ref, `SelectorQuery`'s
  `invoke`). `boundingClientRect` is answered by the main thread: the DOM
  rectangle, transforms and the browser's scrolling included, relative to
  the `<lynx-view-exp>`, with the element's `id` and no `dataset`. The methods
  of an `x-webview` and an `x-audio-tt` run on the main thread too
  ("`x-webview` and `x-audio-tt`" below). Every other
  method is the engine's (`web-core-engine/src/lynx`), with its codes: 0; 3 for an unknown method; 4 for
  params the method refuses; 7 for a state it cannot run in; 8 for a failed
  operation. web-core calls any
  method of the DOM element, so `getAttribute` or `click` exists
  there and is code 3 here. Other differences:
  - the callback of a main-thread `boundingClientRect` runs in a later task;
    web-core calls it inside the call. The changes made before the call are applied
    before the method runs, also without a `__FlushElementTree`.
  - `boundingClientRect` of an element with no box (`display: none`, for
    example) is web-core's:
    code 0 with the element's `id`, zero `width` and `height`, and the
    browser's zero edges less the `<lynx-view-exp>`'s origin (zeros for a view at
    the page's origin). On a node outside the document it is code 2, and
    web-core answers that same empty rectangle.
  - the params cross as JSON text, so a member JSON has no form for
    (`undefined`, a function) is absent, and absent params are `{}`.
  - a rectangle has the engine's rounding of box edges to device pixels in
    it: at a device pixel ratio of 2.75, a box 50 px from the edge is
    50.17 px from it.
  - a method that scrolls answers when the engine has recorded the request;
    the next flush carries it to the page, which writes the offset
    (`ts/scroll/driver.ts`).
- **Fonts.** The engine breaks the lines and the browser measures and draws the
  text, so the system fonts and the generic families are there as in web-core.
  - The engine's Worker does not see a font of the page's own CSS. A page
    registers such a font with `addEngineFont` of `./client`, by its URL and
    descriptors, and needs no rule for it then:

    ```js
    import { addEngineFont } from '@lynx-js/web-core-wasm/client';

    await addEngineFont('Noto Sans SC', '/fonts/noto.woff2', {
      weight: '100 900',
    });
    ```

    Text in a page font that is not registered is measured in the next family of
    its list, and drawn in the page's.
  - A card that names no font has the computed `font-family` of its
    `<lynx-view-exp>` element, read when the card starts, as in web-core. A later
    change of it does not reach the card. Without `enableCSSInheritance` a `text`
    has this font whatever the `font-family` of the view that holds it, as in
    web-core (`in_shadow.css:15-18`); one of the text's own wins.
  - A text nested in a text has the `font-family` of its parent text, as in native
    Lynx. In web-core, without `enableCSSInheritance`, it has the element's too.
  - A font of the page's own CSS that is the element's `font-family` has to be
    registered with `addEngineFont` like any other. If it is not, the text of
    the card is measured in the next family of the list and drawn in the page's font.
  - The card of a `<frame>` has the font of the outer card's element. In web-core
    the outer card's `font-family` at the `<frame>` reaches it.
  - A card's `@font-face` rule has the descriptors `font-weight`, `font-style`,
    `font-stretch` and `unicode-range`; `font-display` and the others have no effect.
    The rule holds for every card of the page, as in web-core, and its text is
    laid out again when the file has loaded.
  - `line-height: normal` is the ascent plus the descent of the first family.
    web-core's browser adds the font's line gap, and makes a line higher for a
    fallback face that reaches further.
  - `font-feature-settings`, `font-variation-settings`, `word-spacing` and
    `font-kerning` are drawn and not measured (`docs/ui-ops.md`, "Fonts on the
    channel", which has the rest of the differences between the two).
- **Adjacent full-width punctuation.** In web-core the browser draws it closer
  together (css-text-4 `text-spacing-trim: normal`): 他说。」然后（一、二）；「三」，完。
  at 16 px is 256 px wide in Chrome 160 on macOS. The engine measures every
  mark at its full width, and the runtime has the browser draw it so
  (`text-spacing-trim: space-all`): the same text is 288 px wide. A line with
  such punctuation is therefore wider than web-core's and can break elsewhere.
- **Text that is cut.** `text-maxline` clamps the wrapped paragraph, with the
  value 1 too, and text cut by it or by `text-maxlength` ends in a marker only
  under `text-overflow: ellipsis`. web-core draws the marker without it, and
  lays a text with `text-maxline` 1 out on one line that does not wrap, unless the
  text has an `inline-truncation` or `tail-color-convert="false"`.
- **Text fields** (`x-input`, `x-textarea` and their `-ng` names). The field
  is a box of the engine and the browser's control lies over it, down to its
  border ([`docs/text-field.md`](text-field.md), which also lists how what is
  typed is judged); in web-core the
  field is `display: contents` and the control is the box. Differences:
  - a field without a `width` whose container does not stretch it is 20 times
    as wide as the letter `x`. A browser takes 20 of the font's average
    character width, and adds the scroll bar's width to a textarea.
  - a field without a `height` is as high as the ascent and descent of its font,
    once or twice, without the line gap the browser adds.
  - a textarea is `border-box`, as every Lynx element is by default: its
    `height` includes its border and padding. web-core's is `content-box`, so
    the border and padding are added.
  - `transform`, `opacity`, `position`, `overflow` and the like on a field
    apply; web-core's field has no box they could apply to. `display: none`
    hides an input, and in web-core does not.
  - an author's `::placeholder` rule applies to a textarea too; web-core
    rewrites it to a rule that only reaches an input.
  - a `min-height` or `max-height` in CSS wins over the attribute of that
    name.
  - `caret-color` has no effect: this workspace's stylo build does not have the
    property. The caret has the text's colour.
- **Not supported:** the page configuration `enableCSSSelector: false`, whose
  style sheet web-core applies by class name in the main thread, and the unit
  `ppx`, whose declaration is dropped.
- **`setNativeProps({ text })` on a `text`** replaces all its contents. web-core
  sets the first raw text and keeps nested texts.
- **Deprecated linear properties.** `linear-gravity`, `linear-cross-gravity` and
  `linear-layout-gravity` have no effect, where web-core still applies them.
  `justify-content`, `align-items` and `align-self` say the same.
- **`justify-content`: `start` and `end`** follow the writing mode in a flex
  container, as css-align-3 says, and so differ from `flex-start` and
  `flex-end` under a reversed `flex-direction`.
- **Overlays** (`overlay`, `x-overlay-ng`). An overlay covers the
  `<lynx-view-exp>`, where web-core's covers the browser window. The two are the same for a view that fills the window. In a
  smaller view the overlay has the view's rectangle: it is above everything
  else of the view, clipped to it and to whatever clips the view, below what
  the host page puts over the view, and it moves and resizes with it.
  Measured with a 200 × 300 px view at (80, 140) of an 800 × 800 px window and
  a child of 100 % by 100 %: 200 × 300 px at (80, 140) here, the whole window
  in web-core.

  An overlay is never larger than its view, in a view of automatic height either. Such a view is as tall as its page, and so
  is the overlay: a page 50 px tall has an overlay of 50 px, `height: 100%`,
  `bottom: 0` and centring in it refer to those 50 px, and it follows the page
  when that grows. In web-core the dialog of the same card has the window's
  height. `100vh` is the window's height in both (without `transform-vh`), so
  a child of that height is cut off at the end of the page here. A card whose dialog needs more room
  than its page takes needs a view with a height of its own.

  The component is the engine's: a box in the
  document's top layer, drawn above the page (`docs/ui-ops.md`, "The layer
  above the page"). What a card or a page sees of it:

  | web-elements' overlay                                                                                                                            | Here                                                                                                     |
  | ------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
  | the overlay shown last is on top; a transform, an opacity or a clip around it does not reach it                                                  | the same                                                                                                 |
  | the modal dialog makes the whole page inert                                                                                                      | only the rest of the view is inert. The host page around the view takes clicks and focus                 |
  | `events-pass-through`: a click beside the children is sent again to the element below, as a new `click` event, and the dialog closes for a frame | the pointer events themselves reach the element below, touches and wheels too, and the view is not inert |
  | the dialog takes the focus when it opens and gives it back when it closes                                                                        | lost: nothing is focused, and a focused field under the overlay loses the focus                          |
  | the Tab key stays in the dialog                                                                                                                  | lost: it goes on to the host page                                                                        |
  | the Escape key closes the dialog, with no event, while `visible` stays set                                                                       | lost: the overlay stays until the card hides it                                                          |
  | an overlay that is not shown has an element with no box                                                                                          | it has no element                                                                                        |
  | page stylesheets reach `x-overlay-ng::part(dialog)`                                                                                              | lost ("Elements")                                                                                        |

- **Pictures without a size.** The size of an `image` with `auto-size` and of an
  `svg` is known once the browser has loaded it. The instance reports it to
  the engine in the picture's `load` event, and the page is laid out again in
  the next frame of the engine's Worker and drawn after it.
- **Pictures are the shared `image` and `svg` components'**, whose rules differ
  from `x-image`'s and `x-svg`'s:
  - The placeholder shows while `src` loads; web-core shows it only after `src`
    failed. No `load` is fired for a placeholder shown in place of a source.
  - `load` of an `svg` has the size of its box; web-core has the natural size.
  - `mode` and `blur-radius` work with `auto-size` too.
  - A press on a picture that moves starts no browser drag of the image, so the
    card gets its `pointerup` (a native image is not dragged
    either). web-core and web-elements set neither `draggable` nor
    `-webkit-user-drag`, so their `<img>` has the browser's default, which is to
    be dragged. That is read from the source and was not run in web-core.
  - A picture whose natural size is 0 in one direction fails; web-core fires
    `load`.
  - A source is loaded once for a view, with the `crossorigin` and
    `referrerpolicy` of the first element that names it, and also when its `svg`
    is outside the viewport.
  - `startplay`, `currentloopcomplete` and `finalloopcomplete` are not fired,
    `loop-count` and `autoplay="false"` have no effect, and the methods that stop
    or resume a moving picture answer success and do nothing: the browser plays
    the file.
- **`x-webview` and `x-audio-tt`.** Web-elements' own behaviour in an `<iframe>`
  and an `<audio>` (`ts/runtime/web-view.ts`; `audio-player.ts`, whose header
  lists five small differences). An `x-webview` without a box (`display: none`)
  does not exist on the page: it loads nothing and its `reload` answers
  `NO_UI_FOR_NODE`, where web-core's keeps running. An `x-audio-tt` plays
  while it is in the document, as in web-core.
- **`Element.animate`** (`lynx.getElementById(id).animate`, a main-thread
  ref's `animate`). Run by the browser's Web Animations API on the
  drawn element, as in web-core. The engine checks the call first, so a
  malformed one throws its `TypeError` in the call with the engine's text,
  where web-core's is the browser's; a call the engine accepts and the browser
  refuses is an `error` event. What a card sees differently from web-core:
  - `composite` is not read, and a main-thread ref's `endDelay` and
    `iterationStart` are not either; web-core's background thread hands the card's
    options to the browser whole.
  - the animation belongs to the drawn element: on a node that is not drawn
    nothing runs, and a node that becomes `display: none` or leaves the page
    loses its running animations. web-core's element keeps them.
  - an animated layout property changes the element alone. The engine does not
    know it, so nothing is laid out again; web-core's page is.
  - a `transform` animated on an element with no `transform` of its own makes
    it the containing block of its `position: fixed` descendants in the
    browser only.
  - after an animation ended by itself, a `play()` of the main thread's runs it
    again; web-core has let go of its name by then.
  - a computed value the main-thread script reads
    (`__GetComputedStyleByKey`) does not have the animated value in it.
- **CSS animations and transitions** of `opacity` and `transform` are drawn by
  the browser from one description, on the engine's clock; every other
  property's values come from the engine at each frame (`docs/ui-ops.md`,
  "Animations"). Three things differ from a page whose browser owns the style
  sheet: an animation starts in the engine's frame after the one that declared
  it, and shows its underlying or first value until the page has the
  description; the events come from the engine, in the frame after their
  instant; and the ease of a reversed iteration is the browser's, where
  the engine's own values ease it as a forward one.
- **Scrolling.** The runtime scrolls on the page's thread, by the pointer and
  wheel events of the view, and writes its offsets to real scroll containers of the browser
  (`docs/ui-ops.md`, "Scrolling"). In web-core the browser scrolls. So:
  - a drag, a fling and a wheel wait for no Worker, but for the page's thread: a
    long task of the page holds them up, where a browser goes on with a scroll of its own;
  - what a card's `scroll` handler changes, and a scroll-linked animation the
    engine samples, is drawn a round trip to the Worker after the offset;
  - in a hidden page nothing scrolls by itself: a fling, a smooth scroll or an
    auto-scroll goes on when the page is shown;
  - the way of a fling, of a snap and of a smooth scroll is the runtime's, the
    same in every browser, and not the platform's. A fling can go further, and
    longer, than that browser's, so a swiper can pass an item it would stop at;
  - a drag begins after 8 CSS px, which are taken off it. The Chrome of
    the e2e suite takes 15 off, so what a held finger drags is 7px further here;
  - nothing is stretched or bounces past the end of a range, on a platform whose
    browser does that too;
  - a drag of a finger in nested containers of different axes stays on the axis
    it began on;
  - a wheel moves a container by its delta at once, and a container that snaps
    goes to its snap position when no wheel event has come for a while;
  - the page around the view does not go on with a scroll when a container is at
    its end. From inside a container of the card the page scrolls only along
    an axis that no container there claims: one claims an axis when the user can
    scroll it on that axis and it has a range there, or when its
    `overscroll-behavior` ends the chain there. A wheel is judged whole, by its
    larger component. One that is left to the browser has its smaller
    component too, by which the browser can scroll a container of that axis
    under it, and snapping then ends on the next item;
  - a card hears no `pointercancel` when a finger begins to scroll, and hears
    `pointermove` and `pointerup` to the end of the drag. There is a
    `pointercancel` when the browser takes the pan, for the page around;
  - a mouse does not drag unless `mouseDragScroll` is on, and never on text the
    user can select, on a text control or on a web view;
  - a text control and a web view scroll what is in them themselves, and a
    `<textarea>` keeps the finger, and the wheel while it has more to show;
  - keys, focus, assistive tools and scripts of the page scroll a container
    through the browser. The runtime takes the offset over; in a circular
    swiper such a scroll stops at the end of the browser's range and does not
    go over the seam;
  - in a browser that keeps whole offsets a container is written the pixel ahead
    of its motion and the nearest one at rest, so it can go back by a pixel as it
    comes to rest;
  - an animation frame has at most one `scroll` of a container, except where
    another message flushes between two frames, which can add one;
  - `scrolltoupper` is not fired for a scroller that has not moved, where
    web-core fires it at the first draw;
  - an item of a circular swiper shows in one place at a time, so one narrower
    than the scrollport can have a gap at the seam.
- **Scroll-driven animations** of `opacity` and `transform` run in the browser
  where it has progress timelines, and in the engine where it has not
  (`docs/ui-ops.md`, "Animations").
- **`x-swiper`.** Two differences, both kept:
  - under `mode="carry"` the items scale with `linear` timing as the swiper
    turns, where web-core has `ease`. They look the same at rest.
  - with `circular` and `mode="coverflow"` the current item rests at the
    centre. In web-core it rests off centre after some changes of `current`:
    79 px in a 393 px swiper of four items for the second one.
- **`x-viewpager-ng`.** A change of `select-index` turns the pager to that
  page, as native Lynx on Android does; web-core reads the attribute once, when
  the element is connected.
- **CSS hot update** (`replaceStyleSheetByIdWithBase64` of the main-thread
  `lynx.getDevtool()`, `ts/engine-worker/entry-style.ts`) replaces the style sheet of the
  card. As in web-core the CSS id is not read, a repeated bundle is applied once, and
  a bundle whose `isLazy` differs from the card's, or that has no `StyleInfo`, is left
  out. The differences:
  - web-core applies the bundle in the call. Here the decode worker reads it, so the
    page changes after the call has returned, with a flush of its own, and what is wrong
    with the bundle is an error on the console of the engine's Worker, where web-core's call throws.
  - An update that names a lazy bundle is refused, with one warning per bundle:
    the engine keeps no handle of a container's sheet to replace.
  - A running animation takes the new keyframes of its `@keyframes` rule and keeps its
    time, as in web-core. One whose `@keyframes` rule is removed goes on with the
    keyframes it has, and one that waits for a rule of its name does not start when
    the update brings the rule alone (`web-core-engine/README.md`, "Style sheets").
- **A lazy bundle's style sheet** applies to the whole page, after the card's
  sheet, as in native Lynx. The runtime applies the `StyleInfo` of a bundle that
  `lynx.fetchBundle`, `__QueryComponent`, `lynx.QueryComponent` or a lazy import
  loads when it installs the bundle, which it does once per view and URL. With two
  bundles that have the same selector the one that finished loading last wins.
  web-core does the same for a bundle `lynx.fetchBundle` loads
  (`LynxViewInstance.ts:469-501`), and scopes the style of a bundle loaded with
  `__QueryComponent` to its own elements: there a rule of the component does not
  reach the card, nor a rule of the card the component.
  A bundle for `lynx.fetchBundle` carries the rules of its `CSS` sections twice, in
  the `StyleInfo` and by name. ReactLynx adopts the `CSS` section with
  `__LoadStyleSheet` and `__AdoptStyleSheet`, which web-core does not have; for
  a section whose rules the `StyleInfo` has, that adds nothing here. A
  section whose rules it does not have applies when it is adopted. The page
  configuration of a loaded bundle is not applied.
- **`<list>`.** The component is the engine's.
  What a card sees differently from web-core:
  - cells are built lazily: the ones within about a scrollport of the visible
    ones, more as the list scrolls. A cell not built yet is a `list-item` of
    its estimated size (`estimated-main-axis-size-px`, else a scrollport) with
    no `id`, no attributes of the card and no contents; `componentAtIndex`, and
    so a cell's `ref` and `uiappear`, comes when it is reached. web-core builds
    every cell with the batch. A jump far ahead lands on placeholders, which
    become cells of their own size around the same offset, so the cells shown
    there can be later ones than their estimates put there. With estimates that
    are the cells' sizes the jump lands on the cell and at the offset it was
    sent to.
  - a built cell keeps its elements when it scrolls away, as in web-core, and
    so typed text and a nested scroller's offset. The page's memory therefore
    grows with the cells visited; in web-core every cell exists from the start.
  - what a card changes in a cell while it is far away is laid out, and new
    elements in it are created, when it is near again
    (`docs/ui-ops.md`, "Skipped contents"). An element moved there from one
    parent to another loses its browser state.
  - `list-main-axis-gap` and `list-cross-axis-gap` have no effect: the engine's
    grammar does not have them (`list_main_axis_gap_is_absent`). web-core
    renames them to custom properties. `row-gap` and
    `column-gap` act here in a `flow` and a `waterfall`; web-core's `row-gap` and
    `column-gap` act on `single` only, where here the linear layout ignores
    them.
  - an author's `overflow` on a list has no effect in either.
- **Contents an ancestor skips** (`content-visibility`: a list's far cells, or
  a card's own value). Their elements exist and keep their listeners, so an
  event the browser fires on one (a `blur`, an `input` of a control that has
  the focus, the end of a picture's load) reaches the card. `boundingClientRect` there makes
  Chrome lay the contents out and answers their real rectangle, as in
  web-core. An element the engine has not laid out since it was added has no
  element yet, and asked inside a document event the engine answers a
  rectangle of zeros for any of them. None of them is exposed.
- **Exposure.** Observed on the main thread as web-core does, in `ts/runtime/exposure-services.ts`, a port of
  `ExposureServices.ts`: one `IntersectionObserver` per node with an
  `exposure-id` or a listener of `uiappear` or `uidisappear`; the root is
  the nearest scroll container, else the
  browser's viewport (web-core asks for the shadow root's `parentElement`,
  which is null); web-core's threshold and margin formula (`px` and `%` of
  the element's height; another unit is 0); the global records in 50 ms
  batches. As in web-core, `lynx.stopExposure` records one `disexposure` of
  each exposed node and holds back nothing that happens later; a node
  without an `exposure-id` is recorded with a null one; a changed
  `exposure-id` records a `disexposure` of the old one whether or not the
  node was exposed. What a card sees differently from web-core:
  - removing the last `uiappear` or `uidisappear` handler of a node that has
    an `exposure-id`, or the `exposure-id` of one that has a handler, leaves
    it observed; web-core stops.
  - every record of a list has one `timestamp`, and its `dataset` and `id`
    are the node's when the batch is delivered, not when it was observed.
  - a node the engine has freed by then gets no record.
  - a `wrapper` has no box here, so it is never exposed. An `inline-text` has
    an element while it has a run on the screen, and is exposed.
  - an `exposure-area` outside 0 to 100, or a margin that is no number, is
    clamped or 0; web-core throws from `__FlushElementTree`.
- **`lynx.createIntersectionObserver`** is called in the background script, as in
  web-core (`createIntersectionObserverModule.ts`). It has the rules, the payload,
  the margins and the roots of `IntersectionObserverService.ts`
  (`web-core-wasm-builtins/src/intersection-observer.ts`), over the browser's
  `IntersectionObserver` on the drawn elements
  (`ts/runtime/intersection-observers.ts`). What differs:
  - a `wrapper` has no element here, so as a target it is never intersecting,
    and as a root nothing intersects it. An `inline-text` with a run on the
    screen intersects with the box of its first line's runs.
  - an element that loses its box and gets it back is a new DOM element. Its
    entries go on under the same observer; a root element that is replaced
    makes the browser report each target again, which reaches the card only
    where the ratio crossed a threshold.
- **Threads.** In web-core the main-thread script runs on the browser's main
  thread, in the realm of an `<iframe>`. Here it runs in the engine's Worker, one
  for the page, which the client entry starts. The app code runs in a
  background Worker, the BTS Worker, which the instance starts the card in and
  leaves:
  - The Worker holds one WebAssembly instance of the engine, which the page's
    views share: the cascade, box layout, text layout and the components run
    there, where web-core's browser does its own style and layout. The memory of a
    removed view is used by the next ones and does not go back to the system before
    the page is gone. A Rust panic ends the view it happened in; the views already
    running go on, on memory the panic may have left damaged, until they fail
    themselves, and the next view gets a new instance in the same Worker.
  - The main-thread scripts of all views share that thread: one that runs long
    holds up the others, but not the page.
  - The engine's Worker has the BTS's channel, with one `Rpc`
    (`ts/engine-worker/background-thread.ts`): the card's two scripts speak to
    each other without the page, where web-core has a second channel for that. What
    the BTS asks that needs the element (`onNativeModulesCall`,
    `onNapiModulesCall`, the `fetch` event and the others) is passed on to the
    page, and what the element sends the BTS (`sendGlobalEvent`,
    `sendDevtoolEvent`, `sendNativeModuleEvent`) goes by the engine's Worker too, so the
    BTS hears it and the data updates in the order of the element's calls.
  - What a background script's call throws in the main-thread script's thread, or
    a call that is not found, is logged on the console of the engine's Worker.
  - Where the Worker cannot be started or its file cannot be loaded, every view
    ends with an `error` event, and the next one starts it again.
- **When a change is drawn.** What a main-thread listener changes and flushes
  (`__FlushElementTree`) is in the page's DOM once the engine's Worker has been told
  of the event and its flush has come back: in a later task, and a frame can be
  drawn before it. In web-core it is there before the task of the DOM event ends.
  What a listener changes without a flush is drawn in the Worker's next frame at
  the latest. The browser allows some things only inside the event of the user.
  So on iOS a main-thread script that calls `focus` or `controlKeyBoard` of an
  element in a `tap` listener does not open the keyboard, unless a field has the
  focus already; in web-core the listener runs inside the event.
- **While the page is hidden** the browser draws no frame, and a card's frames
  come from a timer of 100 ms (`ts/engine-worker/frame-clock.ts`), so that what it
  loads, its timers and its events still reach the page. A card's
  `requestAnimationFrame` callbacks therefore go on; in web-core they wait until
  the page is shown.
- **The main-thread script's global** is an object of the card's own, in a Worker
  its views share (`ts/engine-worker/scope.ts`); in web-core it is a `Window`:
  - `globalThis` and `self` name that object. A global the card writes on it is
    read by its bare name and is seen by no other card. An assignment to a name that is nowhere is a
    `ReferenceError`, the code being strict, as in web-core.
  - `document`, `parent` and `localStorage` are not there, since a Worker has none,
    and a bare read of one is a `ReferenceError`. `window`, `navigator` and
    `postMessage` are `undefined` (above).
  - The other names of the Worker's own global (`location`, `indexedDB`, `close`)
    are not the card's: they are no property of `globalThis`. A bare use of one
    finds the Worker's, so what a card assigns or calls there acts on the Worker of
    all cards.
  - What a card reaches by `Function('return this')()` or changes on a shared
    prototype (`Array.prototype`) is common to all cards of the page.
  - `fetch` resolves a relative URL against the base URL of the view's document, as
    in web-core. `new Request` resolves one against the URL of the Worker's file.
  - An unhandled rejection, and an error no code caught in a callback of the
    browser's, is the card's `error` event only when exactly one card is open in the
    Worker. The browser does not say whose it is, so with several it goes to the
    console alone.
  - A value a script throws or reports is posted to the page, so the `error` event
    has a clone of it, not the same object: an error keeps its message and stack, and
    loses its own class and properties. One that cannot be cloned arrives
    as an `Error` with its description. In web-core it is the value itself.
  - `performance` is the Worker's, whose time origin is the moment it started.
  - A stack frame in the first line of a script has a column that differs from
    web-core's by the text around the card's.
- **The engine's module.** The page requests and compiles the engine's
  WebAssembly module as the client entry evaluates, whether or not it ever
  shows a view, as web-core compiles its own (`wasm.ts`), and imports the
  module's JavaScript glue beside it. That is done in the engine's Worker, which
  instantiates it, once for the page (`ts/engine-worker/instance.ts`). The server must answer it
  as `application/wasm`, as for web-core. The policy that must allow
  `'wasm-unsafe-eval'` is the Worker file's ("How the files are served" below), where
  web-core needs it in the page's. A module that fails to load is
  the `error` event of every view waiting for it and ends them; the next view
  asks again, where web-core's page has lost it.
- **The decode Worker.** Bundles are loaded by the worker of
  `@lynx-js/web-core/decode-worker`, one for the document, which the first load
  starts and which stays, as web-core's does (`ts/runtime/resource-loader.ts`).
  So the request has web-core's `Accept` header, a status other than 200 fails,
  and the reason in the `error` event is the worker's text. What differs:
  - A card built as JSON (`.json` artifacts) fails: `Cannot post raw sections of
    <url>: it is a JSON artifact, which has no section bytes.`
  - A Lynx XML card is compiled in the worker and shown, and its scripts run, the
    main-thread script beside a `<page>` included. One that names a script
    or a style sheet by URL, or has several scripts of one thread, fails with an
    error that says it is not supported yet.
  - A loaded card is not kept: each view loads its own.
  - The production bundle has a copy of the worker. It leaves out web-core's
    client WebAssembly module, which decodes styles into browser CSS. The compiler
    of Lynx XML and its `.wasm` are files of their own there, requested when such a
    card comes. A server must answer the `.wasm` as `application/wasm`. The worker
    an application's bundler makes from `./client` has the client module, unless
    the bundler replaces it as `rsbuild.config.ts` does.
- **How the files are served.** `dist/client_prod` (`./client.prod.js`) is a bundle
  a server gives out as it is. A page loads `static/js/client.js` of it as a module,
  and every other file is found by its place beside that one, so the directory must
  be served whole. `./client` is the same program with one module per source file,
  for an application's own bundler, which then makes these files.
  Beside the decode Worker, three files are loaded by URL: the engine's Worker
  (`static/js/async/web-core-wasm-engine-worker.js`), and by it the engine's module
  (in `static/wasm/`) and its glue (`static/assets/web_core_wasm.<hash>.js`). Serve
  them so that the browser may store them: `Cache-Control: public, max-age=…`, not
  `no-store`. The three are of one build. The module and the glue have a hash of
  their content in their names and the scripts have none, so the URL of the directory
  must change with a new version.
  - The glue is an ES module the Worker imports with
    `import(url)`, with the number of the instance in the query
    (`web_core_wasm.<hash>.js?instance=1`; a page that lost an instance to a panic asks
    for `?instance=2`). The browser evaluates a module once per URL, and one
    evaluation of the glue holds one instance. So the server must answer the
    file whatever its query, as a JavaScript type, and from another origin with
    CORS headers.
  - A bundler must copy the file under a URL of its own and leave the import to the
    browser. webpack, rspack and Vite do: the file is named by
    `new URL('…', import.meta.url)`, which they treat as an asset, and the
    import carries `webpackIgnore` and `@vite-ignore` (built with webpack 5.113,
    rspack 2.3.7 and Vite 7.3.6, 2026-12-24). One that merged the glue into a
    chunk would give every instance the variables of the first.
  - A card can read the `name` of a function or a class it is given, such as that of
    `setTimeout`. A bundler that shortens names changes what the card reads, so
    `rsbuild.config.ts` keeps the names of functions and classes.
  - The Worker's half of the inspector (`web-core-wasm-inspector.js` beside the
    Worker) is a dynamic import of the Worker's file, made for a page that uses the
    `./cdp` entry alone.
  - A page's Content Security Policy must allow the Worker (`worker-src`). What the
    Worker does is governed by the policy its own file is served with: that one
    must allow the import (`script-src`), `'wasm-unsafe-eval'` and what a card's
    script needs ("Card code and CSP" below).

  What depends on the header:
  - The module is compiled once per page by `WebAssembly.compileStreaming` over a
    plain `fetch` (`ts/engine-worker/instance.ts`), and nothing falls back to
    another compile. Chrome keeps compiled code on disk for a streaming compile
    alone, and only when the response may be stored.
- **A Worker before any view.** As the client entry evaluates, the page starts
  the engine's Worker, which compiles the module and makes an instance.
  web-core has a Worker before any view too, its decode Worker
  (`TemplateManager.ts:49`).
  - Where the Worker cannot start (a page without `Worker`, a package served
    from another origin), nothing is thrown.
- **The background Worker** is web-core's, `@lynx-js/web-core/background`, with
  `@lynx-js/lynx-core` (`ts/background/index.ts`). A view with a
  `lynx-group-id` shares it with the document's other views of that id, and a view without one has its own; it
  ends with its last card. What a card finds there (`lynx`, `nativeApp`,
  `NativeModules`, `NativeGlobal`, the module cache, the timers, what outlives a
  card in a shared Worker) is web-core's. The engine's Worker answers what it asks
  (`ts/engine-worker/background-handlers.ts`), and there these differences remain:
  - A selector query's `fields` can also ask for `unique_id`, `name`, `class`,
    `index` and `attribute`, and a query by legacy `react-ref` is answered.
    `selectRoot()` answers its root, where web-core refuses the empty selector
    with code 5. A selector that is not valid answers code 5 for `selectAll` too,
    where web-core answers code 1. A card's `text` selects the element web-core
    draws as `x-text`.
  - `path()` of a selector query gives the root of a subtree that is not in the
    page the `index` 0, where web-core gives it -1.
  - A query that fails is not written to the console, where web-core writes
    `console.error` with the reason. The answer has the code in both.
  - `Element.animate` with a plain number as its timing has a duration of 0,
    where web-core hands the number to the browser, which takes it as the
    duration.
  - `setNativeProps` sets a name CSS has as a style whatever the value is;
    web-core sets it as an attribute where CSS does not take the value.
  - `setNativeProps` with a `text` for a `text` element sets that prop alone on
    the `raw-text` in it; web-core sets every prop after `text` there too.
  - The `composite` of a keyframe and of `Element.animate`'s options is not read.
  - A lazy bundle or a component that failed to load is asked for again by the
    next call.
  - `lynx.performance` hears no timing, and the element dispatches no `timing`
    event ("Events" above).
  - The `background` scripts a page gives as markup (`runMarkupScript`) are not
    run.
  - What the main-thread script sends while the view is being disposed of does
    not reach the BTS.
- **Main-thread modules.** `mainThreadModules` maps a name to the URL of an ES
  module, relative to the document's base URL. Each is imported in the engine's
  Worker, so it has no DOM, and one of another origin needs CORS headers.
  - Every module of the map a view starts with is imported before the card's
    script runs, so a first-frame call finds it. One that is slow to load holds the
    first screen up, and one whose import never settles (a server that does not
    answer, an endless `await` at its top level) keeps the card from starting, with
    no error.
  - An assignment later takes effect name by name: a name that is not in the new map
    is gone at once, and a new or changed URL when its import has finished, until when the
    name answers what it did. In web-core the next look-up reads the new map. A
    change made inside the map is not seen; assign a map.
  - A module that cannot be imported is absent. The view fires one `error` event
    whose error names the module and its URL and has the cause, and the card
    runs all the same.
  - The Worker evaluates a module once per URL, so the views of a page that name
    one URL share the module and its state. In web-core a page decides that by the
    objects it gives.
- **When a view joins its group.** Here as its instance starts, before its
  bundle is fetched. web-core joins once the main-thread script has run,
  before `renderPage` (`LynxViewInstance.ts:365-388`). So here:
  - the Worker exists earlier, and a view whose bundle cannot be loaded has
    one until it is removed.
  - a view still loading keeps the group's Worker and its shared data when
    the last running view is removed; in web-core the loading view then gets
    a new Worker with no shared data.
  - the `lynx-group-scope` warnings come before the bundle is asked for.
- **Card code and CSP.** The main-thread script is compiled with `Function` in the
  engine's Worker, so the policy that Worker's file is served with must allow
  `'unsafe-eval'`, whatever the page's is; web-core's chunks are `blob:` URLs
  (`decode.worker.ts:414-443`, loaded by `LynxViewInstance.ts:327`), which the page's
  policy must allow. The background script is compiled with `new Function` in both
  (`createChunkLoading.ts:111`); its Worker has the policy its own script was
  served with, which must also allow the `blob:` URLs the script is read from
  (`connect-src`). Native Lynx evaluates the scripts in its own engine
  (`App::EvaluateScript`, `core/runtime/js/bindings/js_app.cc:2196`), where no
  CSP applies.
- **Disposal.** `dispose()` tells the engine's Worker that the card is closed, which
  runs `__DestroyLifetime`, ends the card's timers and frames and frees its engine,
  and then tells the BTS to dispose of the card. The page waits until that has ended,
  for at most one second, where web-core sets no time limit. Then it leaves the BTS
  Worker, which ends with its last card, and revokes the blob URLs of the view's
  background scripts. A frame that goes away while its BTS Worker is shared with
  other frames posts the end to that Worker itself, inside `pagehide`.
  Nothing the card does after that is drawn. A view removed while its card boots ends
  at once.
