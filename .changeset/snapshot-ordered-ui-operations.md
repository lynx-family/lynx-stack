---
'@lynx-js/react': patch
---

Order independent Snapshot roots' ref operations behind their native patches when the host uses a one-way event transport. Preserve the existing NodesRef methods and error handling without adding commit acknowledgements, and discard operations belonging to retired roots.
