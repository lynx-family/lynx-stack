---
applyTo: "docs/plugins/**"
---

Use TypeDoc's English locale for both English and Chinese API output so default categories merge with existing English @group names and keep identical paths. Translate Chinese prose through Translations rather than localizing TypeDoc's category names. Keep the generated-output route parity check covering all API sections, including React and testing-library.

In Chinese dictionary values, leave Markdown link targets empty to inherit the corresponding source URL. When a guide has a localized heading ID, use the full Chinese guide URL and fragment in the translation. Keep links in source order.

For the React and React testing-library references, normalize group directories in the TypeDoc router so links and filenames agree. Preserve leaf names, separators and sidebar labels; do not lowercase paths for other API sections.
