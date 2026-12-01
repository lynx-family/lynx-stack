---
"@lynx-js/web-core": minor
---

Add `lynx-group-scope` to `<lynx-view>`. With `lynx-group-scope="page"`, views with the same `lynx-group-id` also share a background worker between the same-origin frames of a top-level page, but never with other tabs. The default, `"document"`, still only shares it within one document.

```html
<lynx-view lynx-group-id="1" lynx-group-scope="page" url="..."></lynx-view>
```

If all frames up to the page are same-origin, the page owns a dedicated worker. Otherwise, such as when another site embeds several frames of your site, the frames use a `SharedWorker`. `lynx.requestAnimationFrame` then uses the frames of the card's page, and the worker's console is not part of the page's console. If the frame cannot share a worker, the view logs a warning and uses `"document"`.
