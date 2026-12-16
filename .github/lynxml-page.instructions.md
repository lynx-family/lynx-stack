---
applyTo: "examples/lynxml-page/**"
---

Keep the `lynxml` template literal in `index.html` in sync with `postcard.page.lynxml`. Put the `<page>` section first so the layout is easy to find. Escape the closing script tag as `<\/script>` inside the template literal so the browser does not end the enclosing script early. Check that the Blob text equals the declarative source.

For Android Explorer builds that reject a top-level `<page>` with error 10204, use `postcard.lynxml`. Keep the example's build script in `package.json` and use `lynxml build --target lynx postcard.page.lynxml` from the workspace dependency. Use the repository's shared build settings. Verify rendering and navigation in Explorer.

When opened via `file:`, the decoder worker cannot fetch the page's Blob URL directly. Respond only to that URL in the view's `fetch` listener. Start only the two Web Core module workers through local entry points and restore the browser's Worker constructor after both start. Under `file:`, the decoder needs data URLs for generated scripts because its Blob URLs cannot be read by the page. Test the HTML in an otherwise empty directory and over HTTP.

Pin the script and stylesheet to the same npm version of `@lynx-js/web-core-canary` that supports declarative `<page>` tags. Refresh both integrity hashes when updating the version. Use the repository's PNG artwork for Lynx, ReactLynx and Rspeedy at a pinned CDN revision. Check that each card shows its own image and English description on both Web and Android.
