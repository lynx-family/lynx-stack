---
"@lynx-js/react": patch
"@lynx-js/web-core": patch
---

Install a shared lazy bundle into each requesting federation host while evaluating its sections only once. Retain successful evaluation when a host installation fails so retrying does not repeat bundle side effects. Keep concurrent host preparations independent and preserve the native synchronous loading path.

Wait for main-thread preparation to finish before acknowledging a lazy load on Web. Deliver preparation failures through the existing callback as a cloneable error result, so loaders reject and can retry instead of accepting an incomplete installation. Continue accepting legacy undefined success acknowledgements.

Keep native synchronous export delivery independent of the queued main-thread installation: asynchronous callers sharing that load wait for its actual acknowledgement, and a late failure clears only the failed host's preparation so it can retry. An already returned synchronous result cannot retroactively reject.
