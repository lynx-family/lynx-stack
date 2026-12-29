# UI ops, version 5

The format in which the engine tells the main thread's applier what to draw.
The Rust writer is `src/ops/writer.rs` (`OpWriter`), the Rust reader and the
text dump are `src/ops/reader.rs` and `src/ops/dump.rs`, the main-thread
reader is `ts/ops.ts` and the applier is `ts/applier.ts`.

The design follows native Lynx's painting interface
(`core/public/painting_ctx_platform_impl.h` of the Lynx engine): the engine thread produces
create, insert, remove, destroy, update-props and layout records in order,
and the UI thread applies a whole flush at once.

## Transport

One flush is one `ArrayBuffer`, copied once out of the engine's memory and
transferred to the page. The engine is in a Worker (`ts/engine-worker/`), one for
the page, and the card's program there posts a `flush` message with the number of
its card (`ts/runtime/protocol.ts`). No `SharedArrayBuffer` and no `Atomics`. The
applier applies each flush in the task that delivers it, whole, so the browser
renders no part of one, and nothing holds a flush back.

In the rest of this document "the main thread" is the page's side of a view, its
instance and applier, and "the engine" the card's program in the Worker with
its `Engine`.

## Layout of a flush

Little-endian. A sequence of 32-bit words followed by UTF-8 bytes.

```
word 0  MAGIC        0x504F554C  (the bytes "LUOP")
word 1  VERSION      3
word 2  SEQUENCE     flush number, wrapping u32, starts at 0 and increases by 1
word 3  OP_WORDS     number of words in the op section
word 4  STRINGS      number of strings
word 5  STRING_BYTES byte length of the UTF-8 section
then    op section:   OP_WORDS words
then    string index: STRINGS × 2 words (byte offset in the UTF-8 section, byte length)
then    UTF-8 section: STRING_BYTES bytes, zero-padded to a multiple of 4
```

The buffer ends at the padding: a reader rejects bytes after it.

## Op records

`word0 = opcode | (operand_words << 8)`, followed by `operand_words` words.
A reader skips an opcode it does not know by its operand count. A known op
reads its operands from the front and ignores operand words beyond those it
reads; a record with fewer operands than its op needs is malformed.

Operand kinds:

- `id`: u32 node id. `0xFFFF_FFFF` (`NONE`) means none, and where the table
  says so the view itself; 0 is a valid id.
- `kind`: u32, the kind of element that draws the node ("Kinds").
- `str`: index into this flush's string table. The writer stores each
  distinct string once per flush.
- `f32`: IEEE 754 single-precision bits.
- `u32`.

| opcode | name               | operands                                                                                                                                                                                                          | meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------ | ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1      | Create             | id, kind                                                                                                                                                                                                          | create the platform node, an element of that kind                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 2      | Insert             | parent:id, child:id, before:id                                                                                                                                                                                    | attach `child` under `parent` before `before`, or last when none. `parent` `NONE` is the view's layer above the page ("The layer above the page")                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 3      | Remove             | parent:id, child:id                                                                                                                                                                                               | detach; the node and its subtree stay alive and may be inserted again. `parent` as in Insert                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 4      | Destroy            | id                                                                                                                                                                                                                | the node is gone: forget it. Emitted for every node of a dropped subtree                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 5      | SetAttribute       | id, name:str, value:str                                                                                                                                                                                           |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 6      | RemoveAttribute    | id, name:str                                                                                                                                                                                                      |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 7      | SetStyle           | id, property:str, value:str                                                                                                                                                                                       | a non-layout CSS property the engine forwards, as CSS text                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 8      | RemoveStyle        | id, property:str                                                                                                                                                                                                  |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 9      | SetLayout          | id, x, y, width, height, padding top/right/bottom/left, border top/right/bottom/left (12 × f32), then optionally flags:u32, then scroll width and height (2 × f32) when flags bit 1 is set                        | the node's border box; `x`, `y` are relative to the padding-box origin of its platform parent (what CSS `left`/`top` mean on an absolutely positioned box). flags bit 0 (`LAYOUT_FIXED`): the node is `position: fixed` and `x`, `y` are relative to the padding box of its fixed containing block instead (see below). A record without the flags word has flags 0; the writer omits the word when it is 0. flags bit 1 (`LAYOUT_SCROLL_EXTENT`): the node is a scroll container and its scrollable extent follows. flags bit 2 (`LAYOUT_CONTAINED`): the browser may contain the node's layout and size ("Containment") |
| 10     | SetText            | id, line_count:u32, then per line: baseline:f32, run_count:u32, then per run: x:f32, width:f32, text:str, style:str; then optionally per line: height:f32; then optionally per run: content height:f32, inline:id | the laid-out text of a text host: every line's alphabetic baseline and every run's start, measured from the host's padding-box origin, and every line's height. `style` is CSS text for the run (font, colour, decoration…). A later SetText for the same id replaces the earlier one; `line_count` 0 clears it                                                                                                                                                                                                                                                                                                           |
| 11     | EnableEvent        | id, name:str                                                                                                                                                                                                      | the engine has a listener for this event on this node. The id need not be a platform node (see below); `NONE` is the whole view, for a name the components of the engine listen for, and for `:active` and `:hover` ("Pointer states")                                                                                                                                                                                                                                                                                                                                                                                    |
| 12     | DisableEvent       | id, name:str                                                                                                                                                                                                      |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 13     | SetRoot            | id                                                                                                                                                                                                                | this node is the page root: attach it to the container                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 14     | Finish             | flags:u32                                                                                                                                                                                                         | last op of every flush. bit 0: this flush completes the first screen                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 15     | SetInline          | id, parent:id                                                                                                                                                                                                     | `id` is an inline element of a text: it has no box and is never `Insert`ed or given a `SetLayout`, and the runs that name it in `SetText` are drawn inside its element. `parent` is the inline element around it, or the text host. Follows the node's Create and precedes the `SetText` that names it                                                                                                                                                                                                                                                                                                                    |
| 16     | SetScrollContainer | id, axes:u32, then the data of the container                                                                                                                                                                      | `id` is a scroll container with these numbers. `axes`: 1 horizontal, 2 vertical, each when the container or one above it in the view claims that axis ("Scrolling"). The rest is `ScrollContainer::encode` of `web-core-engine`, whose head (`src/scroll/wire.rs`, and `ts/scroll/machine/wire.ts` for the page) lists the words: offset, scrollport, size of the scrolling area, flags, snap tables                                                                                                                                                                                                                      |
| 17     | ScrollCommand      | id, number:u32, action:u32, x:f32, y:f32, flags:u32                                                                                                                                                               | what the document asks of the scroll machine. Actions: 0 shift by, 1 place at, 2 glide to `x`, `y` (flags 1 yields to the pointer, 2 keeps its speed), 3 auto-scroll at the rate `x` (flags 1 horizontally, 2 stops at the edge). `id` can be `NONE` or no container: the number is confirmed all the same                                                                                                                                                                                                                                                                                                                |
| 19     | SetSticky          | id, set:u32, top:f32, right:f32, bottom:f32, left:f32, box:4×f32, containing:4×f32                                                                                                                                | the box sticks. `set` says which insets are not `auto`: 1 top, 2 right, 4 bottom, 8 left. The rectangles are x, y, width, height in the space of the node's `SetLayout`; follows it                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 20     | ClearSticky        | id                                                                                                                                                                                                                | it sticks no longer; precedes its next `SetLayout`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 21     | LoadPicture        | source:str, markup:str, crossorigin:str, referrerpolicy:str                                                                                                                                                       | load the picture `source`; the last three may be `NONE`. `markup` is the SVG text `source` stands for ("Pictures")                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 22     | ForgetPicture      | source:str                                                                                                                                                                                                        | no node will show `source` again                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 23     | SetPicture         | id, source:str                                                                                                                                                                                                    | what a `Picture` node shows, a source an earlier `LoadPicture` named, or nothing when `NONE`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 24     | SetParameter       | id, name:str, value:str                                                                                                                                                                                           | an attribute the main thread acts on for a `WebView` or an `Audio`, taken away when `NONE`; it is not set on the element ("Web views and sounds")                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 25     | SetFieldValue      | id, version:u32, seen:u32, start:u32, end:u32, value:str                                                                                                                                                          | the value and the selection of a text field's control, in UTF-16 units; `docs/text-field.md` has the rules of the two counters                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 26     | SetFieldSelection  | id, version:u32, seen:u32, start:u32, end:u32                                                                                                                                                                     | the selection alone                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 27     | SetFieldFocus      | id, focused:u32                                                                                                                                                                                                   | focus the control, or take its focus away                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 28     | SetAnimations      | id, effect_count:u32, then the effects ("Animations")                                                                                                                                                             | the whole set of animations the browser runs on the node, in cascade order; 0 effects end them                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 29     | SetLooseText       | id, text:str, end_count:u32, then per line end: at:u32, held:u32, breaks:u32                                                                                                                                      | the whole text of a host in the loose form ("Text"). A line end stands before UTF-16 unit `at` of `text`, holds the next `held` units, which are drawn at no width, and breaks the line after them when `breaks` is 1. It takes away the lines of an earlier `SetText`, and a `SetText` the characters                                                                                                                                                                                                                                                                                                                    |

