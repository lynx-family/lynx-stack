---
'@lynx-js/react': patch
---

Order independent Snapshot roots' ref operations behind their native patches when the host uses a one-way event transport. Preserve the existing NodesRef methods and error handling without adding commit acknowledgements, and discard operations belonging to retired roots.

Route native events independently of the page's first screen, and release root-owned main-thread nodes, portals, list callbacks and pending refs without disturbing sibling roots.
