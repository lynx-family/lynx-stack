---
"@lynx-js/islands": patch
"@lynx-js/rsbuild-plugin": patch
---

Warn when an inline LynXML resource declares a different engine version from its host. Hosts using an older `@lynx-js/rsbuild-plugin` without LynXML document lookup skip this check. All hosts compile inline resources with the host bundle’s configured engine version.
