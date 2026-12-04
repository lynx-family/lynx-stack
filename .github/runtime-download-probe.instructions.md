---
applyTo: ".github/scripts/runtime-download-probe.py,.github/workflows/runtime-download-probe.yml"
---

When comparing artifact hosts, verify both endpoints serve the exact same bytes and SHA-256 before interpreting reliability differences. Pair requests on the same runner, alternate which host runs first, and record failures rather than retrying them. Never log a GitHub Release's redirected signed URL or proxy credentials; keep only the final host name and timing metrics. A small one-off sample describes that CI window, not a long-term failure probability.
