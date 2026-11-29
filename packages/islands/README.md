# @lynx-js/islands

Embed UI written in one Lynx DSL inside a host written in another. The host owns the page and the island's container. The embedded renderer owns the native nodes inside that container.

## ReactLynx host

Install `@lynx-js/islands` alongside `@lynx-js/react` and use the ReactLynx adapter:

```tsx
import { Island } from '@lynx-js/islands/react';

<Island
  entry={bundleUrl}
  name='card'
  props={{ title: 'Hello' }}
  className='card'
/>;
```

`Island` fetches the resource, initializes its background section, adopts its optional stylesheet and mounts the main-thread renderer. Pass native view attributes directly to the component, including `id`, `className`, `style`, `data-*`, accessibility attributes, event handlers and refs. A props change updates the instance. Changing the source or unmounting the component disposes it. Handle loading and rendering errors with `onError`.

## Island producers

The contract applies to the compiled module. An island can originate from JavaScript, TypeScript, LynXML or another DSL whose compiler emits compatible Lynx sections. The external bundle contains the background entry `<name>`, the main-thread entry `<name>__main-thread`, and optionally `<name>:CSS`. The loader honors the producer's background `__sectionMap`. The external bundle Rslib preset emits this layout for dual-thread entries.

The main-thread entry exports a `create()` factory that returns an independent renderer for each mount. Implement `render(selector, props)` to attach to the host view, `update(props)` to apply new data, and `dispose()` to release owned nodes and listeners. Commit native changes using the producer DSL's rendering mechanism. A Vanilla implementation can call `__FlushElementTree()`.

## Other hosts

The root entry point contains the runtime used by host adapters and has no ReactLynx runtime dependency. An adapter calls `prepareIsland(entry, name)` on the background thread and passes the resolved bundle name through its own thread bridge. On the main thread it calls `mountIsland(bundleName, name, selector, props)` once the native host view exists, then forwards updates and unmounts to the returned renderer. Each native instance stays on the main thread. Multiple instances share script evaluation and stylesheet adoption. Use a new resource URL for a new deployment.

The [ReactLynx host and Vanilla producer](../../examples/lynxml-external) show these roles in a running application, with the producer's scripts and stylesheet authored in LynXML.