`x`, `y`, `width`, `height`, the paddings and
the scrollable extent are multiples of 1/64 CSS px, Blink's layout unit
(`Document::set_layout_grid`), and not of a device pixel: the
browser snaps what it paints. A border width is a whole number of device
pixels at the ratio the engine is given (`Viewport.snapRatio`,
`ts/runtime/snap-ratio.ts`), because css-values-4 floors a border width in
the cascade and the browser floors the sent one again. It is sent as the
smallest `f32` that is not below that number: 13 / 2.75 as an `f32` is
4.7272725, which is 12.9999994 device pixels, and would be drawn 12 wide.
Text positions, widths and heights are the engine's unrounded values.

Within one flush a node's Create precedes every other op that names it,
except `EnableEvent` and `DisableEvent`, which may name a node that has no
platform node. Coordinates are CSS pixels.

### Versions

Version 2 replaced the document tag of `Create` by the kind and gave `NONE` a
meaning as a node. An older reader would misread both, so it rejects the
flush by its version. What a later change adds without changing an operand an
older reader reads keeps the version: an operand word behind the known ones,
or a new opcode (the skip rule above). The two sides of this product are
always of one build, so no reader supports two versions.

Version 3 took the `source` of a run, the `raw-text` its characters belong to,
out of `SetText`: a `raw-text` is no event target
(`docs/lynx-view-compat.md`), and the applier had no other use for it. It gave
`SetLooseText` its line ends.

Version 4 gave the scrolling to the engine ("Scrolling"). `TrackScroller` lost
the offset and got the axes, `SetScrollOffset` took the place of `ScrollTo`, and
`ScrollShift`, `AutoScroll` and `SetFoldSlot` went. The opcodes from 16 on were
numbered again.

Version 5 gave the scrolling to the page ("Scrolling"). `SetScrollContainer`
took the place of `TrackScroller` and `SetCircular`, `ScrollCommand` that of
`SetScrollOffset`, and the opcode 18 is not used.

A new bit of `SetLayout`'s flags keeps the version too: the word and every
operand stay where they are, and an older reader, which tests only the bits it
knows, draws the same page without what the bit adds. `LAYOUT_CONTAINED` came
that way. A bit that changes the meaning or the place of an operand an older
reader reads would need a new version.

Optional operands of version 4, found by the length of their record:

- `SetLayout`: the flags word, and with flags bit 1 (`LAYOUT_SCROLL_EXTENT`)
  two f32 words after it, the node's scrollable width and height from its
  padding-box origin (`ScrollBox::scroll_size`).
- `SetText`: one f32 word per line, the height of the laid-out line each wire
  line came from (`LaidOutLine::bottom` minus `top`), then two words per run:
  the height of the run's face at its size (`RunFont::ascent` plus `descent`)
  and the innermost inline element the run is in (`NONE` for a run of the
  host itself), which is also the target of a pointer on the run. The engine
  always writes both.

### Kinds

The engine decides the kind once, when the node is created
(`src/engine/kind.rs`), and the main thread has no table of document tags.
`ts/applier.ts` makes the element.

| kind        | number | element         | for                                                                       |
| ----------- | ------ | --------------- | ------------------------------------------------------------------------- |
| Box         | 0      | `div`           | every box that is none of the others, a component's shadow boxes included |
| Text        | 1      | `div[l-host]`   | a text host, which `SetText` fills                                        |
| Inline      | 2      | `span`          | an inline element of a text (`SetInline`)                                 |
| Picture     | 3      | `img`           | `image`, `svg`                                                            |
| LineControl | 4      | `input`         | the editing host of a field of one line                                   |
| AreaControl | 5      | `textarea`      | the editing host of a field of several lines                              |
| Video       | 6      | `video`         | `video`                                                                   |
| Frame       | 7      | `lynx-view-exp` | `frame`: a nested view with an engine of its own                          |
| WebView     | 8      | `iframe`        | `x-webview`, `webview`                                                    |
| Audio       | 9      | `audio`         | `x-audio-tt`, which is never inserted                                     |

A reader reports an unknown kind as a malformed op.

## Fonts on the channel

The page sends a face's alias and bytes to the engine's Worker
(`FontMessage` in `ts/runtime/protocol.ts`) before the first message that names
it, once for each WebAssembly instance. Every later message has the alias alone: `start` lists the page's own faces,
and each card registers them with its engine before the first layout
(`Engine::register_font`). The engines of all views share one copy in the
instance's memory. The Worker keeps no other: a later instance
has it ask the page again (`fontWanted`), which has the bytes for the document's
`FontFace`. The
first face is the engine's default for `sans-serif`, `serif` and
`system-ui`, and it ends every style's family list
(`Document::set_last_font_family`), so a text whose families match nothing
takes its line metrics from it. A character it lacks is drawn in the first
later face that has it. A character no face has is drawn as a box 1 em wide,
until the page answers for it (`fallbackFonts`, below). The boxes are a font as
well: `src/engine/missing-font.ttf`, which `scripts/missing-font.ts` writes. The
engine's module holds its bytes, registers them for the characters no other
font has (`Document::register_last_resort_font`), and gives them to the main
thread (`FontFile.missingBytes`, `FontFile.missingAlias`), which registers the
`FontFace` `lynx-missing-font` with the page's first instance. A run in it names
that alias in its style like any other. The `FontFace` is declared for every
weight, so the browser never emboldens it.

Both sides hold the same single font. A `FontFace` made from a collection (a
`.ttc` file) is the collection's first font whatever weight is asked for,
while the engine would file all of its fonts under the alias and choose one by
weight. So `ts/runtime/font-file.ts` copies the first font out into a file of
its own and gives that to both. Another font of a
collection has to be added as a file of its own. A WOFF or WOFF2 file is
refused, since the engine cannot read it: `addEngineFont` rejects with "the
engine reads no WOFF or WOFF2 file; give a TrueType or OpenType file". Both
rules hold for every font below too.

A card's own `@font-face` faces load when its text first uses one. The
layout of a flush names them, and the engine's program posts `fontLoads` after
that flush: a key per face and its `src` URLs in order, made absolute against
`document.baseURI` (`start` carries it). The main thread takes the first URL it
can use (`ts/runtime/fonts.ts`, `cardFont`): it fetches the file once per URL
and page, registers a `FontFace` under an alias of its own
(`lynx-card-font-<n>`) from those bytes, and only then answers `fontAnswer` with
the alias, or `null` when no source could be used. The engine lays
out the paragraphs that waited and sends them in an ordinary flush. Until then
they are shown in the fonts at hand, and after a `null` they stay so. Two
sources are passed over: `local()`, since the engine sees no installed font, and
a WOFF or WOFF2 file, with a `console.warn` that names the file and the reason
above.

The engine always reports the characters no face covers. `web-core-engine`
decides what is asked and when: each script once per weight and load, emoji apart, no frame
waiting for an answer. A face of `addEngineFont` counts for every text, also
one whose `font-family` does not name it
(`Document::register_covering_fallback_fonts`). After a flush the program posts
one `fallbackRequest` per weight. The main thread calls the element's
`fallbackFonts` callback, if it has one, registers each font of the answer as a
`FontFace` under an alias of its own (`lynx-fallback-font-<n>`), and posts
`fallbackAnswer` with the aliases, none for an empty answer. The
engine lays out the paragraphs that waited and sends them in an ordinary flush.
An alias belongs to the `Uint8Array` the page answered with, so a page that
gives the same array to every view has one `FontFace`; it stays for the page's
lifetime. No op and no record changes.

