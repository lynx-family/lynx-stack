# Build a page or an Island

Start with [`xml/label.lynxml`](./lynxml.md). Use the original declarative file for every build. A consumer with an existing bundle URL and entry name can go straight to [ReactLynx](./reactlynx.md).

| Target                                 | Configured by | Hand off                                |
| -------------------------------------- | ------------- | --------------------------------------- |
| [Page or Frame](#native-page-or-frame) | Producer      | A URL serving native XML                |
| [External Island](#external-island)    | Producer      | A bundle URL and the entry name `label` |
| [Inline Island](#consumer)             | Consumer      | The local name `label`                  |

## Producer

### Native page or Frame

Serve `xml/label.lynxml` directly when the host supports `<page>`, multiple scripts and external script URLs. Open the URL as a page or use it as a Frame's `src`. The native Runtime drives the same callbacks. No `__ISLAND__` check or preview adapter is needed.

If the SDK needs scripted page creation, lower only the native output. Keep the original file with `<page>` for both Island builds.

```sh
pnpm exec lynxml build --target lynx xml/label.lynxml -o label.frame.lynxml
```

Alternatively, add this `output.copy` rule to the Rsbuild host that serves the Frame.

<!-- eslint-disable import/no-unresolved -- The host project provides the XML compiler. -->

```js
import { compileLynxXMLPage } from '@lynx-js/lynx-xml/transform';

const output = {
  copy: [{
    from: './xml/label.lynxml',
    to: 'label.frame.lynxml',
    transform(source) {
      const result = compileLynxXMLPage(source.toString('utf8'));
      if (!result.success) throw new Error(result.message);
      return result.xml;
    },
  }],
};
```

Page lowering preserves the script URLs. Make the URLs reachable from the device and preserve the base URL for relative assets. If a host lacks external script support, resolve the scripts into the native output during the build. Hosts limited to one script per thread also need `mergeResources: true` or `--merge-resources` after all external resources have been resolved. Keep these compatibility steps out of the Island input.

### External Island

Use this `rslib.config.js` to build `label.lynx.bundle`. The logical entry name comes from `source.entry`. The consumer passes it alongside the bundle URL.

<!-- eslint-disable import/no-unresolved -- These packages are resolved in the consuming Rslib project. -->

```js
import { pluginIslands } from '@lynx-js/islands/rsbuild';
import { defineExternalBundleRslibConfig } from '@lynx-js/lynx-bundle-rslib-config';
import { pluginLynx } from '@lynx-js/rsbuild-plugin';

export default defineExternalBundleRslibConfig({
  id: 'label',
  source: { entry: { label: './xml/label.lynxml' } },
  plugins: [pluginLynx(), pluginIslands()],
}, { engineVersion: '3.9' });
```

`pluginLynx()` extracts scripts and styles. For a declarative page, `pluginIslands()` generates the renderer and resolves standard Runtime URLs to the installed Island factories. The XML needs no runtime override. Keep the same `engine-version` across LynXML entries in one bundle. Other DSLs can emit the [bundle contract](./runtime.md#producer) with their own tooling.

## Consumer

For an inline Island, put this declaration alongside the consumer's DSL plugin. The path resolves from the build root. The name `label` is local to the consuming bundle.

```js
import { pluginIslands } from '@lynx-js/islands/rsbuild';

pluginIslands({ inline: { label: './xml/label.lynxml' } });
```

The build watches the XML and includes its scripts and styles in every entry. Mount by name without importing the XML in application code. No URL or loading mode is needed. Reload the host after editing the XML.

Inline resources inherit the host's engine version and page settings. Hosts with LynXML document lookup warn about mismatched versions and ignored root `config` attributes. Use `pluginLynxConfig()` for shared host settings. Choose class names that avoid collisions on the host page.

### An external bundle can consume an inline Island

Here `card` is the external entry the outer host loads. It also consumes a local `badge`. Keep the Island runtime bundled with its consumers so each bundle has its own registry.

<!-- eslint-disable import/no-unresolved -- These packages are resolved in the consuming Rslib project. -->

```js
import { pluginIslands } from '@lynx-js/islands/rsbuild';
import { defineExternalBundleRslibConfig } from '@lynx-js/lynx-bundle-rslib-config';
import { pluginLynx } from '@lynx-js/rsbuild-plugin';

export default defineExternalBundleRslibConfig({
  id: 'card',
  source: { entry: { card: './xml/card.lynxml' } },
  plugins: [
    pluginLynx(),
    pluginIslands({ inline: { badge: './xml/badge.lynxml' } }),
  ],
}, { engineVersion: '3.9' });
```

The build registers `badge` on both threads and includes its CSS in the card's stylesheet. The card can [mount the child](./runtime.md#consumer) with bundle name `'default'`. Passing just `badge` to an outer host would look in that host's registry.

## Verify the outputs

Use the [Frame and Island comparison](./reactlynx.md#compare-a-frame-and-an-island) with the same `{ title }`. Change the title before background startup and after the first reply. Both views should show the latest value. Mount two Islands and verify that removing one leaves the other working.

For Android, forward each local server port with `adb reverse tcp:<port> tcp:<port>`. Check the host bundle, Frame URL and external Island URL from the device.
