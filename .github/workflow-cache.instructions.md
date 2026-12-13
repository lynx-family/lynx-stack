---
applyTo: ".github/workflows/**/*.yml"
---

Keep `hashFiles` globs rooted at the repository directories they need, such as `packages/**/src/**/*.rs`, instead of starting with `**/`; broad leading globs can time out on Windows runners after dependencies and build outputs are present.
When a workflow-test job restores the strict `.turbo` cache by `runner.os`, make it depend only on the matching OS build job. Linux-only tests should not wait for Windows build cache priming.
Keep the reusable build workflow single-runner; callers that need multiple operating systems should own the matrix and pass the selected runner label into the reusable workflow.

Use `lynx-infra/upload-artifact` for diagnostic artifacts on runners with TOS access. The bucket lifecycle controls retention. Give concurrent uploads distinct names and include `github.run_attempt` in each TOS artifact name so a failed rerun cannot reuse an earlier archive. Keep GitHub uploads for consumers that fetch artifacts through the GitHub API, and preserve the benchmark fallback for fork PRs without TOS credentials.
