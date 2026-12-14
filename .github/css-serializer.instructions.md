---
applyTo: "packages/tools/css-serializer/**"
---

When flattening nested CSS rules, never insert a `css-tree` `ListItem` that still belongs to a child AST into another `List`. Create a fresh item with `list.createItem(node)` before insertion; reusing child items can preserve stale `prev`/`next` links and create a cyclic list that makes `css-tree.walk` loop indefinitely. Keep the existing dynamic `item.next` insertion order unless an intentional snapshot change is part of the fix.
