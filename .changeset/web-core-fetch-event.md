---
'@lynx-js/web-core': minor
---

Add a `fetch` event to `<lynx-view>`, modeled on the service worker `FetchEvent`. It fires before the view fetches a template bundle (the card, lazy components and external bundles) or a background script loaded asynchronously over http(s). Call `event.respondWith(response)` synchronously to provide the response; otherwise the view fetches the request as before. The event bubbles, so one listener on an ancestor can answer for several views.

```ts
view.addEventListener('fetch', (event) => {
  const fetchEvent = event as LynxFetchEvent;
  const { request } = fetchEvent;
  if (request.url.endsWith('.web.bundle')) {
    fetchEvent.respondWith(
      caches.match(request).then((cached) => cached ?? fetch(request)),
    );
  }
});
```

The response body is transferred to the thread that needs it, so template bundles are still read and decoded in the decode worker, and scripts in the background thread.
