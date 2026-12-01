# Author a LynXML island

Apply `pluginIslands()` from `@lynx-js/islands/rsbuild` alongside `pluginLynx()` and call `registerIsland(factory)` in the main script of a LynXML external bundle. The build exposes the factory as the module's `create` export, implementing the [island producer contract](../SKILL.md#implement-a-producer). The host calls the factory once per mount. Existing scripts can also assign `module.exports.create` directly.

## Write the document

The plugin defines `__ISLAND__` as `true` in both thread scripts. In source shared with other builds, use `typeof __ISLAND__ !== 'undefined' && __ISLAND__` to detect an Island build.

Use a `.lynxml` file with a `<lynx engine-version="…">` root and one `<script thread="main">`. Add at most one `<style>` and one `<script thread="background">` as needed. Write CommonJS in both script blocks. Use `module.exports` for exports and keep ES module `import` and `export` declarations in the host or build files. The parser reads raw script and CSS text and rejects CDATA. If the file has a stylesheet, leave `require` unshadowed in the background script so the loader can register the CSS dependency.

This `label.lynxml` accepts a string `title` prop and draws its entire UI from the initial props.

```xml
<!doctype lynx>
<lynx engine-version="3.9">
  <style>.island-label { color: green; }</style>
  <script thread="main">
    registerIsland(function () {
      let container, label, raw;
      return {
        render({ container: hostContainer, pageId }, props) {
          container = hostContainer;
          const text = __CreateText(pageId);
          __SetClasses(text, 'island-label');
          raw = __CreateRawText(props.title);
          __AppendElement(text, raw);
          __AppendElement(container, text);
          label = text;
        },
        update(props) {
          __SetAttribute(raw, 'text', props.title);
        },
        dispose() {
          if (label) __RemoveElement(container, label);
        },
      };
    });
  </script>
</lynx>
```

Build the file with `defineExternalBundleRslibConfig` and `pluginLynx()` using a named entry such as `source.entry = { label: './label.lynxml' }`. Match the build's `engineVersion` to the document. Pass the built bundle URL and the logical entry name to the host, for example `<Island entry={{ url: bundleUrl, name: 'label' }} props={{ title: 'Hello' }} />`. The host loads the main script and adopts the generated stylesheet.

## Add background interaction

In `<script thread="background">`, use `lynx.getCoreContext()` to register the request listener during module evaluation. In the main renderer's `onBackgroundReady(props)`, use `lynx.getJSContext()` to register the reply listener and send the first request. When a reply changes native nodes outside the host's render commit, call `__FlushElementTree()`. Remove the instance's reply listener in `dispose()`.
