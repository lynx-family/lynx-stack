---
"@lynx-js/islands": minor
"@lynx-js/lynx-xml": minor
"@lynx-js/rsbuild-plugin": minor
---

Enable `pluginIslands()` to build inline and external LynXML Islands with a declarative `<page>`. A static page needs no script. Main scripts must assign `module.exports.create` or call `registerIsland(factory)`. The generic LynXML loader reports an error for pages without a configured transform. The generated renderer passes the instance's view as `context.root` to the LynXML render method and removes it on disposal, including after a failed mount. Existing hosts can load rebuilt bundles without a runtime upgrade.
