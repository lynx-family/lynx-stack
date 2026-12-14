---
title: Experimental Transfer
group: Documents
---

# Experimental Transfer

`@lynx-js/react/experimental/transfer` lets a native host create independent Snapshot roots from registered React components. It is opt-in: importing the ordinary ReactLynx entry does not enable the protocol, and registering a component does not disable `root.render`.

## Register a Component

Register the same component name in both thread entries. The provider runs once per native instance on each thread and receives its unique `transferId`.

```tsx
import { useState } from '@lynx-js/react';
import { TransferRegistry } from '@lynx-js/react/experimental/transfer';

TransferRegistry.registerComponent(
  'Message',
  ({ transferId }) =>
    function Message({ text }) {
      const [count, setCount] = useState(0);
      return (
        <view id={transferId} bindtap={() => setCount(value => value + 1)}>
          <text>{String(text)}</text>
          <text>{count}</text>
        </view>
      );
    },
);
```

## Native Lifecycle

The native host sends objects through `lynx.getNative()` events. A transfer ID must be unique for the lifetime of the enclosing page and must not be reused after destruction.

| Event               | Payload                                       | Effect                                                                   |
| ------------------- | --------------------------------------------- | ------------------------------------------------------------------------ |
| `__CreateTransfer`  | `{ transferId, componentName, initialProps }` | Creates an instance and renders its first screen.                        |
| `__UpdateTransfer`  | `{ transferId, props }`                       | Replaces props while preserving component state.                         |
| `__ReloadTransfer`  | `{ transferId, props }`                       | Remounts the instance with fresh component state and hydration lifetime. |
| `__DestroyTransfer` | `{ transferId }`                              | Removes the instance and retires its pending work on both threads.       |

An enclosing page reload retires its Transfer instances before the ordinary page renderer reloads. Create new instances with new IDs afterwards. Reloading one Transfer instance does not reload its siblings or the ordinary page.

## Hydration and Ref Operations

Each root hydrates independently. Holding A's first screen does not prevent B from hydrating, updating state or inserting native nodes. Native events delivered before a root's first screen are replayed only when that root is ready.

Ref operations are ordered behind the native patches that create their targets. The adapter uses the existing native `SelectorQuery` implementation, preserving its methods and error handling. No commit acknowledgement event is required. Pending operations belonging to destroyed or replaced roots are discarded.

The cross-thread transport uses JSON events: `__TransferSyncFirstScreen` sends `{ transferId, snapshot }` to the background thread, and `__TransferUpdateMainThread` sends `{ transferId, reloadVersion, kind, patchList, patchOptions }` to the main thread. The snapshot string is opaque and includes runtime lifetime metadata. Hosts must not rewrite it or add their own commit sequence or acknowledgement protocol.

## Availability

This experimental entry supports Snapshot main-page bundles. Element Template and standalone lazy bundles are not supported. Ordered ref operations require Lynx SDK 2.16 or later. Registration names must match the native host's `componentName`; unknown names are reported as errors.
