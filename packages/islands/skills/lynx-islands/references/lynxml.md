# Author a LynXML island

Implement the [island producer contract](../SKILL.md#implement-a-producer) by exporting `module.exports.create` from the main script.

## Write the document

Use a `.lynxml` file with a `<lynx engine-version="…">` root and one `<script thread="main">`. Add at most one `<style>` and one `<script thread="background">` as needed. Write CommonJS in both script blocks. Use `module.exports` for exports and keep ES module `import` and `export` declarations in the host or build files. The parser reads raw script and CSS text and rejects CDATA. If the file has a stylesheet, leave `require` unshadowed in the background script so the loader can register the CSS dependency.

This `label.lynxml` accepts a string `title` prop and draws its entire UI from the initial props.

```xml
<!doctype lynx>
<lynx engine-version="3.9">
  <style>.island-label { color: green; }</style>
  <script thread="main">
    module.exports.create = function () {
      let container, label, raw;
      return {
        render(selector, props) {
          const page = __GetPageElement();
          container = __QuerySelector(page, selector, {});
          const text = __CreateText(__GetElementUniqueID(page));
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
    };
  </script>
</lynx>
```

Build the file with `defineExternalBundleRslibConfig` and `pluginLynx()` using a named entry such as `source.entry = { label: './label.lynxml' }`. Match the build's `engineVersion` to the document. Pass the built bundle URL and the logical entry name to the host, for example `<Island entry={{ url: bundleUrl, name: 'label' }} props={{ title: 'Hello' }} />`. The host loads the main script and adopts the generated stylesheet.

## Add background interaction

In `<script thread="background">`, use `lynx.getCoreContext()` to register the request listener during module evaluation. In the main renderer's `onBackgroundReady(props)`, use `lynx.getJSContext()` to register the reply listener and send the first request. When a reply changes native nodes outside the host's render commit, call `__FlushElementTree()`. Remove the instance's reply listener in `dispose()`.
