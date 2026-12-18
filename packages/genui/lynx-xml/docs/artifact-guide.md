# Artifacts and validation

## Author a page

Place one `<page>` directly inside `<lynx>`. Wrap visible text in `<text>`,
escape XML entities in markup and keep CSS and JavaScript raw. A static page can
omit the script. For this interactive counter, the model writes the following
source before assembly.

```xml
<!doctype lynx>
<lynx engine-version="4.2">
  <page class="root">
    <text id="count" class="button">0</text>
  </page>
  <style>
    .root { display: flex; flex-direction: column; }
    .button { width: 80px; height: 48px; line-height: 48px; text-align: center; }
  </style>
  <script thread="main">
    const stopRender = LynxRuntime.onRenderPage(() => {
      stopRender();
      const page = __GetPageElement();
      const label = __QuerySelector(page, "#count", {});
      const rawText = __GetChildren(label)[0];
      const options = {};
      let count = 0;
      function increment() {
        count += 1;
        __SetAttribute(rawText, "text", String(count));
        LynxRuntime.flushElementTree();
      }
      __AddEventListener(label, "tap", increment, options);
      LynxRuntime.onDestroy(() => {
        __RemoveEventListener(label, "tap", increment, options);
      });
    });
  </script>
</lynx>
```

The runtime creates the initial tree before the render callback runs. Read
the existing page with `__GetPageElement()` and keep node references for later
updates. The counter binds once, updates the raw text child on a tap and
removes the listener on teardown. The host performs the initial flush. For
host data updates pass the original options to `LynxRuntime.flushElementTree(options)`.

## Assemble and validate

```ts
import {
  assembleLynxXmlArtifact,
  normalizeLynxXmlArtifact,
  toNativeLynxXmlArtifact,
} from '@lynx-js/genui/lynx-xml';

const { text } = assembleLynxXmlArtifact(modelOutput);
const source = normalizeLynxXmlArtifact(text);
const nativeSource = toNativeLynxXmlArtifact(source);
```

- `assembleLynxXmlArtifact` extracts the model output, checks the declared page and inlines `@lynx-js/lynx-runtime/iife/mts` before interactive code. A main script uses the supplied `LynxRuntime` global. Avoid importing or copying the SDK.
- `normalizeLynxXmlArtifact` extracts a complete artifact from prose or fences, adds a missing doctype and validates its structure. It also accepts existing script-only artifacts.
- `toNativeLynxXmlArtifact` compiles the page for native hosts that need a script. Script-only artifacts pass through unchanged.
- `validateLynxXmlArtifact` statically validates a standalone `.lynxml` artifact (envelope, canonical block order, JavaScript syntax, compiler-only or legacy Element PAPI globals, and thread-specific global allowlists; pass `{ disallowBackgroundScript: true }` for main-thread-only GenUI contracts). Convert `<page>` documents with `toNativeLynxXmlArtifact` first. It does not execute JavaScript, validate CSS, or guarantee runtime rendering. Format reported issues with `formatLynxXmlValidationIssues(result.issues, options?)`.

## Preset styles

Pass `{ stylePreset: 'default' }` to both the [prompt builder](./system-prompts.md)
and assembly to include referenced utility classes. GenUI inserts matching
rules before custom CSS. To add only CSS to an existing artifact, call
`applyLynxXmlStylePreset(source)`. It preserves the scripts.

## Streaming and failures

Keep the original response for editing or a follow-up request. On a parsing or
assembly error, show the diagnostic and retain the last successful preview.
Assembly never runs the generated script. Verify CSS and behavior in the host.
