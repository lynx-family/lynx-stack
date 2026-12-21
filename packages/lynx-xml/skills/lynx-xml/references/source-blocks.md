# Lynx XML Source Blocks

- Start standalone documents with lowercase `<!doctype lynx>` followed by one
  lowercase `<lynx engine-version="...">` root and close with `</lynx>`.
- Do not add an XML declaration (`<?xml ...?>`), CDATA sections (`<![CDATA[`),
  or a `<config>` block.
- Include at most one `<style>` block (with no attributes). Each `<script>`
  block accepts only its quoted `thread` attribute.
- Keep CSS and JavaScript source text raw inside `<style>` and `<script>`; do
  not XML-escape script operators or wrap blocks in CDATA.
- Write closing tags without internal whitespace (`</style>`, `</script>`,
  `</lynx>`).
- Never place a literal `</script>` or `</style>` closing sequence (including
  optional whitespace before `>`, such as `</script >`) inside the matching
  source block, even inside a string literal or comment.
- Keep `.lynxml` source lean because the engine parses it at load time: do not
  inline large Base64 fonts or images into `<style>` or `<script>`.
