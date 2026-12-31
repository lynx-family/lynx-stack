# @lynx-js/lynx-xml

Parse a single-file LynXML document into its declared engine version, optional
declarative `<page>` element tree, main-thread script (optional when `<page>`
is present), optional background script, and optional stylesheet. Works in
Node.js, browsers, and workers.

## Serialize a page

Use `serializeLynxXML` to wrap already rendered children in a single `<page>` and
write the document settings, styles, and scripts. The serializer inserts the
markup verbatim. Use trusted markup and inline code, and pass ordinary unescaped
strings for page attributes and resource URLs.

```ts
import { serializeLynxXML } from '@lynx-js/lynx-xml/serializer';

const xml = serializeLynxXML({
  page: '<text>Tea &amp; coffee</text>',
  pageAttributes: { id: 'menu' },
  config: { enableCSSSelector: true },
  styles: ['text { color: red; }'],
});
```

## Validate a document

Use `lynxml check` to validate `.lynxml` syntax and declarative `<page>` rules
without executing scripts or emitting files:

```sh
# Validate a file on disk
lynxml check card.lynxml

# Validate stdin
lynxml check - < card.lynxml
```

Programmatically, pair `parseLynxXML` with `validateLynxXMLPage`:

```ts
import { parseLynxXML, validateLynxXMLPage } from '@lynx-js/lynx-xml/parser';

const doc = parseLynxXML(source);
if (!doc.success) throw new Error(doc.error.formattedMessage);
if (doc.page) {
  const checked = validateLynxXMLPage(doc.page);
  if (!checked.success) throw new Error(checked.message);
}
```

## Build a page for Lynx

Use `lynxml build --target lynx` when a runtime requires a main-thread script to
create the page. The command replaces the `<page>` section with code that
creates its elements on the first render. It keeps the original scripts,
stylesheets, engine version and configuration in a single Lynx XML document.
For repeated sections or external resources, the generated page registration
uses a separate main script before the original scripts. The compiler preserves
their order and leaves `src` references for the host to load.

```sh
# Build the only .page.lynxml file in the current directory
lynxml build --target lynx

# Write card.lynxml next to the source
lynxml build --target lynx card.page.lynxml

# Choose the output file
lynxml build --target lynx card.page.lynxml -o preview.lynxml

# Read stdin and write only the compiled XML to stdout
lynxml build --target lynx - < card.page.lynxml
```

Choose compatibility settings for the target SDK. The compiler does not infer
support from the document's `engine-version`.

| Host support                             | CLI flags after `--target lynx`     | `compileLynxXMLPage` options                   |
| ---------------------------------------- | ----------------------------------- | ---------------------------------------------- |
| Native page and multiple resources       | `--preserve-page`                   | `{ preservePage: true }`                       |
| Multiple resources only                  | None (default)                      | `{}`                                           |
| Native page only                         | `--preserve-page --merge-resources` | `{ preservePage: true, mergeResources: true }` |
| One script per thread and one stylesheet | `--merge-resources`                 | `{ mergeResources: true }`                     |

With `--preserve-page` alone, the compiler validates the document and returns
the original XML unchanged. With `--merge-resources`, scripts share one scope
per thread and styles concatenate in declaration order. To inline external
`src` resources when merging, map URLs to local files with
`--map <url>=<file>` (repeatable) or opt into fetching unmapped `http(s)` URLs
with `--allow-remote`:

```sh
# Offline build with explicit local resource mapping
lynxml build --target lynx --merge-resources \
  --map https://example.org/runtime.js=./runtime.js \
  card.page.lynxml -o card.lynxml

# Build by fetching unmapped http(s) resources explicitly
lynxml build --target lynx --merge-resources --allow-remote \
  card.page.lynxml -o card.lynxml
```

Programmatically, pass `resolvedResources` (`ReadonlyMap<string, string>`,
keyed by canonical URL) alongside `mergeResources: true` in
`compileLynxXMLPage`. `--map` splits on the last `=` (so URLs with query
parameters are preserved; local paths are resolved from the current working
directory and cannot contain `=`). Merging rejects `async` external scripts,
hashbang (`#!`) scripts, and external stylesheets containing `@import` or
relative `url()` / `image-set()` references. `--allow-remote` is intended for
trusted inputs only; each remote resource enforces HTTP 200 UTF-8 decoding, a
15s total deadline, a 5 MiB decoded size limit, and up to 5 `http(s)`
redirects (each redirect target also checks `--map` before fetching). Both
options also accept script-only input. External bundles still require one
JavaScript entry per thread.

For automation, pass `-` as the input or output path to use a pipe.
Errors go to stderr with a nonzero exit code. A failed conversion leaves an
existing output file unchanged.

The `/transform` entry point also works in browsers and workers. Use
`compileLynxXMLPage` for a complete document. If you already have a parsed
`page` node, `lowerLynxXMLPage(page)` returns just the main-thread script in
`result.script` on success. Neither function executes the input scripts.

```ts
import { compileLynxXMLPage } from '@lynx-js/lynx-xml/transform';

const result = compileLynxXMLPage(
  '<lynx engine-version="4.2"><page><text>Hello</text></page></lynx>',
);
if (!result.success) throw new Error(result.message);
console.log(result.xml);
```

## Parse a document

On Web, set page options with a JSON object in the root `config` attribute.
Each key overrides the corresponding Web page default. Single quotes around
the attribute let you use JSON's double quotes inside.

```xml
<lynx engine-version="4.2" config='{
  "enableAsyncRequestImage": true,
  "asyncRedirect": false
}'>
  <page class="card">
    <text id="title">Hello</text>
  </page>
  <script thread="main">
    // Main-thread page script.
  </script>
</lynx>
```

```ts
import { parseLynxXML } from '@lynx-js/lynx-xml/parser';

const result = parseLynxXML(
  '<lynx engine-version="4.2"><page><text>Hello</text></page></lynx>',
);
if (!result.success) throw new Error(result.error.formattedMessage);
const {
  engineVersion,
  config,
  page,
  mainThreadScript,
  backgroundThreadScript,
  style,
} = result;
```

For documents with repeated blocks or external resources, use
`parseLynxXMLResources(source)` from the same entry point. Its successful
result includes `resources` in document order. Each entry has a `kind`
(`main`, `background`, or `style`) and either inline `content` or a resolved
`src` URL and an `async` flag. Parsing performs no network requests.

Pass the resource list to `transformLynxXMLResources` to remap external
scripts or styles for one consumer. The resolver receives each URL after
`<base>` resolution. Inline blocks, declaration order and async flags are
preserved. The parsed document stays available to other consumers.

```ts
import { parseLynxXMLResources } from '@lynx-js/lynx-xml/parser';
import { transformLynxXMLResources } from '@lynx-js/lynx-xml/transform';

const doc = parseLynxXMLResources(source);
if (!doc.success) throw new Error(doc.error.formattedMessage);
const resources = transformLynxXMLResources(doc.resources, {
  resolveSrc: (src, resource) =>
    resource.kind === 'main' && src === 'https://example.org/runtime.js'
      ? './runtime.js'
      : src,
});
```

Both parse functions expose zero-based UTF-16 half-open source offsets for the
root `<lynx ...>` opening tag (`rootOpenTagOffset`, `rootOpenTagEndOffset`) and
for every element in the `<page>` tree (`offset`, `openTagEndOffset`, optional
`closeTagStartOffset` omitted on self-closing tags, and `endOffset`).
