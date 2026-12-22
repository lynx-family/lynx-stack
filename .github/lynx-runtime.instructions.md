---
applyTo: "packages/lynx/lynx-runtime/**"
---

MTS runtime copies share host state. The first copy to initialize the host installs the lifecycle dispatchers. Preserve callback signatures and verify both initialization orders when changing the shared protocol.
