# @lynx-js/lynx-xml

Parse a single-file LynXML document into its declared engine version, main-thread script, optional
background script and optional stylesheet. The parser has no runtime dependencies
and works in Node.js, browsers and workers.

On Web, set page options with a JSON object in the root `config` attribute.
Each key overrides the corresponding Web page default. Single quotes around
the attribute let you use JSON's double quotes inside.

```xml
<lynx engine-version="4.2" config='{
  "enableAsyncRequestImage": true,
  "asyncRedirect": false
}'>
  <script thread="main">render()</script>
</lynx>
```

```ts
import { parseLynxXML } from '@lynx-js/lynx-xml/parser';

const result = parseLynxXML(
  '<lynx engine-version="4.2"><script thread="main">render()</script></lynx>',
);
if (!result.success) throw new Error(result.error.formattedMessage);
const {
  engineVersion,
  config,
  mainThreadScript,
  backgroundThreadScript,
  style,
} = result;
```
