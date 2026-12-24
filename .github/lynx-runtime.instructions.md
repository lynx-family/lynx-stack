---
applyTo: "packages/lynx/lynx-runtime/**"
---

Use `resolveOptionalHostApp` and `resolveBTSOwnerLynx` to find background services. Capture the owner when creating an isolated scope so a later change to `currentAppId` cannot redirect its messages. Bind lifecycle callbacks only on the scope's local App. Test hosts that expose the owning App through `multiApps` or `tt` without a global `lynx`.

When testing listener teardown during dispatch, use a host that iterates a live listener array. Verify that destroyed subscribers stop immediately and sibling scopes still receive the current event.
