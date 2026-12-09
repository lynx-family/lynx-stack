---
"@lynx-js/islands": minor
---

Support optional background-thread reply callbacks when emitting Island events via `emitIslandEvent(instanceId, event, callback?)`, `registerIslandEventListener(instanceId, (event, callback?) => ...)`, and the ReactLynx `Island` `onEvent(event, callback?)` prop.

Export `IslandEventCallback` from `@lynx-js/islands` and `@lynx-js/islands/react`. Reply callbacks run at most once without a `this` receiver, preserve zero-argument and single-argument arity, and ignore invocations after listener cleanup, entry switch, or unmount.