An answer without a font is posted after the card's own faces have loaded, and
the program replies to every `fallbackAnswer` with `fallbackAnswered`: the
scripts of the request that text laid out by then still misses
(`Document::missing_fallback_scripts`). If there are any, the main thread logs
the `console.error` of `docs/lynx-view-compat.md`, "Fonts".

## Node numbers

The engine (`src/engine/ids.rs`) gives a document node the next number of a
counter the first time a flush names it, as a platform node, as an inline
element or as a listener's target, and keeps it until the document frees
the node. A `raw-text` without a listener has none. A node that loses its box, other than by an ancestor skipping its
contents, is destroyed on the main thread and, when it gains a box again,
created again under the same number. Numbers are
never reused: a document node freed and a new one in the same arena slot get
different numbers, so a late event naming a freed node's number resolves to
nothing.

## The platform tree

The browser draws the engine's box tree in plain elements, one per box, in one
shadow root: no custom element but the `<lynx-view-exp>` of a frame, and no shadow
root below the view's. The boxes of a component's UA shadow tree
(`web-core-engine/src/lynx`) are nodes like any other, children of the box
above them in the flat tree, and nothing tells them apart. A box that draws
nothing has its element too, but for an unbuilt cell of a list ("Lists" below).

An element gets a platform node when
`web_core_engine::link::Document::has_layout_box` holds, and its platform parent is
`layout_box_parent`: the nearest flat-tree ancestor with a box. Text nodes,
`raw-text`, inline text (`inline-text`, a `text` inside a `text`; see
"Inline elements"),
`display: contents` elements (`wrapper`), `display: none` subtrees,
generated boxes and most unbuilt cells of a list have none; an inline `view` or `image` inside a `text` is a
platform node under the text host. Children are in flat-tree order. A node
that loses its box is `Destroy`ed, and so is every platform node of a
subtree removed or freed in the document; children that move elsewhere are
inserted there first.

### Skipped contents

An element whose ancestor skips its contents (`content-visibility`) has no box,
and its platform node stays as it is: the browser keeps what only it holds, a
typed value, a selection, the offset of a nested scroller. That the contents
start or stop being skipped sends nothing for them. What changes in them
meanwhile is divided by what tells the engine of it
(`src/engine/platform.rs`):

- what the document's own operations say is sent at once: an element that left
  its platform parent (removed, freed, moved under another one, or given
  `display: none` or `contents`) is `Destroy`ed, attributes are set, listeners
  are enabled. So the applier never holds a node the document has dropped, and
  needs no record of skipped nodes.
