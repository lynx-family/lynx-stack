# Declarative `<page>` Tree

A `<page>` element directly inside `<lynx>` declares the page's static initial
element tree.

## Static Tree Rules

- Use well-formed XML with lowercase tags, literal attributes, and standard XML
  entities for text and attribute values.
- `<page>` is purely static: XML does not evaluate interpolation (`{{...}}`),
  conditional/loop directives, or declarative event-handler attributes. Do not
  rely on template directives or inline event bindings; attach dynamic behavior
  from script.
- Native event attributes matching `on[a-z]+` (such as `onclick`) are rejected
  in `<page>` markup.
- Attribute names are normalized case-insensitively; duplicate attributes on the
  same element (including case-only variants such as `id` and `ID`) are invalid.
- `id`, `class`, and `style` must specify a value (`<view class />` is invalid).
  Other valueless attributes represent boolean `true`. `data-*` attributes map
  to element dataset entries.
- Wrap all visible text inside `<text>` or `<inline-text>`. Non-whitespace text
  directly inside containers such as `<view>` or `<page>` is invalid.
- `<raw-text>` is valid only inside `<text>` or `<inline-text>`, cannot contain
  child elements, and cannot specify both a `text` attribute and text content.
  If a `text` attribute is present, it must have a value.
- `<list>` and `<x-list>` are not supported in static `<page>` markup.
- Give unique `id` values only to elements that scripts need to query.

## Initial-Tree Lifecycle Contract

- `<page>` defines only the initial element tree; once created, the tree is a
  normal Lynx element tree owned by the running page instance and is not
  automatically reset on later host data updates.
- Top-level script execution does not guarantee the `<page>` instance exists
  yet. The initial element tree is ready before the host's first render callback
  runs, so scripts can query and mutate it during first render and participate
  in the same initial flush.
- A purely static document with `<page>` and no script renders without user
  JavaScript.
- Initial-tree readiness does not mean layout, platform views, or first paint
  have completed.
