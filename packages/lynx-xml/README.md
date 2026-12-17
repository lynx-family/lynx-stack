# @lynx-js/lynx-xml

Parse a single-file LynXML document into its declared engine version, optional
declarative `<page>` element tree, main-thread script (optional when `<page>`
is present), optional background script, and optional stylesheet. Works in
Node.js, browsers, and workers.

## Build a page for Lynx

Use `lynxml build --target lynx` when a runtime requires a main-thread script to
create the page. The command replaces the `<page>` section with code that
creates its elements on the first render. It keeps the original scripts,
stylesheet, engine version and configuration in a single Lynx XML document.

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
    lynx.getEngine().addEventListener('__RenderPage', () => {
      const page = __GetPageElement();
    });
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
