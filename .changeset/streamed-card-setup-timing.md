---
"@lynx-js/web-core": patch
---

Deliver complete setup timing for streamed cards while preserving rendering before EOF. Keep `decode_end` at response completion, retain the first-paint timestamps, and deliver subsequent update reports after the single setup report. Pair decode timings during cache replay and prevent lazy or external bundle decoding from completing the host card's setup timing. When a card's response fails after its first paint, deliver the setup report without `decode_end` and keep later update reports flowing.
