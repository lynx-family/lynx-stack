---
"@lynx-js/template-webpack-plugin": patch
---

Fix a lazy bundle that several entries import with an unnamed `import()`.

Each importing module gets its own chunk, and these chunks differ when the entries do not contain the same modules. A lazy bundle holds one chunk per layer, so the build failed with `Multiple assets produce different content for the same output file ".lynx/lazy-bundle/<name>/<layer>.js"`, or, when the chunk filename has a content hash, passed and one of the entries failed to load the lazy bundle.

Such a lazy bundle is now emitted once per set of chunks, as `lazy-bundle/<name>-<hash>.[fullhash].bundle`, and every entry loads its own. Give the imports the same `webpackChunkName` to share one lazy bundle between the entries.