- what only a layout decides waits until the contents are shown: new nodes,
  the order, `SetLayout`, the forwarded values, `SetText`. Then every kept
  node is compared with what was last sent of it, and only differences are
  sent. An unchanged subtree costs no op; a `SetText` equal to the last one
  (a fingerprint of the host's size and lines, `src/engine/text.rs`) is not
  sent, and its text gives no `layout` event.

An element that moves out of skipped contents to a place that is shown keeps
its node. One that moves between two platform parents inside skipped contents
is destroyed and created again when it is shown, without its browser state; a
new order under the same parent keeps the nodes.

### The layer above the page

An element in the document's top layer (a shown overlay) is drawn above the page
and clipped by nothing around it, so its platform parent is not the box above
it. It is `NONE`: the applier keeps one element for it (`[l-top]`), as large
as the view, after the page root, `contain: layout` and `overflow: clip`, made
at the first Insert. Its children are the entries in the order of the top
layer, which the engine compares in every flush (`src/engine/platform.rs`).

So an overlay covers its view and not the browser window, follows the view wherever the page moves it, and is a fixed box
against the layer. The layer takes no pointer event itself; its entries do.
An element that enters or leaves the top layer moves by `Remove` and `Insert`
and keeps its node. What a modal entry blocks is the engine's
to decide: it sends `inert` as an attribute of the nodes below it. The
`::backdrop` of an entry is not drawn.

### Containment

`SetLayout` with `LAYOUT_CONTAINED` says that `contain: size layout` on the
element changes no picture. The browser then lays out and paints again only
what lies in the box when something in it changes, and a box that moves takes
its subtree along as it is.

A node is contained when all of these hold (`src/engine/platform.rs`):

- it has a child in the platform tree;
- no platform node below it is fixed (`LAYOUT_FIXED`) or has a `z-index` other
  than `auto`. Layout containment makes the element the containing block of
  fixed boxes and a stacking context, so a fixed box would be placed against
  it and a `z-index` would be ordered inside it, where the engine has neither.
  Every element is positioned, so without a `z-index` below it a subtree is
  painted as a unit in tree order already;
- it is not the page root, whose `contain: layout` is the sheet's.

The engine keeps the number of such nodes below each node and corrects it for
the ancestors of what changed. The `SetLayout` that takes the flag off an
ancestor is in the flush that makes the box fixed or gives it its `z-index`.
A node in skipped contents counts as what was last sent of it, since that is
what its element has, and its own flag is compared again when it is shown.

The applier sets the attribute `l-contained`, and the sheet has the
declaration. An inline declaration would not do: a card's own `contain` arrives
as one (`SetStyle`, the effective containment), and it is the value the element
must have.

## `position: fixed`

The engine follows W3C: a fixed box's containing block is the viewport or
the nearest ancestor that establishes one (`Document::fixed_containing_block`,
the causes of `establishes_fixed_containing_block`). On the main
thread such a node is still the DOM child of its platform parent (so it
paints in the same place in the tree), and `SetLayout` with `LAYOUT_FIXED`
makes the applier give it `position: fixed`: the browser then places it
against its own fixed containing block, which is the same element. For the
viewport that is the page root, which is `contain: layout`
(`ts/engine-layout.ts`). For an element, every cause the engine counts
reaches the browser element as a declaration that makes it one there too:

| cause in the engine                                                                     | what the browser element receives                                                         |
| --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `transform`                                                                             | `transform`                                                                               |
| a running transform animation, also before its first transform value                    | `will-change` with `transform` added (`Node::animates_transform`)                         |
| `perspective`                                                                           | `perspective`                                                                             |
| `transform-style: preserve-3d`                                                          | `transform-style`                                                                         |
| `offset-path`                                                                           | `offset-path` with `offset-distance`, `offset-rotate`                                     |
| `will-change` naming `transform`, `perspective`, `contain`, `filter`, `backdrop-filter` | `will-change`                                                                             |
| `contain: layout` or `paint` (and `strict`, `content`)                                  | `contain`, the effective containment (`Document::effective_containment_text`)             |
| `content-visibility: auto` or `hidden`                                                  | `contain`, the effective containment it implies, and `content-visibility`                 |
| `container-type: size` or `inline-size`                                                 | `contain`, the effective containment it implies; `container-type` itself is not forwarded |
| `filter`, `backdrop-filter` (not on the root)                                           | `filter`, `backdrop-filter`                                                               |

A plain element has none of these by itself, so the reverse holds as well.
`engine-layout.ts` gives `contain: layout` to the page root and to the layer
above the page, and `contain: size layout` only to nodes with no fixed box
below them ("Containment"). An entry of that layer without a nearer block is fixed
against the layer, which has the view's box, in a view of automatic height the
page's.

The rectangle is against that block's padding box: for the viewport, the
page root's padding box. A scroller between the node and its containing
block therefore does not scroll it.

## Attributes

The components act on their attributes in the engine, and what they decide
arrives as `SetLayout`, `SetStyle` and `SetText`. So an attribute is sent, at
`Create` and at each change, only where something on the main thread reads it
(`src/engine/attributes.rs`):

| node                   | attributes                                                 | read by                                                          |
| ---------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------- |
| an element of the card | `id`, `class`, `data-*`                                    | a page's own query, a test tool's by `data-testid` among them    |
| every node             | `exposure-*`                                               | `ts/runtime/exposure-services.ts`                                |
| Picture                | `crossorigin`, `referrerpolicy`                            | the `<img>`; the sources are `SetPicture`'s                      |
| Video                  | `src`                                                      | the element, which loads it                                      |
| Frame                  | all but `style`, `part`, `inert`, `slot`, `l-frame-height` | the nested `<lynx-view-exp>`, whose attributes are its interface |

The `id`, `class` and `data-*` of a component's own shadow boxes are withheld: the boxes
are ordinary children in the browser, where a page's query would find them by
a name the component chose. `inert` is the engine's own ("The layer above the
page"), never a card's.

## Forwarded values

`SetStyle` carries the computed values an element needs to
paint what the engine laid out (`src/engine/style.rs`, the one table
`FORWARDED`). The rule: the engine's computed value of every property of the
table is what the element has, stated by the engine and by nothing else.

- A plain element has the initial value of every property that does not
  inherit. For those that inherit, one rule under `*` in the view's shadow
  root (`ts/engine-layout.ts`) gives every element
  the base value, so none comes from the DOM parent or from the page around
  the view.
- `user-select` has a base by kind in the sheet, which stands for the engine's
  `auto`: `none`, and `text` for a text host and a control.
  See "The sheet".
- A node carries inline, by `SetStyle`, the values that differ from the base.
  `RemoveStyle` returns a property to it.

So the engine compares a node with the base and with nothing else: not with
its parent.

The values are read in resolved form, the text
`Document::computed_style_text` gives, through one
`Document::computed_text_reader` a flush. Which values are to be stated is
decided once per distinct computed style (elements that match the same rules
share one): the reader compares each value with the initial one as stylo's
typed value, by the function the table's entry names
(`ComputedValues::opacity_equals`, from which the entry's CSS name, `opacity`,
is derived), and only a value that differs is serialized and compared with the
base text. `contain` (the effective containment) is decided with them; only `will-change` (a running transform
animation) is read per node. A restyle that changed one property therefore
takes one typed comparison per row of the table and the text of the values the
style states, not the text of the table.
No layout property is forwarded (geometry is `SetLayout`'s) and no font
property (text is `SetText`'s), except to a text field ("Text fields" below).

| group                 | longhands                                                                                                                                                                                                    |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| background            | `background-color`, `background-image`, `background-position-x`, `background-position-y`, `background-size`, `background-repeat`, `background-clip`, `background-origin`, `background-attachment`            |
| border                | `border-{top,right,bottom,left}-color`, `border-{top,right,bottom,left}-style`, `border-{top-left,top-right,bottom-right,bottom-left}-radius`, `border-image-{source,slice,width,outset,repeat}`             |
| outline               | `outline-color`, `outline-style`, `outline-width`                                                                                                                                                            |
| effects               | `box-shadow`, `opacity`, `filter`, `backdrop-filter`, `clip-path`, `mask-{image,size,repeat,clip,origin,composite,mode}`, `mask-position-{x,y}` (sent as `-webkit-mask-position-{x,y}`, the name Chrome has) |
| transforms            | `transform`, `transform-origin`, `transform-box`, `perspective`, `perspective-origin`, `transform-style`, `backface-visibility`, `offset-path`, `offset-distance`, `offset-rotate`                           |
| containing blocks     | `will-change` (with `transform` added while a transform animation runs), `contain` (the effective containment), `content-visibility`                                                                         |
| clipping and stacking | `overflow-x`, `overflow-y`, `z-index`                                                                                                                                                                        |
| scrolling             | `overscroll-behavior-{x,y}`, `scroll-margin-{top,right,bottom,left}`, `scroll-padding-{top,right,bottom,left}`                                                                                               |
| replaced content      | `object-fit`, `object-position`                                                                                                                                                                              |
| inherited             | `visibility`, `pointer-events`, `user-select`, `cursor`, `image-rendering`, `paint-order`                                                                                                                    |

Stylo's Lynx build does not parse `outline-offset`, `mix-blend-mode`,
`isolation`, `translate`, `rotate`, `scale`, `offset-anchor` and
`offset-position`: they have no computed value, the table has no row for
them, and a card's rule with one has no effect (web-core's browser applies
it).

The base of a property is its initial value (`Document::initial_style_text`,
stylo's default computed values), except `border-*-style`, which is `solid` and
shows only with a width. `user-select: auto`, the initial value, is not sent
either, but the sheet has another value in its place (above). The engine's base
is the same for every node: what the engine's UA sheet gives a tag (`overflow:
clip` of a `text`, `content-visibility: auto` of a list's cell) is stated on
each such node.

`tests/data/forwarded-base.json` is the base as the engine has it, one flat
object, written by a Rust test. `scripts/applier-check.ts` compares it in
Chrome with what an element of every kind has under the sheet, with the
sheet's `user-select` of the kind in the place of `auto`.

The snapping of a pager and a swiper is a rule of the engine's UA sheet and
reaches the browser as any other computed value. A declaration that
changes no computed value is listed by the document as `StyleChange::Declarations`,
which only this forwarding reads. The values of the engine's own,
`contain-bounce` and `circular`, are sent as `contain`.

`contain` is the effective containment, less the size containment of contents
that are skipped at the moment: the browser adds that itself, and the box has
its size from `SetLayout`. `content-visibility` goes out as computed. With it
in the browser too, contents the engine skips and whose nodes stay are not
drawn: at once for `hidden`, and for `auto` when the browser finds the element
far away, by its own margin (150 % of the viewport in Chrome, where the
engine's is one scrollport).

### Values that cannot show

A value that cannot show is not sent, so there the browser's computed value may
differ from the engine's: a border's colour and style on a side of width 0 (the
style only without a border image), an outline's colour and width without an
outline style. A border or outline colour that does show is always sent: its
initial value is `currentcolor`, and the engine does not forward `color`.
A change sends only the properties whose text changed.

Per node the engine keeps the inline declarations the element holds, as
`(property name, value)` pairs, and nothing for a node that holds none (the test
`what_the_engine_keeps_per_node_is_only_what_it_sent`).

### Animations

An animation or a transition of `opacity` and `transform` runs in the browser,
as Web Animations on the element, on the document's clock or on a scroll or
view progress timeline: each frame shows the value of its own instant or
offset, also while the engine or a card's script keeps the engine's Worker busy.
`src/engine/animation.rs` holds the choice. An element's effects of the two go
together, and stay with the engine where one of them has: a progress timeline
the browser lacks (the `start` message says which it has), a keyframe offset
outside `[0, 1]`, or a scroll timeline of a circular scroller. An animation of
any other property is the engine's, also when the same `@keyframes` or the same
element animates one of the two (`Document::composite_animations` leaves it
out).

`SetAnimations` follows every other op of the flush but `Finish`, and the
applier acts on it after them, in the same task. In its record an f64 is two
words, the low one first. One effect is:

- its timeline: `0`, start time:f64 (on the clock); `1`, local time:f64
  (held); `2`, source:id, axis:str, range start:str, range end:str (scroll);
  `3`, subject:id, axis:str, inset start:f64, inset end:f64, range start:str,
  range end:str (view);
- its timing: duration:f64 (negative for `auto`), delay:f64, iterations:f64,
  direction:str, fill:str, easing:str, times in milliseconds;
- track_count:u32, and per track: property:str, keyframe_count:u32, and per
  keyframe: offset:f64, easing:str, value:str.

The set goes out when it changes, and again when the node, the source or the
subject got a new element. A flush reads the set again only of an element the
document noted a change for (`Document::take_animation_changes`) or whose
platform element was made, hidden, revealed or removed in it. Beside it the flush writes the node's `opacity` and
`transform` as it computed them, `transform` also where it is `none`. Neither is written again before the next set: a later tick or
layout computes them for the instant and the offset it knows, and the engine
keeps that to itself. The empty set that ends an export comes with both as
they are then.

The times are in milliseconds on the base of every time in a message,
`performance.timeOrigin + performance.now()` (`ts/shared/message-time.ts`), which
is the engine's clock too. The page takes a start time to its own
`performance.now()` (`onPageClock` in `ts/runtime/exported-animations.ts`). A new animation has no
start before the first tick after it was made, so its first flush states the
value it starts with and the next frame's flush carries the set.

`Engine::tick(now_ms)` advances the document's animations and flushes. The
program calls it from `requestAnimationFrame` while `Engine::wants_frame` holds:
a new animation waits for its start, or something runs that the browser does
not. Otherwise `Engine::next_tick` names the instant of the next end or event
(`Document::animation_wake`), and the program waits for it with one timer, set
again after every flush, and ticks in the animation frame that follows. The
browser holds a finite effect at its last value until the flush of that tick
ends it. `Engine::sync_clock` moves the document's clock to the present before
each message, entry and flush, so that a transition reversed in flight, a
pause or a computed value is of that instant and not of the last tick.

For any other property, one frame of one animating node restyles that node,
reads its forwarded values again (its style's texts, through the flush's
reader) and sends one `SetStyle` per value that moved: 76 bytes for one two-byte value of `z-index` (header 24, the
op 16, `Finish` 8, two string-index entries 16, the UTF-8 12).

## Components

The document is made by `web_core_engine::lynx::Components::new_document`, with
the UA sheet, the custom elements and the UA shadow trees. A `frame` is a nested `<lynx-view-exp>`, so no page is built in the document for it. The components' boxes, attributes, events and UI methods are the engine's, and
this document says only what is the main thread's.

**Events.** What a component fires waits in its queue; the binding dispatches
each event in an entry after the flush, with the target, the name and the
detail `Components::dispatch_of` gives. The DOM events the components listen
for (`Document::take_observed_name_changes`) go out as `EnableEvent` of `NONE`, so
the main thread listens for them with no listener of a card. An event on a
shadow box reaches the engine with that box's number, and the engine's
dispatch retargets it.

**Pointer states.** The card's `:active` and `:hover` are the engine's to match.
While some style data selects on one (`Document::depends_on_element_state`,
asked once per flush, a test per origin), it is enabled on `NONE` under its own
name, which no event has (`src/engine/pointer_state.rs`). No component's style
selects on either, so a card without such a rule attaches no listener and posts
no message for them. The main thread turns the name into DOM events
(`STATE_EVENTS`, `ts/runtime/events.ts`) and reports them as `event` messages, one per
DOM event, whether or not a node listens too:

- `:active`: `pointerdown` in the view and the `pointerup` or `pointercancel`
  that ends the press. Which press counts is the engine's rule (`ActivePress`): the first pointer down with its
  primary button, until its release or cancel, never ended by movement alone: the engine ends it when the page says that the press scrolled
  something (`pressScrolled`, "Scrolling"), and the browser with a `pointercancel` when it
  scrolls the page with the finger. A release
  outside the view, or outside the window, is heard on `document` while the
  pointer was pressed in the view; its message has the target `null` and is
  dispatched to nobody.
- `:hover`: `pointerover`, and a `pointerout` that leaves the view. The message
  carries `over`, the node the pointer is over from then on. A `pointerout`
  towards another node of the view is posted only where a node listens for it, and names the
  node entered, so no flush of a move within the view has nothing hovered.

The engine applies `over` before the event's dispatch and the press after it, in
the entry of that event, which one flush follows, before the next frame.

**Taps and long presses.** A `tap` is the browser's `click`, whatever makes it. A
`longpress` is no DOM event: while a node listens for it, the main thread
(`ts/runtime/long-press.ts`) hears `pointerdown` on the view and, from there until
the press is over, `pointermove`, `pointerup`, `pointercancel` and `pointerdown` on
`document`. It posts one `event` message named `longpress`, with the node and the
point the pointer went down at, when the primary pointer has been down with its
primary button for 500 ms, or for the `longPressDuration` of the bundle's
configuration when that is greater than 0. A move of more than 8 CSS px from that
point, the release, the browser's `pointercancel` (which it sends when it scrolls
with the finger) and another pointer going down end the press before that. The
engine dispatches the message as any other, unless the node has left the page.

Both messages carry the facts `press`: the point from the `<lynx-view-exp>`, from the
browser's viewport and from its document. The message of the `click` that ends a
press a `longpress` was posted for has `afterLongPress`. The engine keeps whether a
listener on the path heard the last `longpress` (`DispatchStack::admits_press`), and
dispatches no `tap` when both hold. Both messages have the number of their
press (`press`), as `pressScrolled` does ("Scrolling"). The Worker keeps the
number of the last press that scrolled something or stopped it, one for all
cards, and dispatches neither message of that press. A `click` of the keyboard or
of `HTMLElement.click()` has no number and is never marked.

**Scrolling.** The page's thread scrolls. Each view has a scroll machine there
(`ts/scroll/driver.ts`), which is TypeScript (`ts/scroll/machine/`), so nothing is
loaded for it and a drag, a wheel and a frame of a motion wait for no Worker.
It decides where each scroll container is. The document in the Worker
tells it what the containers are and what the card asked for, by the ops below,
and is told afterwards where they went. Every scroll container is a real one in the page, and
the machine's offsets are written to its `scrollLeft` and `scrollTop`, so the
browser's own scroll bars, `position: sticky`, scroll timelines and hit
testing follow.

_Input._ While a container of the card claims an axis, the engine asks for the
name `:scroll` on the whole view, and the page (`ts/runtime/scroll-input.ts`)
gives the machine each primary `pointerdown`, what follows it on `document`
while the machine follows the press, and each `wheel`, with the containers around
the target. The offsets are written before the listener returns. The machine's
answer to a `wheel` says whether it takes it, and its default is then
prevented. A container claims an axis when the user can scroll it there and it
has a range there, or when its `overscroll-behavior` ends the chain there; an
inner one has the claims of those above it too. A `wheel` is judged by its
larger component, the vertical one when they are equal: where nothing claims
that axis the whole event is the browser's. For a finger the browser needs the
answer before the event: `SetScrollContainer` carries the claimed axes, the applier
writes them as `l-scrolls`, and `ts/engine-layout.ts` leaves only the other axis
to the browser with `touch-action`. When the browser takes a pan it sends
`pointercancel`, which ends the press without a fling.

What goes on by itself, a fling, a snap, a smooth scroll, an auto-scroll, is
moved in the page's animation frames, which are asked for as long as something
moves. A hidden page has no animation frames, so nothing scrolls by itself there until it is
shown again.

_Reports._ After each call that can move something the page takes the
machine's reports (`ScrollMachine.takeNews`), writes the offsets in them and
keeps the array for the engine (`scroll` message, `ts/runtime/protocol.ts`): the
number of the last command applied, and for each container that moved, came to
rest or changed its state the offset, the distance, the state and how far the
motion still reaches (`ts/scroll/machine/wire.ts`). The arrays
are posted once a frame, before any other message of the view, and at the end of
a press; those that follow a flush at once. The engine adopts them
(`Engine::adoptScrollReports`) and flushes when something depends on them. The
components fire `scroll`, `scrollend`, the threshold events and a pager's or
swiper's `change` from them, whoever moved the container. The first time a press
scrolls something or stops it, the page posts `pressScrolled`.

_What follows the content one round trip late._ The offset on the screen is
ahead of the document by the way of a message to the Worker and of a flush back.
So these are drawn after the frame that showed the offset they belong to:

- what a card's `scroll` handler, or that of another scroll event, changes;
- the progress of a scroll-linked animation that the engine samples: one of any
  property but `opacity` and `transform`, and those too where the browser has no
  scroll timelines ("Animations");
- the cells a list builds as it scrolls, and the boxes with
  `content-visibility: auto` that come into view. The reports say how far a
  motion reaches, by which they are built ahead of it.

_Ops_, in two places of a flush:

- `ClearSticky` before the `SetLayout` that places the box again.
- The rest last, with every box in place: each `SetScrollContainer`, each
  `SetSticky`, then each `ScrollCommand` in the order of the numbers.

The containers and the commands of one flush are one update of the scroll
machine (`Machine.update`), together with the containers that are gone.
`SetScrollContainer` comes for a container the page does not have and when its
claimed axes or its data differ from what was sent. The offset in it is the one
before the commands of the same flush; the machine reads it for a container it
does not have, and owns the offset after that. No op says that a container is
one no longer: the `Destroy` of the node does, or a `SetLayout` without a
scrollable extent.

A `ScrollCommand` is a change the document made itself or asks for: a correction
of scroll anchoring or of a snapped area (shift), an instant request (place), a
smooth one or a snap (glide), an `autoScroll`. The commands of all flushes have
one count, and each report names the last one the machine had applied. A range
that got smaller is no command, since the machine clamps when it gets the data.

A browser that keeps whole offsets is written the pixel ahead of the motion
while it goes on, and the nearest one at rest (`ts/scroll/written-offset.ts`).

`SetSticky` carries the box at its normal-flow place, its containing block
within the same offset parent and the insets that are set: the main thread puts
the element into a wrapper as large as the containing block (`l-sticky`), where
the browser's own `position: sticky` holds it. A grid item's containing block
is its grid area, so a sticky cell of a `flow` list does not stick, in web-core
neither. An axis that wraps has its bit in the flags of the container, and
`wrapPeriod` (`ts/scroll/machine/area.ts`) gives the length of one period; the items are laid out
once, and the main thread shows each in the copy nearest the middle of the scrollport (`ts/scroll/circular.ts`).

_What the browser moves itself_, for a key, a focused box it brings into view,
an assistive tool or a script of the page, is a `scroll` event at another offset
than the one written. The machine is told in the listener, and once more when
that move is at rest (`ScrollMachine.adoptOffset`). It ends what it had going on
there and snaps from it, and does not write the offset back.

The program also waits for the next turn of an `autoplay` swiper with a timer of
its own.

`BUILT_CELL_UA_RULES` (`src/engine/mod.rs`) is this runtime's own; the shared sheet
does not have it. A cell built in place of a list's placeholder keeps the estimated size until its
first layout. The browser takes a list to an offset in one step, and there the
cells a jump reveals, 0 tall, would end above the relevance region, and the
placeholders after them would move into it and be built and lost the same way,
to the end of the list. A list without estimates has no size to keep, and builds
that way.

**Lists.** The cells are built lazily by `ts/builtins`: a flush lays out with `Document::layout_with_relevance`, which
decides which cells are within a scrollport of the visible ones, and the cells
it reveals are built in a later entry (`beginDocumentEvent`), which flushes
again. A frame that scrolls is such a flush too.

An unbuilt cell (`lynx::page::element::is_placeholder`) has a layout box at its
estimate and no platform node (`is_left_out`, `src/engine/platform.rs`): it draws
nothing, the list's scrollable extent in its `SetLayout` counts it, and the
engine decides from its box when to build it. So the first flush of a list has
the same ops for 100 and for 10,000 rows, and a built cell that changes its
height moves only the built ones after it. A built cell is inserted before the
next built one. The main thread knows nothing of an unbuilt cell: the browser's
answers about one are those about an element without a box
(`boundingClientRect` has no size, an intersection observer reports it once as
not intersecting).

The snapping of a list is the engine's, on the boxes of the unbuilt cells too,
so a list that snaps has no more nodes than another.

**Frames.** The nested view's page height reaches the engine as the frame's
intrinsic height (`set_frame_height`).

**Not drawn yet**: a video's playback, and the background and border of an
`inline-text`.

### Text fields

The box, the placeholder and the shadow tree of `x-input` and `x-textarea`
are the engine's; its editing host is the platform node of kind `LineControl`
or `AreaControl`, an `<input>` or `<textarea>` over the whole field, with the
field's padding and a transparent border of the field's widths, so that a press
anywhere in the field is one on the control (`ts/engine-layout.ts`). The browser
edits; the component judges and its value is the card's. The messages, the
ops 25 to 27, the attributes and what differs from web-core are in
[`docs/text-field.md`](text-field.md). The filters the page applies before the
engine does are `SetParameter` of the control: `input-filter`, a pattern, and
`number`.

`SetText` is not used for a control: its runs are glyphs the engine placed.
The text properties go to it as `SetStyle`: `color`, `font-size`,
`font-weight`, `font-style`, `font-stretch`, `line-height`, `letter-spacing`,
`text-align`, `direction` and `font-family` (`src/engine/text_field.rs`). All
are always sent, since a control has a font of its own and inherits the rest.
The family list is the computed one with the engine's aliases added: the first
engine font before each generic family, the loaded `@font-face` faces before
the family they belong to, and every engine font at the end. It is sent again
when such a face has loaded.

### Pictures

The components decide what an `image` or `svg` box shows, its placeholder until
its source is ready, and fire `load` and `error`; the main thread is the host
that loads (`src/engine/picture.rs`, `ts/runtime/picture-loader.ts`):

- `LoadPicture` names a source the first time the document wants it, as the
  card wrote it: the main thread resolves it with the page's `resolveResource`.
  The two attributes of the request are those of the first element that names
  the source. The `content` of an `svg` goes as text under the name the document
  made for it. The document hashes the text (that is the name)
  and copies it; it parses nothing, and the browser decides whether it is a
  picture. Every `LoadPicture` precedes the tree ops of its flush.
- The answers are `pictureEvent` messages, no UI op, and reach
  `Components::apply_image_events`: `loaded` with the natural size, by which the
  engine lays the box out, `ready` once the picture can be drawn, `failed`.
  Each changes the document when it arrives. The flush is the next animation
  frame's, one for every answer that came before it, and the `load` and `error`
  events are dispatched after it, in the order of the answers. In a hidden page,
  which has no frames, a timer of 100 ms stands for the frame
  (`ts/engine-worker/frame-clock.ts`).
- `SetPicture` is sent for a node when what its box shows (`Document::picture`)
  differs from what was last sent of it.
- `ForgetPicture` ends a name of markup once no element has it, at the end of
  the flush. A URL is never forgotten, as in the document.

An `<img>` carries `crossorigin` and `referrerpolicy` as attributes, set before
`SetPicture`. Create gives it an empty `alt` and `draggable="false"`: a browser drags an image by default, and a press on it that moves
would then end with `pointercancel` and no `pointerup`.

### Web views and sounds

The shared components have none for `x-webview` (also `webview`) and
`x-audio-tt`. To the engine the first is a plain box, whose element is an
`<iframe>`. The second has no box (`UA_RULES`, `src/engine/player.rs`), so it is
announced on its own: `Create` with the kind `Audio` when it enters the
document and `Destroy` when it leaves, whatever is displayed around it, with no
`Insert` or `SetLayout`; its `<audio>` is in no document. A move within the
document sends nothing.

The attributes that drive them are `SetParameter`, in the order the card wrote
them: `src` and `html` of a web view; `src`, `headers`, `loop`, `interval` and
`pause-on-hide` of a sound. `ts/runtime/media-elements.ts` acts on them. Their
events are `event` messages with facts of kind `cloned`, sent only while the
engine listens for the name. Their UI methods
(`ts/runtime/main-thread-methods.ts`) are a `callMethod` message, answered by
`methodAnswered`.

## Text

Every `text` element with a platform node is a text host, in one of two forms:
loose, a `SetLooseText` of characters the browser sets by the host's own
properties, or strict, a `SetText` with the place of every run. The engine
decides which from the lines each time it writes the text, and the page holds
one of the two. It writes the text from `Document::laid_out_text` when the host is created, when
`take_text_layout_reports` lists it (the engine turns reporting on per
host), when skipped contents it is in are shown and it differs from the last
one sent, and when the style change report lists a node whose computed style
one of its runs takes (`LaidOutRun::node`, `color_node`), a paint-only
change the text report does not see (`src/engine/text.rs`). Runs of a
`SetText` are grouped into wire lines by the baseline each sits on, so a run that
`vertical-align` moves gets a line of its own. `x` and the baseline are
from the host's padding-box origin; `width` is the run's advance. Inline boxes (`view`,
`image`) are platform nodes under the host and are not runs.

### The loose form

A text is loose (`src/engine/text/loose.rs`) when the browser has nothing to
decide but the glyphs, and all of this holds:

- every item of every line is a run, and none belongs to an
  `inline-truncation`; no run is inside an `inline-text` or a nested `text`;
- all runs have the same style string, the same face and the same size, and no
  gradient;
- all runs are left to right;
- the lines have one height and one distance from top to baseline, each begins
  where the one before ends, a line's runs have no gaps, and its first run
  starts where `text-align` puts a line of that width. Empty lines are allowed;
- the baseline of the first line is where the drawn face alone puts it, at
  `(height + ascent - descent) / 2` below the top of a line of that height. That
  is so whenever the face is the first font of the text's style;
- the text has no preserved tab;
- the host has no platform node below it (an absolutely positioned child, for
  one), because that would inherit the host's text properties.

Tops, baselines and starts are compared to 1/64 px. The engine aligns a line in
the unrounded content box and the browser in the rounded one, whose widths
differ by at most a pixel, so a centred line may be half a pixel further off
and an end-aligned one a whole pixel. The line height is sent rounded to 1/64
px, which Chrome truncates it to; a text whose last line that would move by
more than half a pixel is strict.

The host gets as `SetStyle` what a run's style string names (below), the
line height and the physical `text-align`, each only where it differs from the
base: weight 400, stretch 100 %, `normal`, no synthesis, `left`. A change of
colour or face is then a `SetStyle` and no text op. `RemoveStyle` takes them
away when the text turns strict.

The characters are the text's source, with the truncated tail cut and the marker
added where a text is truncated. Where the engine broke a line there is a line
end, not a character: the page draws it as an empty element whose line feed is
generated content, so `textContent`, `innerText`,
the browser's search, a copy and Playwright's `getByText` have the source, as in
web-core. A line feed of the source stays a character and makes no element.

White space that hangs at the end of a centred or end-aligned line has no width
for the engine, and the browser counts it under `white-space: pre`. The line end
holds it, in an element of font size 0; before a line feed of the source, and at
the end of the text, there is a line end for that alone. A line that is
start-aligned or fills its box has none. Leaving the spaces out of the page would lose characters
of the source, and `display: none` would lose them for `innerText`.

A `raw-text` has no element, in this form or the
strict one: the target of a pointer on the glyphs is the text.

The baseline test is for a text whose characters are all in another face than
the first font of its style, such as Han text in a style that names a Latin
font first. The engine places a line by the first font too, as a browser does
for a text of that style, but the host names only the face its characters are
drawn in, and Chrome centres that face's ascent and descent in the line height.
For a face that is the
first font the two are equal, also with a line gap (Arial).

The place the browser gives a line can still differ from the engine's: Chrome
puts a baseline on a whole pixel. `check:runtime` compares the lines of loose
texts in four fonts (three alignments, wrapped lines, hanging and
repeated spaces, empty lines, the `...` marker, characters no face covers, a
word wider than its box, sixty lines) with the same texts in the strict form. It
allows 0.5 px for starts and widths and 1.5 px for tops and baselines.

### The `layout` event

A text with a `layout` listener gives the event each time its paragraph is
laid out, the first time included (`ComponentEvent::TextLayout`): it is
dispatched in an entry after the flush, not bubbling, with native's
detail, `{lineCount, lines: [{start, end, ellipsisCount}], size: {width,
height}}`. web-core's detail has no `size`, and
its offsets can differ by one unit: where
`bind-layout-a-long-long-string` breaks before `long-long-`, that line starts
at 14 here and at 15 in web-core.

### The selection

The browser owns what the user selects in the drawn text.
`ts/runtime/selection-sync.ts` posts it when the document's selection
changes: the text host, and for the anchor and the focus the run by its place in
document order and the UTF-16 offset in it. The characters of a loose text are
one run. `Engine::adopt_selection` finds the same run, converts the offset to one of
the text's source (`LaidOutText::source_unit`), and makes it the document's
selection, from which the shared component queues `selectionchange` for the
`text` and the `inline-text` elements and answers `getSelectedText`. A
selection whose ends lie in two texts is none, as in web-core. The other
direction does not exist: `setTextSelection` changes the engine's selection
and not the browser's.

### Inline elements

Scripts of the page address an `inline-text` by its `id`, and browser events
such as `selectionchange` start at it, so an `inline-text`, a `text` inside a
`text` and an `inline-truncation` have an element on the main thread exactly
while one of their runs, or of an element inside them, is on the screen:
`Create` (kind `Inline`, a nested `text` too), the attributes and their later changes as for
a platform node, and `SetInline`. One whose text is empty or cut away has
none. `SetStyle` is not sent for it.

### The style of a run

A run's style string names everything the browser needs to draw the glyphs
parley measured:

- `font-family`: the alias the face's file was registered under
  (`Engine::register_font`, quoted; `lynx-missing-font` for characters no font
  has, see "Fonts on the channel"), `font-size` (the run's), and the
  computed `font-weight` and `font-stretch` of `node`;
- `font-style: normal`, or, where parley slanted the face, `font-style:
  oblique <angle>deg`;
- `font-synthesis`: `none`, `style` where parley slanted the face, `weight`
  where the run is emboldened, `weight style` for both. A run of weight 600
  or more is emboldened when its face has no `wght` axis and is not bold: the
  file's `OS/2` weight is below 600, whatever a card's `@font-face` rule
  declares for it (`docs/lynx-view-compat.md`). A run below 600 is emboldened where
  parley emboldened it (a face of weight 100 at 400), and names 600, the
  weight the browser starts at;
- `color` of `color_node`, or, where that colour is a gradient, `color:
  transparent` with the gradient as the run's own background clipped to its
  text (`background`, `background-clip: text`), sized to the box the
  gradient is painted over (`LaidOutText::gradient_box`) and offset by the
  run's place in it. web-core lowers a gradient colour to the same
  declarations on the text element, which here cannot clip its background to
  runs that are positioned boxes;
- when not at their defaults, `letter-spacing`, `word-spacing`,
  `font-feature-settings`, `font-variation-settings`,
  `font-variant-ligatures`, `font-kerning`, `font-optical-sizing`,
  `text-shadow`;
- the `text-decoration` of `node` and of every element above it
  (`Document::decorating_elements`), which reaches the text without being
  inherited: all their lines, in the style, colour and thickness of the
  innermost, since the run is one element. Two decorations of different
  colours on one text therefore come out in one colour. `currentcolor` is
  `transparent` on an element whose `color` is a gradient, as web-core's
  lowering makes it, so its decoration shows only as its `text-shadow`, and
  as a part of the gradient where the run itself has one. The run takes a
  decoration whose colour shows before one whose colour does not;
- for a run in an inline element, the `pointer-events` of the innermost one when
  it is not `auto`, since that element is the target and its styles are not
  sent. Every other run inherits the host's.

The main thread registers each font as a `FontFace` under the same alias
from the same bytes (`ts/runtime/fonts.ts`, `addEngineFont`), declared with
`stretch: "50% 200%"`, `style: "normal"` and a weight that depends on the
file: `"1 1000"` for one with a `wght` axis, `"400"` for any other. The
alias's one face matches any request. Chrome clamps a `wght` axis to the
declared range, so a variable face takes its instance from the run's weight,
and it synthesizes bold when a weight of 600 or more is asked of a face
declared below 600 whose file does not say that it is bold itself.
From 600 up the run's `font-synthesis` carries the same rule, so text looks
emphasized where it does in web-core, except over a regular file that a card
declares bold, which web-core's browser does not embolden. The layout does not
depend on it, because synthesis moves no glyph (below).

Measured in headless Chrome 160 (macOS) at weight 700 over Roboto Regular (a
Latin line) and Hiragino Sans GB (a Han and kana line), at 12, 14, 16, 20 and
30 px and at device pixel ratios 1 and 2.75: with `font-synthesis: weight` and
with `none` the width of the line and of every character is the same, so
synthesis never moves a glyph. At weight 700 and 30 px, `font-synthesis:
weight` changes the pixels of Roboto Regular and not those of Arial Bold, and a
variable face (macOS's `SFNS.ttf`) takes its axis under `none` and is drawn the
same under `weight`. `font-style: oblique 14deg` with
`font-synthesis: style` draws the same slanted pixels as `italic` on a face
declared without ranges. The runtime check measures every run of its card's
text in Roboto against the engine: widths, starts and baselines within
0.5 px.

A text field's control synthesizes by the browser's own rule, as web-core's
does: from weight 600 up, over a file that is neither bold nor variable.

Known gaps, all of the strict form: a preserved tab adds space inside a run's
advance (parley adds it per cluster), which the browser does not reproduce from
the style, so the glyphs of such a run start at `x` and the run ends short of
its advance (the next run still starts at its own `x`). Right-to-left runs are
drawn from their left edge as left-to-right text. An inline element's
background and border are not drawn. One alias names one file, so a family of
several files is several aliases.

## What the main-thread applier does with them

- Create makes the element of the kind. SetRoot puts the element into the
  container before the layer above the page, marks it `l-root` and gives it
  `part="page"`.
- SetLayout writes `left`, `top`, `width` and `height` inline, and `padding`
  and `border-width` where a side is not 0: the sheet's base of both is 0, and
  one that becomes 0 is taken off again. The page root's `width` and `height`
  are `!important`: the document's `lynx-view-exp::part(page)` rule (web-core's
  `width: 100%; height: 100%`) would win over its inline values from outside the
  shadow tree. No other element has a `part`, so theirs are normal declarations.
  SetRoot gives the size an element already has the same priority.
- SetLayout with `LAYOUT_FIXED` also sets `position: fixed`, and without it
  removes the inline `position`. With `LAYOUT_SCROLL_EXTENT` the node gets
  (or keeps) an invisible `[l-extent]` first child at its padding-box origin,
  sized to the extent, so the browser's scrollable overflow is the engine's
  rather than what the absolutely placed children alone would give (the
  engine counts the last child's end margin; the browser would not). As the
  first child it stays where it is when children are appended.
- SetLayout with `LAYOUT_CONTAINED` sets the attribute `l-contained`, and
  without it removes the attribute; it is written only when the flag differs
  from the last one.
- The applier places the sticky boxes itself. The other scroll ops go to its
  option `scroll` (`ts/scroll/driver.ts`), with the nodes that move in the
  document, are destroyed or lose their scrollable extent; without the option no
  container scrolls. After the last op the driver gives the machine the whole
  update in one `commit` and writes the offsets it changed. An element
  that moves in the document loses its offset, and every scroller in it does;
  the driver writes the machine's offset again after the flush.
- EnableEvent and DisableEvent keep a set of names per number, whether or
  not the number has an element; `Destroy` leaves it. The view listens for
  each name once, on its shadow root (`ts/runtime/instance.ts`).
- Create and Destroy report the node to the applier's `onElement`, Create
  with its kind, and SetAttribute and RemoveAttribute the node and the
  attribute to its `onAttribute`: exposure (`ts/runtime/exposure-services.ts`)
  and the web views and sounds (`ts/runtime/media-elements.ts`) follow a node
  through them. SetParameter is reported to `onParameter`, for those and for the
  text fields' controls (`ts/runtime/text-fields.ts`), and the picture ops
  to `pictures` (`ts/runtime/picture-loader.ts`).
- SetText draws each line as one element in the text's layer: the run itself
  (`[l-run]`) when the line is one run outside any inline element, else a flex
  row (`[l-line]`) whose box is the one its runs span. A locator that resolves
  to the line of a text of several runs therefore finds a visible box and
  clicks a run. The layer (`[l-text]`) is one flex row whose items are the
  lines, aligned on their baselines with a 1024 px strut, its `::before`: a line's
  baseline lies 1024 px below the layer's top whatever ascent the browser reads
  from the font, and the line's relative `top` is `baseline − 1024`, its
  `left` its place less the widths of the lines before it in the row. The strut
  itself is moved up out of the layer, so it adds no scrollable overflow. One
  element per line without the layer is not possible: a box as tall as the
  line whose text sits on the engine's baseline needs a neighbour to align
  with, since the browser's ascent is not known here. A run's start and end (`x`, `x + width`) are rounded to
  1/64 px, the browser's layout unit; its width is their difference and its
  left margin the distance from the previous run's end, so every run starts
  at its own `x` whatever the browser measures. The browser's text does not
  wrap (`white-space: pre`), starts at the run's left edge and overflows the
  run when it measures longer, so the glyphs stay where the engine put them.
  The engine gives every full-width punctuation mark its full advance, where
  Chrome by default draws `。」` in 1.5 em, so a run has
  `text-spacing-trim: space-all`, which draws each at its full width, whether
  the engine has the font or not.
  A run has its width, and not none, so that a pointer hits it, the selection
  highlight has an area and Playwright's locators find it visible.
  The run's `line-height` is the line's height (at most 1024 px), so its box
  is the line's height tall; its top is where the browser's half-leading
  places it for the run's own font, the line's top when one font sets the
  line. The
  lines live in one layer element that is the host's first child and not an
  engine node. A run is a `span`. The runs of an inline element
  are inside its element, a row of the same kind as the line, once per
  flush: the first stretch of runs gets the element, a later stretch (the
  next line) a `span` without attributes. Runs there have a negative
  vertical margin of half the difference between the line's height and the
  run's content height, so the element's box is its font's content area, as
  a browser's inline box, while the run stays a line tall. The layer covers the host's padding box and takes no pointer
  events: it is the smallest element with the whole text of a paragraph of
  several runs, the one a Playwright text locator resolves to, and a
  zero-size element is not visible to it. A click on a run reports the innermost
  inline element around it, else the host (`idOf`).
- SetLooseText marks the host `[l-loose]` and puts a text node in it, then a
  `span` and a text node for each line end: `[l-break]` for one that breaks,
  `[l-hang]` for one that only holds spaces. A later one keeps the nodes at the
  same places and writes only the characters that changed, so an element is made
  or removed only when the number of line ends changes.
- A protocol violation (an unknown id, a `before` that is not a child of
  `parent`, a skipped sequence number, a flush without Finish) throws.

## The sheet

`ts/engine-layout.ts` is the one sheet of the engine in a view's shadow root,
beside the document-level `<lynx-view-exp>` rules (`ts/client/document-style.ts`),
which it follows, so that a nested view is styled there too. There are no
cascade layers. It holds:

- `*`: `position: absolute`, `box-sizing: border-box`, a solid border of width
  0, no scrollbar, and the base of each forwarded property that inherits
  (`visibility`, `pointer-events`, `user-select`, `cursor`, `image-rendering`,
  `paint-order`). The rule also matches a nested `<lynx-view-exp>`, and wins over
  that view's `:host` rules, so it names no `display`, `contain`, `width` or
  `height`. `user-select` is `none` there: with a selectable box, a mouse press
  that moves from one box to another leaves a selection, and a later press on
  it that moves starts a drag of the selection, for which the browser sends
  `pointercancel` and no `pointerup`.
- `[l-host]`, a text host: `user-select: text`. It is not `auto`, whose used
  value is the one of the parent, `none`. The attribute rule wins over `*`, and
  the inline `user-select: none` the engine sends for a text without
  `text-selection` wins over it.
- the page root and the layer above the page: containing blocks of fixed
  boxes, and the initial value of every inherited text property, so that the
  page around the view changes no glyph.
- `[l-contained]`: `contain: size layout` ("Containment").
- what a browser's own sheet gives a picture, a video and a control, taken
  back to the base.
- the text layer, its lines, inline elements and runs, which take the
  inherited values of their host instead of the base.
- `[l-loose]`: `white-space: pre`, `text-spacing-trim: space-all` and
  `font-synthesis: none`.
- `[l-break]` and `[l-hang]`: static, of font size, line height and spacing 0;
  `[l-break]::after` generates the line feed.

## Why a text has a loose form

A loose text has one text node in its host and an element for each line end; a
strict one has an element for each line and run. A change of the text of a loose
one writes characters.

The style is on the host, so the characters need no element of their own.

The break the engine made in a line is an element with a generated line feed. A
line feed in the characters or a `<br>` would put one into `innerText`, a copy
and the browser's search, and the first into `textContent` too.

## Errors a reader reports

Bad magic, unsupported version, a section that runs past the buffer, bytes
after the UTF-8 section, a string index entry outside the UTF-8 section,
invalid UTF-8, a record that runs past the op section, a record with too few
operands (for SetText: line and run counts that do not fit the record), and a
`str` operand that names a string the flush does not have.

## Fixture

`tests/data/ops-v5.bin` is a flush with every op, written by the Rust writer
(`WEB_CORE_WASM_UPDATE_FIXTURES=1 cargo test -p web-core-wasm` rewrites it
and its dump `ops-v5.txt`; a plain run fails when the writer no longer
produces it). `tests/runtime/ops.test.ts` decodes it with the TypeScript reader and
compares the result with `ops-v5.txt`. The same variable rewrites
`tests/data/forwarded-base.json` ("Forwarded values").
