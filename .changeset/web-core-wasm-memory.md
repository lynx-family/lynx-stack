---
"@lynx-js/web-core": patch
---

Reduce the memory of Lynx for Web. WebAssembly memory never shrinks, so the first three lower what the page keeps after loading a card:

- The style content of a card no longer passes through the main thread's WebAssembly memory: the decode worker hands it over as strings, and the main thread keeps only the CSS OG map (without `enableCSSSelector`), as its serialized bytes.
- The decode worker reads the `StyleInfo` section in place and decodes one rule at a time, writing the style content out in 64 KiB chunks, instead of deserializing the whole section and building the style content in one string.
- Each WebAssembly instance reserves a 64 KiB stack instead of 1 MiB.
- The client build no longer emits CSS source maps. They were appended, with the original CSS, to the shadow-root CSS that the runtime keeps as a string and links into every `<lynx-view>`, which took 0.39 MiB of the main thread's JS heap.
