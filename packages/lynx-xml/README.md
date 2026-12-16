# @lynx-js/lynx-xml

Parse a single-file LynXML document into its declared engine version, optional
declarative `<page>` element tree, main-thread script (optional when `<page>`
is present), optional background script, and optional stylesheet. Works in
Node.js, browsers, and workers.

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
