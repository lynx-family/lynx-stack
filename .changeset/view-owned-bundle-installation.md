---
'@lynx-js/web-core': patch
---

Track the bundle mode currently installed in each view separately from cached
component exports. Switching back to a previously decoded mode restores its
script and style registrations without evaluating successful component exports
again. Failed or superseded installations do not evict a newer request.

Keep a component's registration active until its pending evaluation finishes so
nested script loads cannot select a later mode's chunks. A failed evaluation
still allows the next mode and a later retry. Ignore late style registration
after a view is disposed, including before deferred WASM cleanup runs.
