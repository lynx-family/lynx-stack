---
"@lynx-js/lynx-xml": minor
---

Add `--map <url>=<file>` and `--allow-remote` flags to `lynxml build --target lynx --merge-resources` so standalone `.lynxml` documents with external `<script src>` or `<style src>` references can be bundled offline via explicit local mappings or via opt-in bounded HTTP(S) fetching.
