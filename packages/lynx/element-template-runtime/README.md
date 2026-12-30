# @lynx-js/element-template-runtime

Use ReactLynx Element Templates on a main-thread host that provides Element PAPI.
Call `installElementTemplatePolyfill` once before the first render. It accepts a
JSON object keyed by template ID or a JSON string containing that object.
The target defaults to `globalThis`.

```ts
import { installElementTemplatePolyfill } from '@lynx-js/element-template-runtime';

installElementTemplatePolyfill({
  _et_card: {
    kind: 'element',
    type: 'view',
    attributesArray: [
      { kind: 'slot', key: 'id', attrSlotIndex: 0 },
    ],
    children: [
      { kind: 'childSlot', type: 'slot', elementSlotIndex: 0 },
    ],
  },
});
```

Use the `elementTemplate` table from the JSON build data. When using the ReactLynx
transform directly, construct the table with
`Object.fromEntries(elementTemplates.map(({ templateId, compiledTemplate }) => [templateId, compiledTemplate]))`.
If lazy bundles arrive after installation, pass a mutable object and keep a
reference to it. Parse any JSON string yourself first. The installer parses
string inputs into a private table. Add entries keyed by
`${bundleUrl}:${templateKey}` to the retained object before rendering each bundle.
The package does not decode binary bundles.

## Scope

The polyfill creates elements eagerly, keeps attribute targets stable, and tracks
logical child slots separately from the underlying element tree. It implements
the eight template operations used by ReactLynx, including page and list creation,
list item metadata, and serialization for hydration. List items keep their own
elements when recycled. The polyfill batches list updates before the first page
serialization and subsequent calls to `__FlushElementTree`.

Install only on a host without native Element Template support. The installer
wraps ordinary tree mutations to reject mixed trees. Use template handles for
all structural changes in a template tree. Elements obtained from
`__GetElementByAttrSlot` can be used for ref operations but cannot be inserted
into an ordinary tree.
