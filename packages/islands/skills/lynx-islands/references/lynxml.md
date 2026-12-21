# Author a LynXML Island

Define an Island renderer and its background interactions in a `.lynxml` document. The renderer will be embedded inside another Lynx host page, which can use its own DSL, such as ReactLynx.

## Declare an initial tree

Enable `pluginIslands()` in the [producer build](./build.md) for every declarative Island. A static Island needs only a `<page>` inside `<lynx>`. The compiler generates its factory and manages the declared nodes.

```xml
<lynx engine-version="4.2">
  <page><text>Hello</text></page>
</lynx>
```

For interaction, call `registerIsland(factory)` or set `module.exports.create = factory` in the main script. The compiler mounts a fresh view for each instance and passes it as `context.root` to the LynXML renderer. Scope queries to that view so instances can share a container. The shared `IslandRenderContext` stays unchanged.

```xml
<lynx engine-version="4.2">
  <page><text>Hello</text></page>
  <script thread="main">
    registerIsland(() => {
      let title;
      const update = props => __SetAttribute(title, 'text', props.title);
      return {
        render({ root }, props) {
          const label = __GetChildren(root)[0];
          title = __GetChildren(label)[0];
          update(props);
        },
        update,
      };
    });
  </script>
</lynx>
```

Implement only the lifecycle methods you need. Use `dispose` to release listeners and resources you own. The generated renderer removes its root after your cleanup, including when rendering or cleanup throws. It leaves a detached or reparented view alone. For standalone debugging, see [Preview a declarative page](./lynxml-direct-preview.md#preview-a-declarative-page).

## Write a script-only renderer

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

The host calls `onBackgroundReady(props)` after the background entry has executed and the renderer is mounted. Register the reply listener before sending the first request, and use the latest props supplied to that hook. Prop updates reuse the same instance; disposal removes only that instance's listener and nodes. Only JSON-serializable basic data crosses threads in `props` — never expect function callbacks inside `props`, as they cannot be received in `render` or `update`.

## Emit business events to the host

Use standard one-way data flow between the host and the island: `props` flow down into `render` and `update`, and business events flow up through `context.emit(event)` supplied to `render(context, props)`.

Save `context.emit` in `render` and call it whenever the island needs to notify the host's `onEvent` handler (for example, on user tap via `__AddEventListener`, or after a background result arrives):

```js
// Inside createLabel() in <script thread="main">
let emit;

const renderer = {
  render(context, props) {
    container = context.container;
    emit = context.emit;
    // ...create nodes and attach listeners...
    __AddEventListener(button, 'tap', onTap, {});
  },
  update(props) {
    // Reflect any updated state the host passes back through props.
    __SetAttribute(statusRaw, 'text', props.status || 'waiting');
  },
  dispose() {
    __RemoveEventListener(button, 'tap', onTap, {});
    emit = undefined;
    // ...remove nodes...
  },
};

function onTap() {
  // 1) One-way notification (preferred when host updates UI via props):
  // emit?.({ type: 'submit', title: currentTitle });

  // 2) Or read the return value (sync or async) from the host's onEvent handler:
  void emit?.({ type: 'submit', title: currentTitle }).then(reply => {
    if (disposed || !reply) return;
    __SetAttribute(statusRaw, 'text', reply.status);
    __FlushElementTree();
  });
}
```

- **No background script required for UI events**: script-only external islands can notify the host directly from `<script thread="main">` without `<script thread="background">`, `GlobalEventEmitter`, or `pluginIslands()`.
- **One-way `props` or direct return value**: for UI state updates, the host can update state and pass new `props` to `update(props)`. When the producer needs a direct reply, return a JSON-serializable value (or a Promise resolving to one) from `onEvent`, and read it from the Promise returned by `context.emit(event)` (remembering to check `disposed` and call `__FlushElementTree()` after mutating nodes asynchronously).
- **Standalone native preview**: the preview `mountAsPage` adapter supplies its own `context.emit`, which resolves to `undefined` or to the return value of an optional preview handler. Keep the `emit?.(...)` guard only for calls that may run after `dispose` clears the saved function. See [Preview host events](./lynxml-direct-preview.md#preview-host-events).

Read [Build and mount the Island](./build.md) when preparing the renderer for a consuming host.

Read [Direct native preview](./lynxml-direct-preview.md) only when you need to open the Island's `.lynxml` source directly in a native host for debugging.
