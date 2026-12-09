# Author a LynXML Island

Define an Island renderer and its background interactions in a `.lynxml` document. The renderer will be embedded inside another Lynx host page, which can use its own DSL, such as ReactLynx.

## Write the document

Use a `.lynxml` file with a `<lynx engine-version="…">` root and one `<script thread="main">`. Add a `<style>` or a `<script thread="background">` when needed. Write inline JavaScript that the native engine can execute directly. Keep module imports in the build or host files. The parser reads raw script and CSS and rejects CDATA.

Implement the [island producer contract](../SKILL.md#implement-a-producer) with a factory that returns a fresh renderer. Keep its state per instance and use the container, page ID and props passed into `render`. The host owns mounting, updates and disposal.

Define the renderer factory in the main script. This `label.lynxml` supplies a `createLabel` factory for later registration; its renderer accepts a string `title` prop and draws its first frame from the host's props:

```html
<!doctype lynx>
<lynx engine-version="3.9">
  <style>.island-label { color: green; }</style>
  <script thread="main">
    function createLabel() {
      let container, label, raw;
      return {
        render(context, props) {
          container = context.container;
          label = __CreateText(context.pageId);
          __SetClasses(label, 'island-label');
          raw = __CreateRawText(props.title);
          __AppendElement(label, raw);
          __AppendElement(container, label);
        },
        update(props) {
          __SetAttribute(raw, 'text', props.title);
        },
        dispose() {
          if (label) __RemoveElement(container, label);
        },
      };
    }
  </script>
</lynx>
```

## Add background interaction

In `<script thread="background">`, use `lynx.getCoreContext()` to register the request listener during module evaluation. In the main renderer's `onBackgroundReady(props)`, use `lynx.getJSContext()` to register the reply listener and send the first request. When a reply changes native nodes outside the host's render commit, call `__FlushElementTree()`. Remove the instance's reply listener in `dispose()`.

This example keeps the initial title visible and adds a second row with the uppercase title returned by the background thread. Each instance has its own reply event, and a revision number prevents an older reply from replacing a newer result. Replace the basic document with:

```html
<!doctype lynx>
<lynx engine-version="3.9">
  <script thread="main">
    function createLabel() {
      let container, label, result, background, reply;
      let revision = 0;
      let ready = false;
      let disposed = false;

      function row(pageId, value) {
        const text = __CreateText(pageId);
        const raw = __CreateRawText(value);
        __AppendElement(text, raw);
        __AppendElement(container, text);
        return { text, raw };
      }

      function showResult({ data }) {
        if (disposed || data.revision !== revision) return;
        __SetAttribute(result.raw, 'text', 'Background thread: ' + data.title);
        __FlushElementTree();
      }

      function requestUppercase(props) {
        background.dispatchEvent({
          type: 'uppercase',
          data: { title: props.title, reply, revision: ++revision },
        });
      }

      return {
        render(context, props) {
          container = context.container;
          label = row(context.pageId, props.title);
          result = row(context.pageId, 'Background thread: waiting');
          reply = 'uppercase-result:' + __GetElementUniqueID(label.text);
        },
        onBackgroundReady(props) {
          if (ready || disposed) return;
          background = lynx.getJSContext();
          background.addEventListener(reply, showResult);
          ready = true;
          requestUppercase(props);
        },
        update(props) {
          __SetAttribute(label.raw, 'text', props.title);
          __SetAttribute(result.raw, 'text', 'Background thread: waiting');
          if (ready) requestUppercase(props);
        },
        dispose() {
          disposed = true;
          if (ready) background.removeEventListener(reply, showResult);
          ready = false;
          if (label) __RemoveElement(container, label.text);
          if (result) __RemoveElement(container, result.text);
          container = label = result = background = undefined;
        },
      };
    }
  </script>
  <script thread="background">
    const main = lynx.getCoreContext();
    main.addEventListener('uppercase', ({ data }) => {
      const { title, reply, revision } = data;
      main.dispatchEvent({
        type: reply,
        data: { title: title.toUpperCase(), revision },
      });
    });
  </script>
</lynx>
```

The host calls `onBackgroundReady(props, context)` after the background entry has executed and the renderer is mounted. Register the reply listener before sending the first request, and use the latest props supplied to that hook. Prop updates reuse the same instance; disposal removes only that instance's listener and nodes. Only JSON-serializable basic data crosses threads in `props` — never expect function callbacks inside `props`, as they cannot be received in `render` or `update`.

To send business events from `<script thread="background">` directly to the host's `onEvent` handler, read `context?.instanceId` in `onBackgroundReady` and forward it in your request payload. Call `emitIslandEvent(instanceId, event, callback?)` only when the ID is present; pass an optional third `callback` argument when you expect a single background-thread reply from the host rather than embedding functions in `event`. Older hosts and standalone previews may omit the context or ignore the callback; request/reply interactions still work. `pluginIslands()` injects `emitIslandEvent` without an ES module `import`.

Read [Build and mount the Island](./build.md) when preparing the renderer for a consuming host.

Read [Direct native preview](./lynxml-direct-preview.md) only when you need to open the Island's `.lynxml` source directly in a native host for debugging.
