---
'@lynx-js/react-webpack-plugin': patch
---

Process entry definition injection serially to prevent multi-entry builds from reading the Rspack module graph while another entry is adding or rebuilding modules.
